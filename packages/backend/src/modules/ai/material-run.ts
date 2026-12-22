import type {PrismaClient} from '@prisma/client'
import {createHash} from 'node:crypto'
import type {ChatContext} from './ai.service.js'

type Input=Record<string,unknown>
export function message(ctx:ChatContext|undefined,ru:string,en:string,be:string){
  return ctx?.userLanguage==='en'?en:ctx?.userLanguage==='be'?be:ru
}
export function denied(ctx?:ChatContext){
  return {error:message(ctx,'Материал недоступен в этом проекте.','Material unavailable in this project.','Матэрыял недаступны ў гэтым праекце.')}
}
export function versionOf(value:string){
  return createHash('sha256').update(value).digest('hex').slice(0,24)
}
export function offsetOf(input:Input,version:string,total:number,ctx?:ChatContext){
  const offset=Number(input.offset??0)
  if(!Number.isSafeInteger(offset)||offset<0||offset>total||(offset>0||input.version!==undefined)&&version!==input.version)
    return {error:message(ctx,'Проверьте версию и смещение. Начните чтение сначала.','Check version and offset. Restart from the beginning.','Праверце версію і зрух. Пачніце чытанне спачатку.'),restart:true}
  return offset
}

// Keep JSON syntactically complete even for text rich in quotes and control characters.
export function chunk(text:string,offset:number,limit:number,budget=6400){
  let end=Math.min(text.length,offset+limit)
  while(end>offset+1&&JSON.stringify(text.slice(offset,end)).length>budget)end=offset+Math.floor((end-offset)*.8)
  if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end+=end===offset+1?1:-1
  return {text:text.slice(offset,end),offset,totalLength:text.length,nextOffset:end<text.length?end:null,truncated:end<text.length}
}
export function listWindow<T>(rows:T[],offset:number,total:number){
  const items:T[]=[]
  let size=0
  for(const row of rows){
    size+=JSON.stringify(row).length+1
    if(size>6400&&items.length)break
    items.push(row)
  }
  const end=offset+items.length
  return {items,offset,total,nextOffset:end<total?end:null,truncated:end<total}
}

// Keep offsets in the original text even when case folding changes string length.
export function readWindow(text:string,offset:number,limit:number,find:unknown,budget=6400){
  const phrase=typeof find==='string'?find.trim().slice(0,160):''
  if(!phrase)return chunk(text,offset,limit,budget)
  const pattern=new RegExp(phrase.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&'),'giu')
  pattern.lastIndex=offset
  const match=pattern.exec(text)
  if(!match)return {matchFound:false,text:'',offset,totalLength:text.length,nextOffset:null,truncated:true}
  let start=Math.max(offset,match.index-Math.min(300,Math.floor(limit/4)))
  if(start>offset&&/[\uDC00-\uDFFF]/.test(text[start]??''))start--
  return {...chunk(text,start,limit,budget),matchFound:true,matchOffset:match.index}
}

export type ProjectRead = { key:string; version:string; sheet?:string; complete:boolean; offset:number; end:number }
type Span=[number,number]
type Reading={version:string;ranges:Map<string,Span[]>;done:Set<string>;sheets:string[]}
type Extracted={text:string;pages?:number;sheets?:string[];sheetName?:string;missingSheet?:boolean;scanned?:boolean}

// Retain disjoint intervals until the gap is filled, including parallel reads.
function merge(spans:Span[],start:number,end:number){
  const result:Span[]=[]
  spans.push([start,end])
  for(const span of spans.sort((a,b)=>a[0]-b[0])){
    const last=result.at(-1)
    if(last&&span[0]<=last[1])last[1]=Math.max(last[1],span[1])
    else result.push(span)
  }
  return result
}
type Stats={total?:number;version?:string;listed:Set<string>;read:Map<string,Reading>;failed:Map<string,string>}
// One instance per model pass. No document data persists across requests.
export class MaterialRun{
  constructor(private readonly receipts?:ProjectRead[]) {}

  // Revalidate access and storage version before each lookup. Only retain
  // the last small file and extracted sheet. Never cache vision output.
  private binary?:{key:string;buffer:Buffer}
  private extracted?:{key:string;value:Extracted}
  async fileBytes(key:string,load:()=>Promise<Buffer>){
    if(this.binary?.key===key)return this.binary.buffer
    const buffer=await load()
    if(buffer.length<=4*1024*1024)this.binary={key,buffer}
    return buffer
  }
  cachedText(key:string,sheet?:string){
    const entry=this.extracted
    if(entry?.key!==key)return
    const actual=entry.value.sheetName??entry.value.sheets?.[0]
    if(actual===(sheet??entry.value.sheets?.[0]))return entry.value
  }
  rememberText(key:string,value:Extracted){
    if(!value.scanned&&!value.missingSheet&&value.text.length<=1_000_000)this.extracted={key,value}
  }
  // The original fragment is still in this provider pass's message history.
  // Never memoize access checks, or reuse text after a change of version.
  private sent = new Set<string>()
  compactRead(tool:string,result:unknown,serialized:string){
    if ((tool!=='get_page' && tool!=='read_attachment') || !result || typeof result!=='object') return serialized
    const row=result as Input
    if (row.error || typeof row.version!=='string' || typeof row.text!=='string' || row.text.length<512) return serialized
    const key=versionOf(JSON.stringify([tool,row.id??row.attachmentId,row.version,row.sheetName,row.offset,row.text]))
    if (!this.sent.has(key)) {
      this.sent.add(key)
      return serialized
    }
    const {text,...metadata}=row
    return JSON.stringify({...metadata, repeatedFragment:true, length:text.length,
      note:'Identical text was already returned in this request. Use the earlier fragment with the same source, version and offset.'})
  }
  // Short handles are scoped to one turn. Resolve them back to checked file versions.
  sources=new Map<string,{attachmentId:string;fileVersion:string;sheetName:string}>()
  protocolPending=false
  brief?:{projectId:string;version:number}
  pages=new Map<string,string>()
  private files=new Map<string,string>()
  async current(db:PrismaClient,projectId:string){
    if(!this.brief||this.brief.projectId!==projectId)return true
    const [brief,pages,files]=await Promise.all([
      db.projectBrief.findUnique({where:{projectId},select:{version:true}}),
      this.pages.size?db.page.findMany({where:{projectId,id:{in:[...this.pages.keys()]},isDeleted:false,isMemory:false},
        select:{id:true,updatedAt:true}}):[],
      this.files.size?db.attachment.findMany({where:{projectId,id:{in:[...this.files.keys()]}},
        select:{id:true,storagePath:true}}):[],
    ])
    return (brief?.version??0)===this.brief.version&&pages.length===this.pages.size&&files.length===this.files.size&&
      pages.every(p=>this.pages.get(p.id)===p.updatedAt.toISOString())&&
      files.every(f=>this.files.get(f.id)===versionOf(f.id+f.storagePath))
  }
  private verified=new Set<string>()
  private undelivered=new Set<string>()

  recordReport(receipt:Input){
    if(!receipt.verified||typeof receipt.attachmentId!=='string')return
    this.verified.add(receipt.attachmentId)
    if(receipt.warning&&!receipt.sent)this.undelivered.add(receipt.attachmentId)
  }

  // Only server-derived counters enter the system message. Document names,
  // error strings and the model's own assertions stay in tool results.
  review(){
    if(!this.groups.size&&!this.verified.size&&!this.protocolPending)return ''
    const coverage=Array.from(this.groups,([key,stats])=>({
      kind:key.startsWith('page:')?'pages':'files',...this.count(stats)
    }))
    const checks={coverage,verifiedWorkbooks:this.verified.size,deliveryFailures:this.undelivered.size,
      pendingProtocols:this.protocolPending}
    return '\n[Server checks] '+JSON.stringify(checks)+
      '\nBefore the final answer compare all requested outputs against the project rules, pending plan steps and verified receipts. '+
      'Resolve relevant unread sources when possible. Disclose remaining gaps. Do not claim full coverage from a partial read or a saved file from a pending report. '+
      'A verified workbook confirms storage, not delivery or completeness of selected inputs.\n'
  }
  reports=new Map<string,Promise<Record<string,unknown>>>()
  links=new Map<string,string>()
  private groups=new Map<string,Stats>()
  track(kind:'page'|'file',project:string,id:string,value:Input){
    const key=kind+':'+project
    let stats=this.groups.get(key)
    if(!stats){
      stats={listed:new Set(),read:new Map(),failed:new Map()}
      this.groups.set(key,stats)
    }
    if(value.error){
      stats.failed.set(id,String(value.error).slice(0,150))
    }else if(Array.isArray(value.items)){
      if(stats.version&&stats.version!==value.version){
        stats.listed.clear()
        stats.read.clear()
        stats.failed.clear()
      }
      stats.version=String(value.version)
      stats.failed.delete('')
      stats.total=Number(value.documents??value.total)
      for(const item of value.items)if(item.type!=='FOLDER')stats.listed.add(item.id)
    }else if(id&&value.type!=='FOLDER'){
      stats.failed.delete(id)
      if(this.brief&&value.projectId===this.brief.projectId){
        if(kind==='page'&&value.updatedAt instanceof Date)this.pages.set(id,value.updatedAt.toISOString())
        if(kind==='file'&&typeof value.fileVersion==='string')this.files.set(id,value.fileVersion)
      }
      const sheet=String(value.sheetName??'')
      if(kind==='file'&&sheet&&typeof value.fileVersion==='string'){
        const ref='S'+versionOf(JSON.stringify([id,value.fileVersion,sheet])).slice(0,10)
        this.sources.set(ref,{attachmentId:id,fileVersion:value.fileVersion,sheetName:sheet})
        value={...value,sheetRef:ref}
      }
      let row=stats.read.get(id)
      const version=String(value.fileVersion??value.version)
      if(!row||row.version!==version){
        row={version,ranges:new Map(),done:new Set(),sheets:Array.isArray(value.sheets)&&value.sheets.length?value.sheets:[sheet]}
        stats.read.set(id,row)
      }
      const start=Number(value.offset??0)
      const total=Number(value.totalLength)
      if(Number.isSafeInteger(total)&&typeof value.text==='string'){
        const spans=merge(row.ranges.get(sheet)??[],start,start+value.text.length)
        row.ranges.set(sheet,spans)
        const prefix=spans[0][0]===0?spans[0][1]:0
        if(prefix===total&&!value.incomplete&&value.matchFound!==false)row.done.add(sheet)
        if(this.receipts && value.text.length && value.projectId===project){
          const key=(kind==='page'?'p-':'f-')+id
          const receipt:ProjectRead={key,version,complete:row.done.has(sheet),offset:start,end:start+value.text.length,
            ...(sheet?{sheet:sheet.slice(0,100)}:{})}
          const index=this.receipts.findIndex(r=>r.key===key&&r.version===version&&r.sheet===receipt.sheet)
          if(index!==-1)this.receipts[index]=receipt
          else if(this.receipts.length<32)this.receipts.push(receipt)
        }
        const gapEnd=spans.find(([at])=>at>prefix)?.[0]??total
        const remaining=row.sheets.filter(s=>s!==sheet&&!row.done.has(s))
        value={...value,readComplete:row.done.has(sheet),...(prefix<total?{resumeOffset:prefix,resumeLength:gapEnd-prefix}:{}),
          ...(remaining.length?{nextUnreadSheet:remaining[0]}:{})}
      }
    }
    return {...value,coverage:this.count(stats)}
  }
  private count(stats:Stats){
    let complete=0
    for(const [id,row] of stats.read)if(!stats.failed.has(id)&&row.sheets.every(s=>row.done.has(s)))complete++
    const failed=stats.failed.size
    const partial=[...stats.read.keys()].filter(id=>!stats.failed.has(id)).length-complete
    return {total:stats.total,listed:stats.listed.size,complete,partial,failed,
      unread:stats.total===undefined?undefined:Math.max(0,stats.total-complete-partial-[...stats.failed.keys()].filter(id=>stats.listed.has(id)).length)}
  }
  footer(ctx:ChatContext){
    const lines:string[]=[]
    for(const [key,stats] of this.groups){
      const n=this.count(stats)
      if(!n.partial&&!n.failed&&!n.total)continue
      const label=key.startsWith('page:')?message(ctx,'Страницы','Pages','Старонкі'):message(ctx,'Файлы','Files','Файлы')
      const count=n.complete+(n.total===undefined?'':'/'+n.total)
      lines.push(label+' · '+message(ctx,'прочитано полностью '+count+', частично '+n.partial+', ошибок '+n.failed,
        'fully read '+count+', partial '+n.partial+', failed '+n.failed,'прачытана цалкам '+count+', часткова '+n.partial+', памылак '+n.failed)+(n.unread?' · '+message(ctx,'не прочитано ','unread ','не прачытана ')+n.unread:''))
      for(const error of [...new Set(stats.failed.values())].slice(0,3))lines.push(error)
      if(n.partial)lines.push(message(ctx,'Остались непрочитанные фрагменты или листы, либо использовано распознавание текста.',
        'Some chunks or sheets remain unread, or OCR was used.','Засталіся непрачытаныя фрагменты ці аркушы або выкарыстана распазнаванне тэксту.'))
    }
    if(this.protocolPending)lines.push(message(ctx,
      'Сводка по протоколам не прошла проверку.','Protocol report verification failed.','Зводка паводле пратаколаў не прайшла праверку.'))
    if(this.undelivered.size)lines.push(message(ctx,
      'Книга сохранена в проекте, но отправить её не удалось.','Workbook saved in the project, but delivery failed.',
      'Кніга захавана ў праекце, але адправіць яе не ўдалося.'))
    if(!ctx.channel)lines.push(...this.links.values())
    return lines.length?'\n\n'+lines.join('  \n'):''
  }
}

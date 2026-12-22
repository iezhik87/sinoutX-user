import AdmZip from 'adm-zip'
import {DOMParser,XMLSerializer} from '@xmldom/xmldom'
import {z} from 'zod'
import {posix} from 'node:path'
import {readStoredFile} from '../../lib/storage.js'

export const edits=z.array(z.object({id:z.number().int().min(0).max(599),
  after:z.string().min(1).max(3000).regex(/^[^\x00-\x1f\ufffe\uffff]+$/u)}).strict()).max(30)
type Item={id:number;location:string;before:string;numeric:boolean}
const children=(node:Document|Element,name:string)=>Array.from(node.getElementsByTagNameNS('*',name))
const isTrue=(s:string|null)=>s==='1'||s==='true'
const invalid=():never=>{throw Object.assign(Error('Unsupported Office content'),{statusCode:422})}
const preserve=(t:Element,value:string)=>{
  t.textContent=value
  t.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
}

// Keep style runs, relationships, media and other parts of the original package.
// The model sees only bounded literal values, never OOXML, paths or credentials.
export async function officeContent(file:{size:number;storagePath:string},ext:'docx'|'xlsx'){
  if(file.size>8*1024*1024)throw Object.assign(Error('File too large'),{statusCode:413})
  const parts:Buffer[]=[]
  let size=0
  for await(const data of await readStoredFile(file.storagePath)){
    size+=data.length
    if(size>file.size)invalid()
    parts.push(Buffer.from(data))
  }
  if(size!==file.size)invalid()
  const zip=new AdmZip(Buffer.concat(parts))
  const entries=zip.getEntries()
  if(entries.length>2500||entries.reduce((s,e)=>s+e.header.size,0)>24*1024*1024||
    entries.some(e=>/^(?:_xmlsignatures\/)|vbaProject\.bin$/i.test(e.entryName)))invalid()
  const docs=new Map<string,Document>()
  const changed=new Set<string>()
  const xml=(path:string)=>{
    const cached=docs.get(path)
    if(cached)return cached
    const entry=zip.getEntry(path)
    if(!entry||entry.header.size>5*1024*1024)return invalid()
    const raw=entry.getData().toString('utf8')
    if(/<!DOCTYPE|<!ENTITY|\0/i.test(raw))invalid()
    const doc=new DOMParser({errorHandler:invalid}).parseFromString(raw,'application/xml')
    docs.set(path,doc)
    return doc
  }
  const items:Item[]=[]
  const writers:((value:string)=>void)[]=[]
  let length=0,partial=false
  const add=(location:string,before:string,numeric:boolean,write:(text:string)=>void)=>{
    if(!before.trim())return
    if(items.length>=600||before.length>3000||length+before.length>26000){partial=true;return}
    items.push({id:items.length,location,before,numeric})
    writers.push(write)
    length+=before.length
  }
  if(ext==='docx'){
    const path='word/document.xml'
    if(zip.getEntry('word/settings.xml')&&children(xml('word/settings.xml'),'documentProtection').some(el=>
      isTrue(el.getAttribute('w:enforcement'))))invalid()
    const doc=xml(path)
    const paragraphs=children(doc,'p')
    for(const [index,p] of paragraphs.entries()){
      if(children(p,'fldChar').length||children(p,'fldSimple').length)continue
      const runs=children(p,'t')
      for(const [n,t] of runs.entries()){
        const run=t.parentNode as Element
        if(run.localName!=='r'||children(run,'vanish').length||children(run,'webHidden').length)continue
        if(run.parentNode!==p)continue
        add('¶ '+(index+1)+(runs.length>1?' · '+(n+1):''),t.textContent??'',false,value=>{
          preserve(t,value)
          changed.add(path)
        })
      }
    }
  }else{
    const workbook=xml('xl/workbook.xml')
    const rels=children(xml('xl/_rels/workbook.xml.rels'),'Relationship')
    const shared=zip.getEntry('xl/sharedStrings.xml')?children(xml('xl/sharedStrings.xml'),'si'):[]
    for(const sheet of children(workbook,'sheet')){
      if(sheet.getAttribute('state')&&sheet.getAttribute('state')!=='visible')continue
      const rel=rels.find(r=>r.getAttribute('Id')===sheet.getAttribute('r:id'))
      if(!rel||!rel.getAttribute('Type')?.endsWith('/worksheet')||rel.getAttribute('TargetMode')==='External')continue
      const path=posix.resolve('/xl',rel.getAttribute('Target')??'').slice(1)
      if(!path.startsWith('xl/worksheets/'))invalid()
      const doc=xml(path)
      if(children(doc,'sheetProtection').length){partial=true;continue}
      const hidden=children(doc,'col').filter(c=>isTrue(c.getAttribute('hidden')))
      for(const cell of children(doc,'c')){
        const ref=cell.getAttribute('r')??''
        if(!/^[A-Z]{1,3}[1-9]\d*$/.test(ref)||children(cell,'f').length||
          isTrue((cell.parentNode as Element).getAttribute('hidden')))continue
        const col=Array.from(ref.replace(/\d/g,'')).reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)
        if(hidden.some(c=>Number(c.getAttribute('min'))<=col&&Number(c.getAttribute('max'))>=col))continue
        const kind=cell.getAttribute('t')||'n'
        const value=children(cell,'v')[0]
        const source=kind==='s'?shared[Number(value?.textContent)]:cell
        if(!source||!['n','s','inlineStr'].includes(kind))continue
        const texts=children(source,'t')
        if(kind!=='n'&&(texts.length!==1||children(source,'r').length))continue
        const before=(kind==='n'?value:texts[0])?.textContent
        if(!before)continue
        add(sheet.getAttribute('name')+'!'+ref,before,kind==='n',after=>{
          if(kind==='n')value.textContent=after
          else if(kind==='inlineStr')preserve(texts[0],after)
          else{
            // A shared string may be referenced from other cells and hidden sheets.
            const tag=(name:string)=>doc.createElementNS(cell.namespaceURI,cell.prefix?cell.prefix+':'+name:name)
            const inline=tag('is'),text=tag('t')
            preserve(text,after)
            inline.appendChild(text)
            cell.replaceChild(inline,value)
            cell.setAttribute('t','inlineStr')
            const table=xml('xl/sharedStrings.xml').documentElement
            table.removeAttribute('count')
            table.removeAttribute('uniqueCount')
            changed.add('xl/sharedStrings.xml')
          }
          changed.add(path)
        })
      }
    }
  }
  const validate=(ops:z.infer<typeof edits>)=>{
    const used=new Set<number>()
    return ops.map(({id,after})=>{
      const item=items[id]
      if(!item||used.has(id)||!after.trim())return invalid()
      if(item.numeric?(!/^-?\d+(?:\.\d+)?$/.test(after)||after.replace(/\D/g,'').length>15):/^\s*=/.test(after))return invalid()
      used.add(id)
      return {...item,after}
    }).filter(op=>op.before!==op.after)
  }
  const apply=(ops:z.infer<typeof edits>)=>{
    const changes=validate(ops)
    if(!changes.length)invalid()
    for(const op of changes)writers[op.id](op.after)
    if(ext==='xlsx'){
      // Dependencies can span sheets. Cached formula values no longer
      // represent this revision, even when the formula itself didn't change.
      for(const entry of entries){
        const path=entry.entryName
        if(!/^xl\/worksheets\/[^/]+\.xml$/.test(path))continue
        for(const formula of children(xml(path),'f')){
          const cell=formula.parentNode as Element
          if(cell.localName!=='c')continue
          const cached=children(cell,'v')[0]
          if(cached&&cached.parentNode===cell){
            cell.removeChild(cached)
            changed.add(path)
          }
        }
      }
      const book=xml('xl/workbook.xml')
      const calc=children(book,'calcPr')[0]
      if(calc){
        calc.setAttribute('fullCalcOnLoad','1')
        calc.setAttribute('forceFullCalc','1')
        changed.add('xl/workbook.xml')
      }
    }
    for(const path of changed)zip.updateFile(path,Buffer.from(new XMLSerializer().serializeToString(xml(path))))
    return zip.toBuffer()
  }
  return {items,partial,validate,apply}
}

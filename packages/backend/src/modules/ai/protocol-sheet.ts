import {Workbook} from 'exceljs'
import {z} from 'zod'
import type {PrismaClient} from '@prisma/client'
import {readStoredFile} from '../../lib/storage.js'
import type {ChatContext} from './ai.service.js'
import {message,versionOf,denied} from './material-run.js'

const label=z.string().trim().min(1).max(120)
const column=z.string().regex(/^[A-Z]$/)
const sources=z.array(z.object({
  attachmentId:label,fileVersion:label,sheetName:label,competition:label,round:z.union([label,z.number().int().positive().transform(String)]),
  participantColumn:column,weightColumn:column,headerRow:z.number().int().min(1).max(100),
  lastRow:z.number().int().max(100000)
})).min(1).max(60)
const normalized=(text:string)=>text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')

// Re-read selected rows from project storage. Do not accept weights supplied by the model.
export async function protocolSheet(db:PrismaClient,ctx:ChatContext,projectId:string,input:unknown){
  const parsed=sources.safeParse(Array.isArray(input)?input.map(item=>{
    if(!item?.sheetRef)return item
    const source=ctx.materials?.sources.get(item.sheetRef)
    return source?{...item,...source}:null
  }):input)
  const invalid={error:message(ctx,'Проверьте лист, строки, имена участников и единицы веса в заголовке (г или кг).',
    'Check the sheet, rows, participant names and weight header (g or kg).',
    'Праверце аркуш, радкі, імёны ўдзельнікаў і адзінкі вагі ў загалоўку (г або кг).')}
  if(!parsed.success)return invalid
  const rows:(string|number)[][]=[]
  const seen=new Set<string>()
  const used=new Set<string>()
  let bytes=0
  for(const source of parsed.data){
    ctx.stopSignal?.throwIfAborted()
    const {attachmentId,sheetName,headerRow,lastRow,participantColumn,weightColumn,competition,round}=source
    if(lastRow<=headerRow||lastRow-headerRow+rows.length>2000||participantColumn===weightColumn)return invalid
    const file=await db.attachment.findFirst({where:{id:attachmentId,projectId,workspaceId:ctx.lockWorkspaceId??ctx.workspaceId,
      project:{trashedAt:null}},select:{id:true,filename:true,storagePath:true,size:true}})
    if(!file||!file.filename.toLowerCase().endsWith('.xlsx'))return denied(ctx)
    if(source.fileVersion!==versionOf(file.id+file.storagePath))
      return {error:message(ctx,'Протокол изменился. Прочитайте его заново.','Protocol changed. Read it again.','Пратакол змяніўся. Прачытайце яго нанова.')}
    try{
      if(bytes+file.size>32*1024*1024)return invalid
      const book=new Workbook()
      await book.xlsx.read(await readStoredFile(file.storagePath))
      bytes+=file.size
      const ws=book.worksheets.find(w=>w.name===sheetName)
      if(!ws||lastRow>ws.rowCount)return invalid
      const units=normalized(ws.getCell(weightColumn+headerRow).text).split(/[^a-zа-яё]+/u)
        .filter(t=>['kg','кг','g','г','grams','грамм','граммы'].includes(t))
      if(units.length!==1)return invalid
      const multiplier=['kg','кг'].includes(units[0])?1000:1
      for(let i=headerRow+1;i<=lastRow;i++){
        const participant=ws.getCell(participantColumn+i).text.trim()
        const weight=ws.getCell(weightColumn+i).value
        if(!participant||typeof weight!=='number'||weight<0||!Number.isFinite(weight))return invalid
        const grams=Math.round(weight*multiplier)
        if(!Number.isSafeInteger(grams)||Math.abs(grams-weight*multiplier)>1e-6)return invalid
        const key=JSON.stringify([competition,round,participant].map(normalized))
        const sourceKey=JSON.stringify([attachmentId,sheetName,i])
        if(seen.has(key)||used.has(sourceKey))return {error:message(ctx,'Повтор строки или участника в одном туре.',
          'Duplicate source row or participant in a round.','Паўтор радка або ўдзельніка ў адным туры.')}
        seen.add(key)
        used.add(sourceKey)
        rows.push([competition,round,participant,grams,file.filename,sheetName,i,file.id,source.fileVersion])
      }
    }catch{return invalid}
  }
  const columns=message(ctx,'Соревнование|Тур|Участник|Вес (г)|Файл|Лист|Строка|ID|Версия',
    'Competition|Round|Participant|Weight (g)|File|Sheet|Row|ID|Version',
    'Спаборніцтва|Тур|Удзельнік|Вага (г)|Файл|Аркуш|Радок|ID|Версія').split('|')
  return {name:message(ctx,'Протоколы','Protocols','Пратаколы'),columns,rows}
}

// Compute totals from the same verified rows that go into the source sheet.
// Keep competitions separate and count only recorded rounds.
export function protocolTotals(ctx:ChatContext,rows:(string|number)[][]){
  const scores=new Map<string,{competition:string;participant:string;grams:number;rounds:Set<string>}>()
  for(const row of rows){
    const [competition,round,participant]=row.slice(0,3).map(String)
    const key=JSON.stringify([competition,participant].map(normalized))
    const item=scores.get(key)??{competition,participant,grams:0,rounds:new Set<string>()}
    item.grams+=Number(row[3])
    item.rounds.add(normalized(round))
    scores.set(key,item)
  }
  const sorted=[...scores.values()].sort((a,b)=>normalized(a.competition).localeCompare(normalized(b.competition))||b.grams-a.grams)
  return {name:message(ctx,'Итоги','Totals','Вынікі'),
    columns:message(ctx,'Соревнование|Участник|Туров|Сумма (г)','Competition|Participant|Rounds|Total (g)','Спаборніцтва|Удзельнік|Тураў|Сума (г)').split('|'),
    rows:sorted.map(v=>[v.competition,v.participant,v.rounds.size,v.grams]),
    chart:{kind:'bar',category:'B',value:'D'}}
}

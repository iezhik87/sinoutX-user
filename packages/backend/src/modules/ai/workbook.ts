import {protocolSheet,protocolTotals} from './protocol-sheet.js'
import {Workbook, type Worksheet} from 'exceljs'
import AdmZip from 'adm-zip'
import {z} from 'zod'
import {createHash} from 'node:crypto'
import type {PrismaClient} from '@prisma/client'
import {putOfficeFile,deleteFile,readStoredFile} from '../../lib/storage.js'
import {canUploadFile} from '../../lib/plans.js'
import {getProjectAccess} from '../../lib/requireAccess.js'
import {message,denied} from './material-run.js'
import type {ChatContext} from './ai.service.js'
import {addChart} from './workbook-chart.js'

const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const cell=z.union([z.string().max(8192),z.number().finite(),z.boolean(),z.null(),z.object({formula:z.string().max(50)}).strict()])
const schema=z.object({
  filename:z.string().trim().min(1).max(120),
  sheets:z.array(z.object({
    name:z.string().trim().min(1).max(31),
    columns:z.array(z.string().trim().min(1).max(128)).min(1).max(26),
    rows:z.array(z.array(cell).max(26)).min(1).max(2000),
    chart:z.object({kind:z.enum(['bar','line']),category:z.string(),value:z.string(),lastRow:z.number().int().optional()}).optional(),
  })).min(1).max(10),
})

// Only local numeric aggregates over already written cells. Do not execute
// user-supplied expressions or turn strings starting with '=' into formulas.
function aggregate(sheet:Worksheet,source:string,row:number){
  const formula=source.trim().toUpperCase().replace(/^=/,'')
  const match=/^(SUM|AVERAGE|MIN|MAX|COUNT)\(([A-Z])(\d+):([A-Z])(\d+)\)$/.exec(formula)
  if(!match||match[2]!==match[4]||+match[3]<2||+match[3]>+match[5]||+match[5]>=row)throw Error('formula')
  const values:number[]=[]
  for(let i=+match[3];i<=+match[5];i++){
    const c=sheet.getCell(match[2]+i)
    const value=c.formula?c.result:c.value
    if(typeof value!=='number'||!Number.isFinite(value))throw Error('number')
    values.push(value)
  }
  const sum=values.reduce((a,b)=>a+b,0)
  const result=match[1]==='SUM'?sum:match[1]==='COUNT'?values.length:match[1]==='MIN'?Math.min(...values):
    match[1]==='MAX'?Math.max(...values):sum/values.length
  if(!Number.isFinite(result))throw Error('overflow')
  return {formula,result}
}

export async function createWorkbook(input:Record<string,unknown>,ctx:ChatContext,db:PrismaClient){
  const projectId=String(ctx.scopeProjectId??input.projectId??ctx.projectId??'')
  if(!projectId)return denied(ctx)
  const invalid={error:message(ctx,'Проверьте имена листов, число столбцов, диапазоны формул и диаграмм.',
    'Check worksheet names, column counts, formula and chart ranges.','Праверце назвы аркушаў, колькасць слупкоў, дыяпазоны формул і дыяграм.')}
  if(ctx.materials?.protocolPending&&input.protocols===undefined)return {error:message(ctx,
    'Для сводки повторите вызов с protocols и sheetRef каждого листа.',
    'Retry the report with protocols and a sheetRef per sheet.',
    'Паўтарыце выклік з protocols і sheetRef кожнага аркуша.')}
  if(input.protocols!==undefined){
    if(ctx.materials)ctx.materials.protocolPending=true
    if(input.sheets!==undefined&&!Array.isArray(input.sheets))return invalid
    const sheet=await protocolSheet(db,ctx,projectId,input.protocols)
    if('error' in sheet)return sheet
    input={...input,sheets:[sheet,protocolTotals(ctx,sheet.rows),...(Array.isArray(input.sheets)?input.sheets:[])]}
  }
  const parsed=schema.safeParse(input)
  if(!parsed.success)return invalid
  const {filename,sheets}=parsed.data
  const book=new Workbook()
  let buffer:Buffer
  try{
    for(const spec of sheets){
      const ws=book.addWorksheet(spec.name,{views:[{state:'frozen',ySplit:1}]})
      ws.columns=spec.columns.map(header=>({header,width:Math.max(16,Math.min(42,header.length+6))}))
      if(input.protocols&&ws.id===1){
        // Keep trace IDs available without crowding the visible source references.
        for(const column of [8,9]){
          ws.getColumn(column).width=32
          ws.getColumn(column).hidden=true
        }
        ws.getColumn(2).width=10
        ws.getColumn(7).width=10
      }
      ws.getRow(1).eachCell(c=>{
        c.font={bold:true,color:{argb:'FFFFFFFF'}}
        c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF5144AE'}}
      })
      for(const row of spec.rows){
        if(row.length!==spec.columns.length)throw Error('width')
        ws.addRow(row.map(v=>v&&typeof v==='object'?aggregate(ws,v.formula,ws.rowCount+1):v))
      }
    }
    buffer=Buffer.from(await book.xlsx.writeBuffer())
    if(sheets.some(s=>s.chart)){
      const zip=new AdmZip(buffer)
      sheets.forEach((spec,i)=>{if(spec.chart)addChart(zip,book.worksheets[i],i+1,spec.chart)})
      buffer=zip.toBuffer()
    }
  }catch{return invalid}
  const result=await deliverWorkbook(db,ctx,projectId,filename,buffer,book,sheets.filter(s=>s.chart).length)
  if(!('error' in result)&&input.protocols&&ctx.materials)ctx.materials.protocolPending=false
  return result
}

export async function deliverWorkbook(db:PrismaClient,ctx:ChatContext,projectId:string,name:string,buffer:Buffer,expected:Workbook,charts=0){
  const workspaceId=ctx.lockWorkspaceId??ctx.workspaceId
  if(!ctx.userId||!workspaceId||ctx.scopeProjectId&&ctx.scopeProjectId!==projectId||
      !await db.project.findFirst({where:{id:projectId,workspaceId,trashedAt:null},select:{id:true}})||
      await getProjectAccess(db,projectId,ctx.userId)!=='write')return denied(ctx)
  const filename=(name.replace(/\.xlsx$/i,'').replace(/[^\p{L}\p{N} ._-]/gu,'_').slice(0,110).trim()||'Report')+'.xlsx'
  if(buffer.length>12*1024*1024||!(await canUploadFile(db,workspaceId,buffer.length)).ok)
    return {error:message(ctx,'Файл больше 12 МБ или недостаточно места.','File exceeds 12 MB or storage quota.','Файл большы за 12 МБ або бракуе месца.')}
  let path:string|undefined
  let id:string
  try{
    ctx.stopSignal?.throwIfAborted()
    path=await putOfficeFile(buffer,'xlsx',mime)
    const stream=await readStoredFile(path)
    const chunks:Buffer[]=[]
    let size=0
    for await(const b of stream){
      size+=b.length
      if(size>buffer.length)throw Error('size')
      chunks.push(Buffer.from(b))
    }
    const stored=Buffer.concat(chunks)
    if(!stored.equals(buffer))throw Error('content')
    const copy=new Workbook()
    await copy.xlsx.load(stored as unknown as ArrayBuffer)
    if(copy.worksheets.length!==expected.worksheets.length)throw Error('count')
    expected.worksheets.forEach((ws,i)=>{
      const saved=copy.worksheets[i]
      if(saved.name!==ws.name||saved.rowCount!==ws.rowCount)throw Error('sheet')
      ws.eachRow(row=>row.eachCell(c=>{
        const actual=saved.getCell(c.address)
        if(c.formula?actual.formula!==c.formula||actual.result!==c.result:actual.value!==c.value)throw Error('cell')
      }))
    })
    if(charts&&new AdmZip(stored).getEntries().filter(e=>/^xl\/charts\/chart\d+\.xml$/.test(e.entryName)).length!==charts)throw Error('chart')
    ctx.stopSignal?.throwIfAborted()
    if(ctx.materials&&!await ctx.materials.current(db,projectId)){
      await deleteFile(path)
      return {error:message(ctx,'Правила или материалы проекта изменились. Начните новый запрос для повторной проверки.',
        'Project rules or sources changed. Start a new request to review them again.',
        'Правілы або матэрыялы праекта змяніліся. Пачніце новы запыт для паўторнай праверкі.')}
    }
    ctx.stopSignal?.throwIfAborted()
    const file=await db.attachment.create({data:{workspaceId,projectId,filename,storagePath:path,mimeType:mime,
      size:buffer.length,metadata:{source:'agent',sha256:createHash('sha256').update(stored).digest('hex')}}})
    id=file.id
  }catch{
    if(path)await deleteFile(path).catch(()=>{})
    return {error:message(ctx,'Не удалось сохранить и проверить книгу.','Could not save and verify the workbook.','Не ўдалося захаваць і праверыць кнігу.')}
  }
  const url='/projects/'+projectId+'?item=f-'+id
  ctx.materials?.links.set(id,'['+filename+']('+url+')')
  const sent=!ctx.stopSignal?.aborted&&ctx.sendFile?await ctx.sendFile({buffer,filename,mime},'📊 '+filename).catch(()=>false):false
  return {ok:true,id,attachmentId:id,projectId,filename,verified:true,url,sent,charts,
    rows:expected.worksheets.reduce((v,ws)=>v+ws.rowCount-1,0),sheets:expected.worksheets.map(ws=>ws.name),
    warning:ctx.sendFile&&!sent?message(ctx,'Книга сохранена в проекте, отправка не удалась.',
      'Saved in the project, delivery failed.','Кніга захавана ў праекце, адпраўка не ўдалася.'):undefined}
}

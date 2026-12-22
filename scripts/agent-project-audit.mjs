// Offline project-agent audit. Use a disposable PostgreSQL database after building backend.
// All model replies, object storage and messenger delivery are local fixtures.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { createRequire } from 'node:module'
import { PrismaClient } from '@prisma/client'
const url = new URL(process.env.MEMORY_TEST_DATABASE_URL || 'http://invalid')
assert(['localhost','127.0.0.1'].includes(url.hostname) && /^\/sinout_memory_test_[a-z0-9_]+$/.test(url.pathname))
Object.assign(process.env,{DATABASE_URL:url.href, MEILI_KEY:'test', MINIO_PASSWORD:'test',
  JWT_SECRET:'x'.repeat(36), EMBEDDINGS_LOCAL_OFF:'true', NODE_ENV:'test', MANAGED_AI_KEY:''})
const require=createRequire(import.meta.url)
const { Workbook }=require('exceljs')
const storage=require('../packages/backend/dist/lib/storage.js')
const {streamChat}=require('../packages/backend/dist/modules/ai/ai.service.js')
const {redisPub}=require('../packages/backend/dist/lib/redis.js')
redisPub.publish=async()=>1
const db=new PrismaClient()
const originalFetch=globalThis.fetch
const provider='https://audit.invalid'
const tools=['read_page_with_children','create_workbook','list_pages','list_sources','get_page','read_attachment','export_records']
const user=await db.user.create({data:{name:'Fixture',email:randomUUID()+'@example.invalid',passwordHash:'test',
  aiSettings:{provider:'custom',enabledTools:tools,providers:{custom:{apiKey:'test',model:'test',baseUrl:provider}}}}})
let workspaceId
try {
  const ws=await db.workspace.create({data:{name:'Audit',members:{create:{userId:user.id,role:'OWNER'}}}})
  workspaceId=ws.id
  const {id:projectId}=await db.project.create({data:{workspaceId,name:'Demo Cup fixture'}})
  const page=await db.page.create({data:{projectId,title:'Results',content:{type:'doc',content:[
    {type:'paragraph',content:[{type:'text',text:'START_RESULTS '+'a'.repeat(9000)+' END_RESULTS'}]}]}}})
  const book=new Workbook()
  book.addWorksheet('Round 1').addRows([['Name','Вес (кг)'],['A',3.2]])
  book.addWorksheet('Round 2').addRows([['Name','Weight (g)'],['B',4500]])
  const bytes=Buffer.from(await book.xlsx.writeBuffer())
  const objects=new Map()
  storage.putOfficeFile=async data=>{
    const path='office-documents/'+randomUUID()+'.xlsx'
    objects.set(path,Buffer.from(data))
    return path
  }
  let downloads=0
  storage.readStoredFile=async key=>{downloads++;return Readable.from([objects.get(key)??bytes])}
  storage.deleteFile=async key=>objects.delete(key)
  await db.attachment.createMany({data:Array.from({length:60},(_,i)=>({
    workspaceId,projectId,filename:'match-'+i+'.xlsx',size:bytes.length,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    storagePath:randomUUID(),createdAt:new Date(1700000000000+i*1000)
  }))})
  const file=await db.attachment.findFirstOrThrow({where:{projectId,filename:'match-59.xlsx'}})
  // A second project under the same fixture owner checks the default scope of the file picker.
  const other=await db.project.create({data:{workspaceId,name:'Other fixture'}})
  const otherFile=await db.attachment.create({data:{workspaceId,projectId:other.id,filename:'other-project.xlsx',
    mimeType:file.mimeType,storagePath:randomUUID(),size:bytes.length,isImportant:true}})
  const registry=await db.collection.create({data:{projectId,name:{en:'Scores',ru:'Результаты'},key:'scores',
    fields:[{key:'grams',label:{en:'Grams',ru:'Граммы'},type:'number'}],records:{create:[{data:{grams:3200}},{data:{grams:4500}}]}}})
  const ctx={workspaceId,userId:user.id,projectId,scopeProjectId:projectId,lockWorkspaceId:workspaceId,userLanguage:'ru'}
  let lastOutput='',lastSystem=''
  async function call(name,args,extra={},repeat=false,question='Собери результаты соревнований проекта в таблицу'){
    let result,offered
    globalThis.fetch=async(url,init)=>{
      assert.ok(String(url).startsWith(provider+'/'))
      const body=JSON.parse(init.body)
      lastSystem=body.messages[0].content
      if(!body.stream)return Response.json({choices:[{message:{content:'{}'}}]})
      if(!offered)offered=body.tools?.map(t=>t.function.name)??[]
      const history=body.messages.filter(m=>m.role==='tool')
      result=history.at(-1)?.content
      let next={name,args}
      if(typeof repeat==='function'){
        next=await repeat(history.map(m=>m.content))
        if(next)result=null
      }else if(repeat&&history.length===1){
        result=null
        if(typeof repeat==='object')next.args=repeat
      }
      const delta=result?{content:'Done'}:{tool_calls:[{index:0,id:'test'+history.length,type:'function',function:{name:next.name,arguments:JSON.stringify(next.args)}}]}
      return new Response([{delta,finish_reason:null},{delta:{},finish_reason:result?'stop':'tool_calls'}]
        .map(c=>'data: '+JSON.stringify({choices:[c]})+'\n\n').join('')+'data: [DONE]\n\n')
    }
    let response=''
    for await(const chunk of streamChat([{role:'user',content:question}],{...ctx,...extra},db))response+=chunk
    assert.ok(offered?.includes(name),name+' not advertised: '+JSON.stringify(offered))
    assert.ok(result,response)
    lastOutput=response
    if(result.startsWith('Error: ')){
      const message=result.slice(7)
      return message.startsWith('{')?JSON.parse(message):{error:message}
    }
    return JSON.parse(result)
  }
  const first=await call('list_sources',{})
  assert.equal(first.total,60)
  const ids=new Set()
  for(let list=first;;){
    for(const item of list.items){
      assert.equal(item.projectId,projectId)
      assert.ok(!ids.has(item.id))
      ids.add(item.id)
    }
    if(!list.truncated)break
    list=await call('list_sources',{offset:list.nextOffset,version:list.version})
  }
  assert.equal(ids.size,60)
  assert.ok((await call('list_sources',{projectId:other.id})).error)
  assert.ok((await call('read_attachment',{attachmentId:otherFile.id})).error)
  assert.equal((await call('list_sources',{},{scopeProjectId:undefined})).total,61)
  assert.equal((await call('list_pages',{projectId})).documents,1)
  const hidden=await db.page.create({data:{projectId,isMemory:true,title:'Private'}})
  assert.ok((await call('get_page',{pageId:hidden.id})).error)
  await db.project.update({where:{id:other.id},data:{trashedAt:new Date()}})
  assert.ok((await call('read_attachment',{attachmentId:otherFile.id},{scopeProjectId:undefined})).error)
  const member={workspaceId_userId:{workspaceId,userId:user.id}}
  await db.workspaceMember.update({where:member,data:{role:'VIEWER'}})
  const {allowMaterial}=require('../packages/backend/dist/modules/ai/material-scope.js')
  assert.equal(await allowMaterial(db,'create_workbook',{},ctx),false)
  assert.equal(await allowMaterial(db,'read_attachment',{attachmentId:file.id},ctx),false)
  assert.equal(await allowMaterial(db,'get_page',{pageId:page.id},ctx),true)
  await db.workspaceMember.update({where:member,data:{role:'OWNER'}})
  const part=await call('get_page',{pageId:page.id})
  assert.match(part.text,/START_RESULTS/)
  assert.equal(part.coverage.partial,1)
  assert.match(lastSystem,/\[Server checks\]/)
  assert.match(lastSystem,/"partial":1/)
  const tail=await call('get_page',{pageId:page.id,version:part.version,offset:part.nextOffset})
  assert.match(tail.text,/END_RESULTS/)
  assert.equal(tail.coverage.complete,0,'a tail without the first chunk is not a complete read')
  assert.ok((await call('get_page',{pageId:page.id,version:'old',offset:10})).restart)
  const tree=await call('read_page_with_children',{pageId:page.id})
  assert.ok(tree.treeTruncated&&tree.nextOffset)
  const full=await call('get_page',{pageId:page.id},{},{pageId:page.id,version:part.version,offset:part.nextOffset})
  assert.equal(full.coverage.complete,1)
  const repeated=await call('get_page',{pageId:page.id},{},true)
  assert.equal(repeated.repeatedFragment,true)
  assert.equal(repeated.length,part.text.length)
  assert.equal(repeated.version,part.version)
  assert(!repeated.text)
  assert.equal(repeated.resumeOffset,part.nextOffset)
  const targeted=await call('get_page',{pageId:page.id,find:'START_RESULTS'})
  assert(targeted.text.length<=2000 && targeted.text.includes('START_RESULTS'))
  console.log('PASS repeated fragment suppression with fresh reads and focused context limit')
  const focused=await call('get_page',{pageId:page.id,find:'end_results'})
  assert(focused.matchFound && focused.matchOffset>8000)
  assert.equal(focused.resumeOffset,0)
  assert.equal(focused.resumeLength,focused.offset)
  assert.equal(focused.coverage.complete,0)
  const noMatch=await call('get_page',{pageId:page.id,find:'.*'})
  assert.equal(noMatch.matchFound,false)
  assert.equal(noMatch.coverage.partial,1)
  const outOfOrder=await call('get_page',{pageId:page.id,offset:part.nextOffset,version:part.version},{},{pageId:page.id})
  assert.equal(outOfOrder.coverage.complete,1)
  assert.equal(outOfOrder.resumeOffset,undefined)
  assert.equal(outOfOrder.readComplete,true)
  const read=sheetName=>call('read_attachment',{attachmentId:file.id,sheetName})
  const second=await read('Round 2')
  assert.match(second.text,/4500/)
  assert.equal(second.coverage.partial,1)
  assert.ok((await call('read_attachment',{})).error)
  const small=await call('read_attachment',{attachmentId:file.id,sheetName:'Round 2',maxLength:5})
  const rest=await call('read_attachment',{attachmentId:file.id,sheetName:'Round 2',offset:small.nextOffset,version:small.version})
  assert.equal(small.text+rest.text,second.text)
  const before=downloads
  const sequential=await call('read_attachment',{attachmentId:file.id,sheetName:'Round 2',maxLength:5},{},
    {attachmentId:file.id,sheetName:'Round 2',version:small.version,offset:small.nextOffset})
  assert.equal(downloads-before,1)
  assert.equal(sequential.nextUnreadSheet,'Round 1')
  assert.equal(sequential.text,rest.text)
  const found=await call('read_attachment',{attachmentId:file.id,sheetName:'Round 2',find:'weight (g)'})
  assert(found.matchFound)
  const beforeBoth=downloads
  const both=await call('read_attachment',{attachmentId:file.id,sheetName:'Round 1'},{},{attachmentId:file.id,sheetName:'Round 2'})
  assert.equal(downloads-beforeBoth,1)
  assert.equal(both.nextUnreadSheet,undefined)
  assert.equal(both.coverage.complete,1)
  assert.equal(both.coverage.partial,0)
  const beforeChange=downloads
  const replacedFile=await call('read_attachment',{}, {},async history=>{
    const args={attachmentId:file.id,sheetName:'Round 2'}
    if(!history.length)return {name:'read_attachment',args:{...args,maxLength:5}}
    if(history.length===1){
      const first=JSON.parse(history[0])
      await db.attachment.update({where:{id:file.id},data:{storagePath:randomUUID()}})
      return {name:'read_attachment',args:{...args,offset:first.nextOffset,version:first.version}}
    }
  })
  assert.equal(replacedFile.restart,true)
  assert.equal(downloads-beforeChange,2)
  await db.attachment.update({where:{id:file.id},data:{storagePath:file.storagePath}})
  console.log('PASS focused lookup, out-of-order coverage, reuse across sheets and mid-read file replacement')
  const missing=await read('Round 3')
  assert.ok(missing.error&&!missing.text)
  assert.equal(missing.coverage.failed,1)
  assert.deepEqual(missing.sheets,['Round 1','Round 2'])
  console.log('PASS 60 unique attachments, project boundaries, long pages, stale version, sheet selection')
  const web=await call('export_records',{collectionId:registry.id})
  assert.ok(web.verified,JSON.stringify(web))
  assert.ok(lastOutput.includes(web.url))
  assert.equal(await db.attachment.count({where:{projectId}}),61)
  let sent
  await call('export_records',{collectionId:registry.id},{channel:{id:'telegram',canDelete:true},sendFile:async f=>{sent=f;return true}})
  const output=new Workbook()
  await output.xlsx.load(sent.buffer)
  assert.deepEqual(output.worksheets[0].getColumn(1).values.slice(2).sort(),[3200,4500])
  const spec={filename:'Scores.xlsx',sheets:[
    {name:"Team's results",columns:['Round','Grams'],rows:[['A',3200],['B',4500],['Total',{formula:'SUM(B2:B3)'}]],
      chart:{kind:'bar',category:'A',value:'B',lastRow:3}},
    {name:'Sources',columns:['Source','Score'],rows:[['A & B',0],['=literal',-1]],chart:{kind:'line',category:'A',value:'B'}}
  ]}
  const report=await call('create_workbook',spec,{},true)
  assert.ok(report.verified,JSON.stringify(report))
  assert.equal(await db.attachment.count({where:{projectId}}),63)
  const saved=await db.attachment.findUniqueOrThrow({where:{id:report.attachmentId}})
  const data=objects.get(saved.storagePath)
  const check=new Workbook()
  await check.xlsx.load(data)
  assert.equal(check.worksheets.length,2)
  assert.equal(check.worksheets[0].getCell('B4').result,7700)
  assert.equal(check.worksheets[1].getCell('A3').value,'=literal')
  const zip=new (require('adm-zip'))(data)
  assert.match(zip.readAsText('xl/charts/chart1.xml'),/barChart/)
  assert.match(zip.readAsText('xl/charts/chart2.xml'),/lineChart/)
  if(process.env.AUDIT_SAMPLE==='1')require('node:fs').writeFileSync('.tools/agent-sample.xlsx',data)
  assert.ok((await call('create_workbook',{...spec,projectId:other.id})).error)
  const changed=structuredClone(spec)
  changed.sheets[0].rows[2][1].formula='INVALID(B2:B3)'
  assert.ok((await call('create_workbook',changed)).error)
  const file2=await db.attachment.findFirstOrThrow({where:{projectId,filename:'match-58.xlsx'}})
  const firstRead=await call('read_attachment',{attachmentId:file2.id,sheetName:'Round 1'})
  const source={attachmentId:file2.id,fileVersion:firstRead.fileVersion,sheetName:'Round 1',competition:'Cup',round:'1',
    headerRow:1,lastRow:2,participantColumn:'A',weightColumn:'B'}
  const source2={...source,attachmentId:file.id,fileVersion:second.fileVersion,sheetName:'Round 2',round:'2'}
  const combine=protocols=>call('create_workbook',{filename:'Cup.xlsx',protocols})
  assert.ok((await combine([source,source])).error)
  assert.ok((await combine([{...source,fileVersion:'stale'}])).error)
  assert.ok((await combine([{...source,attachmentId:otherFile.id}])).error)
  const cup=await combine([source,source2])
  assert.ok(cup.verified,JSON.stringify(cup))
  const cupFile=await db.attachment.findUniqueOrThrow({where:{id:cup.attachmentId}})
  const combined=new Workbook()
  await combined.xlsx.load(objects.get(cupFile.storagePath))
  assert.deepEqual(combined.worksheets[0].getRow(2).values.slice(1),['Cup','1','A',3200,file2.filename,'Round 1',2,file2.id,firstRead.fileVersion])
  assert.equal(combined.worksheets[0].getCell('D3').value,4500)
  assert.deepEqual(combined.worksheets[1].getRow(2).values.slice(1),['Cup','B',1,4500])
  assert.equal(cup.charts,1)
  assert.ok(second.sheetRef)
  if(process.env.AUDIT_SAMPLE==='1')require('node:fs').writeFileSync('.tools/agent-cup.xlsx',objects.get(cupFile.storagePath))
  console.log('PASS two protocols, grams, duplicate detection, version check and source trace')
  const unsent=await call('create_workbook',spec,{channel:{id:'telegram',canDelete:true},sendFile:async()=>false})
  assert.ok(unsent.verified&&!unsent.sent&&unsent.warning)
  // Reproduce the live model's attempt to fall back to a hand-typed sheet after an error.
  const rounds=[]
  for(const [n,unit,weights] of [[1,'кг',[3.2,2.75,4]],[2,'г',[4500,3500,2900]]]){
    const sourceBook=new Workbook()
    sourceBook.addWorksheet('Обложка').addRow(['Кубок Озера. Тур '+n])
    sourceBook.addWorksheet('Улов').addRows([['Спортсмен','Вес ('+unit+')'],...weights.map((w,i)=>[['Анна','Борис','Вера'][i],w])])
    const content=Buffer.from(await sourceBook.xlsx.writeBuffer())
    const storagePath=randomUUID()
    objects.set(storagePath,content)
    rounds.push(await db.attachment.create({data:{workspaceId,projectId,filename:'Тур '+n+'.xlsx',storagePath,size:content.length,mimeType:file.mimeType}}))
  }
  const verified=await call('read_attachment',{}, {},history=>{
    if(history.length<2)return {name:'read_attachment',args:{attachmentId:rounds[history.length].id,sheetName:'Улов'}}
    const protocols=history.slice(0,2).map((raw,i)=>({sheetRef:JSON.parse(raw).sheetRef,competition:'Кубок Озера',
      round:i+1,participantColumn:'A',weightColumn:'B',headerRow:1,lastRow:4}))
    if(history.length===2)return {name:'create_workbook',args:{filename:'Cup.xlsx',protocols:[protocols[0],protocols[0]]}}
    if(history.length===3)return {name:'create_workbook',args:spec}
    if(history.length===4){
      assert.match(history[2],/^Error:/)
      assert.match(history[3],/^Error:/)
      return {name:'create_workbook',args:{filename:'Кубок Озера.xlsx',protocols}}
    }
  })
  assert.ok(verified.verified,JSON.stringify(verified))
  const final=await db.attachment.findUniqueOrThrow({where:{id:verified.attachmentId}})
  const workbook=new Workbook()
  const artifact=objects.get(final.storagePath)
  await workbook.xlsx.load(artifact)
  const records=workbook.worksheets[0].getSheetValues().slice(2)
  assert.deepEqual(records.map(row=>row[4]),[3200,2750,4000,4500,3500,2900])
  assert.ok(records.every((row,i)=>row[5]==='Тур '+row[2]+'.xlsx'&&row[6]==='Улов'&&row[7]===2+i%3&&row[8]===rounds[Number(row[2])-1].id))
  assert.deepEqual(workbook.worksheets[1].getSheetValues().slice(2).map(row=>row.slice(2,5)),[['Анна',2,7700],['Вера',2,6900],['Борис',2,6250]])
  assert.equal(verified.charts,1)
  if(process.env.AUDIT_SAMPLE==='1')require('node:fs').writeFileSync('.tools/feeder-verified.xlsx',artifact)
  console.log('PASS sheet handles, fallback rejection, six source rows and verified totals')
  const pageData=(title,text,extra={})=>({projectId,title,content:{type:'doc',content:[
    {type:'paragraph',content:[{type:'text',text}]}]},...extra})
  const guide=await db.page.create({data:pageData('Методика оценки смет','Сравнивать стоимость с доставкой.')})
  await db.page.create({data:pageData('Методика расчёта','FOREIGN_METHOD',{projectId:other.id})})
  await db.page.create({data:pageData('Критерии оценки','PRIVATE_METHOD',{isMemory:true})})
  await db.page.create({data:pageData('Регламент проверки','DELETED_METHOD',{isDeleted:true})})
  await db.projectBrief.create({data:{projectId,goal:'Сравнить сметы',stage:'',nextStep:'',blocker:'',rules:'Только подписанные сметы'}})
  const question='Сравни сметы подрядчиков по методике проекта'
  await call('list_pages',{}, {},false,question)
  assert.match(lastSystem,/Только подписанные сметы/)
  assert.match(lastSystem,/Сравнивать стоимость с доставкой/)
  assert.ok(lastSystem.includes(guide.id))
  assert.doesNotMatch(lastSystem,/FOREIGN_METHOD|DELETED_METHOD/)
  // The normal project memory has its own channel. Never treat it as a source page.
  assert.doesNotMatch(lastSystem.split('"references":')[1].split('"goal":')[0],/PRIVATE_METHOD/)
  const store=storage.putOfficeFile
  const unchanged=objects.size
  storage.putOfficeFile=async data=>{
    const path=await store(data)
    await db.projectBrief.update({where:{projectId},data:{version:{increment:1},rules:'Исключить неподписанные предложения'}})
    return path
  }
  const estimates={filename:'Estimates.xlsx',sheets:[{name:'Estimates',columns:['Bid','Delivery'],rows:[[120,12]]}]}
  assert.ok((await call('create_workbook',estimates,{},false,question)).error)
  assert.equal(objects.size,unchanged)
  storage.putOfficeFile=async data=>{
    const path=await store(data)
    await db.page.update({where:{id:guide.id},data:{title:'Методика проверки смет'}})
    return path
  }
  assert.ok((await call('create_workbook',estimates,{},false,question)).error)
  assert.match(lastSystem,/Исключить неподписанные предложения/)
  assert.doesNotMatch(lastSystem,/Только подписанные сметы/)
  assert.equal(objects.size,unchanged)
  storage.putOfficeFile=store
  assert.ok((await call('create_workbook',estimates,{},false,question)).verified)
  console.log('PASS project method discovery, correction, source isolation and stale output prevention')
  const count=objects.size
  storage.readStoredFile=async()=>Readable.from([Buffer.from('corrupt')])
  assert.ok((await call('create_workbook',spec)).error)
  assert.equal(objects.size,count)
  assert.equal(await db.attachment.count({where:{projectId}}),69)
  console.log('PASS verified web export, messenger bytes, chart package, formulas, duplicate protection and corrupt storage')
}finally{
  globalThis.fetch=originalFetch
  if(workspaceId)await db.workspace.delete({where:{id:workspaceId}})
  await db.user.delete({where:{id:user.id}})
  await db.$disconnect()
  redisPub.disconnect()
}

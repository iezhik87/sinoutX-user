// Isolated PostgreSQL only. Stub object storage and embedding model.
const assert=require('node:assert/strict')
const crypto=require('node:crypto')
const url=new URL(process.env.DATABASE_URL||'http://invalid')
assert(['localhost','127.0.0.1'].includes(url.hostname)&&/^\/sinout_files_test_[a-z0-9_]+$/.test(url.pathname))
Object.assign(process.env,{EMBEDDINGS_LOCAL_OFF:'true',NODE_ENV:'test',MANAGED_AI_KEY:'',JWT_SECRET:crypto.randomBytes(32).toString('hex'),MEILI_KEY:'test',MINIO_PASSWORD:'test'})
const db=new (require('@prisma/client').PrismaClient)()
const app=require('fastify')()
const storage=require('../packages/backend/dist/lib/storage.js')
const {indexFileBatch}=require('../packages/backend/dist/modules/search/file-index.js')
const {workspaceSearchRoutes}=require('../packages/backend/dist/modules/search/workspace-search.js')
const objects=new Map()
storage.readStoredFile=async key=>require('node:stream').Readable.from([objects.get(key)])
async function pdf(){
  const Printer=require('pdfmake')
  const doc=new Printer({Helvetica:{normal:'Helvetica'}}).createPdfKitDocument({content:['needle printed'],defaultStyle:{font:'Helvetica'}},{compress:false})
  const chunks=[]
  doc.on('data',data=>chunks.push(data))
  const result=new Promise(resolve=>doc.on('end',()=>resolve(Buffer.concat(chunks))))
  doc.end()
  return result
}
;(async()=>{
 const user=await db.user.create({data:{name:'Test',email:crypto.randomUUID()+'@example.invalid',passwordHash:'test'}})
 const ws=await db.workspace.create({data:{name:'Test',members:{create:{userId:user.id,role:'OWNER'}}}})
 const foreign=await db.workspace.create({data:{name:'Foreign'}})
 const workspaceId=ws.id
 const project=await db.project.create({data:{workspaceId,name:'Board'}})
 const projectId=project.id
 const content={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'needle Тренировка'}]}]}
 const page=await db.page.create({data:{projectId,title:'Fishing',content}})
 await db.page.create({data:{projectId,title:'needle secret',isMemory:true}})
 await db.page.create({data:{projectId,title:'needle removed',isDeleted:true}})
 await db.task.create({data:{projectId,title:'Plan',description:content}})
 await db.note.create({data:{workspaceId,content}})
 await db.note.create({data:{workspaceId:foreign.id,content}})
 await db.aiConversation.create({data:{workspaceId,projectId,title:'Advice',messages:{create:[
   {role:'assistant',content:'needle response'},{role:'user',content:'needle question'},{role:'system',content:'private setup'}
 ]}}})
 const store=async(filename,buffer)=>{
   const storagePath=crypto.randomUUID()
   objects.set(storagePath,buffer)
   return db.attachment.create({data:{workspaceId,projectId,filename,mimeType:'application/octet-stream',storagePath,size:buffer.length}})
 }
 const {Document,Paragraph,Packer}=require('docx')
 const word=await store('letter.docx',await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('needle letter')]}]})))
 const book=new(require('exceljs').Workbook)()
 book.addWorksheet('private',{state:'hidden'}).addRow(['hidden sheet'])
 const prices=book.addWorksheet('prices')
 prices.addRow(['Cost','hidden column',100])
 prices.getColumn(2).hidden=true
 prices.addRow(['hidden row']).hidden=true
 prices.addRow([null,null,125])
 book.addWorksheet('second').addRow(['needle sheet'])
 const workbook=await store('report.xlsx',Buffer.from(await book.xlsx.writeBuffer()))
 await store('file.pdf',await pdf())
 app.addHook('onRequest',async req=>{req.authUser=user})
 app.register(async server=>workspaceSearchRoutes(server,db))
 app.register(async server=>require('../packages/backend/dist/modules/graph/graph.routes.js').graphRoutes(server,db))
 const preview=()=>app.inject({url:'/graph/preview',query:{id:workbook.id,type:'file',workspaceId}})
 const raw=body=>app.inject({method:'POST',url:'/search/workspace',payload:{workspaceId,q:'needle',...body}})
 async function search(args){
   const response=await raw(args)
   assert.equal(response.statusCode,200,response.body)
   return response.json()
 }
 assert.equal((await raw({workspaceId:foreign.id})).statusCode,403)
 assert.equal((await search()).index.pending,3)
 await indexFileBatch(db)
 const expected=[{kind:'heading',text:'prices'},{kind:'row',cells:['Cost','100']},{kind:'row',cells:['','125']}]
 assert.deepEqual((await preview()).json().rows,expected)
 await db.$executeRaw`UPDATE file_search_text SET sheet_preview=NULL WHERE attachment_id=${workbook.id}`
 const originalRead=storage.readStoredFile
 storage.readStoredFile=async()=>{throw Error('Unavailable')}
 await indexFileBatch(db)
 assert.ok((await search({types:'file'})).results.some(r=>r.id===workbook.id))
 storage.readStoredFile=originalRead
 await db.$executeRaw`UPDATE file_search_text SET indexed_at=now()-interval '2 days' WHERE attachment_id=${workbook.id}`
 await indexFileBatch(db)
 assert.deepEqual((await preview()).json().rows,expected)
 const found=await search()
 assert.deepEqual(found.results.map(r=>r.type).sort(),['chat','file','file','file','note','page','task'],JSON.stringify(found))
 assert.equal(found.results.find(r=>r.type==='page').snippet,'==needle== Тренировка')
 assert.equal((await search({q:'тренировка',types:'page'})).results.length,1)
 assert.equal((await search({q:'private setup'})).results.length,0)
 assert.equal((await search({q:'letter',types:'file'})).results[0].id,word.id)
 const {searchProjectMaterials}=require('../packages/backend/dist/modules/search/project-materials.js')
 const materials=(q,uid=user.id)=>searchProjectMaterials(db,workspaceId,projectId,uid,q,['page','file'],15)
 const other=await db.project.create({data:{workspaceId,name:'Other'}})
 const outside=await db.page.create({data:{projectId:other.id,title:'Outside secret',content}})
 await db.link.createMany({data:[outside.id,page.id].map(targetId=>({workspaceId,sourceId:workbook.id,sourceType:'attachment',targetType:'page',targetId,linkType:'REFERENCE'}))})
 const hits=await materials('needle')
 assert.equal(hits.length,4,JSON.stringify(hits))
 assert.equal(hits.find(x=>x.title==='file.pdf').page,1)
 const sheetHit=hits.find(x=>x.id===workbook.id)
 assert.equal(sheetHit.sheetName,'second')
 assert.equal(sheetHit.row,1)
 assert.equal(sheetHit.snippet,'needle sheet')
 assert.deepEqual(sheetHit.related,[{type:'page',id:page.id,title:'Fishing'}])
 assert.equal(hits.find(x=>x.id===page.id).related[0].id,workbook.id)
 assert.equal((await materials('125'))[0].row,3)
 assert.equal((await materials('needle sheet'))[0].id,workbook.id)
 assert.equal((await materials('Needle LETTER'))[0].id,word.id)
 assert.equal((await materials('hidden')).length,0)
 assert.equal((await materials('ТРЕНИРОВ'))[0].id,page.id)
 assert.equal((await materials('needle','nobody')).length,0)
 assert.equal((await materials('needle')).some(x=>x.path),false)
 await db.page.update({where:{id:page.id},data:{content:{type:'doc',attrs:{text:'hidden'},content:[{type:'text',text:'Ёлка ВЫДАТКІ абнаўленне'}]}}})
 assert.equal((await materials('елка'))[0].id,page.id)
 assert.equal((await materials('Выдаткі'))[0].id,page.id)
 assert.equal((await materials('hidden')).length,0)
 assert.equal((await materials('needle')).length,3)
 await db.page.update({where:{id:page.id},data:{content}})
 await db.page.delete({where:{id:outside.id}})
 console.log('PASS project search, PDF page, exact sheet row, link isolation, current content and Cyrillic')
 // Exercise the actual agent dispatcher with a local model response. Searching
 // the same material twice must not fetch any file from object storage again.
 await db.user.update({where:{id:user.id},data:{aiSettings:{provider:'custom',enabledTools:['search_workspace'],
   providers:{custom:{baseUrl:'https://mock.invalid',apiKey:'mock',model:'test'}}}}})
 const {streamChat}=require('../packages/backend/dist/modules/ai/ai.service.js')
 const {redisPub}=require('../packages/backend/dist/lib/redis.js')
 redisPub.publish=async()=>1
 const savedFetch=global.fetch
 let loads=0,called=0,toolResult,advertised=false
 storage.readStoredFile=async(path)=>{loads++;return originalRead(path)}
 global.fetch=async(url,init)=>{
   assert.match(String(url),/^https:\/\/mock.invalid\//)
   const body=JSON.parse(init.body)
   if(!body.stream)return Response.json({choices:[{message:{content:'{}'}}]})
   advertised ||=body.tools?.some(t=>t.function.name==='search_workspace')
   const result=body.messages.find(m=>m.role==='tool')
   if(result)toolResult=JSON.parse(result.content)
   const delta=result?{content:'Found the indexed row'}:{tool_calls:[{index:0,id:'lookup',type:'function',
     function:{name:'search_workspace',arguments:JSON.stringify({workspaceId:foreign.id,query:'needle',types:['page','file']})}}]}
   called++
   return new Response([{delta,finish_reason:null},{delta:{},finish_reason:result?'stop':'tool_calls'}]
     .map(c=>'data: '+JSON.stringify({choices:[c]})+'\n\n').join('')+'data: [DONE]\n\n')
 }
 try{
   for await(const chunk of streamChat([{role:'user',content:'Locate needle in this project'}],
     {workspaceId,projectId,scopeProjectId:projectId,lockWorkspaceId:workspaceId,userId:user.id,userLanguage:'en',automatedRun:true},db)){
     assert(!chunk.includes('"type":"error"'),chunk)
   }
   assert(advertised)
   assert.equal(called,2)
   assert.equal(toolResult.results.find(r=>r.id===workbook.id).sheetName,'second')
   assert(toolResult.results.every(r=>r.projectId===projectId))
   assert.equal(loads,0)
   console.log('PASS scoped agent tool, excerpts without a storage read')
 }finally{global.fetch=savedFetch;storage.readStoredFile=originalRead;redisPub.disconnect()}
 await db.attachment.update({where:{id:word.id},data:{storagePath:crypto.randomUUID()}})
 assert.equal((await search({types:'file'})).results.length,2)
 assert.equal((await materials('letter')).find(x=>x.id===word.id)?.indexState,'not_indexed')
 assert.equal((await materials('needle')).some(x=>x.id===word.id),false)
 const ai=require('../packages/backend/dist/modules/ai/ai.service.js')
 ai.getEmbeddingsConfig=async()=>({baseUrl:'http://unused',model:'fixture'})
 require('../packages/backend/dist/lib/embeddings.js').embed=async texts=>texts.map(t=>/Fishing|angling/.test(t)?[1,0]:[0,1])
 assert.equal((await search({q:'angling',semantic:true})).results[0].title,'Fishing')
 await db.attachment.update({where:{id:workbook.id},data:{storagePath:crypto.randomUUID()}})
 assert.deepEqual((await preview()).json().rows,[])
 console.log('PASS sheet preview, hidden cells, backfill and stale version')
 await db.workspaceMember.updateMany({where:{workspaceId},data:{role:'VIEWER'}})
 assert.deepEqual((await materials('needle')).map(x=>x.id),[page.id])
 assert.deepEqual((await materials('needle'))[0].related,[])
 assert.equal((await raw({types:'chat'})).statusCode,403)
 assert.equal((await raw({semantic:true})).statusCode,403)
 assert.deepEqual((await search()).results.map(r=>r.type).sort(),['note','page','task'])
 await db.project.update({where:{id:projectId},data:{trashedAt:new Date()}})
 assert.deepEqual(await materials('needle'),[])
 assert.deepEqual((await search()).results.map(r=>r.type),['note'])
 console.log('PASS search scope, permissions, chats, semantic ranking, PDF, DOCX, XLSX, version and trash filtering')
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await app.close();await db.$disconnect()})

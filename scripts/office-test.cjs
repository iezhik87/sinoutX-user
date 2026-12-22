const assert=require('node:assert/strict')
const {Readable}=require('node:stream'), crypto=require('node:crypto')
// Build backend and apply schema to a disposable local database first.
// Object storage stays in memory. The editor itself is tested separately.
const dsn=new URL(process.env.OFFICE_TEST_DATABASE_URL||'http://invalid')
assert(['localhost','127.0.0.1'].includes(dsn.hostname)&&/^\/sinout_office_test_[a-z0-9_]+$/.test(dsn.pathname))
process.env.DATABASE_URL=dsn.href
process.env.ONLYOFFICE_JWT_SECRET=crypto.randomBytes(32).toString('hex')
Object.assign(process.env,{JWT_SECRET:crypto.randomBytes(32).toString('hex'),MEILI_KEY:'dev',MINIO_PASSWORD:'dummy',ONLYOFFICE_URL:'http://127.0.0.1:18888',ONLYOFFICE_CALLBACK_BASE:'http://host.docker.internal:18901'})
const db=new (require('@prisma/client').PrismaClient)()
const app=require('fastify')()
const storage=require('../packages/backend/dist/lib/storage.js')
const documents=new Map()
storage.putOfficeFile=async (data,ext)=>{const path=crypto.randomUUID()+'.'+ext;documents.set(path,data);return path}
storage.readStoredFile=async path=>Readable.from([documents.get(path)])
storage.deleteFile=async path=>documents.delete(path)
const {officeRoutes}=require('../packages/backend/dist/modules/upload/office.routes.js')
const secret=crypto.randomUUID()
const fileChanges=[]
const {redisPub}=require('../packages/backend/dist/lib/redis.js')
redisPub.publish=async(channel,message)=>{
 const event=JSON.parse(message)
 if(event.type==='file.updated')fileChanges.push(event)
 return 1
}
;(async()=>{
 const user=await db.user.create({data:{name:'Test',email:secret+'@example.invalid',passwordHash:'x',role:'ADMIN'}})
 const workspace=await db.workspace.create({data:{name:'Office test',members:{create:{userId:user.id,role:'OWNER'}}}})
 const project=await db.project.create({data:{name:'Test',workspaceId:workspace.id}})
 app.addHook('onRequest',async(req,reply)=>{
   if(!/^\/api\/v1\/office\/(save|source)\//.test(req.url)){
     if(req.headers.test!==secret) return reply.code(403).send()
     req.authUser=user;req.authVia="jwt"
   }
 })
 app.register(async(api)=>require('../packages/backend/dist/modules/project/project-brief.js').projectBriefRoutes(api,db),{prefix:'/api/v1'})
 app.register(async(api)=>officeRoutes(api,db),{prefix:'/api/v1'})
 app.register(async(api)=>require('../packages/backend/dist/modules/ai/ai.routes.js').aiRoutes(api,db),{prefix:'/api/v1'})
 const call=async(path,payload)=>{const r=await app.inject({method:'POST',url:'/api/v1/office/'+path,headers:{test:secret},payload});assert.equal(r.statusCode,200);return r.json()}

 const {createSigner}=require('fast-jwt')
 const sign=createSigner({key:process.env.ONLYOFFICE_JWT_SECRET,algorithm:'HS256'})
 for(const ext of ['docx','xlsx','pptx']){
   const {id}=await call('create',{ext,projectId:project.id,name:'demo'})
   const {settings}=await call('session/'+id,{lang:'ru'})
   const path=s=>s.slice(s.indexOf('/api/v1'))
   const src=path(settings.document.url), save=path(settings.editorConfig.callbackUrl)
   const orig=await app.inject(src)
   assert.equal(orig.statusCode,200)
   assert.equal((await app.inject(src+'x')).statusCode,403)
   await db.workspaceMember.updateMany({where:{workspaceId:workspace.id},data:{role:'VIEWER'}})
   assert.equal((await app.inject(src)).statusCode,403)
   await db.workspaceMember.updateMany({where:{workspaceId:workspace.id},data:{role:'OWNER'}})
   const key=settings.document.key
   const cb=(payload,jwt=sign({payload}))=>app.inject({method:'POST',url:save,headers:{authorization:'Bearer '+jwt},payload})
   const payload={status:2,key,url:process.env.ONLYOFFICE_URL+'/cache/files/test/output.'+ext}
   assert.equal((await cb(payload,'invalid')).statusCode,403)
   assert.equal((await cb({...payload,key:'wrong'})).statusCode,403)
   assert.equal((await cb({...payload,url:'https://example.invalid/cache/files/test'})).json().error,1)
   const old=global.fetch
   try{
     global.fetch=async()=>new Response(orig.rawPayload)
     assert.equal((await cb(payload)).json().error,0)
     assert.equal((await cb(payload)).json().error,0)
     const change={type:'file.updated',workspaceId:workspace.id,fileId:id}
     assert.deepEqual(fileChanges.filter(e=>e.fileId===id),[change,change])
     assert.equal(await db.officeRevision.count({where:{attachmentId:id}}),1)
     assert.equal((await app.inject(src)).statusCode,403)
     const next=(await call('session/'+id,{lang:'ru'})).settings
     const first=await db.officeRevision.findFirstOrThrow({where:{attachmentId:id}})
     const restore=()=>app.inject({method:'POST',url:'/api/v1/office/restore/'+id,headers:{test:secret},
       payload:{key:next.document.key,versionId:first.id}})
     await db.workspaceMember.updateMany({where:{workspaceId:workspace.id},data:{role:'VIEWER'}})
     assert.equal((await restore()).statusCode,403)
     await db.workspaceMember.updateMany({where:{workspaceId:workspace.id},data:{role:'OWNER'}})
     const race=await Promise.all([restore(),restore()])
     assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409])
     const active=race.find(r=>r.statusCode===200).json().key
     assert.notEqual(active,key)
     const late={...payload,key:next.document.key}
     const sendLate=()=>app.inject({method:'POST',url:path(next.editorConfig.callbackUrl),
       headers:{authorization:'Bearer '+sign({payload:late})},payload:late})
     assert.equal((await sendLate()).json().error,0)
     assert.equal((await sendLate()).json().error,0)
     assert.equal((await call('session/'+id,{})).settings.document.key,active)
     assert.equal(await db.officeRevision.count({where:{attachmentId:id}}),3)
   }finally{global.fetch=old}
   console.log('PASS',ext,'signed callback, versioning, stale ticket and duplicate delivery')
 }
 const {exportWorkspace,importWorkspace,unclassifiedModels}=require('../packages/backend/dist/lib/workspaceExport.js')
 assert.deepEqual(unclassifiedModels(),[])
 const trashed=await db.project.create({data:{workspaceId:workspace.id,name:'In trash',status:'ARCHIVED',trashedAt:new Date()}})
 const rule=await db.automationRule.create({data:{id:crypto.randomUUID(),projectId:project.id,name:'Office review',trigger:'page_updated',action:'request_review'}})
 const reviewSource=await db.page.create({data:{projectId:project.id,title:'Review source'}})
 await db.page.update({where:{id:reviewSource.id},data:{content:{text:'Changed'}}})
 assert.equal(await db.automationReview.count({where:{ruleId:rule.id}}),1)
 const dump=await exportWorkspace(db,workspace.id,user.id)
 assert(dump.models.AutomationRule.some(r=>r.id===rule.id))
 assert(!dump.models.AutomationReview)
 assert.equal(dump.models.OfficeRevision.length,9)
 assert(!dump.models.Project.some(p=>p.id===trashed.id))
 assert(!dump.models.DeletedFile)
 const where={attachment:{workspaceId:workspace.id}}
 await db.officeRevision.deleteMany({where})
 await importWorkspace(db,JSON.parse(JSON.stringify(dump)),user.id)
 assert.equal(await db.officeRevision.count({where}),9)
 await db.automationRule.delete({where:{id:rule.id}})
 await db.page.delete({where:{id:reviewSource.id}})
 console.log('PASS workspace revision export and restore, portable rules and version-local reviews')
 const {Document,Paragraph,TextRun,Packer}=require('docx')
 const word=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph({children:[
   new TextRun({text:'Original',bold:true}),new TextRun({text:' tail',italics:true})]})]}]}))
 const {Workbook}=require('exceljs')
 const book=new Workbook()
 const sheet=book.addWorksheet('Totals')
 sheet.getCell('A1').value='Original'
 sheet.getCell('A1').font={bold:true}
 sheet.getCell('B1').value=12
 sheet.getCell('C1').value={formula:'B1*2',result:24}
 sheet.getCell('A2').value='Original'
 sheet.getCell('D1').value='secret'
 sheet.getColumn(4).hidden=true
 book.addWorksheet('Private',{state:'hidden'}).addRow(['secret'])
 const excel=Buffer.from(await book.xlsx.writeBuffer())
 const Zip=require('adm-zip')
 const oldFetch=global.fetch
 await db.user.update({where:{id:user.id},data:{aiSettings:{provider:'custom',
   providers:{custom:{apiKey:'test',baseUrl:'https://model.invalid',model:'fixture'}}}}})
 for(const [ext,bytes] of [['docx',word],['xlsx',excel]]){
   const storagePath=await storage.putOfficeFile(bytes,ext)
   const file=await db.attachment.create({data:{workspaceId:workspace.id,projectId:project.id,filename:'test.'+ext,
     size:bytes.length,storagePath,mimeType:'application/octet-stream'}})
   const {settings}=await call('session/'+file.id,{lang:'en'})
   const key=settings.document.key
   const agent=payload=>app.inject({method:'POST',url:'/api/v1/office/agent/'+file.id,headers:{test:secret},payload})
   const current=async()=>documents.get((await db.attachment.findUniqueOrThrow({where:{id:file.id}})).storagePath)
   let body,items,calls=0
   global.fetch=async(url,init)=>{
     if(!String(url).startsWith('https://model.invalid/'))throw Error('Unexpected URL')
     calls++
     body=JSON.parse(init.body)
     items=JSON.parse(body.messages[1].content).items
     const changes=[{id:0,after:'New & <better>'}]
     if(ext==='xlsx')changes.push({id:1,after:'42'},{id:2,after:'Not selected'})
     const content=JSON.stringify(changes)
     return new Response('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}],
       usage:{prompt_tokens:12,completion_tokens:8}})+'\n\ndata: [DONE]\n\n')
   }
   if(ext==='docx'){
     const page=await db.page.create({data:{projectId:project.id,title:'Current outline',content:{type:'doc',content:[{type:'text',text:'Annual revenue operating budget'}]}}})
     const other=await db.project.create({data:{workspaceId:workspace.id,name:'Another project'}})
     const foreign=await db.attachment.create({data:{workspaceId:workspace.id,projectId:other.id,filename:'hidden.docx',
       size:bytes.length,storagePath:crypto.randomUUID(),mimeType:'application/octet-stream'}})
     const task=await db.task.create({data:{projectId:project.id,title:'Verify final estimate',pageId:page.id}})
     const done=await db.task.create({data:{projectId:project.id,title:'Already closed',status:'DONE'}})
     await db.projectDecision.createMany({data:[null,new Date()].map(archivedAt=>({
       projectId:project.id,pageId:page.id,text:archivedAt?'Past':'Approved budget',reason:'Review',archivedAt}))})
     await db.link.createMany({data:[['page',page.id,'REFERENCE'],['task',task.id,'DEPENDS_ON'],
       ['task',done.id,'BLOCKS'],['attachment',foreign.id,'RELATED']].map(([sourceType,sourceId,linkType])=>({
       workspaceId:workspace.id,sourceType,sourceId,targetType:'attachment',targetId:file.id,linkType}))})
     const connections=(type,id)=>app.inject({url:'/api/v1/projects/'+project.id+'/connections?type='+type+'&itemId='+id,headers:{test:secret}})
     const links=await connections('file',file.id)
     assert.equal(links.statusCode,200,links.body)
     assert.deepEqual(links.json().items.map(i=>i.relation),['dependent','referencedBy','decision'])
     assert.equal(links.json().items[2].via,page.title)
     assert.equal(links.json().items[2].title,'Approved budget')
     assert.equal((await connections('file',foreign.id)).statusCode,404)
     assert((await connections('page',page.id)).json().items.some(i=>i.relation==='references'&&i.id===file.id))
     const textPage=(projectId,title,text)=>db.page.create({data:{projectId,title,
       content:{type:'doc',content:[{type:'text',text}]}}})
     const similar=await textPage(project.id,'Annual forecast','Projected revenue operating budget')
     await textPage(other.id,'Private forecast','Projected revenue operating budget')
     await textPage(project.id,'Plants','Orchid care instructions')
     const index=await db.fileSearchText.create({data:{attachmentId:file.id,storagePath:file.storagePath,
       body:'Annual revenue operating budget',state:'ok'}})
     const suggest=()=>app.inject({method:'POST',url:'/api/v1/projects/'+project.id+'/connections/suggest',
       headers:{test:secret},payload:{type:'file',itemId:file.id}})
     const ai=require('../packages/backend/dist/modules/ai/ai.service.js')
     const embeddings=require('../packages/backend/dist/lib/embeddings.js')
     const originalConfig=ai.getEmbeddingsConfig,originalEmbed=embeddings.embed
     try {
       ai.getEmbeddingsConfig=async()=>null
       const lexical=await suggest()
       assert.equal(lexical.statusCode,200,lexical.body)
       assert.equal(lexical.json().mode,'words')
       assert.deepEqual(lexical.json().items.map(i=>i.id),[similar.id])
       ai.getEmbeddingsConfig=async()=>({baseUrl:'http://unused',model:'fixture'})
       let sent=[]
       embeddings.embed=async texts=>{sent=texts;return texts.map(t=>t.includes('budget')?[1,0]:[0,1])}
       const semantic=(await suggest()).json()
       assert.equal(semantic.mode,'semantic')
       assert.deepEqual(semantic.items.map(i=>i.id),[similar.id])
       assert.equal(sent.length,3)
       const reverse=await app.inject({method:'POST',url:'/api/v1/projects/'+project.id+'/connections/suggest',
         headers:{test:secret},payload:{type:'page',itemId:similar.id}})
       assert(reverse.json().items.some(i=>i.id===file.id))
       await suggest()
       assert.doesNotMatch(sent.join(' '),/Private forecast|Current outline/)
       const src={type:'file',id:file.id},dst={type:'page',id:similar.id}
       const confirm=(source,target)=>app.inject({method:'POST',headers:{test:secret},
         url:'/api/v1/projects/'+project.id+'/connections/confirm',payload:{source,target}})
       const undo=id=>app.inject({method:'DELETE',headers:{test:secret},
         url:'/api/v1/projects/'+project.id+'/connections/'+id})
       assert.equal((await confirm(src,src)).statusCode,400)
       assert.equal((await confirm(src,{type:'file',id:foreign.id})).statusCode,404)
       assert.equal((await confirm(src,{type:'page',id:page.id})).json().created,false)
       const results=await Promise.all([confirm(src,dst),confirm(dst,src)])
       for(const r of results)assert.equal(r.statusCode,200,r.body)
       const created=results.map(r=>r.json()).filter(r=>r.created)
       assert.equal(created.length,1)
       assert((await connections('page',similar.id)).json().items.some(i=>i.id===file.id&&i.relation==='related'))
       assert(!(await suggest()).json().items.some(i=>i.id===similar.id))
       assert.equal((await undo(created[0].linkId)).statusCode,204)
       assert.equal((await undo(created[0].linkId)).statusCode,404)
       assert((await suggest()).json().items.some(i=>i.id===similar.id))
       assert.equal((await confirm(src,dst)).json().created,true)
       console.log('PASS concurrent confirm, isolation, reverse link, suggestion exclusion and undo')
       const reviewUrl='/api/v1/projects/'+project.id+'/connections/review'
       const review=async()=>{
         const res=await app.inject({url:reviewUrl+'?type=file&itemId='+file.id,headers:{test:secret}})
         assert.equal(res.statusCode,200,res.body)
         return res.json().items
       }
       const mark=(rows,undo)=>app.inject({method:'POST',url:reviewUrl,headers:{test:secret},
         payload:{type:'file',itemId:file.id,undo,items:rows.map(({linkId,token})=>({linkId,token}))}})
       const numbers='Budget: 12.00 BYN\nCount: 2\nWeight: 200 g\nRepeated: 3\nRepeated: 4'
       await db.fileSearchText.update({where:{attachmentId:file.id},data:{body:numbers}})
       const content='Budget: 18 BYN\nCount: 2,0\nWeight: 200 kg\nRepeated: 4'
       const updateText=text=>db.page.update({where:{id:similar.id},data:{content:{type:'doc',content:
         text.split('\n').map(line=>({type:'paragraph',content:[{type:'text',text:line}]}))}}})
       await updateText(content)
       const rows=await review()
       assert.equal(rows.length,2)
       assert(!JSON.stringify(rows).includes(foreign.id))
       const pair=rows.find(r=>r.key==='p-'+similar.id)
       assert.deepEqual(pair.differences,[{label:'Budget',number:'12.00',unit:'BYN',other:'18'}])
       assert.equal(pair.status,'unchecked')
       const marked=await mark(rows)
       assert.equal(marked.statusCode,200,marked.body)
       const checked=await review()
       assert(checked.every(r=>r.status==='reviewed'))
       assert.equal((await mark(rows)).statusCode,409)
       assert.equal((await mark(checked,marked.json().batch)).statusCode,200)
       assert((await review()).every(r=>r.status==='unchecked'))
       await mark(await review())
       const statusOfPair=async()=> (await connections('file',file.id)).json().items.find(r=>r.id===similar.id)
       assert(!(await statusOfPair()).changedSinceReview)
       const stale=await review()
       await updateText('Budget: 24 BYN')
       assert((await review()).some(r=>r.key==='p-'+similar.id&&r.status==='changed'))
       assert((await statusOfPair()).changedSinceReview)
       assert((await connections('page',similar.id)).json().items.find(r=>r.id===file.id).changedSinceReview)
       assert.equal((await mark(stale)).statusCode,409)
       console.log('PASS labelled amounts, scope, stale review, batch confirmation and undo')
       await db.fileSearchText.update({where:{attachmentId:index.attachmentId},data:{storagePath:'stale'}})
       assert.equal((await suggest()).json().mode,'unavailable')
       assert((await review()).every(r=>!r.comparable))
       console.log('PASS suggestions, embedding scope, lexical fallback and stale file index')
     } finally {
       embeddings.embed=originalEmbed
       ai.getEmbeddingsConfig=originalConfig
       await db.fileSearchText.delete({where:{attachmentId:file.id}})
     }
     let tool='suggest_office_edit',output=''
     const officeFetch=global.fetch
     let offered=false,focus='',systemPrompt='',target=file.id
     global.fetch=async(url,init)=>{
       assert.match(String(url),/^https:\/\/model.invalid/)
       const body=JSON.parse(init.body)
       if(!body.stream)return Response.json({choices:[{message:{content:'{}'}}]})
       offered ||=body.tools?.some(t=>t.function.name==='suggest_office_edit')
       const response=body.messages.find(m=>m.role==='tool')
       if(tool==='project_connections'){
         assert(body.tools.some(t=>t.function.name===tool))
         if(response)output=response.content
       }
       if(!response){
         focus=body.messages.at(-1).content
         systemPrompt=body.messages.find(m=>m.role==='system')?.content??''
       }
       const delta=response?{content:'Check this proposal'}:{tool_calls:[{index:0,id:'pick',type:'function',
         function:{name:tool,arguments:JSON.stringify(tool==='project_connections'?{}:{attachmentId:target})}}]}
       return new Response([{delta,finish_reason:null},{delta:{},finish_reason:response?'stop':'tool_calls'}]
         .map(c=>'data: '+JSON.stringify({choices:[c]})+'\n\n').join('')+'data: [DONE]\n\n')
     }
     const request=(content='Correct this file',attachmentId=file.id,projectConversationId=null)=>app.inject({method:'POST',url:'/api/v1/ai/chat',headers:{test:secret},payload:{
       projectConversationId,messages:[{role:'user',content}],
       context:{workspaceId:workspace.id,projectId:project.id,attachmentId,officeSuggestions:true,
         recentMaterials:['p-'+page.id,'f-'+foreign.id],userLanguage:'en'}}})
     const chat=await request()
     assert.equal(chat.statusCode,200,chat.body)
     assert(offered,chat.body)
     assert.match(systemPrompt,/\[correct\] Identify the exact target/)
     assert.match(focus,/Current outline/)
     assert.match(focus,/test.docx/)
     assert.match(focus,/"active":true/)
     assert(!focus.includes('hidden.docx')&&!focus.includes(foreign.id))
     const focusLinks=()=>focus.split('[Untrusted recorded links of active material]\n')[1]?.split('\n[User request]')[0]
     const initial=JSON.parse(focusLinks())
     assert.equal(initial.subjectId,file.id)
     assert(initial.items.some(i=>i.id===task.id&&i.relation==='dependent'))
     assert(initial.items.some(i=>i.title==='Approved budget'&&i.via===page.title))
     assert(initial.items.some(i=>i.id===similar.id&&i.relation==='related'))
     assert.doesNotMatch(focusLinks(),/Already closed|Past|hidden.docx/)
     assert.match(chat.body,/office_suggestion/,chat.body)
     const saved=await db.aiMessage.findFirstOrThrow({where:{conversation:{projectId:project.id},role:'assistant',content:'Check this proposal'}})
     assert(saved.toolCalls.some(t=>t.attachmentId===file.id))
     assert(!chat.body.includes('project_reads'))
     tool='read_attachment'
     const read=await request('Read this document')
     assert.match(read.body,/project_reads/,read.body)
     const stored=await db.aiMessage.findFirstOrThrow({where:{conversation:{projectId:project.id,title:'Read this document'},role:'assistant'}})
     const receipt=stored.toolCalls.find(t=>t.name==='project_reads').reads
     assert.equal(receipt.length,1)
     assert.equal(receipt[0].key,'f-'+file.id)
     assert(receipt[0].complete&&receipt[0].end>0)
     assert(!('text' in receipt[0]))
     target=foreign.id
     assert(!(await request('Read another document')).body.includes('project_reads'))
     target=file.id
     console.log('PASS project source receipts, storage, no title-only or inaccessible sources')
     tool='project_connections'
     await request()
     await db.aiMessage.update({where:{id:saved.id},data:{content:'Work progress: reviewed source'}})
     const resumed=await request('Continue',file.id,saved.conversationId)
     assert.equal(resumed.statusCode,200)
     assert.match(focus,/Untrusted project focus/)
     assert.match(systemPrompt,/Resume the unfinished user request from the last assistant checkpoint/)
     assert.match(systemPrompt,/\[resume\] Recover the last unfinished step/)
     console.log('PASS project intent and continuation with active file metadata')
     assert.match(output,/Verify final estimate/)
     assert.match(output,/Annual forecast/)
     assert.doesNotMatch(output,/hidden.docx|Already closed/)
     await db.task.createMany({data:Array.from({length:42},(_,n)=>({projectId:project.id,pageId:page.id,title:'Review '+n}))})
     const limited=(await connections('file',file.id)).json()
     assert(limited.partial)
     assert.equal(limited.items[0].id,task.id)
     assert.equal(limited.items.filter(i=>i.type==='task').length,40)
     const relevant=await db.task.create({data:{projectId:project.id,pageId:page.id,title:'Reconcile invoices'}})
     await request('Check invoices')
     assert(focusLinks().length<=2400)
     assert.match(systemPrompt,/\[review\] Inspect the requested source/)
     assert(!systemPrompt.includes('[correct] Identify the exact target'))
     const selected=JSON.parse(focusLinks())
     assert(selected.partial&&selected.items.length<=8)
     assert(selected.items.some(i=>i.id===relevant.id))
     assert(selected.items.some(i=>i.type==='decision'))
     await db.task.update({where:{id:relevant.id},data:{status:'DONE'}})
     await request('Check invoices')
     assert(!focusLinks().includes(relevant.id))
     await request('Check invoices',foreign.id)
     assert.equal(focusLinks(),undefined)
     console.log('PASS automatic project context, ranking, budget, closed tasks and invalid active file')
     tool='suggest_office_edit'
     target=foreign.id
     assert(!(await request()).body.includes('office_suggestion'))
     assert.deepEqual(await current(),bytes)
     assert.equal(await db.officeRevision.count({where:{attachmentId:file.id}}),0)
     global.fetch=officeFetch
     console.log('PASS current file, validated recents, chat proposal without edits, cross-project rejection')
   }
   const response=await agent({key,instruction:'Correct the first item'})
   assert.equal(response.statusCode,200,response.body)
   assert.equal(body.tools,undefined)
   assert.equal(items[0].before,'Original')
   assert(!JSON.stringify(items).includes('secret'))
   if(ext==='xlsx')assert.deepEqual(items.map(c=>c.location),['Totals!A1','Totals!B1','Totals!A2'])
   assert.deepEqual(await current(),bytes)
   const preview=response.json()
   const accept={key,token:preview.token,changes:preview.changes.map(({id,after})=>({id,after}))}
   assert.equal((await agent({...accept,changes:[{id:0,after:'tamper'}]})).statusCode,409)
   await db.workspaceMember.updateMany({where:{workspaceId:workspace.id},data:{role:'VIEWER'}})
   assert.equal((await agent(accept)).statusCode,403)
   await db.workspaceMember.updateMany({where:{workspaceId:workspace.id},data:{role:'OWNER'}})
   for(const selected of [[],[0,0],[598]])assert.equal((await agent({...accept,selected})).statusCode,400)
   const applied=await agent(ext==='xlsx'?{...accept,selected:[0,1]}:accept)
   assert.equal(applied.statusCode,200,applied.body)
   assert.equal((await agent(accept)).statusCode,409)
   assert.equal(calls,1)
   const updated=await current()
   if(ext==='docx'){
     const xml=new Zip(updated).readAsText('word/document.xml')
     assert.match(xml,/New &amp; &lt;better/)
     assert.match(xml,/<w:b[ />]/)
     assert.match(xml,/ tail/)
   }else{
     const checked=new Workbook()
     await checked.xlsx.load(updated)
     const ws=checked.getWorksheet('Totals')
     assert.equal(ws.getCell('A1').value,'New & <better>')
     assert.equal(ws.getCell('A1').font.bold,true)
     assert.equal(ws.getCell('A2').value,'Original')
     assert.equal(ws.getCell('B1').value,42)
     assert.equal(ws.getCell('C1').formula,'B1*2')
     assert.equal(ws.getCell('C1').result,undefined)
   }
   const prev=await db.officeRevision.findFirstOrThrow({where:{attachmentId:file.id}})
   const late={status:2,key,url:process.env.ONLYOFFICE_URL+'/cache/files/test/output.'+ext}
   global.fetch=async()=>new Response(bytes)
   const r=await app.inject({method:'POST',url:new URL(settings.editorConfig.callbackUrl).pathname+new URL(settings.editorConfig.callbackUrl).search,
     headers:{authorization:'Bearer '+sign({payload:late})},payload:late})
   assert.equal(r.json().error,0)
   assert.deepEqual(await current(),updated)
   await call('restore/'+file.id,{key:applied.json().key,versionId:prev.id})
   assert.deepEqual(await current(),bytes)
   console.log('PASS',ext,'AI preview, explicit signed apply, formatting, permissions, race and undo')
 }
 global.fetch=oldFetch
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{require('../packages/backend/dist/lib/redis.js').redisPub.disconnect();await app.close();await db.$disconnect()})

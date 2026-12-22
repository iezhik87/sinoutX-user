// Run against a disposable local PostgreSQL database after building the backend.
const assert=require('node:assert/strict')
const crypto=require('node:crypto')
const url=new URL(process.env.CHAT_TEST_DATABASE_URL||'http://invalid')
assert(['localhost','127.0.0.1'].includes(url.hostname)&&/^\/sinout_(office|chat)_test_[a-z0-9_]+$/.test(url.pathname))
Object.assign(process.env,{DATABASE_URL:url.href,JWT_SECRET:crypto.randomBytes(32).toString('hex'),MEILI_KEY:'test',MINIO_PASSWORD:'test'})
const db=new (require('@prisma/client').PrismaClient)()
const app=require('fastify')()
const ai=require('../packages/backend/dist/modules/ai/ai.service.js')
const {aiRoutes}=require('../packages/backend/dist/modules/ai/ai.routes.js')
const seen=[]
ai.streamChat=async function*(messages,context){
  seen.push({messages,context})
  yield 'data: '+JSON.stringify({type:'text',text:'answer '+seen.length})+'\n\n'
  if(messages.at(-1).content==='pause here'){
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('stop timed out')),5000)
      context.stopSignal.addEventListener('abort',()=>{clearTimeout(timeout);resolve()},{once:true})
    })
    context.stopSignal.throwIfAborted()
  }
  yield 'data: {"type":"done"}\n\n'
}
;(async()=>{
 const user=await db.user.create({data:{name:'Test',email:crypto.randomUUID()+'@example.invalid',passwordHash:'test'}})
 const ws=await db.workspace.create({data:{name:'Test',members:{create:{userId:user.id,role:'OWNER'}}}})
 const create=name=>db.project.create({data:{name,workspaceId:ws.id}})
 const a=await create('A'),b=await create('B')
 app.addHook('onRequest',async req=>{req.authUser=req.headers.other?{id:'other'}:user;req.authVia='jwt'})
 app.register(async api=>aiRoutes(api,db))
 const ask=(project,text,id=null)=>app.inject({method:'POST',url:'/ai/chat',payload:{
   context:{workspaceId:ws.id,projectId:project.id},messages:[{role:'user',content:text}],projectConversationId:id}})
 const list=async project=>(await app.inject('/ai/conversations?workspaceId='+ws.id+'&projectId='+project.id)).json()
 const first=await ask(a,'first')
 assert.equal(first.statusCode,200,first.body)
 assert.match(first.body,/conversation/)
 const id=(await list(a))[0].id
 assert.deepEqual(await list(b),[])
 assert.equal((await ask(b,'wrong',id)).statusCode,404)
 await ask(b,'separate')
 await ask(a,'next',id)
 assert.equal(seen.length,3)
 assert.equal(seen[2].context.scopeProjectId,a.id)
 assert.deepEqual(seen[2].messages.map(m=>m.content),['first','answer 1','next'])
 const history=(await app.inject('/ai/conversations/'+id)).json()
 assert.deepEqual(history.messages.map(m=>m.content),['first','answer 1','next','answer 3'])
 await ask(a,'fresh')
 assert.equal(seen[3].messages.length,1)
 await ask(a,'resume',id)
 assert.equal((await list(a))[0].id,id)
 const general=(text,conversationId=null,context={})=>app.inject({method:'POST',url:'/ai/chat',payload:{
   context:{workspaceId:ws.id,...context},messages:[{role:'user',content:text}],workspaceConversationId:conversationId}})
 const historyUrl='/ai/conversations?scope=general&workspaceId='+ws.id
 const search=async(q='')=>(await app.inject(historyUrl+'&q='+encodeURIComponent(q))).json()
 assert.deepEqual(await search(),[])
 assert.equal((await general('wrong',id)).statusCode,404)
 assert.equal((await general('wrong',null,{projectId:a.id})).statusCode,400)
 assert.equal((await general('general thread')).statusCode,200)
 const chat=(await search())[0].id
 assert.equal((await ask(a,'wrong',chat)).statusCode,404)
 await general('needle',chat)
 assert.equal(seen.at(-1).context.projectId,undefined)
 assert.equal(seen.at(-1).messages.length,3)
 assert.equal((await search('NEEDLE'))[0].id,chat)
 assert.equal((await search('resume')).length,0)
 const move=projectId=>app.inject({method:'POST',url:'/ai/conversations/'+chat+'/move',payload:{workspaceId:ws.id,projectId}})
 const foreign=await db.workspace.create({data:{name:'Different'}})
 const outside=await db.project.create({data:{workspaceId:foreign.id,name:'Outside'}})
 assert.equal((await move(outside.id)).statusCode,404)
 assert.equal((await move(a.id)).statusCode,200)
 assert.equal((await move(b.id)).statusCode,404)
 assert.deepEqual(await search(),[])
 assert.equal((await list(a))[0].id,chat)
 assert.equal((await general('wrong',chat)).statusCode,404)
 await ask(a,'continue',chat)
 assert.equal(seen.at(-1).messages.length,5)
 const base=await app.listen({port:0,host:'127.0.0.1'})
 const stream=await fetch(base+'/ai/chat',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({projectConversationId:id,context:{workspaceId:ws.id,projectId:a.id,userLanguage:'en'},
     messages:[{role:'user',content:'pause here'}]})})
 const reader=stream.body.pipeThrough(new TextDecoderStream()).getReader()
 let output=''
 while(!output.includes('"type":"text"')){
   const chunk=await reader.read()
   assert.ok(!chunk.done)
   output+=chunk.value
 }
 const runId=output.match(/"type":"run","text":"([a-f0-9-]+)"/)[1]
 const cancel=headers=>app.inject({method:'POST',url:'/ai/chat/'+runId+'/stop',headers})
 assert.equal((await cancel({other:'true'})).statusCode,404)
 assert.equal((await cancel({})).statusCode,200)
 while(true){
   const chunk=await reader.read()
   if(chunk.done)break
   output+=chunk.value
 }
 assert.match(output,/"type":"stopped"/)
 assert.match(output,/"type":"done"/)
 assert.equal((await cancel({})).statusCode,404)
 await ask(a,'continue',id)
 assert.match(seen.at(-1).messages.at(-2).content,/answer .*Stopped at your request/s)
 console.log('PASS explicit cancellation, ownership, partial answer and resume')
 console.log('PASS general chat, history search, transfer and isolation')
 console.log('PASS project isolation, durable messages, conversation continuity and history order')
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await app.close();await db.$disconnect()})

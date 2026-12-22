// Build backend and mcp-server first. Requires a disposable local PostgreSQL database.
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import Fastify from 'fastify'
const url = new URL(process.env.MEMORY_TEST_DATABASE_URL || 'http://invalid')
if (!['localhost','127.0.0.1'].includes(url.hostname) || !/^\/sinout_memory_test_[a-z0-9_]+$/.test(url.pathname)) throw Error('Set MEMORY_TEST_DATABASE_URL to a disposable local database')
Object.assign(process.env,{DATABASE_URL:url.href,MEILI_KEY:'test',MINIO_PASSWORD:'test',JWT_SECRET:'x'.repeat(36),EMBEDDINGS_LOCAL_OFF:'true'})
const db = new PrismaClient()
const app = Fastify()
const { redisPub } = await import('../packages/backend/dist/lib/redis.js')
redisPub.publish = async () => 1
const { agentMemoryStore, listCatalog, listMine, listInstalled, uninstallModule, removeModuleProject } = await import('../packages/backend/dist/lib/modules/service.js')
const { appendProjectDecision, projectContext } = await import('../packages/backend/dist/lib/projectMemory.js')
const { aiSettingsRoutes } = await import('../packages/backend/dist/modules/ai/ai-settings.routes.js')
const { collectionsRoutes } = await import('../packages/backend/dist/modules/collections/collections.routes.js')
const { pageRoutes } = await import('../packages/backend/dist/modules/page/page.routes.js')
const { projectRoutes } = await import('../packages/backend/dist/modules/project/project.routes.js')
const { textToTipTap } = await import('../packages/backend/dist/modules/ai/ai.service.js')
try {
  const ws = await db.workspace.create({data:{name:'Test', isPersonal:true}})
  const user = await db.user.create({data:{name:'Tester',email:ws.id+'@example.invalid',passwordHash:'test',personalWorkspaceId:ws.id}})
  await db.workspaceMember.create({data:{workspaceId:ws.id,userId:user.id,role:'OWNER'}})
  app.addHook('onRequest',async req => {req.authUser=user; if(req.headers.blocked)req.authWorkspaceScope=['other']})
  await app.register(async api => {
    api.get('/workspaces/personal',async()=>({id:ws.id}))
    await aiSettingsRoutes(api,db)
    await collectionsRoutes(api,db)
    await projectRoutes(api,db)
    await pageRoutes(api,db)
  },{prefix:'/api/v1'})
  const request = async (path,body) => {
    const r=await app.inject({url:'/api/v1/ai/memory'+path,method:body?'POST':'GET',payload:body})
    assert.equal(r.statusCode,200,r.body)
    return r.json()
  }
  const getStore = () => agentMemoryStore(db,ws.id,true)
  assert.equal((await request('')).items.length,0)
  assert.equal(await agentMemoryStore(db,ws.id),null)
  const stores=await Promise.all([getStore(),getStore(),getStore()])
  const id=stores[0].id
  assert.ok(stores.every(s=>s.id===id && s.collections.length===4))
  assert.ok(!(await listCatalog(db)).some(m=>m.moduleId==='memory'))
  assert.deepEqual(await listMine(db,ws.id),[])
  assert.deepEqual(await listInstalled(db,ws.id),[])
  assert.equal(await uninstallModule(db,ws.id,'memory'),false)
  assert.equal(await removeModuleProject(db,ws.id,id),false)
  assert.equal((await app.inject({url:'/api/v1/ai/memory',headers:{blocked:'yes'}})).statusCode,403)
  assert.equal((await request('',{text:'Private Fact'})).duplicate,false)
  assert.equal((await request('',{text:'private fact'})).duplicate,true)
  assert.equal((await request('?q=private')).items.length,1)
  assert.equal((await request('',{key:'language',text:'English',pinned:true})).duplicate,false)
  assert.equal((await request('',{key:'Language',text:'Russian'})).duplicate,true)
  assert.equal((await request('?kind=core')).items[0].data.pinned,'yes')
  process.env.BACKEND_URL = await app.listen({host:'127.0.0.1',port:0})
  const { registerAgentTools } = await import('../packages/mcp-server/dist/tools/agent.tools.js')
  const tools = {}
  registerAgentTools({tool(name,desc,schema,run){tools[name]=args=>run({workspaceId:ws.id,...args})}})
  const remember = (topic,content)=>tools.sinout_remember({topic,content,kind:'fact',memoryTitle:'db'})
  await assert.rejects(()=>tools.sinout_recall({workspaceId:'different',topic:'code:test',query:'db',limit:10}),/personal workspace/)
  await remember('code:test','db postgres')
  await remember('code:test','db sqlite')
  await remember('code:other','db mongo')
  const hits=JSON.parse((await tools.sinout_recall({topic:'code:test',query:'db',limit:10,includePages:true})).content[0].text)
  assert.deepEqual(hits.map(h=>h.data.text),['db sqlite'])
  await remember('code:test','db ' + 'a'.repeat(45000))
  const codeRow=(await request('?kind=code&q=code:test')).items[0]
  const codeVersions=(await request('/history?code=1&id='+codeRow.id)).items
  assert.deepEqual(codeVersions.map(v=>v.text),['db sqlite','db postgres'])
  const restoreCode=(id,updatedAt,revisionId)=>app.inject({url:'/api/v1/ai/memory/code/restore',method:'POST',payload:{id,updatedAt,revisionId}})
  assert.equal((await restoreCode(codeRow.id,codeRow.updatedAt,'not-found')).statusCode,409)
  assert.equal((await restoreCode(codeRow.id,codeRow.updatedAt,codeVersions[0].id)).statusCode,200)
  assert.equal((await restoreCode(codeRow.id,codeRow.updatedAt,codeVersions[1].id)).statusCode,409)
  assert.equal((await request('?kind=code&q=code:test')).items[0].data.text,'db sqlite')
  await tools.sinout_remember({kind:'fact',topic:'code:test',memoryTitle:'db',memoryType:'architecture',content:'db '+'a'.repeat(45000)})
  const typed=JSON.parse((await tools.sinout_recall({topic:'code:test',query:'architecture',limit:2})).content[0].text)
  assert.equal(typed[0].data.memoryType,'architecture')
  assert.equal(typed[0].data.memoryTitle,'db')
  const big = (await tools.sinout_recall({topic:'code:test',query:'db',limit:10})).content[0].text
  assert.ok(big.length < 30000 && JSON.parse(big).length === 1)
  assert.equal((await request('')).items.length,1)
  assert.equal((await request('/clear',{})).cleared,2)
  assert.equal((await request('?kind=code')).items.length,2)
  // A legacy folder topic can represent several projects. Only an explicit
  // selection is copied. Simultaneous requests never overwrite a newer note.
  const topic='code:shop@0123456789abcdef'
  const legacy='[SinoutX Code · проект shop] '
  for (const content of ['db: old','rules: use tabs','private: keep local']) {
    await tools.sinout_remember({topic:'code:shop',kind:'fact',content:legacy+content})
  }
  const rows=(await request('?kind=code')).items.filter(r=>r.data.topic==='code:shop')
  const entries=rows.filter(r=>!r.data.text.includes('private:')).map(r=>({
    id:r.id,updatedAt:r.updatedAt,title:r.data.text.slice(legacy.length).split(':')[0],
  }))
  await remember(topic,'[SinoutX Code · проект shop@0123456789abcdef] db: new')
  entries.find(e=>e.title==='rules').title='style'
  const copy = () => request('/code/copy',{topic,entries})
  const both=await Promise.all([copy(),copy()])
  assert.equal(both.reduce((n,r)=>n+r.copied,0),1)
  assert.equal((await copy()).copied,0)
  const readTopic = async () => JSON.parse((await tools.sinout_recall({topic,query:topic,limit:20})).content[0].text)
  assert.deepEqual((await readTopic()).map(h=>h.data.text).sort(),['db: new','style: use tabs'].map(t=>'[SinoutX Code · проект shop@0123456789abcdef] '+t))
  assert.equal((await request('?kind=code')).items.filter(r=>r.data.topic==='code:shop').length,3)
  const invalid=await app.inject({method:'POST',url:'/api/v1/ai/memory/code/copy',payload:{
    topic:'code:shop@0123456789abcdee',entries:[entries[0],{...entries[1],updatedAt:'2001-01-01T00:00:00.000Z'}],
  }})
  assert.equal(invalid.statusCode,409)
  assert.equal((await request('?kind=code&q=0123456789abcdee')).items.length,0)
  assert.equal((await app.inject({method:'POST',url:'/api/v1/ai/memory/code/copy',headers:{blocked:'yes'},payload:{topic,entries}})).statusCode,403)
  console.log('PASS selected Code copies, duplicate retries, current title protection and stale selection rollback')
  const project = await db.project.create({data:{name:'Sample',workspaceId:ws.id}})
  assert.equal((await request('?kind=review')).items.length,0)
  await request('',{text:'Private Fact'})
  await request('',{key:'language',text:'English',pinned:true})
  await request('',{text:'Язык: Русский'})
  const pair = (await request('?kind=review&q=English')).items
  assert.deepEqual(pair.map(x=>x.issue),['conflict','conflict'])
  const old = (await request('?q=private')).items[0]
  await db.collectionRecord.update({where:{id:old.id},data:{updatedAt:new Date('2020-01-01')}})
  assert.equal((await request('?kind=review&q=private')).items[0].issue,'old')
  assert.equal((await app.inject({url:'/api/v1/ai/memory?kind=review',headers:{blocked:'yes'}})).statusCode,403)
  const ref = ({id,updatedAt})=>({id,updatedAt})
  const history = id=>request('/history?id='+id)
  const revise = (entries,text)=>app.inject({method:'POST',url:'/api/v1/ai/memory/revise',
    payload:{kind:'facts',entries:entries.map(ref),text}})
  const facts = (await request('')).items
  assert.equal(facts.length,2)
  assert.equal((await revise([facts[0],rows[0]],'cross topic')).statusCode,409)
  assert.equal((await revise([facts[0],facts[0]],'duplicate')).statusCode,409)
  assert.equal((await app.inject('/api/v1/ai/memory/history?id='+rows[0].id)).statusCode,404)
  assert.equal((await app.inject({url:'/api/v1/ai/memory/history?id='+facts[0].id,headers:{blocked:'yes'}})).statusCode,403)
  const parallel = await Promise.all([revise([facts[1]],'updated A'),revise([facts[1]],'updated B')])
  assert.deepEqual(parallel.map(r=>r.statusCode).sort(),[200,409])
  assert.equal((await revise(facts,'stale')).statusCode,409)
  assert.equal((await history(facts[0].id)).items.length,0)
  const latest=(await request('')).items
  const merge=await revise(latest,'merged')
  assert.equal(merge.statusCode,200,merge.body)
  const survivor=merge.json().id
  assert.deepEqual((await request('')).items.map(r=>r.data.text),['merged'])
  const versions=(await history(survivor)).items
  assert.equal(versions.length,3)
  assert.deepEqual(versions.filter(v=>v.action==='merge').map(v=>v.text).sort(),latest.map(r=>r.data.text).sort())
  assert.equal(versions.find(v=>v.action==='edit').text,facts[1].data.text)
  assert.equal((await revise((await request('')).items,'merged')).statusCode,200)
  assert.equal((await history(survivor)).items[0].action,'confirm')
  const rule=(await request('?kind=core')).items[0]
  await request('/revise',{kind:'core',text:'French',pinned:false,entries:[ref(rule)]})
  assert.equal((await history(rule.id)).items[0].text,'English')
  assert.equal((await request('?kind=core')).items[0].data.pinned,'no')
  const { saveCoreRule } = await import('../packages/backend/dist/modules/ai/memoryVersions.js')
  const coreId=stores[0].collections.find(c=>c.key==='core').id
  const agentSave = ()=>saveCoreRule(db,coreId,'Language','Spanish',user.id)
  const saved=await Promise.all([agentSave(),agentSave()])
  assert.ok(saved.every(s=>s.row.id===rule.id && s.row.data.pinned==='no'))
  assert.deepEqual((await history(rule.id)).items.map(v=>v.text),['French','English'])
  assert.equal((await history(rule.id)).items[0].action,'agent')
  await request('/clear',{})
  assert.equal(await db.memoryRevision.count({where:{recordId:{in:[rule.id,survivor]}}}),0)
  console.log('PASS memory revision ownership, atomic merge, concurrent edits, inherited history, confirmation and purge')
  const append = text => appendProjectDecision(db,project.id,textToTipTap(text))
  await Promise.all([append('Документация'),append('Postgres'),append('Postgres')])
  const pages=await db.page.findMany({where:{projectId:project.id}})
  assert.equal(pages.length,1)
  const stale = pages[0].updatedAt.toISOString()
  await append('New decision')
  const rejected = await app.inject({url:'/api/v1/pages/'+pages[0].id,method:'PATCH',payload:{content:textToTipTap('stale'),expectedUpdatedAt:stale}})
  assert.equal(rejected.statusCode,409,rejected.body)
  assert.match(projectContext((await db.page.findUniqueOrThrow({where:{id:pages[0].id}})).content),/New decision/)
  const second = await db.project.create({data:{workspaceId:ws.id,name:'Parallel'}})
  const open = () => app.inject('/api/v1/projects/'+second.id+'/memory-page')
  const [first,other] = await Promise.all([open(),open(),appendProjectDecision(db,second.id,textToTipTap('distinct'))])
  assert.equal(first.statusCode,200,first.body)
  assert.equal(first.json().id,other.json().id)
  assert.equal(await db.page.count({where:{projectId:second.id,isMemory:true}}),1)
  const context=projectContext(pages[0].content)
  assert.match(context,/Документация/)
  assert.equal(context.match(/Postgres/g).length,1)
  const node=(type,text)=>({type,content:[{type:'text',text}]})
  const doc={content:[node('paragraph','Postgres'),node('heading','13.12.2026 11:44 — question'),node('blockquote','secret'),node('paragraph','answer'),node('paragraph','———'),node('paragraph','Z'.repeat(9000))]}
  assert.doesNotMatch(projectContext(doc,'Postgres',10000),/secret|answer/)
  assert.match(projectContext(doc,'Postgres',100),/^Postgres/)
  // Exercise the actual tool loop and the background selector without a live LLM.
  const {streamChat}=await import('../packages/backend/dist/modules/ai/ai.service.js')
  const provider='https://memory-model.test'
  await db.user.update({where:{id:user.id},data:{aiSettings:{provider:'custom',enabledTools:['remember','update_project_memory','recall'],
    providers:{custom:{apiKey:'test',baseUrl:provider,model:'test'}}}}})
  const base={workspaceId:ws.id,userId:user.id,lockWorkspaceId:ws.id,homeProjectId:project.id,projectId:project.id}
  const telegram={...base,channel:{id:'telegram',canDelete:true}}
  const originalFetch=globalThis.fetch
  const selectors=[]
  const requests=[]
  const offered=[]
  let nextTool
  let embeddingCalls=0
  globalThis.fetch=async (url,init)=>{
    if(!String(url).startsWith(provider+'/'))return originalFetch(url,init)
    const body=JSON.parse(init.body)
    if(String(url).endsWith('/embeddings')){
      embeddingCalls++
      return Response.json({data:[]}) // unusable provider response
    }
    if(!body.stream && body.messages[0].content.includes('система консолидации')){
      selectors.push(body.messages[1].content)
      return Response.json({choices:[{message:{content:JSON.stringify({
        facts:[{text:'Сегодня занят'},{text:'В проекте SQLite'},{text:'Я живу в Гродно.'},
          {text:'Любит чай'},{text:'Не копировать',topic:'code:private'}],
        entities:[{name:'Project X',type:'project'}],
      })}}]})
    }
    if(!body.stream){
      selectors.push(body.messages[1].content)
      return Response.json({choices:[{message:{content:'{"keep":[0,99],"facts":[{"text":"Invented","kind":"core"}]}'}}]})
    }
    requests.push(body.messages)
    offered.push(body.tools ?? [])
    const tool=nextTool
    nextTool=undefined
    const delta=tool ? {tool_calls:[{index:0,id:'test',type:'function',function:{name:tool.name,arguments:JSON.stringify(tool.args)}}]} : {content:'Проверено'}
    return new Response([ {delta,finish_reason:null},{delta:{},finish_reason:tool?'tool_calls':'stop'} ]
      .map(c=>'data: '+JSON.stringify({choices:[c]})+'\n\n').join('')+'data: [DONE]\n\n')
  }
  async function say(content,ctx,tool){
    nextTool=tool
    let response=''
    for await (const chunk of streamChat([{role:'user',content}],ctx,db))response+=chunk
    assert.match(response,/Проверено/)
    assert.equal(nextTool,undefined)
  }
  try {
    await say('Я живу в Гродно. Сегодня я в Минске.',telegram)
    for(let n=0;n<60 && !(await request('')).items.length;n++)await new Promise(resolve=>setTimeout(resolve,50))
    assert.deepEqual(selectors,[JSON.stringify(['Я живу в Гродно.'])])
    assert.deepEqual((await request('')).items.map(r=>r.data.text),['Я живу в Гродно.'])
    assert.equal((await request('?kind=core')).items.length,0)
    const bad={name:'remember',args:{content:'Город: Минск'}}
    await say('Я живу в Минске временно.',telegram,bad)
    await say('Я живу в Минске, не запоминай это.',telegram,bad)
    await say('Я люблю кофе.',{...telegram,automatedRun:true},bad)
    await say('Я предпочитаю PostgreSQL.',base,bad)
    assert.equal((await request('')).items.length,1)
    assert.equal(selectors.length,1)
    await say('Запомни: всегда отвечай кратко.',telegram,{name:'remember',args:{kind:'core',key:'Стиль',content:'Отвечай кратко'}})
    assert.equal((await request('?kind=core')).items[0].data.content,'Отвечай кратко')
    await db.projectBrief.create({data:{projectId:project.id,goal:'Brief-check-1214',stage:'Test',blocker:'',nextStep:'Check UI'}})
    await db.projectDecision.createMany({data:[
      {projectId:project.id,text:'Selected-choice',reason:'Stable'},
      {projectId:project.id,text:'Retired-choice',reason:'Stale',archivedAt:new Date()},
      {projectId:second.id,text:'Foreign-choice',reason:'Other'},
    ]})
    await say('На чём остановились?',{...base,projectResume:true,scopeProjectId:project.id})
    assert.equal(offered.at(-1).length,0)
    const resume = requests.at(-1)[0].content
    assert.match(resume,/Brief-check-1214/)
    assert.match(resume,/Selected-choice/)
    assert.doesNotMatch(resume,/Retired-choice|Foreign-choice/)
    console.log('PASS project resume request sees current decisions only')
    await say('Меня зовут Алексей.',base,{name:'update_project_memory',args:{content:'Имя: Алексей'}})
    await say('В проекте решили использовать SQLite.',base,{name:'update_project_memory',args:{content:'Используем SQLite'}})
    const after=projectContext((await db.page.findUniqueOrThrow({where:{id:pages[0].id}})).content)
    assert.match(after,/SQLite/)
    assert.doesNotMatch(after,/Алексей/)
    const {personalCandidates, memoryTurn}=await import('../packages/backend/dist/modules/ai/memoryPolicy.js')
    for(const input of ['Я люблю чай.', 'Я жыву ў Мінску.', 'I prefer short answers.']){
      assert.deepEqual(personalCandidates(input),[input])
    }
    for(const input of ['Я работаю над проектом.', 'Я жыву ў Мінску часова.', 'I live in Minsk for now.',
      'Не запоминай. Я люблю кофе.', 'Переслано от Оля\nМеня зовут Оля.', 'Мой пароль: пример',
      'Напомни мне о встрече.', 'Я люблю чай?', 'I prefer tea. Do not save this.']){
      assert.equal(memoryTurn(input,false,false).personal,false,input)
    }
    const { consolidateMemory } = await import('../packages/backend/dist/lib/cron.js')
    const episodeId=stores[0].collections.find(c=>c.key==='episodes').id
    await db.collectionRecord.createMany({data:['Я люблю чай.', 'Сегодня занят', 'Пароль: пример', 'В проекте SQLite']
      .map(event=>({collectionId:episodeId,data:{event}}))})
    const nightly=await consolidateMemory(db,{workspaceId:ws.id,force:true})
    assert.equal(nightly[0]?.created,1,JSON.stringify(nightly))
    assert.equal(nightly[0]?.dupes,1)
    assert.equal(selectors.at(-1),'- Я люблю чай.')
    assert.deepEqual((await request('')).items.map(r=>r.data.text).sort(),['Любит чай','Я живу в Гродно.'])
    console.log('PASS RU/BE/EN and nightly consolidation with no embeddings')
    const entitiesId=stores[0].collections.find(c=>c.key==='entities').id
    const factsId=stores[0].collections.find(c=>c.key==='facts').id
    await db.collectionRecord.createMany({data:[
      {collectionId:entitiesId,data:{name:'Иван Петров',attributes:'Архитектор',_secret:'CIPHERTEXT'}},
      {collectionId:factsId,data:{text:'Иван Петров предпочитает схемы'}},
      {collectionId:factsId,data:{text:'Иван Петров личный черновик',topic:'code:test'}},
      {collectionId:factsId,data:{text:'Иван Петров старые данные',_superseded:'2025-01-01'}},
    ]})
    for(let n=0;n<9;n++)await append('Другой раздел '+n+' '+'x'.repeat(830))
    await append('Иван Петров утвердил протокол Орион')
    await say('Что решил архитектор?',base,{name:'recall',args:{query:'архитектор',limit:2}})
    const messages=requests.at(-1)
    const sys=messages[0].content
    assert.match(sys,/протокол Орион/)
    assert.match(sys,/предпочитает схемы/)
    const toolMessage=messages.find(m=>m.role==='tool')
    assert.ok(toolMessage)
    assert.match(toolMessage.content,/предпочитает схемы/)
    assert.match(toolMessage.content,/entity: Иван Петров/)
    assert.doesNotMatch(JSON.stringify(messages),/CIPHERTEXT|личный черновик|старые данные/)
    await say('Что решил архитектор?',{...base,projectId:second.id})
    assert.doesNotMatch(requests.at(-1)[0].content,/протокол Орион/)
    // The competing fact is outside the lexical results and limit=1.
    const rival=await db.collectionRecord.create({data:{collectionId:factsId,data:{text:'Timezone: Lisbon'}}})
    await db.collectionRecord.createMany({data:[
      {collectionId:factsId,data:{text:'Часовой пояс: Tokyo',source:'user'}},
      {collectionId:factsId,data:{text:'Часовой пояс: Madrid',topic:'code:hidden'}},
    ]})
    const lookupZone=async()=>{
      await say('Tokyo',base,{name:'recall',args:{query:'Tokyo',limit:1}})
      const msgs=requests.at(-1)
      return [msgs[0].content,msgs.find(m=>m.role==='tool').content]
    }
    const [contested,manual]=await lookupZone()
    assert.match(contested,/\[CONFLICT\][^\n]*Tokyo/)
    assert.match(manual,/"_review":\s*"conflict"/)
    assert.match(manual,/"source":\s*"user"/)
    assert.doesNotMatch(manual,/Lisbon|Madrid/)
    await db.collectionRecord.update({where:{id:rival.id},data:{data:{...rival.data,_superseded:'2026-02-01'}}})
    const [corrected,checked]=await lookupZone()
    assert.match(corrected,/Часовой пояс: Tokyo/)
    assert.doesNotMatch(corrected,/\[CONFLICT\][^\n]*Tokyo/)
    assert.doesNotMatch(checked,/"_review":\s*"conflict"/)
    console.log('PASS conflict outside recall limit and correction after superseding')
    const currentUser=await db.user.findUniqueOrThrow({where:{id:user.id}})
    await db.user.update({where:{id:user.id},data:{aiSettings:{...currentUser.aiSettings,
      embeddings:{provider:'local',model:'fixture',baseUrl:provider}}}})
    await say('Что решил архитектор?',base,{name:'recall',args:{query:'архитектор',limit:1}})
    assert.ok(embeddingCalls>=2)
    assert.match(requests.at(-1)[0].content,/протокол Орион/)
    const fallback=requests.at(-1).find(m=>m.role==='tool').content
    assert.match(fallback,/Иван Петров/)
    assert.doesNotMatch(fallback,/предпочитает схемы/)
    const {rankMemories,recallExcerpt}=await import('../packages/backend/dist/lib/memoryRanking.js')
    const sample=(id,text,age=0)=>({id,collectionId:'facts',updatedAt:new Date(Date.now()-age*86400000),data:{text}})
    const {memoryIssues}=await import('../packages/backend/dist/modules/ai/memoryQuality.js')
    const stale=memoryIssues([sample('a','Кофе',200),sample('b','Кофе',210)])
    assert.equal(stale.get('a').issue,'duplicate')
    assert.equal(stale.get('a').stale,true)
    const card=(id,name,attributes)=>({...sample(id,''),collectionId:'entities',data:{name,attributes}})
    const cards=[card('a','Иван Петров','Архитектор'),card('b','ИВАН  Петров','Юрист'),sample('f','Иван Петров предпочитает схемы')]
    const related=q=>rankMemories(cards,q,[],5,{entityId:'entities',proactive:true})
    assert.deepEqual(related('Архитектор').map(r=>r.row.id),['a'])
    assert.equal(related('Архитектор')[0].linkName,'')
    cards[1].data.name='Иван Сидоров'
    assert.ok(related('Иван').every(r=>!r.linkName))
    assert.equal(related('Иван Петров')[0].linkName,'Иван Петров')
    assert.ok(related('Архитектор').some(r=>r.row.id==='f'))
    console.log('PASS stale duplicates and ambiguous entity links')
    const options={proactive:true}
    const candidates=[sample('old','Минск, офис 1',300),sample('new','Минск, офис 2'),sample('other','Пинск')]
    assert.deepEqual(rankMemories(candidates,'В Минске',[],2,options).map(d=>d.row.id),['new','old'])
    assert.equal(rankMemories(candidates,'Минск',[{recordId:'other',score:0.75}],1,options)[0].row.id,'new')
    assert.equal(rankMemories([sample('no','Иванов')],'Иван',[],2,options).length,0)
    assert.equal(rankMemories(candidates,'что ты помнишь',[],2,options).length,0)
    assert.match(recallExcerpt('x '.repeat(500)+'Минск, офис 2','Минск'),/Минск/)
    console.log('PASS hybrid ranking, recency, bounded fallback and excerpt selection')
    console.log('PASS entity to decision, keyword expansion and project isolation')
    console.log('PASS Telegram home, opt-out, automation, project boundaries and selector grounding')
  } finally { globalThis.fetch=originalFetch }
  console.log('PASS personal memory, scoping, dedup, protected storage, Code topic search/upsert, simultaneous project updates and context ranking')
} finally { await app.close(); await db.$disconnect(); redisPub.disconnect() }

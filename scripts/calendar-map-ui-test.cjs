const {chromium}=require('@playwright/test'),fs=require('fs'),assert=require('node:assert/strict')
// Run from repository root after building packages/frontend. All requests use fixtures.
let browser
;(async()=>{
 const user={id:'test',name:'Alex',email:'test@example.invalid'}
 const workspace={id:'ws',name:'Личное',memberRole:'OWNER'}
 const project={id:'pro',name:'Demo Cup 2026',workspaceId:'ws',status:'ACTIVE',updatedAt:new Date().toISOString()}
 const inbox={...project,id:'inbox',name:'Входящие',isSystem:true}
 browser=await chromium.launch({channel:process.env.STUDIO_BROWSER||undefined,headless:true})
 const p=await browser.newPage({locale:'ru-RU',viewport:{width:1510,height:900}})
 const root='/projects/'+project.id
 const routes={'/auth/me':{...user,createdAt:'2024-01-01'},'/workspaces':[workspace],'/projects':[project],['/workspaces/'+workspace.id+'/projects']:[project],[root]:project,[root+'/pages/tree']:[],[root+'/brief']:{brief:{version:0},writable:true,openCount:0,decisions:[],recent:[],tasks:[]},'/config':{cloud:false}}
 await p.addInitScript(({user,workspace,project})=>{for(const [key,state] of Object.entries({auth:{token:'test',user,isAuthenticated:true},workspace:{currentWorkspaceId:workspace.id,currentProjectId:project.id},theme:{theme:'aurora-light'}}))localStorage.setItem('sinoutx-'+key,JSON.stringify({state,version:0}))},{user:{...user,createdAt:'2024-01-01'},workspace,project})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',async r=>{
   const url=new URL(r.request().url())
   if(url.origin!=='http://studio.invalid')return r.abort()
   const asset=/^\/assets\/[\w.-]+$/.test(url.pathname)?url.pathname:'/index.html'
   const path='packages/frontend/dist'+asset
   if(!fs.existsSync(path))return r.fulfill({status:404})
   return r.fulfill({path})
 })

 routes['/workspaces/ws/projects']=[inbox,project]
 routes['/calendar/agenda']={items:[{id:'t',kind:'task',title:'Sample',projectId:'inbox',project:inbox,startAt:'2026-07-17T12:00:00Z',projected:true,entityId:'t',entityType:'task',occurrenceAt:'2026-07-17T12:00:00Z'}]}
 const occurrence=routes['/calendar/agenda'].items[0]
 routes['/graph']={nodes:[{id:'doc',label:'Document A',type:'page',projectId:'pro'},{id:'book',label:'Summary.xlsx',type:'attachment',projectId:'pro'}],edges:[{source:'doc',target:'book'}]}
 routes['/graph/preview']={rows:[{kind:'heading',text:'Sample heading'},{kind:'row',cells:['Name','Total']}]}
 await p.route('http://studio.invalid/api/**',r=>r.fulfill({json:routes[new URL(r.request().url()).pathname.slice(7)]??[]}))
 await p.route('http://studio.invalid/api/v1/events',r=>r.fulfill({status:400,json:{message:'Ошибка сервера'}}))
 await p.route('**/api/v1/calendar/exception',r=>{
   const data=r.request().postDataJSON()
   assert.equal(data.occurrenceAt,occurrence.occurrenceAt)
   routes['/calendar/agenda']=data.skip?{items:[],skipped:[occurrence]}:{items:[occurrence],skipped:[]}
   return r.fulfill({json:{ok:true}})
 })
 await p.addInitScript(()=>{
   window.WebSocket=class {
     constructor(){window.calendarSocket=this}
     close(){this.onclose?.()}
   }
   const language=new URLSearchParams(location.search).get('ui')
   if(language)localStorage.setItem('sinoutx-language',JSON.stringify({state:{language},version:0}))
 })
 p.setDefaultTimeout(10000)
 for(const [lang,list,create,inboxName,reminder,week,allDay] of [
  ['en','List','Create','Inbox','Add reminder','Week','All day'],
  ['be','Спіс','Стварыць','Уваходныя','Дадаць напамін','Тыдзень','Увесь дзень'],
  ['ru','Список','Создать','Входящие','Добавить напоминание','Неделя','Весь день'],
 ]){
  await p.goto('http://studio.invalid/calendar?date=2026-07-17&ui='+lang)
  const cal=p.locator('.planning-calendar')
  await cal.locator('.fc-timeGridWeek-button').click()
  assert.equal(await cal.locator('.fc-timeGridWeek-button').innerText(),week)
  await cal.getByText(allDay,{exact:true}).first().waitFor()
  await cal.getByText(list,{exact:true}).click()
  await cal.getByText('Sample',{exact:false}).first().waitFor()
  assert.ok((await cal.innerText()).includes(inboxName))
  const loadLabel={en:'Open tasks',ru:'Открытые задачи',be:'Адкрытыя задачы'}
  await cal.locator('summary').filter({hasText:loadLabel[lang]+' 1'}).waitFor()
  await cal.getByText('Sample',{exact:false}).first().click()
  const skip={en:'Skip this occurrence',ru:'Пропустить этот повтор',be:'Прапусціць гэты паўтор'}
  await p.getByRole('button',{name:skip[lang]}).click()
  await cal.locator('details').filter({hasText:'Sample'}).locator('summary').click()
  await cal.locator('summary').filter({hasText:loadLabel[lang]+' 0'}).waitFor()
  await cal.locator('details button').click()
  await cal.locator('details').filter({hasText:'Sample'}).waitFor({state:'detached'})
  await cal.getByText('Sample',{exact:false}).first().waitFor()
  if(lang==='en'){
    const send=workspaceId=>p.evaluate(ws=>window.calendarSocket.onmessage({
      data:JSON.stringify({type:'task.updated',workspaceId:ws,projectId:'inbox',taskId:'t'})
    }),workspaceId)
    routes['/calendar/agenda']={items:[{...occurrence,title:'Updated remotely'}]}
    await send('another')
    await cal.getByText('Sample',{exact:false}).first().waitFor()
    await send('ws')
    await cal.getByText('Updated remotely',{exact:false}).first().waitFor()
    routes['/calendar/agenda']={items:[occurrence]}
    await p.evaluate(()=>{window.oldSocket=window.calendarSocket;window.oldSocket.close()})
    await p.waitForFunction(()=>window.oldSocket!==window.calendarSocket)
    await p.evaluate(()=>window.calendarSocket.onmessage({data:JSON.stringify({type:'connected',workspaceId:'ws'})}))
    await cal.getByText('Sample',{exact:false}).first().waitFor()
    console.log('PASS live agenda and catch-up on reconnect')
  }
  await p.getByRole('button',{name:'+ '+create,exact:true}).first().click()
  await p.getByText('+ '+reminder,{exact:true}).click()
  assert.equal(await p.locator('html').getAttribute('lang'),lang)
  if(lang==='en'){
    for(const area of [cal,p.locator('form').filter({has:p.locator('input[maxlength="500"]')})]){
      const text=await area.evaluate(el=>[el.innerText,...Array.from(el.querySelectorAll('[aria-label], [placeholder], option'),n=>[n.ariaLabel,n.placeholder,n.tagName==='OPTION'?n.textContent:''].join(' '))].join(' '))
      assert.doesNotMatch(text,/[а-яёіў]/i)
    }
  }
  const dialog=p.getByRole('dialog')
  await dialog.locator('input[maxlength="500"]').fill('Sample event')
  await dialog.locator('button.btn-primary').click()
  const failure={en:'Could not save changes',be:'Не ўдалося захаваць змены',ru:'Не удалось сохранить изменения'}
  await dialog.getByText(failure[lang],{exact:true}).waitFor()
  console.log(lang,'calendar OK')
 }
 if(!process.env.CALENDAR_ONLY){
  await p.goto('http://studio.invalid/canvas?view=3d&ui=en')
  const search=p.locator('.space-search input')
  const scope=p.locator('.space-scope')
  await scope.selectOption('pro')
  await p.waitForURL(/scope=pro/)
  await search.fill('Document A')
  await p.locator('.space-search').getByText('Document A').click()
  await p.locator('.space-info').getByText('Total').waitFor()
  const changedPage=()=>p.evaluate(()=>window.calendarSocket.onmessage({data:JSON.stringify({
    type:'page.updated',workspaceId:'ws',projectId:'pro',pageId:'doc'
  })}))
  routes['/graph'].nodes[0].label='Edited title'
  routes['/graph/preview'].rows[1].cells[1]='Changed value'
  await changedPage()
  await p.locator('.space-info strong').getByText('Edited title').waitFor()
  await p.locator('.space-info').getByText('Changed value').waitFor()
  routes['/graph'].nodes[0].label='Document A'
  routes['/graph/preview'].rows[1].cells[1]='Total'
  await changedPage()
  await p.locator('.space-info strong').getByText('Document A').waitFor()
  await p.locator('.space-info').getByText('Total').waitFor()
  console.log('PASS map title and thumbnail follow page edits')
  const scale=p.locator('.map-scale')
  await scale.filter({hasText:'152%'}).waitFor()
  await p.getByRole('button',{name:'Zoom in',exact:true}).click()
  await scale.filter({hasText:'202%'}).waitFor()
  await scale.click()
  await scale.filter({hasText:'100%'}).waitFor()
  await search.fill('Document A')
  await search.press('Enter')
  await scale.filter({hasText:'152%'}).waitFor()
  await p.locator('.space-info').getByText('Summary.xlsx').click()
  await p.locator('.space-info strong').getByText('Summary.xlsx').waitFor()
  await scale.filter({hasText:'152%'}).waitFor()
  const changedFile=()=>p.evaluate(()=>window.calendarSocket.onmessage({data:JSON.stringify({
    type:'file.updated',workspaceId:'ws',fileId:'book'
  })}))
  routes['/graph'].nodes[1].label='Renamed.xlsx'
  await changedFile()
  await p.locator('.space-info strong').getByText('Renamed.xlsx').waitFor()
  routes['/graph'].nodes[1].label='Summary.xlsx'
  await changedFile()
  await p.locator('.space-info strong').getByText('Summary.xlsx').waitFor()
  assert.equal(await scale.innerText(),'152%')
  console.log('PASS file rename sync on map with camera preserved')
  await p.getByRole('button',{name:'Zoom in',exact:true}).click()
  await scale.filter({hasText:'202%'}).waitFor()
  const canvas=await p.locator('.space-scene canvas').boundingBox()
  await p.mouse.move(canvas.x+150,canvas.y+210)
  await p.mouse.down()
  await p.mouse.move(canvas.x+240,canvas.y+250,{steps:8})
  await p.mouse.up()
  await p.locator('.space-info').getByText('Open',{exact:true}).click()
  await p.waitForURL('**/projects/pro?item=f-book')
  const stored=()=>p.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.includes('sx:map:v1')&&key.includes('"pro"')).map(([,v])=>JSON.parse(v))[0])
  const before=await stored()
  assert.equal(before.selected,'book')
  assert.ok(Math.abs(before.camera.position[0]-before.camera.target[0])>.01)
  assert.doesNotMatch(JSON.stringify(before),/Document A|Summary|Sample heading/)
  await p.goBack()
  await p.locator('.space-info strong').getByText('Summary.xlsx').waitFor()
  assert.equal(await scope.inputValue(),'pro')
  await scale.filter({hasText:'202%'}).waitFor()
  await scope.selectOption('*')
  await scale.filter({hasText:'100%'}).waitFor()
  assert.equal(await p.locator('.space-info').count(),0)
  const after=await stored()
  for(const key of ['position','target']){
    before.camera[key].forEach((v,i)=>assert.ok(Math.abs(v-after.camera[key][i])<.001))
  }
  await scope.selectOption('pro')
  await scale.filter({hasText:'202%'}).waitFor()
  const pages=p.locator('.space-layers').getByText(/Pages/)
  await pages.click()
  await p.getByRole('button',{name:'Zoom in',exact:true}).click()
  await scale.filter({hasText:'133%'}).waitFor()
  await p.reload()
  await scale.filter({hasText:'133%'}).waitFor()
  assert.equal(await pages.getAttribute('aria-pressed'),'false')
  await scale.click()
  await scale.filter({hasText:'100%'}).waitFor()
  assert.equal(await pages.getAttribute('aria-pressed'),'true')
  console.log('map back, scoped camera, layer persistence and reset OK')
  for(const width of [1510,390]){
    await p.setViewportSize({width,height:880})
    await p.goto('http://studio.invalid/canvas?view=3d&ui=en')
    const cards=p.locator('.map-card')
    await p.locator('.space-layers').getByText(/Pages/).waitFor()
    assert.equal(await cards.count(),0)
    await p.getByRole('button',{name:'Zoom in',exact:true}).click()
    await scale.filter({hasText:'133%'}).waitFor()
    await cards.first().getByText('Total').waitFor()
    const rects=await cards.evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()))
    assert.ok(rects.length<=(width<600?2:6))
    if(width>600){
      assert.equal(rects.length,2)
      await p.locator('.map-card[data-tone=sheet]').getByText('Total').waitFor()
    }
    for(const [i,a] of rects.entries()){
      assert.ok(a.left>=0&&a.right<=width&&a.top>=0&&a.bottom<=880)
      for(const b of rects.slice(i+1))assert.ok(a.right<=b.left||a.left>=b.right||a.bottom<=b.top||a.top>=b.bottom)
    }
    const title=await cards.first().getAttribute('aria-label')
    const {x,y}=rects[0]
    await p.mouse.move(x+16,y+20)
    await p.mouse.down()
    await p.mouse.move(x+70,y+56,{steps:5})
    await p.mouse.up()
    assert.equal(await p.locator('.space-info').count(),0)
    await scale.click()
    await scale.filter({hasText:'100%'}).waitFor()
    assert.equal(await cards.count(),0)
    await p.getByRole('button',{name:'Zoom in',exact:true}).click()
    const card=p.locator('.map-card').filter({hasText:title})
    await card.getByText('Total').waitFor()
    const box=await card.boundingBox()
    await p.mouse.click(box.x+20,box.y+18)
    await p.locator('.space-info strong').getByText(title).waitFor()
    await scale.click()
    await scale.filter({hasText:'100%'}).waitFor()
    console.log('map cards OK',width)
  }
  routes['/graph']={nodes:[{id:'photo',label:'Picture.png',type:'attachment',projectId:'pro',
    data:{mimeType:'image/png',size:80}}],edges:[]}
  let images=0
  await p.route('**/attachments/photo/content*',r=>{
    images++
    return r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRukAAAAASUVORK5CYII=','base64')})
  })
  await p.setViewportSize({width:1200,height:860})
  await p.emulateMedia({reducedMotion:'reduce'})
  await p.goto('http://studio.invalid/canvas?view=3d&ui=be')
  await p.locator('.space-layers').getByText(/Файлы/).waitFor()
  assert.equal(images,0)
  await p.locator('.space-camera button').last().click()
  await p.locator('.map-card img').evaluate(img=>img.decode())
  assert.equal(images,1)
  console.log('map image OK')
  routes['/graph']={nodes:Array.from({length:1000},(_,i)=>({id:'page'+i,label:'Entry '+i,type:'page',projectId:'pro'})),edges:[]}
  await p.goto('http://studio.invalid/canvas?view=3d&ui=en')
  await p.locator('.space-layers').getByText(/Pages.*1000/).waitFor()
  await search.fill('Entry 999')
  await search.press('Enter')
  await p.locator('.space-info strong').getByText('Entry 999').waitFor()
  await p.locator('.space-info').getByText('Total').waitFor()
  assert.ok(await p.locator('.map-card').count()<=6)
  routes['/graph'].nodes.pop()
  await p.reload()
  await p.locator('.space-layers').getByText(/Pages.*999/).waitFor()
  assert.equal(await p.locator('.space-info').count(),0)
  await scale.filter({hasText:'100%'}).waitFor()
  console.log('large map and removed selection OK')

 }
 assert.deepEqual(errors,[])
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>browser?.close())

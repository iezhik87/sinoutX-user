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

 const page={canEdit:true,id:'doc',title:'План тренировки',type:'PAGE',projectId:'pro',project:{name:project.name},updatedAt:project.updatedAt}
 routes['/workspaces/ws/projects']=[inbox,project]
 routes['/projects/inbox']=inbox
 routes['/projects/pro/pages/tree']=[{...page,children:[]},{...page,id:'alt',title:'Другой документ',children:[]}]
 routes['/projects/pro/changes']=[{item:'tasks',taskId:'t',title:'История задачи',time:project.updatedAt,kind:'status_changed'}]
 routes['/pages/doc']={...page,content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Основной документ'}]}]},children:[],attachments:[],tasks:[],createdAt:project.updatedAt}
 routes['/pages/alt']={...page,id:'alt',content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Тест просмотра'}]}]}}
 routes['/projects/pro/deleted-pages']=[{id:'removed',title:'Старый план',deletedAt:project.updatedAt}]
 routes['/pages/recent']=[page]
 routes['/workspaces/ws/dashboard']={projectStats:[{id:'pro',totalTasks:1,doneTasks:0}],overdueTasks:[],todayTasks:[],overdueCount:0,todayCount:0}
 routes['/calendar/agenda']={items:[]}
 routes['/tasks']={items:[{id:'t',title:'Проверить снасти',projectId:'pro',status:'TODO'}]}
 routes['/workspaces/ws/file-index']={projects:[inbox,project],pages:[],files:[{id:'loose-file',projectId:null,workspaceId:'ws',filename:'Материалы.pdf',size:555,createdAt:project.updatedAt,mimeType:'application/pdf'}]}
 await p.addInitScript(()=>localStorage.setItem('sinoutx-home-test-ws',JSON.stringify({order:['day','actions','resume','memory','habits','pages','tasks'],hidden:[],pinned:['pro']})))
 const bin='/workspaces/ws/trash'
 routes[bin]={trashBytes:123,historyBytes:345,items:[{id:'lost',title:'Архив рыбалки',kind:'project',deletedAt:project.updatedAt}]}
 routes['/attachments/loose-file/versions']={editable:true,key:'sample',versions:[{id:'first',createdAt:project.updatedAt,size:122}]}
 routes['/ai/conversations/old-chat']={workspaceId:'ws',projectId:'pro',id:'old-chat',messages:[{id:'q',role:'user',content:'Старый вопрос'},{id:'a',role:'assistant',content:'Ответ из истории'}]}
 routes['/ai/conversations/common-chat']={workspaceId:'ws',projectId:null,id:'common-chat',messages:[{id:'q',role:'user',content:'Вопрос без проекта'},{id:'a',role:'assistant',content:'Общий ответ'}]}
 let jobStopped=false,submitted
 routes['/ai/jobs/reviewers']=[{id:'mock',provider:'custom',model:'reviewer'}]
 routes['/ai/jobs/telegram']={available:true}
 let compact=false
 await p.route('http://studio.invalid/api/**',async r=>{
 const url=new URL(r.request().url()),path=url.pathname.slice(7)
 if(path==='/ai/jobs'&&r.request().method()==='GET'){
   const base={conversationId:'job-chat',createdAt:new Date().toISOString(),steps:[],attempts:1,projectId:'pro',project:project.name}
   const items=[{...base,id:'job',question:'Фоновая проверка',review:{attention:true,model:true},status:'done',answer:'Проверка завершена',usage:[{managed:true,chargedMicroUsd:123400,calls:2,inputTokens:100,outputTokens:20}]},
     {...base,id:'active',question:'Второе поручение',status:jobStopped?'cancelled':'running',usage:[]}]
   const filter=url.searchParams.get('filter')
   return r.fulfill({json:{items:items.filter(j=>filter==='all'||filter===j.status||filter==='active'&&j.status==='running'),
     size:20,counts:{done:1,[items[1].status]:1}}})
 }
 if(path==='/ai/jobs/active/stop'){jobStopped=true;return r.fulfill({json:{ok:true}})}
 if(path==='/ai/jobs'){
   submitted=r.request().postDataJSON()
   const chat={id:'job-chat',workspaceId:'ws',projectId:'pro',title:'Фоновая проверка'}
   routes['/ai/conversations']=[chat]
   routes['/ai/conversations/job-chat']={...chat,background:{id:'job',status:'running',attempts:1,canStop:true,steps:[{goal:'Проверка источников',status:'pending'}]},
     messages:[{id:'q',role:'user',content:submitted.text},{id:'a',role:'assistant',content:''}]}
   return r.fulfill({json:{conversationId:chat.id}})
 }
 if(path==='/ai/chat'&&r.request().postDataJSON()?.context?.writingPreview){
   return r.fulfill({contentType:'text/event-stream',body:'data: {"type":"text","text":"Новый вариант"}\n\ndata: {"type":"done"}\n\n'})
 }
 if(path==='/search/workspace'){
   const {q,types,semantic}=r.request().postDataJSON()
   const all=[{id:'loose-file',type:'file',title:'Материалы.pdf'},{id:'old-chat',projectId:'pro',type:'chat',title:'Архив переписки'},{id:'common-chat',type:'chat',title:'Общая переписка'}]
   return r.fulfill({json:{results:all.filter(row=>!types||row.type===types).map(row=>({...row,workspaceId:'ws',snippet:'до =='+q+'== после'})),compared:semantic?3:0}})
 }
 if(path===root+'/brief'&&r.request().method()==='PATCH'){
   const patch=r.request().postDataJSON()
   routes[path].brief={...routes[path].brief,...patch,version:patch.version+1}
 }
 if(path==='/workspaces/ws/dashboard')compact=url.searchParams.has('compact')
 if(path===bin+'/project/lost/restore')routes[bin].items=[]
 if(path.includes('/file-digest/'))return r.fulfill({json:{size:555,sha256:'b'.repeat(64)}})
 await r.fulfill({json:routes[path]??[]})
 })
 p.setDefaultTimeout(10000)
 if(process.env.STUDIO_SOLO_TEST==='1'){
   routes['/config']={cloud:false,solo:true}
   routes['/auth/me'].role='OWNER'
   const forbidden=[]
   p.on('request',request=>{
     if(/^\/api\/v1\/(admin|billing)(\/|$)/.test(new URL(request.url()).pathname))forbidden.push(request.url())
   })
   for(const target of ['/admin','/billing','/buy']){
     await p.goto('http://studio.invalid'+target)
     await p.locator('.home-card').first().waitFor()
     assert.equal(new URL(p.url()).pathname,'/')
   }
   assert.deepEqual(forbidden,[])
   assert.deepEqual(errors,[])
   console.log('PASS solo redirects without admin or payment requests')
   return
 }
 await p.goto('http://studio.invalid/')
 await p.locator('.home-card').first().waitFor()
 await p.locator('button.pf-label').first().click()
 await p.locator('form input[maxlength="60"]').fill('Учёба')
 await p.locator('form input[maxlength="60"]').press('Enter')
 await p.locator('.pf-folder').getByText('Учёба').waitFor()
 await p.locator('.pf-edit').first().click()
 await p.getByRole('button',{name:'Открепить',exact:true}).last().click()
 await p.locator('select.input').last().selectOption('Учёба')

 await p.locator('.pf-folder .pf-row').waitFor()
 console.log('PASS folder create, unpin and move')

 assert(compact)
 assert.equal(await p.locator('.home-panel').count(),3)
 assert.equal(await p.locator('.home-card').first().getAttribute('href'),'/projects/pro')
 assert.equal(await p.locator('[data-panel=pages] a').first().getAttribute('href'),'/projects/pro?item=p-doc')
 assert.equal(await p.getByText('AI Отчёт').count(),0)
 await p.getByTitle('Настроить главную').click()
 assert.equal(await p.locator('input[type=checkbox]').count(),3)
 await p.keyboard.press('Escape')
 await p.goto('http://studio.invalid/')
 await p.locator('[data-panel=pages] a').first().click()
 await p.locator('.ps-project').waitFor()
 assert(p.url().endsWith('/projects/pro?item=p-doc'))
 const editor=p.locator('.ProseMirror[contenteditable=true]').first()
 await editor.waitFor()
 await editor.click()
 const propose=async()=>{
   await p.evaluate(()=>document.dispatchEvent(new CustomEvent('editor:ai-write',{detail:{action:'improve'}})))
   await p.getByLabel('Предложение ИИ',{exact:true}).waitFor()
 }
 await propose()
 await p.getByLabel('Предложение ИИ',{exact:true}).fill('Проверка <b>версии</b>')
 await p.getByRole('button',{name:'Вставить',exact:true}).last().click()
 await p.getByText('Отменить правку ИИ',{exact:true}).waitFor()
 assert.match(await editor.innerText(),/Проверка <b>версии<\/b>/)
 await p.getByText('Отменить правку ИИ',{exact:true}).click()
 assert.match(await editor.innerText(),/Основной документ/)
 await propose()
 await editor.press('End')
 await editor.press('!')
 await p.getByRole('button',{name:'Вставить',exact:true}).last().click()
 await p.getByText('Документ изменился.',{exact:false}).waitFor()
 assert.match(await editor.innerText(),/Основной документ!/)
 await p.getByRole('button',{name:'Отменить',exact:true}).last().click()
 console.log('PASS AI edit preview, literal text, undo and stale preview protection')
 await p.getByLabel('Открыть рядом',{exact:true}).selectOption('p-alt')
 await p.getByText('Тест просмотра').waitFor()
 await p.getByText('Сравнить',{exact:true}).click()
 await p.locator('.ps-chat textarea').waitFor()
 assert.match(await p.locator('.ps-chat textarea').inputValue(),/get_page alt/)
 await p.setViewportSize({width:390,height:844})
 assert(await p.evaluate(()=>document.documentElement.scrollWidth<=390))
 await p.setViewportSize({width:1510,height:900})
 console.log('PASS split and draft')
 await p.locator('.ps-chat textarea').fill('Фоновая проверка')
 await p.getByRole('button',{name:'В фоне',exact:true}).click()
 const notify=p.getByRole('checkbox',{name:/Telegram/})
 await notify.waitFor()
 const review=p.getByRole('combobox',{name:/Дополнительная проверка/})
 assert.equal(await review.inputValue(),'')
 await review.selectOption('mock')
 await p.getByText(/Выбранному провайдеру/).waitFor()
 assert(!await notify.isChecked())
 await p.getByRole('button',{name:'Запустить в фоне'}).click()
 await p.getByText('Работаю в фоне').waitFor()
 assert.equal(submitted.telegram,false)
 assert.equal(submitted.reviewer,'mock')
 assert.equal(submitted.projectId,'pro')
 assert.match(submitted.requestKey,/^[a-f0-9-]{36}$/)
 await p.goto('http://studio.invalid/projects/pro?item=chat&conversation=job-chat')
 await p.getByText(/Проверка источников/).waitFor()
 const queued=routes['/ai/conversations/job-chat']
 queued.background=null
 queued.messages[1].content='Проверка завершена'
 await p.getByText('Проверка завершена',{exact:true}).waitFor()
 delete routes['/ai/conversations']
 console.log('PASS background submission, reopen, progress and completion')
 await p.getByRole('link',{name:'Поручения',exact:true}).click()
 await p.getByRole('heading',{name:'Мои поручения'}).waitFor()
 await p.getByText(/Требует внимания/).waitFor()
 await p.getByText(/Списано.*1234/).waitFor()
 await p.getByRole('button',{name:/В работе/}).click()
 await p.getByRole('button',{name:'Остановить',exact:true}).click()
 await p.getByText('Здесь пока нет поручений').waitFor()
 await p.getByRole('button',{name:/Готово/}).click()
 await p.getByText('Фоновая проверка',{exact:true}).click()
 await p.getByText('Проверка завершена',{exact:true}).waitFor()
 await p.getByRole('link',{name:'Открыть чат'}).click()
 await p.locator('.ps-chat textarea').waitFor()
 assert(p.url().includes('conversation=job-chat'))
 console.log('PASS job center filter, cost, stop and chat link')
 await p.goto('http://studio.invalid/projects/pro?item=details')
 await p.getByText('Старый план').waitFor()
 await p.getByText('Последние изменения',{exact:true}).click()
 await p.getByText('История задачи').waitFor()
 console.log('PASS page recovery view and changes')
 for(const [language,title,width] of [['ru','Правила проекта',1510],['en','Project rules',390],['be','Правілы праекта',390]]){
   await p.evaluate(language=>localStorage.setItem('sinoutx-language',JSON.stringify({state:{language},version:0})),language)
   await p.setViewportSize({width,height:844})
   await p.goto('http://studio.invalid/assistant/jobs')
   await p.getByRole('heading',{name:{ru:'Мои поручения',en:'My jobs',be:'Мае даручэнні'}[language]}).waitFor()
   await p.getByText('Фоновая проверка',{exact:true}).waitFor()
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   await p.setViewportSize({width,height:820})
   await p.goto('http://studio.invalid/projects/pro?item=details')
   await p.getByTestId('project-brief').locator('button').first().click()
   const dialog=p.getByRole('dialog')
   assert.equal((await dialog.locator('label:has([name=rules])').innerText()).trim(),title)
   const rules=dialog.locator('[name=rules]')
   if(language==='ru'){
     await rules.fill('Compare the two independent estimates')
   }else{
     assert.equal(await rules.inputValue(),'Compare the two independent estimates')
   }
   assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
   await dialog.locator('[type=submit]').click()
   await dialog.waitFor({state:'hidden'})
 }
 await p.evaluate(()=>localStorage.removeItem('sinoutx-language'))
 await p.setViewportSize({width:1510,height:900})
 console.log('PASS project rules in Russian, English and Belarusian on desktop and mobile')
 await p.goto('http://studio.invalid/')
 await p.locator('.home-card').first().click()
 await p.locator('.ps-project').waitFor()
 assert(p.url().endsWith('/projects/pro'))
 console.log('PASS compact dashboard, old widgets, project route, document link')
 await p.goto('http://studio.invalid/')
 await p.locator('a[href="/projects/inbox"]').first().click()
 await p.getByText('Сюда ассистент',{exact:false}).waitFor()
 assert.equal(await p.getByText('Удалить проект',{exact:true}).count(),0)
 await p.goto('http://studio.invalid/files')
 await p.locator('nav button').filter({hasText:'Без проекта · 1'}).first().click()
 await p.getByText('Материалы.pdf',{exact:true}).first().waitFor()
 const list=routes['/workspaces/ws/file-index'].files
 list.push({...list[0],id:'samefile'})
 await p.reload()
 await p.locator('nav button').filter({hasText:'Возможные дубли · 2'}).first().click()
 await p.getByText('Совпадают имя',{exact:false}).first().waitFor()
 assert.equal(await p.locator('.fm-panel').first().getByText('Материалы.pdf',{exact:true}).count(),2)
 console.log('PASS duplicate filter')
 await p.locator('nav button').filter({hasText:'Корзина'}).first().click()
 await p.getByText('Архив рыбалки').waitFor()
 await p.getByText('Восстановить',{exact:true}).click()
 await p.getByText('Корзина пуста').waitFor()
 await p.getByText('Дубли по содержимому').click()
 await p.getByText('Проверить содержимое').click()
 await p.getByText('2 × 555 B').waitFor()
 await p.keyboard.press('Escape')
 await p.getByRole('dialog').waitFor({state:'hidden'})
 await p.locator('.fm-more').first().click()
 await p.locator('.fm-menu').getByText('Версии',{exact:true}).click()
 await p.getByText('Загрузить новую версию',{exact:true}).waitFor()
 console.log('PASS storage, restore, hash scan and version menu')
 console.log('PASS inbox, unassigned file count and file list')
 await p.goto('http://studio.invalid/')
 await p.locator('.home-card').first().waitFor()
 const find=async type=>{
   await p.keyboard.press('Control+k')
   const panel=p.locator('.sx-palette')
   await panel.locator('input').fill('прикормка')
   await panel.getByText(type,{exact:true}).first().click()
   await panel.locator('mark').first().waitFor()
   return panel
 }
 const files=await find('Файлы')
 p.once('dialog',dialog=>dialog.accept())
 await files.getByText('По смыслу',{exact:true}).click()
 await files.getByText('Сравнено по смыслу',{exact:false}).waitFor()
 await files.getByText('Материалы.pdf').click()
 await p.locator('iframe').first().waitFor()
 await p.goto('http://studio.invalid/')
 await p.locator('.home-card').first().waitFor()
 const chats=await find('Чаты')
 await chats.getByText('Архив переписки').click()
 await p.getByRole('button',{name:'В правила проекта'}).first().click()
 const ruleEditor=p.getByRole('dialog').locator('textarea')
 assert.equal(await ruleEditor.inputValue(),'Compare the two independent estimates\nСтарый вопрос')
 await ruleEditor.fill('Use only signed estimates')
 await p.getByRole('dialog').getByRole('button',{name:'Сохранить'}).click()
 await ruleEditor.waitFor({state:'hidden'})
 assert.equal(routes[root+'/brief'].brief.rules,'Use only signed estimates')
 console.log('PASS project correction review and explicit save')
 await p.getByText('Ответ из истории').waitFor()
 const general=await find('Чаты')
 await general.getByText('Общая переписка').click()
 await p.getByText('Общий ответ').waitFor()
 console.log('PASS Ctrl+K, snippets, semantic action, unassigned file and both chat routes')
 routes['/office/status']={enabled:true}
 routes[root+'/files']=[{id:'sample',filename:'Demo.docx',size:200,mimeType:'application/octet-stream',createdAt:project.updatedAt}]
 routes['/office/session/sample']={base:'http://studio.invalid',settings:{document:{key:'key1'}}}
 routes['/office/history/sample']={key:'key1',versions:[]}
 await p.route('**/web-apps/apps/api/documents/api.js',r=>r.fulfill({contentType:'application/javascript',
   body:'window.DocsAPI={DocEditor:function(id,opt){this.destroyEditor=()=>{};opt.events.onDocumentReady()}}'}))
 let applied=false
 await p.route('**/api/v1/office/agent/sample',r=>{
   const data=r.request().postDataJSON()
   if(data.instruction)return r.fulfill({json:{token:'signed',partial:false,changes:[{id:0,location:'¶ 1',before:'Alpha',after:'Bravo'}]}})
   applied=data.key==='key1'&&data.token==='signed'&&data.changes[0].after==='Bravo'
   routes['/office/history/sample']={key:'key2',versions:[{id:'old',createdAt:project.updatedAt,size:200}]}
   return r.fulfill({json:{key:'key2'}})
 })
 let comparisons=0
 await p.route('**/api/v1/projects/pro/connections/suggest',r=>{
   comparisons++
   assert.deepEqual(r.request().postDataJSON(),{type:'file',itemId:'sample'})
   return r.fulfill({json:{mode:'semantic',compared:4,partial:false,
     items:[{type:'page',id:'doc',title:'План сезона',excerpt:'Итоги весеннего тура'}]}})
 })
 await p.route('**/api/v1/projects/pro/connections/confirm',r=>{
   assert.deepEqual(r.request().postDataJSON(),{source:{type:'file',id:'sample'},target:{type:'page',id:'doc'}})
   routes[root+'/connections'].items.push({id:'doc',type:'page',title:'План сезона',relation:'related'})
   return r.fulfill({json:{created:true,linkId:'link1'}})
 })
 await p.route('**/api/v1/projects/pro/connections/link1',r=>{
   assert.equal(r.request().method(),'DELETE')
   routes[root+'/connections'].items.pop()
   return r.fulfill({status:204})
 })
 let checkedPair=false
 await p.route('**/api/v1/projects/pro/connections/review*',r=>{
   if(r.request().method()==='POST'){
     const body=r.request().postDataJSON()
     assert.deepEqual(body.items,[{linkId:'pair1',token:'version1'}])
     checkedPair=!body.undo
     return r.fulfill({json:{batch:'batch1'}})
   }
   return r.fulfill({json:{items:[{key:'p-doc',linkId:'pair1',token:'version1',title:'Смета',comparable:true,
     status:checkedPair?'reviewed':'changed',differences:[{label:'Бюджет',number:'125',other:'180',unit:'BYN'}]}]}})
 })
 routes[root+'/connections']={subject:{title:'Demo.docx'},items:[
   {type:'task',id:'check',relation:'dependent',title:'Сверить расчёт'},
   {type:'decision',id:'policy',relation:'decision',title:'Бюджет согласован',via:'План'}],partial:false}
 await p.goto('http://studio.invalid/projects/pro?item=f-sample')
 await p.locator('.ps-path').getByRole('button',{name:'Связи',exact:true}).click()
 await p.getByText('Решение · через План').waitFor()
 assert.equal(await p.getByText('Сверить расчёт').getAttribute('href'),root+'?item=tasks&taskId=check')
 await p.getByRole('button',{name:'Сверить документы'}).click()
 await p.getByText('Бюджет · 125 BYN ↔ 180 BYN').waitFor()
 await p.getByRole('checkbox',{name:'Я проверил эту пару'}).check()
 await p.getByRole('button',{name:/Подтвердить проверку/}).click()
 await p.getByText('Проверено',{exact:true}).waitFor()
 assert(checkedPair)
 await p.getByRole('button',{name:'Отменить последнюю отметку'}).click()
 await p.getByText('Версия изменилась',{exact:true}).waitFor()
 assert(!checkedPair)
 await p.getByRole('button',{name:'Скрыть сверку'}).click()
 console.log('PASS linked material review, confirmation and undo')
 assert.equal(comparisons,0)
 await p.getByRole('button',{name:'Найти похожие'}).click()
 await p.getByText('Итоги весеннего тура').waitFor()
 assert.equal(comparisons,1)
 assert.equal(await p.getByRole('link',{name:/План сезона.*Итоги/}).getAttribute('href'),root+'?item=p-doc')
 const linksDialog=p.getByRole('dialog')
 await linksDialog.getByRole('button',{name:'Связать',exact:true}).click()
 await linksDialog.locator('li').getByText('План сезона').waitFor()
 await linksDialog.getByRole('button',{name:'Отменить',exact:true}).click()
 await linksDialog.locator('li').getByText('План сезона').waitFor({state:'hidden'})
 await p.getByText('Итоги весеннего тура').waitFor()
 assert.equal(comparisons,1)
 console.log('PASS confirm and undo without repeating comparison')
 await p.keyboard.press('Escape')
 await p.getByText('Сверить расчёт').waitFor({state:'hidden'})
 console.log('PASS material connections, task deep link and indirect decision')

 await p.getByRole('button',{name:'Правки с ИИ'}).click()
 await p.getByPlaceholder('Что изменить в файле?').fill('Alpha → Bravo')
 await p.getByRole('button',{name:'Показать изменения'}).click()
 await p.getByText('Станет',{exact:true}).waitFor()
 assert(!applied)
 await p.getByRole('button',{name:'Отклонить'}).click()
 assert(!applied)
 await p.getByRole('button',{name:'Показать изменения'}).click()
 await p.getByRole('button',{name:/Применить изменения/}).click()
 await p.getByText(/Изменения сохранены/).waitFor()
 assert(applied)
 console.log('PASS Office agent preview, discard and explicit apply')
 routes[root+'/files'].push({...routes[root+'/files'][0],id:'totals',filename:'Totals.xlsx'})
 routes['/office/history/totals']={key:'sheet',versions:[]}
 let chosen
 await p.route('**/api/v1/office/agent/totals',r=>{
   const data=r.request().postDataJSON()
   if(data.instruction)return r.fulfill({json:{token:'sheet-token',partial:false,changes:[
     {id:4,location:'Totals!A1',before:'12',after:'20'},
     {id:8,location:'Totals!A2',before:'15',after:'25'}]}})
   chosen=data
   return r.fulfill({json:{key:'sheet-next'}})
 })
 await p.goto('http://studio.invalid/projects/pro?item=chat')
 const officeComposer=p.locator('.ps-chat textarea')
 await officeComposer.fill('Update totals')
 const editFile=p.getByRole('button',{name:'Правки в файле'})
 await editFile.click()
 const editDialog=p.getByRole('dialog')
 await editDialog.getByRole('searchbox').fill('totals')
 await editDialog.getByRole('button',{name:/Totals.xlsx/}).click()
 assert.equal(await editDialog.locator('textarea').inputValue(),'Update totals')
 await p.keyboard.press('Escape')
 await editDialog.waitFor({state:'hidden'})
 assert.equal(await officeComposer.inputValue(),'Update totals')
 await editFile.click()
 await editDialog.getByRole('button',{name:/Totals.xlsx/}).click()
 await editDialog.getByRole('button',{name:'Показать изменения'}).click()
 await editDialog.getByRole('checkbox',{name:'Totals!A1'}).uncheck()
 const secondChange=editDialog.getByRole('checkbox',{name:'Totals!A2'})
 await secondChange.uncheck()
 const submitChanges=editDialog.getByRole('button',{name:/Применить изменения/})
 assert(await submitChanges.isDisabled())
 await secondChange.check()
 await submitChanges.click()
 await editDialog.getByText(/Изменения сохранены/).waitFor()
 assert.deepEqual(chosen.selected,[8])
 assert.equal(chosen.changes.length,2)
 assert.equal(chosen.token,'sheet-token')
 await editDialog.getByRole('button',{name:'Вернуться в чат'}).click()
 assert.equal(await officeComposer.inputValue(),'')
 console.log('PASS project chat file picker, draft retention and selective Office approval')
 const recent=p.getByText(/Недавно открытые материалы/)
 await recent.click()
 await p.locator('.ps-chat details').getByText('Demo.docx',{exact:true}).waitFor()
 const reads=[{key:'f-sample',version:'v1',offset:10,end:42,complete:false},
   {key:'f-missing',version:'v1',offset:0,end:44,complete:true}]
 let chatContext
 await p.route('**/api/v1/ai/chat',r=>{
   chatContext=r.request().postDataJSON().context
   const events=[{type:'conversation',text:'suggested'},{type:'text',text:'Предлагаю документ'},
     {type:'project_reads',text:JSON.stringify(reads)},{type:'office_suggestion',text:'sample'},{type:'done'}]
   return r.fulfill({contentType:'text/event-stream',body:events.map(ev=>'data: '+JSON.stringify(ev)+'\n\n').join('')})
 })
 await officeComposer.fill('Update the letter')
 await officeComposer.press('Enter')
 const suggested=p.getByRole('button',{name:/Проверить правки.*Demo.docx/})
 await suggested.waitFor()
 const readSummary=p.getByText('Прочитанные материалы · 1',{exact:true})
 await readSummary.click()
 await p.getByText('Частично · последний фрагмент 11–42').waitFor()
 assert(chatContext.recentMaterials.includes('f-sample'))
 assert(chatContext.officeSuggestions)
 await officeComposer.fill('Another draft')
 await suggested.click()
 assert.equal(await editDialog.locator('textarea').inputValue(),'Update the letter')
 await p.keyboard.press('Escape')
 assert.equal(await officeComposer.inputValue(),'Another draft')
 await p.getByRole('button',{name:'Очистить список',exact:true}).click()
 await recent.waitFor({state:'hidden'})
 routes['/ai/conversations/suggested']={workspaceId:'ws',projectId:'pro',id:'suggested',messages:[
   {id:'question',role:'user',content:'Update the letter'},
   {id:'reply',role:'assistant',content:'Предлагаю документ',toolCalls:[{name:'project_reads',status:'done',reads},{name:'suggest_office_edit',status:'done',attachmentId:'sample'}]}]}
 await p.goto('http://studio.invalid/projects/pro?item=chat&conversation=suggested')
 await suggested.waitFor()
 assert.equal(await recent.count(),0)
 console.log('PASS recent files, clear, live and restored Office suggestion')
 await readSummary.click()
 await p.getByText('Частично · последний фрагмент 11–42').click()
 await p.waitForURL('**/projects/pro?item=f-sample')
 console.log('PASS live, restored and actionable source receipts')
 routes[root+'/tasks/analytics']={byStatus:[],byPriority:[],overdue:0}
 routes[root+'/automations/reviews']=[{id:'review',createdAt:project.updatedAt,reviewedAt:null,
   page:{id:'doc',title:'Черновик договора'},rule:{name:'Сверка',trigger:'page_updated'}}]
 routes[root+'/automations/history']=[{id:'run',action:'automation_applied',newValue:'Метка команды',
   createdAt:project.updatedAt,task:{id:'t',title:'Проверить снасти'}}]
 routes['/tasks']={items:[],total:0}
 await p.goto('http://studio.invalid/projects/pro?item=tasks')
 await p.locator('button[title="Автоматизация"]').click()
 await p.getByText('Последние срабатывания').click()
 await p.getByText('Выполнено · Метка команды').waitFor()
 await p.getByRole('button',{name:'Новое правило'}).click()
 const rules=p.getByRole('dialog')
 await rules.locator('select').nth(2).selectOption('add_tag')
 await rules.getByPlaceholder('Значение').fill('Команда')
 await rules.locator('select').nth(2).selectOption('send_notification')
 assert.equal(await rules.getByPlaceholder('Значение').inputValue(),'')
 assert.equal(await rules.getByRole('link',{name:/Черновик договора/}).getAttribute('href'),root+'?item=p-doc')
 const beforeReview=submitted
 p.once('dialog',d=>d.dismiss())
 await rules.getByRole('button',{name:'Проверить с ИИ'}).click()
 assert.equal(submitted,beforeReview)
 p.once('dialog',d=>d.accept())
 await rules.getByRole('button',{name:'Проверить с ИИ'}).click()
 await rules.getByRole('link',{name:/Открыть проверку/}).waitFor()
 assert.equal(submitted.reviewId,'review')
 assert.equal(submitted.pageId,'doc')
 assert.equal(submitted.projectId,'pro')
 await rules.locator('select').first().selectOption('file_added')
 assert.equal(await rules.locator('select').last().inputValue(),'request_review')
 assert.equal(await rules.locator('select').last().locator('option').count(),1)
 await rules.locator('select').first().selectOption('task_created')
 assert.equal(await rules.locator('select').nth(1).inputValue(),'set_priority')
 console.log('PASS automation history, tag, notification, document review links and valid actions')
 assert.deepEqual(errors,[])
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await browser?.close();})

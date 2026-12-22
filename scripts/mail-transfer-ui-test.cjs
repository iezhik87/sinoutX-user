// Run from repository root after building packages/frontend. No live API or mailbox.
const { chromium } = require('@playwright/test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const user = { id:'demo', name:'Demo', email:'demo@example.invalid', createdAt:'2023-01-01' }
const ws = {id:'ws',name:'Studio',memberRole:'OWNER'}
const project = {id:'pro',name:'Demo project',workspaceId:ws.id,status:'ACTIVE'}
const row = {id:'abc',subject:'Trip report',from:'from@example.invalid',to:user.email,time:1700000000000,
  body:'Sensitive text',attachments:[{name:'notes.txt',size:3}]}
const routes = {
  '/auth/me':user, '/workspaces':[ws], '/config':{cloud:false},
  '/workspaces/ws/projects':[project,{...project,id:'old',status:'ARCHIVED'},{...project,id:'system',isSystem:true}],
  '/mail/accounts':{accounts:[{id:'box',address:user.email,provider:'gmail'}],configured:true},
  '/mail/list':{messages:[row]}, '/mail/read':row,
}
async function main() {
  const browser = await chromium.launch({channel:process.env.STUDIO_BROWSER || undefined})
  try {
    const p = await browser.newPage({serviceWorkers:'block',viewport:{width:1280,height:800},timezoneId:'Europe/Minsk'})
    p.setDefaultTimeout(6000)
    await p.addInitScript(({user,ws})=>{
      window.WebSocket=class {close(){}}
      const language=new URLSearchParams(location.search).get('lang')
      for (const [k,state] of Object.entries({auth:{user,isAuthenticated:true,token:'fake'},
        workspace:{currentWorkspaceId:ws.id},language:{language}}))
        localStorage.setItem('sinoutx-'+k,JSON.stringify({state,version:0}))
    },{user,ws})
    const errors=[],writes=[],calls=[]
    p.on('pageerror',e=>errors.push(e.message))
    await p.route('**/*',r=>{
      const req=r.request(), url=new URL(req.url())
      if(url.origin!=='http://mail.invalid')return r.abort()
      if(url.pathname.startsWith('/api/v1/')){
        const key=url.pathname.slice(7)
        calls.push([key,req.postData()||''])
        if(key==='/mail/read' && req.postDataJSON().file===0)return r.fulfill({json:{data:'YWJj'}})
        if(['/events','/pages','/tasks','/upload'].includes(key)&&req.method()==='POST'){
          writes.push({key,data:key==='/upload'?req.postDataBuffer().toString():req.postDataJSON(),url})
          return r.fulfill({json:{id:'created'}})
        }
        return r.fulfill({json:routes[key]??[]})
      }
      const file='packages/frontend/dist'+(/^\/assets\/[\w.-]+$/.test(url.pathname)?url.pathname:'/index.html')
      return fs.existsSync(file)?r.fulfill({path:file}):r.abort()
    })
    const button=name=>p.getByRole('button',{name,exact:true})
    const modal=p.locator('dialog[open]')
    const show=async(lang,width)=>{
      await p.setViewportSize({width,height:820})
      await p.goto('http://mail.invalid/mail?lang='+lang)
      await p.getByText(row.subject,{exact:true}).first().click()
    }
    await show('en',1280)
    for(const [i,label] of ['Create task','Add event','Save as page','Save attachment'].entries()){
      await button('Use email').click()
      await button(label).click()
      const target=modal.locator('select').first()
      await target.locator('option[value=pro]').waitFor({state:'attached'})
      assert.equal(await target.locator('option').count(),2)
      assert.equal(await target.inputValue(),'')
      assert.equal(await button(label).isDisabled(),true)
      await target.selectOption('pro')
      if(i===3)await modal.locator('select').last().selectOption('0')
      else await modal.locator('textarea').fill('Reviewed copy')
      if(i===1){
        await modal.locator('input[type=datetime-local]').first().fill('2027-02-01T10:30')
        await modal.locator('input[type=datetime-local]').last().fill('2027-02-01T11:30')
      }
      assert.equal(writes.length,i)
      await button(label).click()
      await modal.waitFor({state:'hidden'})
      const {key,data,url}=writes[i]
      assert.equal(key,['/tasks','/events','/pages','/upload'][i])
      assert.ok(!JSON.stringify(data).includes(row.body))
      if(i===3){
        assert.equal(url.searchParams.get('projectId'),'pro')
        assert.equal(url.searchParams.get('workspaceId'),'ws')
        assert.match(data,/notes.txt/)
        assert.match(data,/abc/)
      }else{
        assert.equal(data.projectId,'pro')
        assert.ok(JSON.stringify(data).includes('Reviewed copy'))
        if(i===1)assert.equal(data.startAt,'2027-02-01T07:30:00.000Z')
      }
    }
    for(const [lang,label,width] of [['ru','Использовать письмо',320],['be','Выкарыстаць ліст',390]]){
      await show(lang,width)
      await button(label).click()
      assert.equal(await modal.evaluate(el=>el.scrollWidth-el.clientWidth),0)
      await p.keyboard.press('Escape')
      assert.equal(writes.length,4)
    }
    ws.memberRole='VIEWER'
    await show('en',1280)
    await button('Use email').click()
    await button('Create task').click()
    await modal.getByText('No writable projects available.').waitFor()
    assert.ok(await button('Create task').isDisabled())
    await modal.getByRole('button',{name:'Back'}).click()
    await button('Open draft in chat').click()
    await modal.locator('textarea').fill('Selected excerpt for assistant')
    await button('Open draft in chat').click()
    await p.waitForURL('**/assistant')
    await p.waitForFunction(()=>[...document.querySelectorAll('textarea')].some(el=>el.value.includes('Selected excerpt for assistant')))
    assert.ok(!calls.some(([,body])=>body.includes('Selected excerpt for assistant')||body.includes(row.body)))
    assert.deepEqual(errors,[])
    console.log('PASS private mail preview, tasks, events, pages, files, viewer restrictions and unsent chat draft')
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})

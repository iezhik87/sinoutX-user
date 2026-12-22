// Only a disposable local database, initialized with prisma db push.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'
import { createServer } from 'node:http'

async function main() {
  const dsn = process.env.PLANNING_TEST_DATABASE_URL
  if (!dsn) throw new Error('PLANNING_TEST_DATABASE_URL required')
  const url = new URL(dsn)
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !/^\/sinout_planning_test_[a-z0-9_]+$/.test(url.pathname)) throw new Error('Refusing non-local/non-disposable database')
  Object.assign(process.env, { DATABASE_URL: dsn, MEILI_KEY: 'test', MINIO_PASSWORD: 'test', JWT_SECRET: 'test-key-with-at-least-thirty-two-characters', ENCRYPTION_KEY: 'test-encryption-key' })
  const { redisPub } = await import('../packages/backend/src/lib/redis.js')
  // No external notifications/Redis/network in this test.
  const published: {channel:string;event:Record<string,string>}[]=[]
  redisPub.publish = async (channel,message) => {
    published.push({channel:String(channel),event:JSON.parse(String(message))})
    return 1
  }
  const { TaskService } = await import('../packages/backend/src/modules/task/task.service.js')
  const { CalendarService } = await import('../packages/backend/src/modules/calendar/calendar.service.js')
  const { getAgenda } = await import('../packages/backend/src/modules/calendar/agenda.service.js')
  const { advanceRecurringTask, advanceRecurringEvent, changeException } = await import('../packages/backend/src/lib/planning-recurring.js')
  const { createTaskSchema, listTasksQuerySchema } = await import('../packages/backend/src/modules/task/task.schema.js')
  const { createEventSchema } = await import('../packages/backend/src/modules/calendar/calendar.schema.js')
  const db = new PrismaClient({ datasources: { db: { url: dsn } } })
  try {
    // Exercise the actual additive migration on legacy rows, not only db push.
    const ws = await db.workspace.create({ data: { name: 'Planning regression' } })
    const p = await db.project.create({ data: { workspaceId: ws.id, name: 'Test' } })
    const legacy = await db.task.create({ data: { projectId: p.id, title: 'Legacy' } })
    for (const table of ['tasks', 'calendar_events']) await db.$executeRawUnsafe(`ALTER TABLE ${table} DROP COLUMN recurrence_anchor_at, DROP COLUMN time_zone`)
    const migration = readFileSync(new URL('../packages/backend/prisma/migrations/20261213090000_planning_recurrence_anchor/migration.sql', import.meta.url), 'utf8')
    for (const sql of migration.split(';').map(s => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(sql)
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: legacy.id } })).title, 'Legacy')
    const seed = await db.task.create({data:{projectId:p.id,title:'Legacy monthly',isRecurring:true,recurrenceRule:'monthly',dueDate:new Date('2026-10-15Z')}})
    await db.$executeRawUnsafe('ALTER TABLE tasks DROP COLUMN recurrence_series_id')
    const seriesMigration = readFileSync(new URL('../packages/backend/prisma/migrations/20261215220000_task_series/migration.sql', import.meta.url), 'utf8')
    for (const sql of seriesMigration.split(';').map(s => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(sql)
    assert.equal((await db.task.findUniqueOrThrow({where:{id:seed.id}})).recurrenceSeriesId,seed.id)
    console.log('PASS migration preserves existing records')
    const tasks = new TaskService(db), events = new CalendarService(db)
    const makeTask = (data: object) => tasks.create(createTaskSchema.parse({ projectId: p.id, title: 'Task', ...data }))
    const task = await makeTask({ title: 'Time preserved', startDate: '2026-12-14T07:00:00Z', dueDate: '2026-12-14T09:00:00Z', reminderAt: ['2026-12-14T08:00:00Z', '2026-12-14T08:30:00Z'], timeZone: 'Europe/Minsk' })
    await tasks.update(task.id, { moveDays: 1 })
    let updated = await db.task.findUniqueOrThrow({ where: { id: task.id } })
    assert.equal(updated.dueDate?.toISOString(), '2026-12-15T09:00:00.000Z')
    assert.deepEqual(updated.reminderAt.map(d => d.toISOString()), ['2026-12-15T08:00:00.000Z', '2026-12-15T08:30:00.000Z'])
    await assert.rejects(tasks.update(task.id, { dueDate: '2026-12-01T09:00:00Z' }))
    await tasks.update(task.id, { status: 'DONE' })
    const query = listTasksQuerySchema.parse({ projectId: p.id })
    assert.ok(!(await tasks.list(query)).items.some(t => t.id === task.id))
    assert.ok((await tasks.list({ ...query, includeClosed: true })).items.some(t => t.id === task.id))
    assert.ok((await tasks.list({ ...query, status: 'DONE' })).items.some(t => t.id === task.id))
    const opts = { workspaceId: ws.id, from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z', timeZone: 'Europe/Minsk' }
    assert.ok(!(await getAgenda(db, opts)).items.some(i => i.entityId === task.id))
    const history = await getAgenda(db, { ...opts, includeClosed: true })
    assert.equal(history.items.filter(i => i.entityId === task.id && i.kind === 'task').length, 1)
    assert.equal(history.items.filter(i => i.entityId === task.id && i.kind === 'reminder').length, 0)
    await tasks.delete(legacy.id)
    await assert.rejects(tasks.update(legacy.id, { status: 'TODO' }))
    console.log('PASS active/default/history filters, deleted guard, multiple reminders shift atomically, invalid date rollback')
    const bill = {title:'Gas',isRecurring:true,recurrenceRule:'monthly',timeZone:'Europe/Minsk'}
    const dates = ['2026-12-15T00:00:00Z','2026-12-14T21:00:00Z']
    const concurrent = await Promise.allSettled(Array.from({length:6},(_,i)=>makeTask({...bill,dueDate:dates[i%2]})))
    assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1)
    assert.ok(concurrent.every(r=>r.status==='fulfilled'||r.reason.statusCode===409))
    const timed = await makeTask({...bill,dueDate:'2026-12-15T08:00:00Z'})
    await assert.rejects(tasks.update(timed.id,{dueDate:dates[0]}),{statusCode:409})
    const existing = await makeTask({...bill,title:'Electricity',dueDate:dates[0]})
    const previous = await makeTask({...bill,title:'Electricity',dueDate:'2026-11-14T21:00:00Z',status:'DONE'})
    const reused = await db.$transaction(tx=>advanceRecurringTask(tx,previous.id,new Date('2026-12-13Z')))
    assert.equal(reused?.id,existing.id)
    assert.equal(reused?.created,false)
    assert.equal(await db.task.count({where:{projectId:p.id,title:'Electricity',isRecurring:true}}),1)
    console.log('PASS UTC/local midnight concurrency, distinct timed task, move conflict and next period reuse')
    const recurring = await makeTask({ title: 'Month end', dueDate: '2026-01-31T09:00:00Z', isRecurring: true, recurrenceRule: 'monthly', reminderAt: ['2026-01-31T08:00:00Z'] })
    await assert.rejects(tasks.update(recurring.id, { recurrenceRule: null }))
    await db.task.update({ where: { id: recurring.id }, data: { status: 'DONE' } })
    const advanced = await Promise.all(Array.from({ length: 8 }, () => db.$transaction(tx => advanceRecurringTask(tx, recurring.id, new Date('2026-02-01Z')))))
    assert.equal(advanced.filter(Boolean).length, 1)
    const feb = advanced.find(Boolean)!
    assert.ok(recurring.recurrenceSeriesId)
    assert.equal(feb.created,true)
    await assert.rejects(tasks.update(recurring.id,{status:"TODO",isRecurring:true}),{statusCode:409})
    assert.equal(feb.recurrenceSeriesId, recurring.recurrenceSeriesId)
    assert.equal(feb.dueDate?.toISOString(), '2026-02-28T09:00:00.000Z')
    await tasks.update(feb.id, { dueDate: feb.dueDate!.toISOString(), recurrenceRule: 'monthly', title: 'Month end' })
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: feb.id } })).recurrenceAnchorAt?.toISOString(), '2026-01-31T09:00:00.000Z')
    await db.task.update({ where: { id: feb.id }, data: { status: 'DONE' } })
    const mar = await db.$transaction(tx => advanceRecurringTask(tx, feb.id, new Date('2026-03-01Z')))
    assert.equal(mar?.recurrenceSeriesId, recurring.recurrenceSeriesId)
    assert.equal(mar?.dueDate?.toISOString(), '2026-03-31T09:00:00.000Z')
    const rollback = await makeTask({ title: 'Rollback', dueDate: '2026-01-01T09:00:00Z', status: 'DONE', isRecurring: true, recurrenceRule: 'daily' })
    await assert.rejects(db.$transaction(async tx => { await advanceRecurringTask(tx, rollback.id, new Date('2026-01-02Z')); throw new Error('simulated crash') }))
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: rollback.id } })).isRecurring, true)
    assert.equal(await db.task.count({ where: { projectId: p.id, title: 'Rollback' } }), 1)
    console.log('PASS 8 concurrent recurrence claims create exactly one task, preserve Jan31 anchor and roll back on failure')
    const event = await events.create(createEventSchema.parse({ projectId: p.id, title: 'Recurring event', startAt: '2026-01-31T09:00:00Z', endAt: '2026-01-31T10:00:00Z', isRecurring: true, recurrenceRule: 'monthly', reminderAt: ['2026-01-31T08:00:00Z'] }))
    await assert.rejects(events.update(event.id, { recurrenceRule: null }))
    // An unrelated one-off may have the exact same title and start as the next slot.
    const independent = await events.create(createEventSchema.parse({
      projectId: p.id, title: event.title, startAt: '2026-02-28T09:00:00Z', location: 'Other room',
    }))
    const result = await Promise.all(Array.from({ length: 8 }, () => advanceRecurringEvent(db, event.id, new Date('2026-02-01Z'))))
    assert.equal(result.filter(Boolean).length, 1)
    assert.equal(await db.calendarEvent.count({ where: { projectId: p.id, isRecurring: true } }), 1)
    const future = result.find(Boolean)!
    assert.notEqual(future.id, independent.id)
    assert.equal(future.startAt.getTime(), independent.startAt.getTime())
    assert.equal((await db.calendarEvent.findUniqueOrThrow({where:{id:independent.id}})).isRecurring,false)
    console.log('PASS concurrent series advancement preserves unrelated same-time event')
    await events.update(future.id, { moveDays: 1 })
    const moved = await db.calendarEvent.findUniqueOrThrow({ where: { id: future.id } })
    assert.equal(moved.endAt?.getTime()! - moved.startAt.getTime(), 3600000)
    assert.equal(moved.startAt.getTime() - moved.reminderAt[0].getTime(), 3600000)
    await events.update(future.id, { endAt: null })
    assert.equal((await db.calendarEvent.findUniqueOrThrow({ where: { id: future.id } })).endAt, null)
    for(const kind of ['task','event'] as const){
      const common={title:'Skip '+kind,isRecurring:true,recurrenceRule:'monthly',reminderAt:['2027-01-31T08:00:00Z']}
      const base='2027-01-31T09:00:00Z'
      const {id}=kind==='task'?await makeTask({...common,dueDate:base,startDate:'2027-01-31T08:30:00Z'}):
        await events.create(createEventSchema.parse({...common,projectId:p.id,startAt:base}))
      const skip=(date:string,omit=true)=>changeException(db,kind,id,p.id,new Date(date),omit)
      const feb='2027-02-28T09:00:00.000Z'
      assert.equal(await skip(base),false)
      assert.equal(await skip('2027-02-27T09:00:00Z'),false)
      assert.equal(await changeException(db,kind,id,'wrong',new Date(feb),true),false)
      await Promise.all([skip(feb),skip(feb),skip('2027-04-30T09:00:00Z')])
      const february=()=>getAgenda(db,{...opts,from:'2027-02-01T00:00:00Z',to:'2027-03-01T00:00:00Z'})
      const hidden=await february()
      assert.equal(hidden.items.filter(x=>x.entityId===id).length,0)
      assert.deepEqual(hidden.skipped.filter(x=>x.entityId===id).map(x=>x.occurrenceAt),[feb])
      await skip(feb,false)
      assert.equal((await february()).items.filter(x=>x.entityId===id).length,2)
      await skip(feb)
      const after=new Date('2027-02-01Z')
      if(kind==='task')await db.task.update({where:{id},data:{status:'DONE'}})
      const next=kind==='task'?await db.$transaction(tx=>advanceRecurringTask(tx,id,after)):await advanceRecurringEvent(db,id,after)
      assert(next)
      const saved=kind==='task'?await db.task.findUniqueOrThrow({where:{id:next.id}}):await db.calendarEvent.findUniqueOrThrow({where:{id:next.id}})
      assert.equal(saved.reminderAt[0].toISOString(),'2027-03-31T08:00:00.000Z')
      assert.deepEqual(saved.recurrenceExcluded,[new Date('2027-04-30T09:00:00Z')])
    }
    console.log('PASS task and event exceptions, concurrent skips, restore, reminders and month-end advancement')
    const {calendarRoutes}=await import('../packages/backend/src/modules/calendar/calendar.routes.js')
    const {default:fastify}=await import('fastify')
    const app=fastify()
    const member=await db.user.create({data:{name:'Calendar test',email:ws.id+'@example.invalid',passwordHash:'fixture'}})
    const membership=await db.workspaceMember.create({data:{workspaceId:ws.id,userId:member.id,role:'VIEWER'}})
    app.addHook('onRequest',async req=>{Object.assign(req,{authUser:{id:member.id}})})
    await calendarRoutes(app,db)
    for(const entityType of ['event','task'] as const){
      const common={title:'Sync '+entityType,isRecurring:true,recurrenceRule:'weekly'}
      const date='2028-02-01T13:00:00Z'
      const entity=entityType==='task'?await makeTask({...common,dueDate:date}):
        await events.create(createEventSchema.parse({...common,projectId:p.id,startAt:date}))
      const edit=(skip:boolean)=>app.inject({method:'POST',url:'/calendar/exception',
        payload:{projectId:p.id,entityId:entity.id,entityType,skip,occurrenceAt:'2028-02-08T13:00:00Z'}})
      published.length=0
      assert.equal((await edit(true)).statusCode,403)
      assert.equal(published.length,0)
      await db.workspaceMember.update({where:{id:membership.id},data:{role:'MEMBER'}})
      for(const skip of [true,true,false])assert.equal((await edit(skip)).statusCode,200)
      assert.equal(published.length,2)
      for(const notice of published){
        assert.equal(notice.channel,'sinoutx:ws:'+ws.id)
        assert.deepEqual(notice.event,{type:entityType+'.updated',workspaceId:ws.id,projectId:p.id,[entityType+'Id']:entity.id})
      }
      await db.workspaceMember.update({where:{id:membership.id},data:{role:'VIEWER'}})
    }
    await app.close()
    await db.user.delete({where:{id:member.id}})
    console.log('PASS authenticated calendar change notifications, viewer guard, no duplicate broadcasts')
    const reminder = await makeTask({ title: 'Reminder without deadline', reminderAt: ['2026-12-15T12:00:00Z'] })
    const agenda = await getAgenda(db, opts)
    assert.equal(agenda.items.filter(i => i.entityId === reminder.id && i.kind === 'reminder').length, 1)
    const otherWs = await db.workspace.create({ data: { name: 'Other' } })
    const otherProject = await db.project.create({ data: { workspaceId: otherWs.id, name: 'Other project' } })
    await db.task.create({ data: { projectId: otherProject.id, title: 'Private', dueDate: new Date('2026-12-15Z') } })
    assert.ok(!(await getAgenda(db, opts)).items.some(i => i.title === 'Private'))
    assert.equal((await getAgenda(db, { ...opts, projectId: otherProject.id })).items.length, 0)
    console.log('PASS calendar recurrence claims, duration/reminders on move, nullable end, standalone reminders and workspace isolation')
    const { taskMenu, taskLanguage, telegramCommandMenus, isTaskListCommand } = await import('../packages/backend/src/modules/integration/telegram-task-menu.js')
    const yesterday = new Date(Date.now() - 86400000).toISOString()
    const weekly = await makeTask({ title: 'Telegram weekly', dueDate: yesterday, isRecurring: true, recurrenceRule: 'weekly' })
    const attempts = await Promise.allSettled([tasks.completeOpen(weekly.id, ws.id), tasks.completeOpen(weekly.id, ws.id)])
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
    const completed = attempts.find(r => r.status === 'fulfilled')
    assert.ok(completed?.status === 'fulfilled' && completed.value.nextDue)
    assert.equal(await db.task.count({ where: { projectId: p.id, title: 'Telegram weekly', status: 'TODO' } }), 1)
    const menu = await taskMenu(db, ws.id, 'next', 0, 'Europe/Minsk')
    assert.ok(menu.text.includes('Telegram weekly'))
    assert.ok(!JSON.stringify(menu.reply_markup).includes(weekly.id))
    await assert.rejects(tasks.completeOpen(weekly.id, otherWs.id))
    const discarded = await db.project.create({ data: { workspaceId: ws.id, name: 'Discarded' } })
    const removed = await makeTask({ projectId: discarded.id, title: 'Trash only' })
    await db.project.update({ where: { id: discarded.id }, data: { trashedAt: new Date() } })
    await assert.rejects(tasks.completeOpen(removed.id, ws.id), { statusCode: 409 })
    assert.equal((await db.task.findUniqueOrThrow({where:{id:removed.id}})).status, 'TODO')
    for (const [code, command, heading] of [
      ['ru-RU', 'Мои задачи', 'Без срока'], ['en-GB', 'My tasks', 'No due date'], ['be-BY', 'Мае задачы', 'Без тэрміну'],
    ]) {
      assert.ok(isTaskListCommand('📋 ' + command))
      const lang = taskLanguage({ language_code: code })
      const commands = telegramCommandMenus.find(menu => (menu.language_code ?? 'ru') === lang)?.commands
      assert.equal(commands?.find(c => c.command === 'tasks')?.description, '📋 ' + command)
      const list = await taskMenu(db, ws.id, 'later', 0, 'Europe/Minsk', undefined, lang)
      assert.ok(list.text.startsWith(heading))
      assert.ok(!list.text.includes('Trash only'))
      const upcoming = await taskMenu(db, ws.id, 'next', 0, 'Europe/Minsk', undefined, lang)
      assert.ok(upcoming.text.includes('Telegram weekly'))
      assert.deepEqual(upcoming.reply_markup.inline_keyboard.map(row => row.map(b => b.callback_data)),
        menu.reply_markup.inline_keyboard.map(row => row.map(b => b.callback_data)))
    }
    assert.ok(isTaskListCommand('/tasks@sinout_bot'))
    assert.equal(taskLanguage(undefined), 'ru')
    assert.equal(isTaskListCommand('my tasks for next month'), false)
    console.log('PASS Telegram menu and duplicate completion return one real next deadline')
    const monthly = await makeTask({ title: 'Home monthly', dueDate: yesterday, isRecurring: true, recurrenceRule: 'monthly' })
    const monthlyResult = await tasks.update(monthly.id, { status: 'DONE' })
    assert.equal(monthlyResult.status, 'DONE')
    assert.ok('nextDue' in monthlyResult && monthlyResult.nextDue)
    const successors = await db.task.findMany({ where: { projectId: p.id, title: monthly.title, status: 'TODO' } })
    assert.equal(successors.length, 1)
    assert.equal(monthlyResult.nextDue.toISOString(), successors[0].dueDate?.toISOString())
    console.log('PASS Home completion returns the persisted next monthly deadline')
    const { processReminders } = await import('../packages/backend/src/lib/cron.js')
    const dueNow = new Date(Date.now() - 60000)
    const active = await makeTask({ title: 'Notify app', reminderAt: [dueNow.toISOString()] })
    await makeTask({ title: 'Do not notify closed', status: 'DONE', reminderAt: [dueNow.toISOString()] })
    await Promise.all([processReminders(db), processReminders(db)])
    assert.equal(await db.notification.count({ where: { workspaceId: ws.id, title: 'Напоминание: Notify app' } }), 1)
    assert.equal(await db.notification.count({ where: { workspaceId: ws.id, title: 'Напоминание: Do not notify closed' } }), 0)
    assert.equal(await db.reminderSent.count({ where: { kind: 'task:app', refId: active.id } }), 1)
    console.log('PASS app reminders without messenger, concurrent deduplication and closed-task suppression')
    const { streamChat } = await import('../packages/backend/src/modules/ai/ai.service.js')
    let tool = 'list_tasks', args: Record<string, unknown> = {}, requests: any[] = []
    const server = createServer(async (req, res) => {
      let raw = ''; for await (const chunk of req) raw += chunk
      requests.push(JSON.parse(raw))
      const first = requests.length === 1
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: first ? { tool_calls: [{ index: 0, id: 'call-test', type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } : { content: 'Готово.' }, finish_reason: first ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`)
      res.end()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
      await db.workspace.update({ where: { id: ws.id }, data: { settings: { ai: { provider: 'custom', enabledTools: ['list_tasks', 'get_agenda', 'update_task', 'create_task'], providers: { custom: { model: 'fake', apiKey: 'test', baseUrl } } } } } })
      async function call(name: string, input: Record<string, unknown>) {
        tool = name; args = input; requests = []
        for await (const _ of streamChat([{ role: 'user', content: 'Проверь актуальные задачи и календарь' }], { workspaceId: ws.id, timezone: 'Europe/Minsk', userLanguage: 'ru' }, db)) {}
        assert.equal(requests.length, 2)
        const result = requests[1].messages.find((m: any) => m.role === 'tool')
        assert.ok(result)
        return JSON.parse(result.content)
      }
      const current = await call('list_tasks', {})
      assert.ok(current.tasks.every((t: any) => !['DONE', 'CANCELLED'].includes(t.status)))
      const old = await call('list_tasks', { status: 'DONE' })
      assert.ok(old.tasks.some((t: any) => t.id === task.id))
      assert.equal((await call('list_tasks', { projectId: otherProject.id })).total, 0)
      const agendaResult = await call('get_agenda', { from: '2026-12-01', to: '2026-12-31' })
      assert.ok(agendaResult.items.some((i: any) => i.entityId === reminder.id && i.kind === 'reminder'))
      assert.ok(!agendaResult.items.some((i: any) => i.entityId === task.id))
      const done = await call('update_task', { taskId: active.id, status: 'DONE' })
      assert.equal(done.status, 'DONE')
      assert.ok(!(await call('list_tasks', {})).tasks.some((t: any) => t.id === active.id))
      const made = await call('create_task', { projectId: p.id, title: 'Agent local time', dueDate: '2027-01-05T09:00', reminderAt: ['2027-01-05T08:30'] })
      assert.equal(made.dueDate, '2027-01-05T06:00:00.000Z')
      assert.deepEqual(made.reminderAt, ['2027-01-05T05:30:00.000Z'])
      console.log('PASS real agent/provider loop: fresh active/history lists, workspace isolation, shared agenda, completion and timezone-aware creation')
    } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
  } finally { await db.$disconnect(); redisPub.disconnect() }
}
main().catch(e => { console.error(e); process.exitCode = 1 })

// From repo root: docker compose exec -T backend node - PROJECT_ID Europe/Minsk < scripts/recurring-audit.cjs
// Optional: archive|restore YYYY-MM-DD archiveId:keepId [...]. No physical deletion.
const { PrismaClient } = require('@prisma/client')
const assert = require('node:assert/strict')
const db = new PrismaClient()
const [projectId, zone, mode='audit', day, ...pairs] = process.argv.slice(2)
const fields = { id:true, title:true, status:true, dueDate:true, timeZone:true, isRecurring:true,
  recurrenceRule:true, parentTaskId:true, pageId:true, boardId:true, assignee:true, reminderAt:true, updatedAt:true }
const formatters = new Map()
function slot(t) {
  const d = t.dueDate
  if (+d % 86400000 === 0) return d.toISOString().slice(0,10)
  const tz = t.timeZone || zone
  if (!formatters.has(tz)) formatters.set(tz,new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}))
  const parts = Object.fromEntries(formatters.get(tz).formatToParts(d).map(p=>[p.type,p.value]))
  return parts.hour+parts.minute+parts.second==='000000' && !d.getUTCMilliseconds()
    ? [parts.year,parts.month,parts.day].join('-') : d.toISOString()
}
function key(t) {
  return JSON.stringify([t.title.trim().toLowerCase().replace(/\s+/g,' '),t.recurrenceRule,
    t.parentTaskId,t.pageId,t.boardId,t.assignee,slot(t)])
}
async function report() {
  const rows = await db.task.findMany({where:{projectId,isRecurring:true,isDeleted:false,
    status:{notIn:['DONE','CANCELLED']},dueDate:{not:null}},select:fields})
  const groups = new Map()
  for (const t of rows) {
    if (!groups.has(key(t))) groups.set(key(t),[])
    groups.get(key(t)).push(t)
  }
  const conflicts = [...groups.values()].filter(g=>g.length>1)
  console.log('Open recurring tasks:',rows.length,'duplicate groups:',conflicts.length)
  for (const g of conflicts) console.log(g[0].title,slot(g[0]),g.map(t=>t.id).join(' '))
}
async function main() {
  assert(projectId && zone && ['audit','archive','restore'].includes(mode))
  new Intl.DateTimeFormat('en',{timeZone:zone})
  assert(await db.project.findUnique({where:{id:projectId},select:{id:true}}),'Unknown project')
  await report()
  if (mode==='audit') return
  assert(/^\d{4}-\d{2}-\d{2}$/.test(day) && pairs.length)
  const ids = pairs.flatMap(p=>p.split(':'))
  assert(ids.length===pairs.length*2 && new Set(ids).size===ids.length)
  await db.$transaction(async tx=>{
    const { Prisma } = require('@prisma/client')
    await tx.$queryRaw`SELECT id FROM tasks WHERE project_id=${projectId} AND id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`
    const rows = await tx.task.findMany({where:{id:{in:ids},projectId,isDeleted:false},select:fields})
    assert.equal(rows.length,ids.length,'Missing task')
    for (const pair of pairs) {
      const [a,b] = pair.split(':').map(id=>rows.find(t=>t.id===id))
      assert(a?.dueDate && b?.dueDate && slot(a)===day && key(a)===key(b) && b.isRecurring &&
        b.status==='TODO' && b.recurrenceRule==='monthly','Task pair changed: '+pair)
      const last = await tx.taskActivity.findFirst({where:{taskId:a.id,action:'duplicate_archive'},orderBy:{createdAt:'desc'}})
      const marked = last?.newValue===b.id && last.oldValue===a.updatedAt.toISOString()
      if (mode==='archive' && marked && a.status==='CANCELLED' && !a.isRecurring) continue
      if (mode==='archive') {
        assert(a.status==='TODO' && a.isRecurring,'Expected open recurring task '+a.id)
        assert(a.reminderAt.every(d=>b.reminderAt.some(r=>+r===+d || +r-b.dueDate===+d-a.dueDate)),
          'Unique reminders on '+a.id+'; review manually')
      } else assert(marked && a.status==='CANCELLED' && !a.isRecurring,'No unchanged archive for '+a.id)
      const archive = mode==='archive'
      const saved = await tx.task.update({where:{id:a.id},data:{status:archive?'CANCELLED':'TODO',isRecurring:!archive},select:{updatedAt:true}})
      await tx.taskActivity.create({data:{taskId:a.id,action:'duplicate_'+mode,oldValue:saved.updatedAt.toISOString(),newValue:b.id}})
    }
  },{timeout:30000})
  console.log('Committed:',mode,pairs.length,'pairs')
  await report()
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>db.$disconnect())

import type { Prisma, PrismaClient } from '@prisma/client'
import { isValidRule, nextOccurrence, shiftReminders, taskTimeZone, shiftedEventEnd, wallDate, CLOSED_TASK_STATUSES } from './planning.js'

type Slot = {
  projectId: string; title: string; recurrenceRule?: string | null; dueDate: Date
  timeZone?: string | null; assignee?: string | null; parentTaskId?: string | null
  boardId?: string | null; pageId?: string | null
}

// A UTC midnight encodes a floating date. A local midnight encodes the same
// date in a specific zone. Preserve actual instants for timed appointments.
export function recurrenceSlot(date: Date, zone?: string | null) {
  const wall = wallDate(date, taskTimeZone(date, zone ?? 'UTC'))
  return wall.getTime() % 86400000 === 0 ? wall.toISOString().slice(0,10) : date.toISOString()
}

export async function findOpenOccurrence(tx: Prisma.TransactionClient, slot: Slot, excludeId?: string) {
  // Serialize only competing writes, including the first insert when there is no row to lock.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'task-series:' + slot.projectId}, 0))`
  const candidates = await tx.task.findMany({ where: {
    projectId: slot.projectId, recurrenceRule: slot.recurrenceRule, isRecurring: true,
    isDeleted: false, status: { notIn: CLOSED_TASK_STATUSES }, id: excludeId ? { not: excludeId } : undefined,
    assignee: slot.assignee ?? null, parentTaskId: slot.parentTaskId ?? null,
    boardId: slot.boardId ?? null, pageId: slot.pageId ?? null,
    dueDate: { gte: new Date(+slot.dueDate - 2*86400000), lte: new Date(+slot.dueDate + 2*86400000) },
  } })
  const normalize = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()
  return candidates.find(row => normalize(row.title) === normalize(slot.title) &&
    recurrenceSlot(row.dueDate!, row.timeZone ?? slot.timeZone) === recurrenceSlot(slot.dueDate, slot.timeZone ?? row.timeZone))
}

// Exception dates are the series slots (task deadline or event start), not
// reminder times. Lock the same row when advancing and editing exceptions.
async function lockSeries(tx: Prisma.TransactionClient, kind: 'task'|'event', id:string) {
  if(kind==='task') await tx.$queryRaw`SELECT id FROM tasks WHERE id=${id} FOR UPDATE`
  else await tx.$queryRaw`SELECT id FROM calendar_events WHERE id=${id} FOR UPDATE`
}

export async function changeException(db:PrismaClient, kind:'task'|'event', id:string,
  projectId:string, date:Date, skip:boolean) {
  return db.$transaction(async tx=>{
    await lockSeries(tx,kind,id)
    const row=kind==='task'?await tx.task.findUnique({where:{id}}):await tx.calendarEvent.findUnique({where:{id}})
    if(!row||row.projectId!==projectId||!row.isRecurring||!isValidRule(row.recurrenceRule))return false
    if('dueDate' in row&&(row.isDeleted||CLOSED_TASK_STATUSES.includes(row.status)))return false
    const base='dueDate' in row?row.dueDate??row.startDate:row.startAt
    if(!base||date<=base)return false
    const anchor=row.recurrenceAnchorAt??base
    const zone='dueDate' in row?taskTimeZone(anchor,row.timeZone??'UTC'):row.timeZone??'UTC'
    if(nextOccurrence(anchor,row.recurrenceRule,new Date(date.getTime()-1),zone).getTime()!==date.getTime())return false
    const excluded=new Set(row.recurrenceExcluded.map(d=>d.getTime()))
    if(excluded.has(date.getTime())===skip)return {changed:false}
    if(skip)excluded.add(date.getTime())
    else excluded.delete(date.getTime())
    if(excluded.size>100)return false
    const data={recurrenceExcluded:[...excluded].sort((x,y)=>x-y).map(t=>new Date(t))}
    if(kind==='task')await tx.task.update({where:{id},data})
    else await tx.calendarEvent.update({where:{id},data})
    return {changed:true}
  })
}

function nextIncluded(excluded:Date[],...args:Parameters<typeof nextOccurrence>){
  const slots=new Set(excluded.map(d=>d.getTime()))
  let next=nextOccurrence(...args)
  while(slots.delete(next.getTime())) next=nextOccurrence(args[0],args[1],next,args[3])
  return next
}

export async function advanceRecurringTask(tx: Prisma.TransactionClient, id: string, now = new Date()) {
  await lockSeries(tx,'task',id)
  const task = await tx.task.findUnique({ where: { id } })
  if (!task || task.isDeleted || task.status !== 'DONE' || !task.isRecurring || !isValidRule(task.recurrenceRule) || !task.dueDate) return null
  const anchor = task.recurrenceAnchorAt ?? task.dueDate
  const nextDue = nextIncluded(task.recurrenceExcluded, anchor, task.recurrenceRule, new Date(Math.max(now.getTime(), task.dueDate.getTime())), taskTimeZone(anchor, task.timeZone ?? 'UTC'))
  // Conditional claim and creation commit together. A crash cannot consume the
  // series without its next instance; concurrent callers cannot both advance it.
  const recurrenceSeriesId = task.recurrenceSeriesId ?? task.id
  const claim = await tx.task.updateMany({ where: { id, status: 'DONE', isRecurring: true, isDeleted: false }, data: { isRecurring: false, recurrenceSeriesId } })
  if (!claim.count) return null
  const exists = await findOpenOccurrence(tx, { ...task, dueDate: nextDue })
  if (exists) return { ...exists, created: false }
  const delta = nextDue.getTime() - task.dueDate.getTime()
  const next = await tx.task.create({ data: {
    projectId: task.projectId, pageId: task.pageId, parentTaskId: task.parentTaskId, boardId: task.boardId,
    title: task.title, description: task.description as Prisma.InputJsonValue ?? undefined, status: 'TODO', priority: task.priority, assignee: task.assignee,
    dueDate: nextDue, startDate: task.startDate ? new Date(task.startDate.getTime() + delta) : null,
    recurrenceExcluded: task.recurrenceExcluded.filter(d=>d>nextDue),
    reminderAt: shiftReminders(task.reminderAt, delta), isRecurring: true, recurrenceRule: task.recurrenceRule,
    recurrenceSeriesId, recurrenceAnchorAt: anchor, timeZone: task.timeZone, position: 0,
    tags: { create: (await tx.taskTag.findMany({ where: { taskId: id }, select: { tagId: true } })).map(tag => ({ tagId: tag.tagId })) },
  } })
  return { ...next, created: true }
}

export async function advanceRecurringEvent(prisma: PrismaClient, id: string, now = new Date()) {
  return prisma.$transaction(async tx => {
    await lockSeries(tx,'event',id)
    const event = await tx.calendarEvent.findUnique({ where: { id } })
    if (!event || !event.isRecurring || !isValidRule(event.recurrenceRule) || event.startAt > now) return null
    const anchor = event.recurrenceAnchorAt ?? event.startAt
    const nextStart = nextIncluded(event.recurrenceExcluded, anchor, event.recurrenceRule, now, event.timeZone ?? 'UTC')
    const claim = await tx.calendarEvent.updateMany({ where: { id, isRecurring: true, startAt: event.startAt }, data: { isRecurring: false } })
    if (!claim.count) return null
    // The atomic claim above owns this occurrence. Title and start time are
    // not a series identifier and can legitimately match another meeting.
    const delta = nextStart.getTime() - event.startAt.getTime()
    return tx.calendarEvent.create({ data: {
      projectId: event.projectId, title: event.title, description: event.description, allDay: event.allDay,
      startAt: nextStart, endAt: shiftedEventEnd(event.startAt, event.endAt, nextStart, event.allDay, event.timeZone ?? 'UTC'),
      recurrenceExcluded: event.recurrenceExcluded.filter(d=>d>nextStart),
      reminderAt: shiftReminders(event.reminderAt, delta), isRecurring: true, recurrenceRule: event.recurrenceRule,
      recurrenceAnchorAt: anchor, timeZone: event.timeZone, color: event.color, location: event.location,
      linkedDocuments: event.linkedDocuments as Prisma.InputJsonValue,
    } })
  })
}

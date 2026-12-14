import type { Prisma, PrismaClient } from '@prisma/client'
import { isValidRule, nextOccurrence, shiftReminders, taskTimeZone, shiftedEventEnd } from './planning.js'

export async function advanceRecurringTask(tx: Prisma.TransactionClient, id: string, now = new Date()) {
  const task = await tx.task.findUnique({ where: { id } })
  if (!task || task.isDeleted || task.status !== 'DONE' || !task.isRecurring || !isValidRule(task.recurrenceRule) || !task.dueDate) return null
  const anchor = task.recurrenceAnchorAt ?? task.dueDate
  const nextDue = nextOccurrence(anchor, task.recurrenceRule, new Date(Math.max(now.getTime(), task.dueDate.getTime())), taskTimeZone(anchor, task.timeZone ?? 'UTC'))
  // Conditional claim and creation commit together. A crash cannot consume the
  // series without its next instance; concurrent callers cannot both advance it.
  const claim = await tx.task.updateMany({ where: { id, status: 'DONE', isRecurring: true, isDeleted: false }, data: { isRecurring: false } })
  if (!claim.count) return null
  const exists = await tx.task.findFirst({ where: { projectId: task.projectId, title: task.title, dueDate: nextDue, isRecurring: true, isDeleted: false } })
  if (exists) return exists
  const delta = nextDue.getTime() - task.dueDate.getTime()
  return tx.task.create({ data: {
    projectId: task.projectId, pageId: task.pageId, parentTaskId: task.parentTaskId, boardId: task.boardId,
    title: task.title, description: task.description as Prisma.InputJsonValue ?? undefined, status: 'TODO', priority: task.priority, assignee: task.assignee,
    dueDate: nextDue, startDate: task.startDate ? new Date(task.startDate.getTime() + delta) : null,
    reminderAt: shiftReminders(task.reminderAt, delta), isRecurring: true, recurrenceRule: task.recurrenceRule,
    recurrenceAnchorAt: anchor, timeZone: task.timeZone, position: 0,
    tags: { create: (await tx.taskTag.findMany({ where: { taskId: id }, select: { tagId: true } })).map(tag => ({ tagId: tag.tagId })) },
  } })
}

export async function advanceRecurringEvent(prisma: PrismaClient, id: string, now = new Date()) {
  return prisma.$transaction(async tx => {
    const event = await tx.calendarEvent.findUnique({ where: { id } })
    if (!event || !event.isRecurring || !isValidRule(event.recurrenceRule) || event.startAt > now) return null
    const anchor = event.recurrenceAnchorAt ?? event.startAt
    const nextStart = nextOccurrence(anchor, event.recurrenceRule, now, event.timeZone ?? 'UTC')
    const claim = await tx.calendarEvent.updateMany({ where: { id, isRecurring: true, startAt: event.startAt }, data: { isRecurring: false } })
    if (!claim.count) return null
    const exists = await tx.calendarEvent.findFirst({ where: { projectId: event.projectId, title: event.title, startAt: nextStart } })
    if (exists) return exists
    const delta = nextStart.getTime() - event.startAt.getTime()
    return tx.calendarEvent.create({ data: {
      projectId: event.projectId, title: event.title, description: event.description, allDay: event.allDay,
      startAt: nextStart, endAt: shiftedEventEnd(event.startAt, event.endAt, nextStart, event.allDay, event.timeZone ?? 'UTC'),
      reminderAt: shiftReminders(event.reminderAt, delta), isRecurring: true, recurrenceRule: event.recurrenceRule,
      recurrenceAnchorAt: anchor, timeZone: event.timeZone, color: event.color, location: event.location,
      linkedDocuments: event.linkedDocuments as Prisma.InputJsonValue,
    } })
  })
}

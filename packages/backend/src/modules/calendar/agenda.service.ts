import { Prisma, type PrismaClient } from '@prisma/client'
import { CLOSED_TASK_STATUSES, isOpenTask, isValidRule, recurringDates, wallDate, taskTimeZone, shiftedEventEnd } from '../../lib/planning.js'

export interface AgendaItem {
  id: string; kind: 'task' | 'event' | 'reminder'; entityId: string; entityType: 'task' | 'event'; projectId: string
  title: string; startAt: string; endAt: string | null; allDay: boolean; status?: string; priority?: string; timeZone: string
  occurrenceAt?: string; recurring: boolean; projected: boolean; project: { name: string; color: string | null }
}
export async function getAgenda(prisma: PrismaClient, options: { projectId?: string; workspaceId?: string; from: string; to: string; includeClosed?: boolean; timeZone?: string }) {
  const from = new Date(options.from), to = new Date(options.to)
  const project = { trashedAt:null, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}), ...(options.projectId ? { id: options.projectId } : {}) }
  const scope = Prisma.sql`AND p.trashed_at IS NULL ${options.workspaceId ? Prisma.sql`AND p.workspace_id = ${options.workspaceId}` : Prisma.empty} ${options.projectId ? Prisma.sql`AND p.id = ${options.projectId}` : Prisma.empty}`
  // Date-array range filtering belongs in SQL, otherwise thousands of old
  // reminder arrays can crowd current entries out of a bounded calendar feed.
  const [reminderTasks, reminderEvents] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT t.id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.is_deleted=false AND t.status NOT IN ('DONE','CANCELLED') ${scope} AND EXISTS (SELECT 1 FROM unnest(t.reminder_at) r WHERE r >= ${from} AND r < ${to}) LIMIT 2001`),
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT e.id FROM calendar_events e JOIN projects p ON p.id=e.project_id WHERE true ${scope} AND EXISTS (SELECT 1 FROM unnest(e.reminder_at) r WHERE r >= ${from} AND r < ${to}) LIMIT 2001`),
  ])
  const [tasks, events] = await Promise.all([
    prisma.task.findMany({ where: { project, isDeleted: false, ...(!options.includeClosed ? { status: { notIn: CLOSED_TASK_STATUSES } } : {}),
      OR: [{ isRecurring: true }, { dueDate: { gte: from, lt: to } }, { startDate: { lt: to }, dueDate: { gte: from } }, { startDate: { gte: from, lt: to } }, { id: { in: reminderTasks.map(t => t.id) } }] },
      include: { project: { select: { name: true, color: true } } }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], take: 2001 }),
    prisma.calendarEvent.findMany({ where: { project, OR: [{ isRecurring: true }, { startAt: { lt: to }, OR: [{ endAt: { gt: from } }, { endAt: null, startAt: { gte: from } }] }, { id: { in: reminderEvents.map(e => e.id) } }] },
      include: { project: { select: { name: true, color: true } } }, orderBy: [{ startAt: 'asc' }, { id: 'asc' }], take: 2001 }),
  ])
  const skipped: AgendaItem[] = []
  const items = new Map<string, AgendaItem>()
  const overlaps = (start: Date, end?: Date | null, inclusive = false) => start < to && (end && end > start ? inclusive ? end >= from : end > from : start >= from)
  for (const [kind, records] of [['task', tasks.slice(0, 2000)], ['event', events.slice(0, 2000)]] as const) {
    for (const record of records) {
      const task = kind === 'task' ? record as typeof tasks[number] : undefined
      const event = kind === 'event' ? record as typeof events[number] : undefined
      const start = task ? task.startDate ?? task.dueDate : event!.startAt
      const base = task ? task.dueDate ?? task.startDate : event!.startAt
      const open = !task || isOpenTask(task.status)
      const timeZone = task && base ? taskTimeZone(base, task.timeZone ?? options.timeZone) : record.timeZone ?? options.timeZone ?? 'UTC'
      const end = task ? task.dueDate : event!.endAt
      const duration = start && end ? Math.max(0, end.getTime() - start.getTime()) : 0
      const rule = isValidRule(record.recurrenceRule) ? record.recurrenceRule : undefined
      const recurring = record.isRecurring && open && !!rule && !!base
      const offsets = base && open ? record.reminderAt.map(at => at.getTime() - base.getTime()) : []
      const lead = Math.min(366 * 86400000, Math.max(0, ...offsets.map(x => -x)))
      const lag = Math.min(366 * 86400000, Math.max(0, ...offsets))
      const dates = recurring && base ? recurringDates(record.recurrenceAnchorAt ?? base, rule!, new Date(Math.max(base.getTime(), from.getTime() - Math.max(duration, lag))), new Date(to.getTime() + Math.max(lead, task ? duration : 0)), 1500, timeZone) : base ? [base] : []
      const excluded=new Set(record.recurrenceExcluded.map(d=>d.getTime()))
      for (const date of dates) {
        const projected = recurring && date.getTime() !== base!.getTime()
        const omitted=projected&&excluded.has(date.getTime())
        const at = task ? recurring ? new Date(date.getTime() - duration) : start! : date
        const until = event ? shiftedEventEnd(event.startAt, event.endAt, date, event.allDay, timeZone) : duration > 0 ? recurring ? date : end : null
        const local = wallDate(at, timeZone)
        const allDay = event ? event.allDay : at.getUTCHours() === 0 && at.getUTCMinutes() === 0 || local.getUTCHours() === 0 && local.getUTCMinutes() === 0
        if (overlaps(at, until, !!task)) {
          const item: AgendaItem = { id: `${kind}:${record.id}:${at.toISOString()}`, entityId: record.id, entityType: kind, kind, occurrenceAt:date.toISOString(),
            projectId: record.projectId, title: record.title, startAt: at.toISOString(), endAt: until?.toISOString() ?? null, allDay,
            ...(task ? { status: task.status, priority: task.priority } : {}), timeZone, recurring: record.isRecurring, projected, project: record.project }
          if(omitted)skipped.push(item)
          else items.set(item.id, item)
        }
        if(omitted)continue
        if (open) for (const offset of offsets) {
          const at = new Date(date.getTime() + offset)
          if (at < from || at >= to) continue
          const item: AgendaItem = { id: `reminder:${kind}:${record.id}:${at.toISOString()}`, kind: 'reminder', entityType: kind, entityId: record.id, projectId: record.projectId,
            title: record.title, startAt: at.toISOString(), endAt: null, allDay: false, timeZone, recurring: record.isRecurring, projected, project: record.project }
          items.set(item.id, item)
        }
      }
      // A standalone reminder need not have a task deadline/start.
      if (!base && open) for (const at of record.reminderAt) if (at >= from && at < to) {
        const item: AgendaItem = { id: `reminder:${kind}:${record.id}:${at.toISOString()}`, kind: 'reminder', entityType: kind, entityId: record.id, projectId: record.projectId,
          title: record.title, startAt: at.toISOString(), endAt: null, allDay: false, timeZone, recurring: false, projected: false, project: record.project }
        items.set(item.id, item)
      }
    }
  }
  const sorted = [...items.values()].sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id))
  return { skipped:skipped.slice(0,5000), items: sorted.slice(0, 5000), truncated: skipped.length>5000 || tasks.length > 2000 || events.length > 2000 || reminderTasks.length > 2000 || reminderEvents.length > 2000 || sorted.length > 5000,
    from: options.from, to: options.to, generatedAt: new Date().toISOString() }
}

import { PrismaClient, Prisma } from '@prisma/client'
import { CreateEventInput, UpdateEventInput, ListEventsQuery } from './calendar.schema.js'
import { shiftReminders, occurrenceAt, shiftedEventEnd } from '../../lib/planning.js'
import { publish } from '../../lib/redis.js'
import { getAgenda } from './agenda.service.js'

export class CalendarService {
  constructor(private prisma: PrismaClient) {}

  async list(query: ListEventsQuery) {
    const where: Prisma.CalendarEventWhereInput = {project:{trashedAt:null}}
    if (query.projectId) where.projectId = query.projectId
    if (query.from || query.to) {
      where.OR = [{ isRecurring: true }, { startAt: { ...(query.to ? { lt: new Date(query.to) } : {}) },
        ...(query.from ? { OR: [{ endAt: { gt: new Date(query.from) } }, { endAt: null, startAt: { gte: new Date(query.from) } }] } : {}) }]
    }
    // Если workspaceId — ищем по всем проектам workspace
    if (query.workspaceId) {
      where.project = { trashedAt:null,workspaceId: query.workspaceId }
    }
    return this.prisma.calendarEvent.findMany({
      where,
      orderBy: { startAt: 'asc' },
      include: { project: { select: { id: true, name: true, color: true } } },
    })
  }

  async getById(id: string) {
    return this.prisma.calendarEvent.findUnique({
      where: { id },
      include: { project: { select: { id: true, name: true, color: true } } },
    })
  }

  async create(data: CreateEventInput) {
    if (data.endAt && new Date(data.endAt) <= new Date(data.startAt)) throw Object.assign(new Error('End must follow start'), { statusCode: 400 })
    if (data.isRecurring && !data.recurrenceRule) throw Object.assign(new Error('Recurrence rule required'), { statusCode: 400 })
    const event = await this.prisma.calendarEvent.create({
      data: {
        projectId: data.projectId,
        title: data.title,
        description: data.description,
        startAt: new Date(data.startAt),
        endAt: data.endAt ? new Date(data.endAt) : null,
        allDay: data.allDay,
        isRecurring: data.isRecurring,
        recurrenceRule: data.recurrenceRule,
        recurrenceAnchorAt: data.isRecurring ? new Date(data.startAt) : null,
        timeZone: data.timeZone ?? 'UTC',
        reminderAt: data.reminderAt.map((d) => new Date(d)),
        linkedDocuments: data.linkedDocuments as Prisma.InputJsonValue,
        color: data.color,
        location: data.location,
      },
    })
    await this.changed(event.projectId, event.id)
    return event
  }

  async update(id: string, data: UpdateEventInput) {
    const { moveDays, moveMilliseconds, ...patch } = data
    const event = await this.prisma.$transaction(async tx => {
      const old = await tx.calendarEvent.findUniqueOrThrow({ where: { id } })
      const moving = moveDays !== undefined || moveMilliseconds !== undefined
      if (moving && (data.startAt !== undefined || data.endAt !== undefined)) throw Object.assign(new Error('Use a move or absolute dates'), { statusCode: 400 })
      const start = moving ? new Date(occurrenceAt(old.startAt, 'daily', moveDays ?? 0, old.timeZone ?? 'UTC').getTime() + (moveMilliseconds ?? 0)) : data.startAt ? new Date(data.startAt) : old.startAt
      const delta = start.getTime() - old.startAt.getTime()
      const end = data.endAt === undefined ? shiftedEventEnd(old.startAt, old.endAt, start, old.allDay, old.timeZone ?? 'UTC') : data.endAt ? new Date(data.endAt) : null
      if (end && end <= start) throw Object.assign(new Error('End must follow start'), { statusCode: 400 })
      const recurrenceRule = data.recurrenceRule === undefined ? old.recurrenceRule : data.recurrenceRule
      if ((data.isRecurring ?? old.isRecurring) && !recurrenceRule) throw Object.assign(new Error('Recurrence rule required'), { statusCode: 400 })
      const resetSchedule = start.getTime() !== old.startAt.getTime() ||
        (data.recurrenceRule !== undefined && data.recurrenceRule !== old.recurrenceRule) ||
        (data.timeZone !== undefined && data.timeZone !== old.timeZone) ||
        (data.isRecurring !== undefined && data.isRecurring !== old.isRecurring)
      return tx.calendarEvent.update({
      where: { id },
      data: {
        ...patch,
        startAt: moving || data.startAt ? start : undefined,
        endAt: end,
        recurrenceExcluded: resetSchedule ? [] : undefined,
        recurrenceAnchorAt: data.isRecurring === false ? null : resetSchedule ? start : undefined,
        reminderAt: data.reminderAt?.map((d) => new Date(d)) ?? shiftReminders(old.reminderAt, delta),
        linkedDocuments: data.linkedDocuments as Prisma.InputJsonValue | undefined,
      },
      })
    })
    await this.changed(event.projectId, event.id)
    return event
  }

  async delete(id: string) {
    const event = await this.prisma.calendarEvent.delete({ where: { id } })
    await this.changed(event.projectId, event.id)
    return event
  }

  private async changed(projectId: string, eventId: string) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } })
    if (project) void publish({ type: 'event.updated', workspaceId: project.workspaceId, projectId, eventId }).catch(() => {})
  }

  /** Ближайшие события (для дашборда) */
  async getUpcoming(workspaceId: string, limit = 5) {
    const from = new Date(), to = new Date(from.getTime() + 366 * 86400000)
    const agenda = await getAgenda(this.prisma, { workspaceId, from: from.toISOString(), to: to.toISOString() })
    const items = agenda.items.filter(item => item.kind === 'event').slice(0, limit)
    const records = await this.prisma.calendarEvent.findMany({ where: { id: { in: items.map(item => item.entityId) } }, include: { project: { select: { name: true, color: true } } } })
    return items.flatMap(item => { const record = records.find(r => r.id === item.entityId); return record ? [{ ...record, id: item.id, startAt: new Date(item.startAt), endAt: item.endAt ? new Date(item.endAt) : null }] : [] })
  }
}

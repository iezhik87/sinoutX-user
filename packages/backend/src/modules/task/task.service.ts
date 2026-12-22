import { planTaskRules } from './task-rules.js'
import { PrismaClient, Prisma } from '@prisma/client'
import { CreateTaskInput, UpdateTaskInput, ListTasksQuery } from './task.schema.js'
import { NotificationService } from '../notification/notification.service.js'
import { CLOSED_TASK_STATUSES, shiftReminders, occurrenceAt, taskTimeZone } from '../../lib/planning.js'
import { publish } from '../../lib/redis.js'
import { randomUUID } from 'node:crypto'
import { advanceRecurringTask, findOpenOccurrence } from '../../lib/planning-recurring.js'

function duplicateOccurrence(): never {
  throw Object.assign(new Error('На этот срок уже есть такая повторяющаяся задача'), { statusCode: 409 })
}

const taskInclude = {
  tags: { include: { tag: true } },
  subtasks: {
    where: { isDeleted: false },
    select: { id: true, title: true, status: true, priority: true },
    orderBy: { position: 'asc' as const },
  },
  _count: { select: { subtasks: true } },
}

export class TaskService {
  private notifService: NotificationService
  constructor(private prisma: PrismaClient) {
    this.notifService = new NotificationService(prisma)
  }

  async list(query: ListTasksQuery, projectAccess: Prisma.ProjectWhereInput = {}) {
    const where: Prisma.TaskWhereInput = { isDeleted: false }

    if (query.projectId) where.projectId = query.projectId
    where.project = { trashedAt:null,AND: [projectAccess, ...(query.workspaceId ? [{ workspaceId: query.workspaceId }] : [])] }
    if (query.boardId) where.boardId = query.boardId
    if (query.boardColumnId !== undefined) where.boardColumnId = query.boardColumnId
    if (query.status) where.status = query.status
    else if (query.includeClosed !== true) where.status = { notIn: CLOSED_TASK_STATUSES }
    if (query.priority) where.priority = query.priority
    if (query.assignee) where.assignee = query.assignee
    if (query.tagId) where.tags = { some: { tagId: query.tagId } }
    if (query.parentTaskId !== undefined) where.parentTaskId = query.parentTaskId
    if (query.hasDueDate) where.dueDate = { not: null }

    const skip = (query.page - 1) * query.limit
    const [items, total] = await this.prisma.$transaction([
      this.prisma.task.findMany({
        where,
        orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
        include: taskInclude,
        skip,
        take: query.limit,
      }),
      this.prisma.task.count({ where }),
    ])

    return { items, total, page: query.page, limit: query.limit }
  }

  async getById(id: string) {
    return this.prisma.task.findUnique({
      where: { id },
      include: {
        ...taskInclude,
        parentTask: { select: { id: true, title: true } },
        page: { select: { id: true, title: true } },
        board: { select: { id: true, name: true } },
      },
    })
  }

  async create(data: CreateTaskInput, automationActor?:string) {
    const { tagIds, ...rest } = data
    if (data.startDate && data.dueDate && new Date(data.startDate) > new Date(data.dueDate)) throw Object.assign(new Error('Deadline precedes start'), { statusCode: 400 })
    if (data.isRecurring && (!data.recurrenceRule || !data.dueDate)) throw Object.assign(new Error('Recurring tasks require a deadline and rule'), { statusCode: 400 })

    const lastTask = await this.prisma.task.findFirst({
      where: {
        projectId: data.projectId,
        boardId: data.boardId ?? null,
        boardColumnId: data.boardColumnId ?? null,
      },
      orderBy: { position: 'desc' },
      select: { position: true },
    })

    const create = (tx: Prisma.TransactionClient) => tx.task.create({
      data: {
        ...rest,
        recurrenceSeriesId: rest.isRecurring ? randomUUID() : null,
        dueDate: rest.dueDate ? new Date(rest.dueDate) : null,
        startDate: rest.startDate ? new Date(rest.startDate) : null,
        reminderAt: rest.reminderAt.map((d) => new Date(d)),
        recurrenceAnchorAt: rest.isRecurring ? (rest.dueDate ? new Date(rest.dueDate) : rest.startDate ? new Date(rest.startDate) : null) : null,
        position: (lastTask?.position ?? -1) + 1,
        tags: tagIds.length
          ? { create: tagIds.map((tagId) => ({ tagId })) }
          : undefined,
      } as any, // eslint-disable-line
      include: taskInclude,
    })

    const task = await this.prisma.$transaction(async tx => {
      const rules=automationActor?await planTaskRules(tx,rest.projectId,automationActor,null,rest):undefined
      if(rules?.changes.dueDate&&rest.startDate&&new Date(rest.startDate)>new Date(rules.changes.dueDate))
        delete rules.changes.dueDate
      if(rules)Object.assign(rest,rules.changes)
      if(rest.isRecurring && rest.dueDate && !CLOSED_TASK_STATUSES.includes(rest.status)
        && await findOpenOccurrence(tx, { ...rest, dueDate: new Date(rest.dueDate) })) duplicateOccurrence()
      const created=await create(tx)
      if(!rules)return created
      await rules.record(created)
      if(rest.status==='DONE'&&rest.status!==data.status)await advanceRecurringTask(tx,created.id)
      return tx.task.findUniqueOrThrow({where:{id:created.id},include:taskInclude})
    })

    // Broadcast notification to workspace (fire-and-forget)
    this.prisma.project.findUnique({ where: { id: data.projectId }, select: { workspaceId: true } })
      .then((project) => {
        if (!project) return
        return this.notifService.create({
          workspaceId: project.workspaceId,
          type: 'task',
          title: `Новая задача: ${task.title}`,
          link: `/projects/${data.projectId}/tasks?taskId=${task.id}`,
        })
      })
      .catch(() => null)

    const project = await this.prisma.project.findUnique({ where: { id: task.projectId }, select: { workspaceId: true } })
    if (project) void publish({ type: 'task.created', workspaceId: project.workspaceId, projectId: task.projectId, taskId: task.id }).catch(() => {})
    return task
  }

  async update(id: string, data: UpdateTaskInput, automationActor?:string) {
    const { task, nextDue } = await this.applyUpdate(id, data, undefined, automationActor)
    return nextDue ? { ...task, nextDue } : task
  }

  completeOpen(id: string, workspaceId: string) {
    return this.applyUpdate(id, { status: 'DONE' }, workspaceId)
  }

  private async applyUpdate(id: string, data: UpdateTaskInput, completeInWorkspace?: string, automationActor?:string) {
    const { tagIds, moveDays, moveMilliseconds, ...rest } = data
    let nextDue: Date | null = null
    let nextTaskId: string | undefined
    const task = await this.prisma.$transaction(async (tx) => {
      if (completeInWorkspace) {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT t.id FROM tasks t JOIN projects p ON p.id=t.project_id
          WHERE t.id=${id} AND p.workspace_id=${completeInWorkspace} AND p.trashed_at IS NULL AND NOT t.is_deleted
            AND t.status NOT IN ('DONE','CANCELLED') FOR UPDATE OF t`
        if (!locked.length) throw Object.assign(new Error('Задача уже закрыта или недоступна'), { statusCode: 409 })
      } else {
        // Read the current schedule under the same lock as completion, before locking the project.
        await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${id} FOR UPDATE`
      }
      const old = await tx.task.findUniqueOrThrow({ where: { id } })
      if (old.isDeleted) throw Object.assign(new Error('Task not found'), { statusCode: 404 })
      const rules=automationActor?await planTaskRules(tx,old.projectId,automationActor,old,rest):undefined
      if(rules?.changes.dueDate){
        const startDate=rest.startDate===undefined?old.startDate:rest.startDate
        if(moveDays!==undefined||moveMilliseconds!==undefined||(startDate&&new Date(startDate)>new Date(rules.changes.dueDate)))
          delete rules.changes.dueDate
      }
      if(rules)Object.assign(rest,rules.changes)
      const moving = moveDays !== undefined || moveMilliseconds !== undefined
      if (moving && (rest.startDate !== undefined || rest.dueDate !== undefined)) throw Object.assign(new Error('Use a move or absolute dates'), { statusCode: 400 })
      const move = (date: Date | null) => date ? new Date(occurrenceAt(date, 'daily', moveDays ?? 0, taskTimeZone(date, old.timeZone ?? 'UTC')).getTime() + (moveMilliseconds ?? 0)) : null
      const start = moving ? move(old.startDate) : rest.startDate === undefined ? old.startDate : rest.startDate ? new Date(rest.startDate) : null
      const due = moving ? move(old.dueDate) : rest.dueDate === undefined ? old.dueDate : rest.dueDate ? new Date(rest.dueDate) : null
      if (start && due && start > due) throw Object.assign(new Error('Deadline precedes start'), { statusCode: 400 })
      const recurrenceRule = rest.recurrenceRule === undefined ? old.recurrenceRule : rest.recurrenceRule
      if ((rest.isRecurring ?? old.isRecurring) && (!recurrenceRule || !due)) throw Object.assign(new Error('Recurring tasks require a deadline and rule'), { statusCode: 400 })
      const recurring = rest.isRecurring ?? old.isRecurring
      const open = !CLOSED_TASK_STATUSES.includes(rest.status ?? old.status)
      if (recurring && open && due && (moving || !old.isRecurring || CLOSED_TASK_STATUSES.includes(old.status) ||
          ['title','dueDate','recurrenceRule','timeZone','assignee','boardId'].some(key => key in rest))) {
        if (old.recurrenceSeriesId && !old.isRecurring && await tx.task.findFirst({ where: {
          recurrenceSeriesId: old.recurrenceSeriesId, isRecurring: true, isDeleted: false,
          status: { notIn: CLOSED_TASK_STATUSES }, id: { not: id },
        }, select: { id: true } })) duplicateOccurrence()
        if (await findOpenOccurrence(tx, { ...old, ...rest, recurrenceRule, dueDate: due }, id)) duplicateOccurrence()
      }
      // Moving a deadline moves its reminders unless explicitly replaced.
      const shifted = due && old.dueDate && rest.reminderAt === undefined
        ? shiftReminders(old.reminderAt, due.getTime() - old.dueDate.getTime()) : undefined
      // Обновляем теги если переданы
      if (tagIds !== undefined) {
        await tx.taskTag.deleteMany({ where: { taskId: id } })
        if (tagIds.length) {
          await tx.taskTag.createMany({
            data: tagIds.map((tagId) => ({ taskId: id, tagId })),
          })
        }
      }

      const resetSchedule = (due??start)?.getTime() !== (old.dueDate??old.startDate)?.getTime() ||
        (rest.recurrenceRule !== undefined && rest.recurrenceRule !== old.recurrenceRule) ||
        (rest.timeZone !== undefined && rest.timeZone !== old.timeZone) ||
        (rest.isRecurring !== undefined && rest.isRecurring !== old.isRecurring)
      const updated = await tx.task.update({
        where: { id },
        data: {
          ...rest,
          dueDate: moving || rest.dueDate !== undefined ? due : undefined,
          startDate: moving || rest.startDate !== undefined ? start : undefined,
          reminderAt: rest.reminderAt?.map((d) => new Date(d)) ?? shifted,
          recurrenceSeriesId: recurring && !old.recurrenceSeriesId ? id : undefined,
          recurrenceExcluded: resetSchedule ? [] : undefined,
          recurrenceAnchorAt: rest.isRecurring === false ? null : resetSchedule ? due ?? start : undefined,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any,
        include: taskInclude,
      })
      const activities = (['status', 'priority', 'title', 'assignee', 'dueDate'] as const).flatMap(key => {
        const previous = old[key] instanceof Date ? (old[key] as Date).toISOString() : old[key]
        const current = updated[key] instanceof Date ? (updated[key] as Date).toISOString() : updated[key]
        return previous === current ? [] : [{ taskId: id, action: key === 'dueDate' ? 'due_date_changed' : `${key}_changed`, oldValue: previous ?? null, newValue: current ?? null }]
      })
      if (activities.length) await tx.taskActivity.createMany({ data: activities })
      await rules?.record(updated)
      if (updated.status === 'DONE') {
        const next = await advanceRecurringTask(tx, id)
        nextTaskId = next?.created ? next.id : undefined
        nextDue = next?.dueDate ?? null
      }
      return tx.task.findUniqueOrThrow({ where: { id }, include: taskInclude })
    })
    const project = await this.prisma.project.findUnique({ where: { id: task.projectId }, select: { workspaceId: true } })
    if (project) void publish({ type: 'task.updated', workspaceId: project.workspaceId, projectId: task.projectId, taskId: task.id }).catch(() => {})
    if (project && nextTaskId) void publish({ type: 'task.created', workspaceId: project.workspaceId, projectId: task.projectId, taskId: nextTaskId }).catch(() => {})
    return { task, nextDue: nextDue as Date | null }
  }

  async delete(id: string) {
    const task = await this.prisma.task.update({ where: { id }, data: { isDeleted: true } })
    const project = await this.prisma.project.findUnique({ where: { id: task.projectId }, select: { workspaceId: true } })
    if (project) void publish({ type: 'task.deleted', workspaceId: project.workspaceId, projectId: task.projectId, taskId: task.id }).catch(() => {})
    return task
  }

  /** Перемещение задачи между колонками + reorder */
  async moveToColumn(
    id: string,
    boardId: string,
    boardColumnId: string,
    position: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Сдвигаем задач�� в целевой колонке
      await tx.task.updateMany({
        where: { boardId, boardColumnId, position: { gte: position }, isDeleted: false },
        data: { position: { increment: 1 } },
      })
      return tx.task.update({
        where: { id },
        data: { boardId, boardColumnId, position },
        include: taskInclude,
      })
    })
  }

  async getAnalytics(projectId: string) {
    const [byStatus, byPriority, overdue] = await this.prisma.$transaction([
      this.prisma.task.groupBy({
        by: ['status'],
        where: { projectId, isDeleted: false },
        orderBy: { status: 'asc' },
        _count: true,
      }),
      this.prisma.task.groupBy({
        by: ['priority'],
        where: { projectId, isDeleted: false },
        orderBy: { priority: 'asc' },
        _count: true,
      }),
      this.prisma.task.count({
        where: {
          projectId,
          isDeleted: false,
          dueDate: { lt: new Date() },
          status: { notIn: ['DONE', 'CANCELLED'] },
        },
      }),
    ])

    return { byStatus, byPriority, overdue }
  }
}

import { createHash, randomUUID } from 'node:crypto'
import AdmZip from 'adm-zip'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { canUploadFile } from '../../lib/plans.js'
import { deleteFile, readStoredFile, uploadCodeImport } from '../../lib/storage.js'
import { publish } from '../../lib/redis.js'
import { isImportedNote, MAX_MEMORY_CHARS, mergeImportedNotes, type ImportedNote } from './project-import-memory.js'

const MAX_BYTES = 50 * 1024 * 1024
const SOURCE = 'sinoutx-code-project-import'
const requestSchema = z.object({
  importId: z.string().uuid(),
  workspaceId: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(180),
  entries: z.array(z.object({ path: z.string().max(500), base64: z.string() }).strict()).min(1).max(200),
  notesToMemory: z.boolean().optional(),
  targetProjectId: z.string().cuid().max(100).optional(),
}).strict()

class ImportConflict extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

function decodeNote(buffer: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/\r\n?/g, '\n').trim()
  if (text.includes('\0')) throw new Error('В заметке для памяти проекта есть двоичные данные.')
  return text
}

function makeArchive(entries: z.infer<typeof requestSchema>['entries'], notesToMemory: boolean):
  { zip: AdmZip; notes: ImportedNote[] } | { error: string; status: number } {
  const zip = new AdmZip()
  const paths = new Set<string>()
  const folders = new Set<string>()
  const notes: ImportedNote[] = []
  let bytes = 0
  let memoryChars = 0
  for (const entry of entries) {
    const segments = entry.path.split('/')
    if (segments.length < 2 || !['files', 'notes', 'chats', 'objects'].includes(segments[0]) ||
        segments.some(segment => !segment || /[<>:"\\|?*\x00-\x1f\x7f]|[. ]$/.test(segment) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment))) {
      return { error: 'Недопустимый путь в архиве импорта.', status: 400 } as const
    }
    const key = entry.path.normalize('NFC').toLowerCase()
    const parents = key.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))
    if (paths.has(key) || folders.has(key) || parents.some(parent => paths.has(parent))) {
      return { error: 'В архиве есть совпадающие пути.', status: 400 } as const
    }
    paths.add(key)
    parents.forEach(parent => folders.add(parent))
    if (entry.base64.length > 4 * Math.ceil((MAX_BYTES - bytes) / 3)) {
      return { error: 'Импорт превышает 50 МБ.', status: 413 } as const
    }
    const buffer = Buffer.from(entry.base64, 'base64')
    if (buffer.toString('base64') !== entry.base64) return { error: 'Неверный формат данных файла.', status: 400 } as const
    bytes += buffer.length
    if (bytes > MAX_BYTES) return { error: 'Импорт превышает 50 МБ.', status: 413 } as const
    if (notesToMemory && isImportedNote(entry.path)) {
      let text: string
      try { text = decodeNote(buffer) }
      catch { return { error: 'Заметки для памяти проекта должны быть текстом в UTF-8.', status: 400 } }
      if (text) {
        memoryChars += entry.path.length + text.length + 2
        if (memoryChars > MAX_MEMORY_CHARS) {
          return { error: 'Память при импорте вмещает до 8 000 символов. Выберите меньше заметок или отправьте их только в ZIP.', status: 413 }
        }
        notes.push({ path: entry.path, text })
      }
    }
    zip.addFile(entry.path, buffer)
  }
  if (notesToMemory && !notes.length) return { error: 'Выберите хотя бы одну непустую заметку памяти.', status: 400 }
  return { zip, notes }
}

function importedProjects(workspaceId: string, ownerId: string): Prisma.ProjectWhereInput {
  return {
    workspaceId, status: 'ACTIVE', isModule: false,
    attachments: { some: { AND: [
      { metadata: { path: ['source'], equals: SOURCE } },
      { metadata: { path: ['ownerId'], equals: ownerId } },
    ] } },
  }
}

async function legacyBaselines(prisma: PrismaClient, projectId: string, workspaceId: string, ownerId: string) {
  const first = await prisma.attachment.findFirst({
    where: { projectId, workspaceId, AND: [
      { metadata: { path: ['source'], equals: SOURCE } },
      { metadata: { path: ['ownerId'], equals: ownerId } },
    ] },
    orderBy: { createdAt: 'asc' }, select: { storagePath: true, size: true },
  })
  if (!first || first.size > MAX_BYTES + 1024 * 1024) return
  const stream = await readStoredFile(first.storagePath)
  let bytes = 0
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    const data = Buffer.from(chunk)
    bytes += data.length
    if (bytes > first.size) return
    chunks.push(data)
  }
  const zip = new AdmZip(Buffer.concat(chunks))
  const notes: ImportedNote[] = []
  let noteBytes = 0
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !isImportedNote(entry.entryName)) continue
    noteBytes += entry.header.size
    if (noteBytes > 4 * MAX_MEMORY_CHARS) return
    const text = decodeNote(entry.getData())
    if (text) notes.push({ path: entry.entryName, text })
  }
  const baseline = mergeImportedNotes(null, {}, notes)
  if (!('limitExceeded' in baseline)) return baseline.settings.codeImportNotes
}

function hasImportBaselines(settings: Prisma.JsonValue) {
  return !!settings && typeof settings === 'object' && !Array.isArray(settings) && 'codeImportNotes' in settings
}

async function destination(prisma: PrismaClient, req: FastifyRequest) {
  const member = await prisma.workspaceMember.findFirst({
    where: {
      userId: req.authUser!.id,
      role: 'OWNER',
      workspace: { isPersonal: true },
      ...(req.authWorkspaceScope ? { workspaceId: { in: req.authWorkspaceScope } } : {}),
    },
    select: { workspace: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return member?.workspace
}

export async function codeProjectImportRoutes(app: FastifyInstance, prisma: PrismaClient) {
  app.get('/code/project-imports/destination', async (req, reply) => {
    if (req.authVia !== 'apikey') return reply.code(401).send({ message: 'Нужен ключ API SinoutX.' })
    const workspace = await destination(prisma, req)
    if (!workspace) return reply.code(403).send({ message: 'Ключу недоступно личное пространство SinoutX.' })
    return { workspaceId: workspace.id, workspaceName: workspace.name, projectMemory: true, repeatImport: true }
  })

  app.get('/code/project-imports/projects', async (req, reply) => {
    if (req.authVia !== 'apikey') return reply.code(401).send({ message: 'Нужен ключ API SinoutX.' })
    const workspace = await destination(prisma, req)
    if (!workspace) return reply.code(403).send({ message: 'Ключу недоступно личное пространство SinoutX.' })
    const projects = await prisma.project.findMany({
      where: importedProjects(workspace.id, req.authUser!.id),
      select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
    })
    return { projects }
  })

  app.post('/code/project-imports', { bodyLimit: 72 * 1024 * 1024 }, async (req, reply) => {
    if (req.authVia !== 'apikey') return reply.code(401).send({ message: 'Нужен ключ API SinoutX.' })
    const parsed = requestSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ message: 'Неверный запрос импорта.' })
    const { importId, workspaceId, name, entries, notesToMemory = false, targetProjectId } = parsed.data
    const workspace = await destination(prisma, req)
    if (workspace?.id !== workspaceId) return reply.code(403).send({ message: 'Выбранное пространство больше недоступно.' })
    const ownerId = req.authUser!.id
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ name, entries, ...(notesToMemory && { notesToMemory }), ...(targetProjectId && { targetProjectId }) })).digest('hex')
    const targetFilter = targetProjectId ? { ...importedProjects(workspaceId, ownerId), id: targetProjectId } : undefined

    async function existingImport() {
      const page = await prisma.page.findUnique({
        where: { id: importId },
        select: {
          isDeleted: true, project: { select: { workspaceId: true } },
          attachments: { select: { metadata: true } },
        },
      })
      if (!page) return 'missing'
      if (!page.isDeleted && page.project.workspaceId === workspaceId) {
        for (const { metadata } of page.attachments) {
          if (metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata) &&
              metadata.source === SOURCE && metadata.ownerId === ownerId && metadata.requestHash === requestHash) {
            return { pageId: importId, memoryConflicts: typeof metadata.memoryConflicts === 'number' ? metadata.memoryConflicts : 0 }
          }
        }
      }
      return 'conflict'
    }

    const previous = await existingImport()
    if (typeof previous !== 'string') return previous
    if (previous === 'conflict') return reply.code(409).send({ message: 'Этот идентификатор импорта уже использован.' })
    const eligible = targetFilter ? await prisma.project.findFirst({
      where: targetFilter, select: { id: true, aiMemoryPageId: true, settings: true },
    }) : null
    if (targetFilter && !eligible) {
      return reply.code(403).send({ message: 'Выбранный проект SinoutX недоступен для повторного импорта.' })
    }

    const archive = makeArchive(entries, notesToMemory)
    if ('error' in archive) return reply.code(archive.status).send({ message: archive.error })
    const previousNotes = archive.notes.length && eligible?.aiMemoryPageId && !hasImportBaselines(eligible.settings)
      ? await legacyBaselines(prisma, eligible.id, workspaceId, ownerId).catch(() => undefined)
      : undefined
    const zip = await archive.zip.toBufferPromise()
    const size = zip.length
    const quota = await canUploadFile(prisma, workspaceId, size)
    if (!quota.ok) return reply.code(402).send({ message: `Не хватает места в SinoutX. Занято ${quota.usedMb} из ${quota.limitMb} МБ.` })

    let storagePath: string
    try {
      storagePath = await uploadCodeImport(randomUUID(), zip)
    } catch (error) {
      req.log.error({ err: error }, 'Code project import storage failed')
      return reply.code(502).send({ message: 'Не удалось сохранить архив в SinoutX.' })
    }
    try {
      const imported = await prisma.$transaction(async tx => {
        const projectFields = { id: true, settings: true, aiMemoryPageId: true } as const
        let project
        if (targetProjectId && targetFilter) {
          // Serialize imports into a single project, including creation of its first memory page.
          await tx.$queryRaw`SELECT id FROM projects WHERE id = ${targetProjectId} AND workspace_id = ${workspaceId} FOR UPDATE`
          project = await tx.project.findFirst({ where: targetFilter, select: projectFields })
          if (!project) throw new ImportConflict('Выбранный проект SinoutX недоступен для повторного импорта.', 403)
        } else {
          const last = await tx.project.findFirst({ where: { workspaceId }, orderBy: { position: 'desc' }, select: { position: true } })
          project = await tx.project.create({
            data: { workspaceId, name, icon: 'lucide:Code', position: (last?.position ?? -1) + 1 },
            select: projectFields,
          })
        }
        const lastPage = targetProjectId ? await tx.page.findFirst({
          where: { projectId: project.id, parentPageId: null, isDeleted: false },
          orderBy: { position: 'desc' }, select: { position: true },
        }) : null
        const position = (lastPage?.position ?? -1) + 1
        let memoryPageId: string | undefined
        let memorySummary: string | undefined
        let conflicts: string[] = []
        if (archive.notes.length) {
          const memory = (project.aiMemoryPageId ? await tx.page.findUnique({
            where: { id: project.aiMemoryPageId, projectId: project.id, isDeleted: false },
          }) : null) ?? (targetProjectId ? await tx.page.findFirst({
            where: { projectId: project.id, isMemory: true, isDeleted: false },
          }) : null)
          const settings = { ...(project.settings && typeof project.settings === 'object' && !Array.isArray(project.settings) ? project.settings : {}) }
          if (previousNotes && !hasImportBaselines(settings)) settings.codeImportNotes = previousNotes
          const merged = mergeImportedNotes(memory?.content ?? null, settings, archive.notes)
          if ('limitExceeded' in merged) {
            throw new ImportConflict('Лимит импортированных заметок в AI-памяти — 8 000 символов. Снимите галочку памяти, чтобы сохранить данные в ZIP.', 413)
          }
          conflicts = merged.conflicts
          memorySummary = `AI-память: добавлено ${merged.added}, обновлено ${merged.updated}, без изменений ${merged.unchanged}, сохранено при конфликте ${conflicts.length}.`
          memoryPageId = memory?.id
          if (!memory) {
            const created = await tx.page.create({
              data: {
                projectId: project.id, title: 'AI Память', icon: 'lucide:BrainCircuit', isMemory: true, isPublic: false,
                position: position + 1, content: merged.content,
              },
              select: { id: true },
            })
            memoryPageId = created.id
          } else if (merged.changed) {
            const result = await tx.page.updateMany({
              where: { id: memory.id, updatedAt: memory.updatedAt, isDeleted: false },
              data: { content: merged.content, yjsState: null },
            })
            if (!result.count) throw new ImportConflict('AI-память изменилась во время импорта. Повторите отправку.', 409)
          }
          await tx.project.update({
            where: { id: project.id }, data: { aiMemoryPageId: memoryPageId, settings: merged.settings },
          })
        }
        const attachment = await tx.attachment.create({
          data: {
            workspaceId, projectId: project.id, filename: 'project.zip', mimeType: 'application/zip',
            storagePath, size, metadata: { source: SOURCE, ownerId, requestHash, memoryConflicts: conflicts.length },
          },
          select: { id: true },
        })
        await tx.page.create({
          data: {
            id: importId, projectId: project.id, title: 'Импорт из SinoutX Code', isPublic: false, position,
            attachments: { connect: { id: attachment.id } },
            content: { type: 'doc', content: [
              { type: 'paragraph', content: [{ type: 'text', text: `В архиве ${entries.length} файлов с выбранными данными проекта.` }] },
              { type: 'paragraph', content: [{
                type: 'text', text: 'Скачать архив проекта',
                marks: [{ type: 'link', attrs: { href: `/api/v1/attachments/${attachment.id}/content` } }],
              }] },
              ...(archive.notes.length ? [{ type: 'paragraph', content: [{
                type: 'text', text: 'Открыть AI-память проекта',
                marks: [{ type: 'link', attrs: { href: `/projects/${project.id}/memory` } }],
              }] }] : []),
              ...(memorySummary ? [{ type: 'paragraph', content: [{ type: 'text', text: memorySummary }] }] : []),
              ...conflicts.map(path => ({ type: 'paragraph', content: [{
                type: 'text', text: `${path}: серверная версия сохранена, новая версия доступна в ZIP.`,
              }] })),
            ] },
          },
        })
        return { projectId: project.id, memoryPageId, memoryConflicts: conflicts.length }
      })
      if (imported.memoryPageId) {
        publish({ type: 'page.updated', workspaceId, projectId: imported.projectId, pageId: imported.memoryPageId }).catch(() => null)
      }
      return reply.code(201).send({ pageId: importId, memoryConflicts: imported.memoryConflicts })
    } catch (error) {
      // Check for a committed upload before removing bytes, including concurrent retries.
      const committed = await prisma.attachment.findFirst({ where: { storagePath }, select: { id: true } })
      if (committed) {
        const result = await existingImport()
        if (typeof result !== 'string') return result
      } else {
        await deleteFile(storagePath).catch(err => req.log.error({ err }, 'Code project import cleanup failed'))
      }
      const previousAttempt = await existingImport()
      if (typeof previousAttempt !== 'string') return previousAttempt
      if (previousAttempt === 'conflict') return reply.code(409).send({ message: 'Этот идентификатор импорта уже использован.' })
      if (error instanceof ImportConflict) return reply.code(error.status).send({ message: error.message })
      req.log.error({ err: error }, 'Code project import transaction failed')
      return reply.code(500).send({ message: 'Не удалось создать проект в SinoutX.' })
    }
  })
}

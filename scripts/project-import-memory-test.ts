import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { PrismaClient } from '@prisma/client'
import AdmZip from 'adm-zip'
import Fastify from 'fastify'

async function main() {
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test',
    MEILI_KEY: 'test', MINIO_PASSWORD: 'test', JWT_SECRET: 'local-test-only-secret-at-least-32-characters',
    ENCRYPTION_KEY: 'local-test-only-encryption-key', MANAGED_AI_KEY: '', DEPLOYMENT_MODE: 'self-hosted',
  })
  const { codeProjectImportRoutes } = await import('../packages/backend/src/modules/llm/project-import.routes.js')
  const { pageRoutes } = await import('../packages/backend/src/modules/page/page.routes.js')
  const { aiRoutes } = await import('../packages/backend/src/modules/ai/ai.routes.js')
  const { minio } = await import('../packages/backend/src/lib/storage.js')
  const { redisPub } = await import('../packages/backend/src/lib/redis.js')
  const workspaceId = 'c0123456789abcdefghijklmno'
  const projectId = 'c0123456789abcdefghijklmnp'
  const otherProjectId = 'c0123456789abcdefghijklmns'
  const memoryId = 'c0123456789abcdefghijklmnr'
  type StoredProject = { id: string; name: string; workspaceId: string; aiMemoryPageId?: string; settings?: object }
  const projects = new Map<string, StoredProject>([[otherProjectId, { id: otherProjectId, workspaceId, name: 'Unrelated' }]])
  type StoredPage = { id: string; projectId: string; isMemory?: boolean; isPublic?: boolean; content: unknown; attachments?: { connect: { id: string } } }
  const pages = new Map<string, StoredPage>()
  const archives = new Map<string, Buffer>()
  type StoredAttachment = { id: string; projectId: string; storagePath: string; size: number; metadata: { ownerId: string } }
  const attachments = new Map<string, StoredAttachment>()
  const eligible = (project: StoredProject, ownerId: string) => [...attachments.values()].some(file =>
    file.projectId === project.id && file.metadata.ownerId === ownerId)
  let concurrentEdit = false
  const prompts: string[] = []
  const fact = 'Синтетическое решение проекта: кодовое слово «малахит».'
  const modelBase = 'https://memory-model.test'
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    assert.ok(String(input).startsWith(modelBase + '/'))
    const data = JSON.parse(String(init?.body))
    prompts.push(data.messages[0].content)
    return new Response('data: {"choices":[{"delta":{"content":"Проверено"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  }
  minio.bucketExists = async () => true
  minio.putObject = (async (_bucket: string, key: string, data: Buffer) => {
    archives.set(key, data)
    return { etag: 'synthetic', versionId: null }
  }) as typeof minio.putObject
  minio.getObject = async (_bucket, key) => Readable.from([archives.get(key)!])
  minio.removeObject = async (_bucket, key) => { archives.delete(key) }
  redisPub.publish = (async () => 0) as typeof redisPub.publish
  const prisma = {
    user: { findUnique: async () => ({ personalWorkspaceId: workspaceId, role: 'OWNER' }) },
    workspace: { findUnique: async () => ({
      settings: { ai: { provider: 'custom', enabledTools: [], providers: { custom: { model: 'fake', apiKey: 'key', baseUrl: modelBase } } } },
    }) },
    workspaceMember: {
      findFirst: async () => ({ workspace: { id: workspaceId, name: 'Test' }, user: { role: 'OWNER' } }),
      findUnique: async ({ where }: { where: { workspaceId_userId: { userId: string } } }) =>
        where.workspaceId_userId.userId === 'owner' ? { role: 'OWNER' } : null,
    },
    projectMember: { findUnique: async () => null },
    project: {
      findFirst: async ({ where }: { where: { id?: string; attachments?: { some: { AND: Array<{ metadata: { equals: string } }> } } } }) => {
        const project = where.id && projects.get(where.id)
        return project && where.attachments && eligible(project, where.attachments.some.AND[1]!.metadata.equals) ? project : null
      },
      findMany: async ({ where }: { where: { attachments?: { some: { AND: Array<{ metadata: { equals: string } }> } } } }) =>
        where.attachments ? [...projects.values()].filter(project => eligible(project, where.attachments!.some.AND[1]!.metadata.equals))
          .map(({ id, name }) => ({ id, name })) : [],
      findUnique: async ({ where }: { where: { id: string } }) => projects.get(where.id),
      create: async ({ data }: { data: { name: string } }) => {
        const id = projects.has(projectId) ? 'c0123456789abcdefghijklmnt' : projectId
        const project = { id, workspaceId, name: data.name }
        projects.set(id, project)
        return project
      },
      update: async ({ where, data }: { where: { id: string }; data: { aiMemoryPageId: string } }) => {
        projects.set(where.id, { ...projects.get(where.id)!, ...data })
      },
    },
    page: {
      findFirst: async () => null,
      findUnique: async ({ where }: { where: { id: string; projectId?: string }; select?: object }) => {
        const page = pages.get(where.id)
        if (!page || (where.projectId && where.projectId !== page.projectId)) return null
        return { ...page, updatedAt: new Date(0), isDeleted: false, project: { workspaceId },
          attachments: page.attachments?.connect ? [attachments.get(page.attachments.connect.id)] : [] }
      },
      create: async ({ data }: { data: StoredPage }) => {
        const page = { ...data, id: data.isMemory ? (data.projectId === projectId ? memoryId : randomUUID()) : data.id }
        pages.set(page.id, page)
        return page
      },
      updateMany: async ({ where, data }: { where: { id: string }; data: Pick<StoredPage, 'content'> }) => {
        if (concurrentEdit) return { count: 0 }
        pages.set(where.id, { ...pages.get(where.id)!, ...data })
        return { count: 1 }
      },
    },
    attachment: {
      findFirst: async ({ where }: { where: { projectId?: string; storagePath?: string } }) =>
        [...attachments.values()].find(item => (where.projectId ? item.projectId === where.projectId : item.storagePath === where.storagePath)),
      create: async ({ data }: { data: Omit<StoredAttachment, 'id'> }) => {
        const storedAttachment = { id: randomUUID(), ...data }
        attachments.set(storedAttachment.id, storedAttachment)
        return storedAttachment
      },
    },
    aiUsage: { create: async () => ({}) },
    $queryRaw: async () => [{ id: projectId }],
    $transaction: async (run: (tx: PrismaClient) => Promise<void>) => run(prisma),
  } as unknown as PrismaClient

  const app = Fastify()
  app.addHook('onRequest', async request => {
    request.authVia = request.url === '/ai/chat' && !request.headers['x-test-key'] ? 'jwt' : 'apikey'
    request.authUser = { id: request.headers['x-test-user'] === 'other' ? 'other' : 'owner', email: '', name: '', role: 'USER' }
  })
  app.register(instance => codeProjectImportRoutes(instance, prisma))
  app.register(instance => pageRoutes(instance, prisma))
  app.register(instance => aiRoutes(instance, prisma))
  const entry = (path: string, text: string | Buffer) => ({
    path, base64: (typeof text === 'string' ? Buffer.from(text) : text).toString('base64'),
  })
  const payload = {
    importId: randomUUID(), workspaceId, name: 'Synthetic imported project', notesToMemory: true,
    entries: [entry('notes/local/decision.md', fact), entry('notes/home/rules.md', 'Ещё одна заметка'), entry('files/other.md', 'ONLY_IN_ZIP')],
  }
  const post = (body: object) => app.inject({ method: 'POST', url: '/code/project-imports', payload: body })
  const getMemory = (headers = {}) => app.inject({ url: `/projects/${projectId}/memory-page`, headers })
  const chat = (id: string, headers = {}) => app.inject({
    method: 'POST', url: '/ai/chat', headers,
    payload: { context: { workspaceId, projectId: id }, messages: [{ role: 'user', content: 'Проверь память' }] },
  })
  try {
    assert.equal((await app.inject('/code/project-imports/destination')).json().projectMemory, true)
    assert.equal((await post({ ...payload, entries: [entry('files/fake.md', 'fake')] })).statusCode, 400)
    assert.equal((await post({ ...payload, entries: [entry('notes/local/binary.md', Buffer.from([0xff]))] })).statusCode, 400)
    assert.equal((await post({ ...payload, entries: [entry('notes/local/large.md', 'x'.repeat(8001))] })).statusCode, 413)
    assert.equal(archives.size, 0)
    assert.equal((await post(payload)).statusCode, 201)
    assert.equal((await post(payload)).statusCode, 200)
    assert.equal((await post({ ...payload, notesToMemory: false })).statusCode, 409)
    assert.equal(archives.size, 1)
    assert.equal(new AdmZip([...archives.values()][0]!).readAsText('notes/local/decision.md'), fact)
    const memory = (await getMemory()).json()
    assert.equal(memory.id, memoryId)
    assert.equal(memory.isPublic, false)
    assert.match(JSON.stringify(memory.content), /малахит/)
    assert.match(JSON.stringify(memory.content), /Ещё одна заметка/)
    assert.doesNotMatch(JSON.stringify(memory.content), /ONLY_IN_ZIP/)
    assert.equal((await getMemory({ 'x-test-user': 'other' })).statusCode, 403)
    assert.equal((await chat(projectId, { 'x-test-user': 'other' })).statusCode, 403)
    assert.equal(prompts.length, 0)
    const answer = (await chat(projectId)).body
    assert.match(answer, /Проверено/)
    assert.match(answer, /memory_context.*малахит/)
    assert.doesNotMatch(answer, /ONLY_IN_ZIP/)
    assert.match(prompts[0]!, /малахит/)
    assert.match((await chat(otherProjectId)).body, /Проверено/)
    assert.doesNotMatch(prompts[1]!, /малахит/)
    assert.doesNotMatch((await chat(projectId, {'x-test-key':'yes'})).body, /memory_context/)
    assert.equal(prompts.length, 3)
    const archiveOnlyId = randomUUID()
    const archiveOnly = await post({ ...payload, importId: archiveOnlyId, notesToMemory: undefined })
    assert.equal(archiveOnly.statusCode, 201)
    assert.equal(projects.get(pages.get(archiveOnlyId)!.projectId)!.aiMemoryPageId, undefined)
    assert.ok((await app.inject('/code/project-imports/projects')).json().projects.some((project: StoredProject) => project.id === projectId))
    assert.deepEqual((await app.inject({ url: '/code/project-imports/projects', headers: { 'x-test-user': 'other' } })).json().projects, [])
    const repeat = { ...payload, importId: randomUUID(), targetProjectId: projectId, entries: [entry('notes/local/decision.md', 'Новое решение')] }
    assert.equal((await post({ ...repeat, targetProjectId: otherProjectId })).statusCode, 403)
    // Reconstruct the baseline for a project imported before the repeat feature existed.
    projects.get(projectId)!.settings = { unrelated: true }
    const editedMemory = pages.get(memoryId)!
    const content = editedMemory.content as { content: Array<{ content: { text: string }[] }> }
    content.content[3]!.content[0]!.text = 'Правка пользователя'
    const sizeBefore = projects.size
    const success = await post(repeat)
    assert.equal(success.statusCode, 201, success.body)
    assert.equal(success.json().memoryConflicts, 0)
    assert.equal((await post(repeat)).statusCode, 200)
    assert.equal(projects.size, sizeBefore)
    assert.equal(pages.get(repeat.importId)!.projectId, projectId)
    assert.match(JSON.stringify(pages.get(memoryId)!.content), /Новое решение/)
    assert.match(JSON.stringify(pages.get(memoryId)!.content), /Правка пользователя/)
    assert.doesNotMatch(JSON.stringify(pages.get(memoryId)!.content), /малахит/)
    assert.equal((projects.get(projectId)!.settings as { unrelated: boolean }).unrelated, true)
    const conflict = { ...repeat, importId: randomUUID(), entries: [entry('notes/home/rules.md', 'Другая версия')] }
    assert.equal((await post(conflict)).json().memoryConflicts, 1)
    assert.equal((await post(conflict)).json().memoryConflicts, 1)
    assert.match(JSON.stringify(pages.get(memoryId)!.content), /Правка пользователя/)
    assert.doesNotMatch(JSON.stringify(pages.get(memoryId)!.content), /Другая версия/)
    assert.equal(new AdmZip([...archives.values()].at(-1)!).readAsText('notes/home/rules.md'), 'Другая версия')
    assert.equal(new AdmZip([...archives.values()][0]!).readAsText('notes/local/decision.md'), fact)
    const countBefore = archives.size
    concurrentEdit = true
    const refused = await post({ ...repeat, importId: randomUUID(), entries: [entry('notes/local/decision.md', 'Ещё новее')] })
    assert.equal(refused.statusCode, 409)
    assert.equal(archives.size, countBefore)
    console.log('PASS scoped memory, compatibility with older imports, selected destination, update without a new project, archive history and conflict preservation')
  } finally {
    globalThis.fetch = originalFetch
    await app.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import Fastify from 'fastify'
import { createPageSchema, pageParamsSchema } from '../packages/backend/src/modules/page/page.schema.js'
import { createTaskSchema } from '../packages/backend/src/modules/task/task.schema.js'

async function main() {
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'
  process.env.MINIO_PASSWORD = 'test'
  process.env.MEILI_KEY = 'test'
  process.env.JWT_SECRET = 'local-test-only-secret-at-least-32-characters'
  const { pageRoutes } = await import('../packages/backend/src/modules/page/page.routes.js')
  const importedId = randomUUID()
  const existingId = 'c0123456789abcdefghijklmno'
  const projectId = 'c0123456789abcdefghijklmnp'
  const pageIds = new Set([importedId, existingId])
  const prisma = {
    page: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        pageIds.has(where.id) ? { id: where.id, projectId, isDeleted: false } : null,
    },
    project: { findUnique: async () => ({ workspaceId: 'personal' }) },
    projectMember: { findUnique: async () => null },
    workspaceMember: {
      findUnique: async ({ where }: { where: { workspaceId_userId: { userId: string } } }) =>
        where.workspaceId_userId.userId === 'owner' ? { role: 'OWNER' } : null,
    },
  } as unknown as PrismaClient

  const app = Fastify()
  app.addHook('onRequest', async (request) => {
    request.authUser = { id: request.headers['x-test-user'] === 'owner' ? 'owner' : 'other', email: '', name: '', role: 'USER' }
  })
  app.register(instance => pageRoutes(instance, prisma))
  try {
    for (const id of pageIds) {
      const url = '/pages/' + id
      const owner = await app.inject({ url, headers: { 'x-test-user': 'owner' } })
      assert.equal(owner.statusCode, 200)
      assert.equal(owner.json().id, id)
      assert.equal((await app.inject(url)).statusCode, 403)
    }
    assert.ok(createPageSchema.safeParse({ projectId, parentPageId: importedId }).success)
    assert.ok(createTaskSchema.safeParse({ projectId, pageId: importedId, title: 'Test' }).success)
    assert.ok(!pageParamsSchema.safeParse({ id: '../invalid' }).success)
    console.log('PASS imported UUID and existing CUID page access, rejected outsider and invalid ID')
  } finally {
    await app.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})

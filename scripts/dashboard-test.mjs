// After npm run build --workspace packages/backend, run node scripts/dashboard-test.mjs.
import Fastify from 'fastify'
import assert from 'node:assert/strict'

Object.assign(process.env, {
  DATABASE_URL: 'postgres://localhost/test', MEILI_KEY: 'test',
  MINIO_PASSWORD: 'test', JWT_SECRET: 'x'.repeat(36),
})
const { projectRoutes } = await import('../packages/backend/dist/modules/project/project.routes.js')
const app = Fastify()
app.addHook('onRequest', async req => { req.authUser = { id: 'me' } })
let role = 'OWNER'
let aiReads = 0
const db = {
  workspaceMember: { findUnique: async () => role ? { role } : null },
  project: { findMany: async () => [{ id: 'p', _count: { tasks: 4 } }] },
  task: {
    groupBy: async () => [{ projectId: 'p', _count: 3 }],
    findMany: async ({ where }) => {
      assert.deepEqual(where.status.notIn, ['DONE', 'CANCELLED'])
      assert.equal(where.dueDate.lt.getUTCHours(), 21) // Midnight in Minsk
      return []
    },
    count: async () => 14,
  },
  page: {
    findMany: async () => {
      aiReads++
      return [{ project: { name: 'demo' }, content: { content: [{ type: 'text', text: 'hello' }] } }]
    },
  },
  aiMessage: {
    findMany: async () => {
      aiReads++
      return [{ toolCalls: [null, { name: 'web_search', status: 'done', params: 'private' }, { name: 'not a tool', status: 'error' }] }]
    },
  },
}

await projectRoutes(app, db)
const url = '/workspaces/c123456789012345678901234/dashboard?timeZone=Europe%2FMinsk'
const get = async () => {
  const res = await app.inject(url)
  assert.equal(res.statusCode, 200, res.body)
  return res.json()
}
const compact = await app.inject(url + '&compact=1')
assert.equal(compact.statusCode, 200)
assert.deepEqual(compact.json().agentActions, [])
assert.deepEqual(compact.json().memories, [])
const data = await get()
assert.equal(data.todayCount, 14)
assert.equal(data.projectStats[0].doneTasks, 3)
assert.equal(data.memories[0].excerpt, 'hello')
assert.deepEqual(data.agentActions, [{ name: 'web_search', status: 'done' }])
role = 'VIEWER'
const view = await get()
assert.deepEqual(view.memories, [])
assert.deepEqual(view.agentActions, [])
assert.equal(aiReads, 2)
role = null
assert.equal((await app.inject(url)).statusCode, 403)
await app.close()
console.log('Dashboard API OK')

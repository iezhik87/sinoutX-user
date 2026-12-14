// Real admin authentication and HTTP history proxy. No paid providers or DB access.
// node --experimental-sqlite --import tsx scripts/search-history-test.ts
import assert from 'node:assert/strict'

async function main() {
  Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test', MEILI_KEY: 'test', MINIO_PASSWORD: 'test',
    JWT_SECRET: 'test-key-with-at-least-thirty-two-characters', ENCRYPTION_KEY: 'test-encryption-key', SEARCH_SERVICE_TOKEN: 'e'.repeat(64), SEARCH_SERVICE_ENABLED: 'false' })
  const { openAudit } = await import('../search-service/audit.mjs')
  const { createSearchServer } = await import('../search-service/server.mjs')
  const audit = await openAudit(':memory:')
  const id = '00000000-0000-4000-8000-000000000001'
  audit.begin(id, { query: 'Оклад Беларусь', queries: ['базовая ставка'], scope: 'a'.repeat(64), actor: { userId: 'user-a', workspaceId: 'ws', channel: 'telegram' } })
  audit.event(id, 'provider_result', { provider: 'serper', query: 'Оклад Беларусь', results: [{ title: 'Source', url: 'https://pravo.by/rule', snippet: 'Data' }] })
  audit.finish(id, { status: 'ok', count: 1, elapsedMs: 100, results: [{ title: 'Source', url: 'https://pravo.by/rule', snippet: 'Data' }] })
  const server = createSearchServer({ token: process.env.SEARCH_SERVICE_TOKEN, auditPath: ':memory:' }, { audit, logger: () => {} })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  process.env.SEARCH_SERVICE_URL = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    const { default: Fastify } = await import('fastify')
    const { default: jwt } = await import('@fastify/jwt')
    const { searchHistoryRoutes } = await import('../packages/backend/src/modules/admin/search-history.routes.js')
    const app = Fastify()
    await app.register(jwt, { secret: process.env.JWT_SECRET! })
    const prisma: any = {
      user: { findMany: async () => [{ id: 'user-a', name: 'Оля', email: 'olga@example.invalid' }] },
      workspace: { findMany: async () => [{ id: 'ws', name: 'Личное' }] },
      apiKey: { findUnique: async () => ({ id: 'key', name: 'Code', user: { id: 'user-a', name: 'Owner', email: 'owner@example.invalid', role: 'OWNER', isActive: true } }), update: async () => ({}) },
    }
    await app.register(instance => searchHistoryRoutes(instance, prisma), { prefix: '/api/v1' })
    const bearer = (role: string) => 'Bearer ' + app.jwt.sign({ id: 'admin', name: 'Operator', email: 'operator@example.invalid', role })
    const ask = (url = '/api/v1/admin/search/history', auth?: string) => app.inject({ method: 'GET', url, headers: auth ? { Authorization: auth } : {} })
    assert.equal((await ask()).statusCode, 401)
    assert.equal((await ask(undefined, bearer('MEMBER'))).statusCode, 403)
    assert.equal((await ask(undefined, 'Bearer sk_sinoutx_test')).statusCode, 403, 'Even owner API keys cannot enumerate global history')
    const response = await ask(undefined, bearer('ADMIN'))
    assert.equal(response.statusCode, 200); assert.equal(response.json().total, 1)
    assert.equal(response.json().users[0].name, 'Оля'); assert.equal(response.json().workspaces[0].name, 'Личное')
    assert.equal((await ask('/api/v1/admin/search/history?userId=other', bearer('OWNER'))).json().total, 0)
    assert.equal((await ask('/api/v1/admin/search/history?limit=10000', bearer('ADMIN'))).statusCode, 400)
    assert.equal((await ask('/api/v1/admin/search/history?from=bad', bearer('ADMIN'))).statusCode, 400)
    assert.equal((await ask('/api/v1/admin/search/history?from=2020-01-01T00:00:00Z', bearer('ADMIN'))).statusCode, 200)
    const detail = await ask('/api/v1/admin/search/history/' + id, bearer('ADMIN'))
    assert.equal(detail.statusCode, 200); assert.equal(detail.json().events[0].data.provider, 'serper')
    assert.equal((await ask('/api/v1/admin/search/history/not-a-uuid', bearer('ADMIN'))).statusCode, 400)
    assert.equal((await ask('/api/v1/admin/search/history/00000000-0000-4000-8000-000000000002', bearer('ADMIN'))).statusCode, 404)
    assert.ok(!JSON.stringify(detail.json()).includes(process.env.SEARCH_SERVICE_TOKEN!))
    await app.close()
    console.log('PASS real JWT admin/owner access, denied member/anonymous/owner API keys, filters, user/workspace enrichment, request details, missing IDs and history readable after search rollout flag is off')
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(resolve)); audit.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })

// Real backend adapter and Code route against a local private Search HTTP server.
// node --import tsx scripts/search-service-test.ts
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

async function main() {
  Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test', MEILI_KEY: 'test', MINIO_PASSWORD: 'test',
    JWT_SECRET: 'test-key-with-at-least-thirty-two-characters', ENCRYPTION_KEY: 'test-encryption-key',
    SEARCH_SERVICE_ENABLED: 'true', SEARCH_SERVICE_TOKEN: 'f'.repeat(64), SEARCH_API: 'serper', SEARCH_API_KEY: 'private-paid-key', BROWSER_SEARCH_MODE: 'off' })
  const { createSearchServer } = await import('../search-service/server.mjs')
  let last: any, mode = 'ok', serviceCalls = 0
  const server = createSearchServer({ token: process.env.SEARCH_SERVICE_TOKEN }, { logger: () => {}, service: { search: async (input: any) => {
    last = input; serviceCalls++
    if (mode === 'http_error') throw new Error('internal details must not be returned')
    return { version: mode === 'bad_version' ? 2 : 1, requestId: '00000000-0000-4000-8000-000000000001', source: 'sinoutx-search', status: mode,
      results: ['empty', 'unavailable'].includes(mode) ? [] : [{ title: 'Official', url: 'https://pravo.by/rule', snippet: 'Search lead', content: mode === 'blocked_read' ? undefined : 'Read excerpt', readStatus: mode === 'blocked_read' ? 'blocked' : 'ok', provider: 'serper', fetchedAt: '2026-12-02T12:00:00Z', truncated: true, resolvedUrl: 'https://pravo.by/final', sourceType: 'public_authority', variants: [0], jurisdictionMatch: 'match', authorityCountry: 'by', relevance: 0.8, excerptRelevance: 0.4 }],
      evidence: { distinctHosts: 1, authorityReads: 1, documentationReads: 0, truncatedReads: 1, unmatchedReads: 0 },
      queries: [input.query], coverage: [{ variant: 0, found: true, returned: true, read: true, matched: true, aligned: false, missingNumbers: ['71', 'untrusted', 100] }], attempts: [{ provider: 'serper', variant: 0, status: 'ok', count: 1, elapsedMs: 2 }],
    }
  } } })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  process.env.SEARCH_SERVICE_URL = url
  const original = globalThis.fetch
  let legacyCalls = 0
  globalThis.fetch = (async (input: any, init: any) => {
    const target = String(input?.url ?? input)
    if (target.startsWith(url)) return original(input, init)
    if (target === 'https://google.serper.dev/search') { legacyCalls++; return Response.json({ organic: [{ title: 'Legacy', link: 'https://example.org', snippet: 'Old path' }] }) }
    throw new Error('Unexpected external request in test')
  }) as any
  try {
    const { config } = await import('../packages/backend/src/config/index.js')
    const { webSearch } = await import('../packages/backend/src/modules/ai/ai.service.js')
    const { compactSearchResult } = await import('../packages/backend/src/lib/searchService.js')
    const many = Array.from({ length: 20 }, (_, i) => ({ title: 'Source ' + i, url: 'https://example.org/' + i, snippet: 'a'.repeat(1000),
      ...(i > 16 ? { content: 'b'.repeat(1600), readStatus: 'ok' } : {}) }))
    const compact = compactSearchResult(JSON.stringify({ results: many, coverage: [{ variant: 0, found: true }] }))
    assert.ok(compact.length <= 16000)
    assert.equal(JSON.parse(compact).results.filter((hit: any) => hit.content?.length === 1600).length, 3)
    assert.equal(JSON.parse(compact).coverage[0].found, true)
    const opts = { userId: 'user-a', workspaceId: 'ws', searchRegion: 'by-be', userLanguage: 'be' as const, readPages: 1, queries: ['base rate'] }
    const out = await webSearch('salary Belarus', 3, opts, {} as any)
    assert.equal(out.source, 'sinoutx-search'); assert.equal(out.results?.[0].content, 'Read excerpt')
    assert.equal(last.country, 'by'); assert.equal(last.language, 'all'); assert.equal(last.ui_language, 'be'); assert.equal(last.read_pages, 1)
    assert.equal(last.jurisdiction, 'by', 'An explicit country in an API query also scopes the search')
    assert.equal(last.scope, createHash('sha256').update(JSON.stringify(['user-a', 'ws'])).digest('hex'))
    assert.deepEqual(last.actor, { userId: 'user-a', workspaceId: 'ws', channel: 'chat', apiKeyId: null })
    assert.deepEqual(last.queries, ['base rate']); assert.equal(legacyCalls, 0)
    const oldScope = last.scope
    await webSearch('salary Belarus', 3, { ...opts, userId: 'user-b' }, {} as any)
    assert.notEqual(last.scope, oldScope)

    const { default: Fastify } = await import('fastify')
    const { webSearchRoutes } = await import('../packages/backend/src/modules/llm/search.routes.js')
    const app = Fastify()
    app.addHook('onRequest', async req => { Object.assign(req, { authVia: req.headers['x-test-jwt'] ? 'jwt' : 'apikey', authUser: { id: 'user-a' }, authApiKeyId: 'key-server-assigned', authWorkspaceScope: ['ws'] }) })
    const prisma: any = { workspaceMember: { findFirst: async () => null }, workspace: { findUnique: async () => ({ settings: { ai: { searchRegion: 'by-be' } } }) } }
    await app.register(instance => webSearchRoutes(instance, prisma), { prefix: '/api/v1' })
    const ask = (payload: any = { query: 'salary Belarus', limit: 3, readPages: 1 }) => app.inject({ method: 'POST', url: '/api/v1/search/web', payload })
    let response = await ask()
    assert.equal(response.statusCode, 200); assert.equal(response.json().results[0].readStatus, 'ok')
    assert.equal(response.json().search.evidence.authorityReads, 1)
    assert.equal(response.json().search.coverage[0].matched, true)
    assert.equal(response.json().search.coverage[0].aligned, false)
    assert.deepEqual(response.json().search.coverage[0].missingNumbers, ['71'])
    assert.equal(response.json().results[0].jurisdictionMatch, 'match')
    assert.equal(response.json().results[0].excerptRelevance, 0.4)
    assert.equal(response.json().results[0].truncated, true); assert.equal(response.json().results[0].resolvedUrl, 'https://pravo.by/final')
    assert.deepEqual(last.actor, { userId: 'user-a', workspaceId: 'ws', channel: 'code', apiKeyId: 'key-server-assigned' })
    assert.equal(response.json().search.status, 'ok'); assert.equal(response.json().results[0].provider, 'serper')
    assert.equal((await ask({ query: 'salary Belarus', readPages: 4 })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/search/web', headers: { 'x-test-jwt': '1' }, payload: { query: 'a' } })).statusCode, 401)
    mode = 'empty'; response = await ask(); assert.equal(response.statusCode, 200); assert.deepEqual(response.json().results, [])
    mode = 'unavailable'; assert.equal((await ask()).statusCode, 503)
    mode = 'http_error'; const failed = await webSearch('salary', 3, opts, {} as any); assert.equal(failed.searchUnavailable, true); assert.equal(legacyCalls, 0, 'No silent paid legacy retry')
    mode = 'bad_version'; assert.equal((await webSearch('salary', 3, opts, {} as any)).searchUnavailable, true)
    mode = 'ok'; config.SEARCH_SERVICE_ENABLED = false
    const old = await ask()
    assert.equal(old.statusCode, 200); assert.equal(old.json().results[0].title, 'Legacy'); assert.equal(old.json().search, undefined)
    assert.equal(legacyCalls, 1)
    await app.close()
    assert.ok(serviceCalls >= 7)
    console.log('PASS real private HTTP adapter, locale/scope isolation, read/provenance, Code API compatibility/auth/validation, empty vs unavailable, malformed response, no duplicate paid fallback and opt-out rollback')
  } finally { globalThis.fetch = original; server.closeAllConnections(); await new Promise<void>(resolve => server.close(resolve)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })

import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openAudit } from '../audit.mjs'
import { SearchService, validateInput } from '../search.mjs'
import { createSearchServer } from '../server.mjs'

const input = (patch = {}) => validateInput({ query: '"Оклад Беларусь"', scope: 'a'.repeat(64), read_pages: 1, actor: { userId: 'user-a', workspaceId: 'ws-a', channel: 'telegram' }, ...patch })
const config = { api: 'serper', apiKey: 'PROVIDER-SECRET-NOT-IN-HISTORY', browserMode: 'off', deadlineMs: 1000 }
const token = 'f'.repeat(64)

test('fallback read failures and recovered document metadata are retained in the durable trace', async () => {
  const audit = await openAudit(':memory:')
  try {
    let reads = 0
    const service = new SearchService(config, { audit, providers: { serper: async () => ({ results: [
      { title: 'Broken document', url: 'https://example.org/a.docx' }, { title: 'PDF mirror', url: 'https://example.org/b.pdf' },
    ] }) }, reader: async url => {
      if (++reads === 1) { const error = new Error('Bad file'); error.code = 'invalid_document'; throw error }
      return { content: '[Page 4]\nHighest category | 9', url, format: 'pdf', pagesRead: 10, pagesTotal: 10, excerptStart: 3200 }
    } })
    const out = await service.search(input())
    const events = audit.detail(out.requestId).events.filter(e => e.type === 'read_result')
    assert.deepEqual(events.map(e => e.data.status), ['invalid_document', 'ok'])
    assert.equal(events[1].data.format, 'pdf'); assert.equal(events[1].data.pagesRead, 10)
    assert.equal(events[1].data.excerptStart, 3200); assert.match(events[1].data.content, /Highest category/)
    assert.equal(audit.detail(out.requestId).response.reads.succeeded, 1)
  } finally { audit.close() }
})

test('full request records actor, rewrites, provider results, reads and exact final response; cache hits are separate', async () => {
  const audit = await openAudit(':memory:')
  try {
    let calls = 0
    const service = new SearchService(config, { audit, providers: { serper: async () => ({ results: ++calls === 1 ? [] : [{ title: 'Rule', url: 'https://pravo.by/rule', snippet: 'Found lead' }] }) },
      reader: async url => ({ url, title: 'Rule', content: 'Read text: base 300', readStatus: 'ok', fetchedAt: '2026-12-02T12:00:00Z', truncated: false }),
    })
    const out = await service.search(input())
    const detail = audit.detail(out.requestId)
    assert.equal(detail.actor.userId, 'user-a'); assert.equal(detail.actor.channel, 'telegram')
    assert.equal(detail.input.query, '"Оклад Беларусь"')
    assert.deepEqual(detail.events.filter(e => e.type === 'provider_start').map(e => e.data.query), ['"Оклад Беларусь"', 'Оклад Беларусь'])
    assert.equal(detail.events.find(e => e.type === 'read_result').data.content, 'Read text: base 300')
    assert.deepEqual(detail.response, out)
    assert.equal(detail.events.at(-1).type, 'completed')
    assert.ok(detail.completedAt)
    assert.ok(!JSON.stringify(detail).includes(config.apiKey))
    const cached = await service.search(input())
    assert.equal(cached.cached, true); assert.notEqual(cached.requestId, out.requestId)
    assert.deepEqual(audit.detail(cached.requestId).events.map(e => e.type), ['cache_hit', 'completed'])
    assert.equal(audit.list().total, 2)
    assert.equal(audit.list({ q: out.requestId }).requests[0].requestId, out.requestId)
    assert.equal(audit.list({ provider: 'serper' }).total, 1)
  } finally { audit.close() }
})

test('all-time/month/user/status/text filters, literal SQL patterns and keyset pagination', async () => {
  const audit = await openAudit(':memory:')
  try {
    const ids = []
    for (let i = 0; i < 8; i++) {
      const id = randomUUID(); ids.push(id)
      audit.begin(id, input({ query: i === 0 ? '100%_ОКЛАД' : `Оклад ${i}`, actor: { userId: i % 2 ? 'user-a' : 'user-b', channel: 'code' } }))
      audit.finish(id, { status: i % 2 ? 'ok' : 'empty', count: i % 2, elapsedMs: 5, results: [] })
    }
    audit.db.prepare('UPDATE requests SET started_at=? WHERE request_id=?').run('2026-01-15T12:00:00.000Z', ids[0])
    assert.equal(audit.list().total, 8)
    assert.equal(audit.list({ from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' }).total, 1)
    assert.equal(audit.list({ userId: 'user-a' }).total, 4)
    assert.equal(audit.list({ status: 'empty', channel: 'code' }).total, 4)
    assert.equal(audit.list({ q: '100%_оклад' }).total, 1)
    assert.equal(audit.list({ q: "'; DROP TABLE requests; --" }).total, 0)
    const seen = new Set(); let cursor
    do {
      const page = audit.list({ limit: 3, cursor })
      for (const row of page.requests) { assert.ok(!seen.has(row.requestId)); seen.add(row.requestId) }
      cursor = page.nextCursor
    } while (cursor)
    assert.equal(seen.size, 8)
    for (const params of [{ limit: 1000 }, { provider: "serper'" }, { from: 'yesterday' }, { cursor: '../file' }]) assert.throws(() => audit.list(params))
    assert.throws(() => audit.detail('../file'))
  } finally { audit.close() }
})

test('history survives reopen and unfinished requests are marked interrupted', async () => {
  const tools = resolve(dirname(fileURLToPath(import.meta.url)), '../../.tools')
  // search-service/test → repo/.tools, verified before recursive test cleanup.
  mkdirSync(tools, { recursive: true })
  const temp = mkdtempSync(join(tools, 'audit-test-'))
  assert.equal(dirname(resolve(temp)), tools)
  const filename = join(temp, 'history.sqlite')
  let audit
  try {
    audit = await openAudit(filename)
    const id = randomUUID()
    audit.begin(id, input()); audit.event(id, 'provider_start', { provider: 'serper', query: 'test' })
    audit.close(); audit = await openAudit(filename)
    assert.equal(audit.detail(id).status, 'interrupted')
    assert.equal(audit.detail(id).events.length, 1)
    assert.ok(audit.detail(id).completedAt)
  } finally { audit?.close(); rmSync(temp, { recursive: true, force: true }) }
})

test('failed history writes stop work instead of silently dropping audit events', async () => {
  let calls = 0
  const providers = { serper: async () => { calls++; return { results: [] } } }
  const badBegin = { begin() { throw new Error('disk full') } }
  await assert.rejects(new SearchService(config, { audit: badBegin, providers }).search(input()))
  assert.equal(calls, 0)
  const badEvent = { begin() {}, event() { throw new Error('disk full') }, fail() {} }
  await assert.rejects(new SearchService(config, { audit: badEvent, providers }).search(input()))
  assert.equal(calls, 0)
})

test('authenticated history API includes the queue and rejects unauthenticated reads', async () => {
  const audit = await openAudit(':memory:')
  const server = createSearchServer({ token, auditPath: ':memory:' }, { audit, logger: () => {}, providers: { duckduckgo: async () => ({ results: [] }) } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  try {
    const response = await fetch(base + '/search', { method: 'POST', headers, body: JSON.stringify(input()) })
    const out = await response.json()
    assert.equal(response.status, 200)
    assert.equal((await fetch(base + '/history')).status, 401)
    const history = await (await fetch(base + '/history', { headers })).json()
    assert.equal(history.total, 1)
    const detail = await (await fetch(base + '/history/' + out.requestId, { headers })).json()
    assert.equal(detail.actor.userId, 'user-a')
    assert.deepEqual(detail.events.slice(0, 2).map(e => e.type), ['queued', 'queue_acquired'])
    assert.equal(detail.events.at(-1).type, 'completed')
    assert.deepEqual(detail.response, out)
    assert.equal((await fetch(base + '/history/' + randomUUID(), { headers })).status, 404)
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); audit.close() }
})

test('queue overflow is durably recorded with actor and returned error, too', async () => {
  const audit = await openAudit(':memory:')
  let release
  const gate = new Promise(resolve => { release = resolve })
  const server = createSearchServer({ token, auditPath: ':memory:' }, { audit, logger: () => {}, service: { search: async (_input, _signal, trace) => { await gate; return { requestId: trace.requestId, status: 'empty', count: 0, results: [] } } } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  try {
    const calls = Array.from({ length: 11 }, () => fetch(base + '/search', { method: 'POST', headers, body: JSON.stringify(input()) }))
    try {
      const first = await Promise.race(calls)
      assert.equal(first.status, 503)
      const response = await first.json(), record = audit.detail(response.requestId)
      assert.equal(record.actor.userId, 'user-a'); assert.equal(record.status, 'unavailable')
      assert.equal(record.response.error.code, 'busy')
      assert.ok(record.events.some(event => event.type === 'queue_rejected'))
    } finally { release() }
    await Promise.all(calls)
    assert.equal(audit.list().total, 11)
    assert.equal(audit.list({ status: 'running' }).total, 0)
  } finally { release(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); audit.close() }
})

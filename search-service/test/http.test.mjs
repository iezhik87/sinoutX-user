import test from 'node:test'
import assert from 'node:assert/strict'
import { createSearchServer, configuration } from '../server.mjs'

const token = 'f'.repeat(64), scope = 'a'.repeat(64)
async function serve(dependencies, run) {
  const server = createSearchServer({ token }, { ...dependencies, logger: () => {} })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const post = (data, patch = {}) => fetch(url + '/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...patch.headers }, body: typeof data === 'string' ? data : JSON.stringify(data), ...patch })
  try { await run({ url, post }) } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}

test('service rejects an absent/weak token configuration', () => {
  assert.throws(() => configuration({})); assert.throws(() => configuration({ SEARCH_SERVICE_TOKEN: 'changeme' }))
  assert.equal(configuration({ SEARCH_SERVICE_TOKEN: token }).token, token)
})

test('private HTTP boundary, validation and JSON statuses', async () => {
  let calls = 0
  await serve({ service: { search: async input => { calls++; return { version: 1, status: 'empty', results: [], scope: input.scope } } } }, async ({ url, post }) => {
    assert.equal((await fetch(url + '/health')).status, 200)
    assert.equal((await fetch(url + '/search')).status, 401)
    assert.equal((await post({ query: 'ok', scope }, { headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' } })).status, 401)
    assert.equal((await post('{')).status, 400)
    assert.equal((await post({ query: 'ok', scope: '' })).status, 400)
    assert.equal((await post({ query: 'ok', scope, read_pages: 4 })).status, 400)
    assert.equal((await post('x'.repeat(9000))).status, 413)
    const response = await post({ query: 'ok', scope })
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal((await response.json()).status, 'empty'); assert.equal(calls, 1)
  })
})

test('two active requests, bounded waiting queue and overflow rejection', async () => {
  let release, active = 0, maximum = 0
  const gate = new Promise(resolve => { release = resolve })
  await serve({ service: { search: async () => { active++; maximum = Math.max(maximum, active); await gate; active--; return { results: [], status: 'empty' } } } }, async ({ post, url }) => {
    const requests = Array.from({ length: 11 }, () => post({ query: 'ok', scope }))
    try {
      for (let i = 0; i < 50; i++) {
        const health = await (await fetch(url + '/health')).json()
        if (health.active === 2 && health.queued === 8) break
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      const first = await Promise.race(requests)
      assert.equal(first.status, 503)
    } finally { release() }
    const responses = await Promise.all(requests)
    assert.equal(responses.filter(r => r.status === 503).length, 1)
    assert.equal(maximum, 2)
  })
})

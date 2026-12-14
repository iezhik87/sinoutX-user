import test from 'node:test'
import assert from 'node:assert/strict'
import { SearchService, validateInput, queryVariants } from '../search.mjs'
import { createProviders, ProviderError, text } from '../providers.mjs'
import { publicAddress, publicTarget, readPage, decodeText } from '../reader.mjs'

const scope = 'a'.repeat(64)
const input = (patch = {}) => validateInput({ query: 'Беларусь оклад', scope, ...patch })
const config = { api: 'serper', apiKey: 'secret-test-key', browserMode: 'off', deadlineMs: 1000 }
const hit = (patch = {}) => ({ title: 'Беларусь оклад', url: 'https://example.org/rule', snippet: 'Публичный документ', ...patch })

test('input bounds and exact phrase relaxation preserve supplied numbers/dates', () => {
  assert.throws(() => input({ scope: '' }))
  assert.throws(() => input({ read_pages: 4 }))
  assert.throws(() => input({ limit: 0 }))
  assert.throws(() => input({ queries: ['a', 'b', 'c', 'd'] }))
  assert.throws(() => input({ language: 'not-language' }))
  assert.deepEqual(queryVariants(input({ query: '«14 разряд» "1,309" 2026' })), ['«14 разряд» "1,309" 2026', '14 разряд 1,309 2026'])
})

test('empty API results are retried without quotes, not replaced with a factual guess', async () => {
  const calls = [], logs = []
  const service = new SearchService(config, { logger: entry => logs.push(entry), providers: {
    serper: async (query, opts) => { calls.push({ query, country: opts.country }); return { results: query.includes('"') ? [] : [hit()] } },
  } })
  const out = await service.search(input({ query: '"Беларусь оклад"', country: 'by' }))
  assert.equal(out.status, 'ok'); assert.equal(calls.length, 2)
  assert.deepEqual(calls.map(c => c.query), ['"Беларусь оклад"', 'Беларусь оклад'])
  assert.equal(calls[1].country, 'by')
  assert.deepEqual(out.attempts.map(a => a.status), ['empty', 'ok'])
  assert.doesNotMatch(JSON.stringify(logs), /Беларусь|оклад|secret-test-key/)
})

test('authentication/quota failure does not spend another paid attempt', async () => {
  let paid = 0
  const service = new SearchService(config, { providers: {
    serper: async () => { paid++; throw new ProviderError('rate_limited', 429) },
    searxng: async () => ({ results: [hit()] }),
  } })
  const out = await service.search(input({ query: '"quoted"' }))
  assert.equal(paid, 1); assert.equal(out.status, 'ok'); assert.equal(out.degraded, true)
  assert.equal(out.attempts[0].httpStatus, 429)
})

test('HTTP 402 quota exhaustion is not retried as a second paid query', async () => {
  let calls = 0
  const service = new SearchService(config, { providers: { serper: async () => { calls++; throw new ProviderError('quota_exhausted', 402) }, searxng: async () => ({ results: [hit()], unlinked: ['', '  '] }) } })
  const out = await service.search(input({ query: '"quoted"' }))
  assert.equal(calls, 1); assert.equal(out.status, 'ok'); assert.equal(out.results.length, 1)
  assert.equal(out.attempts[0].status, 'quota_exhausted')
})

test('weak engine results do not prevent a successful browser fallback', async () => {
  const service = new SearchService({ ...config, api: '', browserMode: 'fallback' }, { providers: {
    searxng: async () => ({ results: [hit({ engine: 'seznam' })] }),
    duckduckgo: async () => { throw new ProviderError('blocked', 202) },
    browser: async () => ({ results: [hit({ title: 'Bing result', engine: 'bing' })] }),
  } })
  const out = await service.search(input())
  assert.equal(out.results[0].engine, 'bing')
  assert.deepEqual(out.attempts.map(a => a.status), ['weak', 'blocked', 'ok'])
})

test('clean empty, unavailable and partial/weak results are distinct', async () => {
  const make = providers => new SearchService({ ...config, api: '' }, { providers })
  assert.equal((await make({ searxng: async () => ({ results: [] }) }).search(input())).status, 'empty')
  assert.equal((await make({ searxng: async () => { throw new Error('network failure') } }).search(input())).status, 'unavailable')
  assert.equal((await make({ searxng: async () => ({ results: [hit({ engine: 'seznam' })] }) }).search(input())).status, 'partial')
  const direct = await make({ searxng: async () => ({ results: [], unlinked: ['Unverified answer card'] }) }).search(input())
  assert.equal(direct.status, 'partial'); assert.equal(direct.results[0].url, '')
})

test('additional fact queries are actually searched even if the first has results', async () => {
  const calls = []
  const providers = Object.fromEntries(['serper', 'searxng'].map(provider => [provider, async q => {
    calls.push([provider, q]); return { results: [hit({ url: `https://example.org/${calls.length}` })] }
  }]))
  const out = await new SearchService(config, { providers }).search(input({ queries: ['base rate', 'job grade', 'coefficient'] }))
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.map(c => c[0]), ['serper', 'serper', 'searxng', 'searxng'])
  assert.ok(out.coverage.every(item => item.found))
})

test('cache key includes tenant, country, language and read options; no failed-search caching', async () => {
  let calls = 0
  const service = new SearchService(config, { providers: { serper: async () => { calls++; return { results: [hit()] } } } })
  const first = await service.search(input())
  first.results[0].title = 'client mutation'
  assert.equal((await service.search(input())).cached, true)
  assert.notEqual((await service.search(input())).results[0].title, 'client mutation')
  for (const patch of [{ scope: 'b'.repeat(64) }, { country: 'by' }, { language: 'be' }]) await service.search(input(patch))
  assert.equal(calls, 4)
  const empty = new SearchService(config, { providers: { serper: async () => { calls++; return { results: [] } } } })
  await empty.search(input()); await empty.search(input())
  assert.equal(calls, 6)
})

test('reading is optional, failed/blocked reads retain the useful search leads', async () => {
  let reads = 0
  const service = new SearchService(config, { providers: { serper: async () => ({ results: [hit()] }) }, reader: async () => { reads++; throw new ProviderError('private_address') } })
  const plain = await service.search(input())
  assert.equal(reads, 0); assert.equal(plain.results[0].readStatus, 'not_requested')
  const out = await service.search(input({ read_pages: 1 }))
  assert.equal(reads, 1); assert.equal(out.status, 'partial'); assert.equal(out.results[0].readStatus, 'private_address')
})

test('URL deduplication and transparent relevance ordering preserve provenance', async () => {
  const service = new SearchService(config, { providers: { serper: async () => ({ results: [
    hit({ title: 'unrelated', url: 'https://example.net/a', snippet: 'other' }),
    hit({ url: 'https://pravo.by/rule?utm_source=ad#part' }),
    hit({ url: 'https://pravo.by/rule' }),
    hit({ url: 'javascript:alert(1)' }),
  ] }) } })
  const out = await service.search(input({ country: 'by' }))
  assert.equal(out.results.length, 2); assert.equal(out.results[0].url, 'https://pravo.by/rule')
  assert.equal(out.results[0].sourceType, 'public_authority'); assert.equal(out.results[0].provider, 'serper')
})

test('request deadline stops upstream work and reports a safe diagnostic', async () => {
  const service = new SearchService({ ...config, deadlineMs: 15 }, { providers: { serper: async (_q, _opts, signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ results: [] }), 200)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  }) } })
  const out = await service.search(input())
  assert.equal(out.status, 'unavailable'); assert.equal(out.degraded, true)
  assert.equal(out.attempts[0].status, 'timeout')
})

test('page reader rejects local/private/mapped/reserved IPs and mixed DNS answers', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', '2001:db8::1', '2001::1', '2001:0000:1::1', '2002:7f00:1::', '3fff::1']) assert.equal(publicAddress(ip), false, ip)
  assert.equal(publicAddress('8.8.8.8'), true); assert.equal(publicAddress('2606:4700:4700::1111'), true)
  for (const url of ['file:///etc/passwd', 'http://127.1/a', 'http://2130706433/', 'https://user:password@example.org/', 'https://example.org:8080/']) await assert.rejects(publicTarget(url))
  await assert.rejects(publicTarget('https://example.org', async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]))
})

test('redirect targets are revalidated and the resolved address is pinned', async () => {
  let calls = 0
  await assert.rejects(readPage('https://example.org', {
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async target => { calls++; assert.equal(target.address.address, '8.8.8.8'); return { status: 302, location: 'http://127.0.0.1/admin' } },
  }), error => error.code === 'private_address')
  assert.equal(calls, 1)
  const out = await readPage('https://example.org', {
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => ({ status: 200, type: 'text/html', body: '<title>Rule</title><main><nav>noise</nav>Base <b>300</b><script>do not execute</script></main>' }),
  })
  assert.equal(out.content, 'Base 300'); assert.equal(out.readStatus, 'ok')
  assert.equal(text('<script>malformed'), '')
})

test('all four paid adapters map provider payloads, locale and credentials correctly', async () => {
  for (const api of ['serper', 'brave', 'google_cse', 'tavily']) {
    let request
    const providers = createProviders({ ...config, api, cx: 'cx' }, async (url, opts) => {
      request = { url: String(url), ...opts }
      return Response.json({ organic: [{ title: 'A', link: 'https://example.org', snippet: 'S' }], web: { results: [{ title: 'A', url: 'https://example.org', description: '<b>S</b>' }] }, items: [{ title: 'A', link: 'https://example.org', snippet: 'S' }], results: [{ title: 'A', url: 'https://example.org', content: 'S' }] })
    })
    const out = await providers[api]('query', { limit: 3, country: 'by', language: 'ru' }, AbortSignal.timeout(1000))
    assert.equal(out.results[0].snippet, 'S'); assert.equal(request.redirect, 'error')
    if (api === 'serper') { assert.equal(JSON.parse(request.body).gl, 'by'); assert.equal(JSON.parse(request.body).hl, 'ru'); assert.equal(request.headers['X-API-KEY'], config.apiKey) }
    if (api === 'brave') { assert.equal(new URL(request.url).searchParams.get('country'), 'BY'); assert.equal(request.headers['X-Subscription-Token'], config.apiKey) }
  }
})

test('answer language does not restrict multilingual source search', async () => {
  const requests = []
  const providers = createProviders({ ...config, searxng: 'https://search.test' }, async (url, options) => {
    requests.push({ url: String(url), body: options.body })
    return Response.json({ organic: [], results: [] })
  })
  const opts = input({ language: 'all', ui_language: 'be', country: 'by' })
  await providers.serper('query', opts, AbortSignal.timeout(1000))
  await providers.searxng('query', opts, AbortSignal.timeout(1000))
  assert.equal(JSON.parse(requests[0].body).hl, 'be')
  assert.equal(new URL(requests[1].url).searchParams.get('language'), 'all')
})

test('DNS lookup obeys the read deadline without making an HTTP connection', async () => {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 10)
  try {
    await assert.rejects(readPage('https://example.org', { signal: abort.signal, resolve: () => new Promise(() => {}), request: async () => { throw new Error('Must not connect') } }), error => error.name === 'AbortError')
  } finally { clearTimeout(timer) }
})

test('browser transport success with all engines blocked is not a clean empty search', async () => {
  const service = new SearchService({ ...config, api: '', browserMode: 'primary' }, { providers: { browser: async () => ({ results: [], browserStatus: [{ engine: 'google', status: 'blocked' }, { engine: 'bing', status: 'timeout' }] }) } })
  const out = await service.search(input())
  assert.equal(out.status, 'unavailable'); assert.equal(out.degraded, true)
  assert.equal(out.attempts[0].engineAttempts[0].status, 'blocked')
})

test('reader preserves Cyrillic in UTF-8 and legacy Windows-1251 documents', () => {
  assert.equal(decodeText(Buffer.from('Беларусь'), 'text/html; charset=utf-8'), 'Беларусь')
  assert.equal(decodeText(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), 'text/plain; charset=windows-1251'), 'Привет')
  assert.throws(() => decodeText(Buffer.from('bad'), 'text/plain; charset=unknown-codec'))
})

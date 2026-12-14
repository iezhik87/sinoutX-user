import http from 'node:http'
import { timingSafeEqual, randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { SearchService, validateInput } from './search.mjs'
import { openAudit } from './audit.mjs'

export function configuration(env = process.env) {
  const token = env.SEARCH_SERVICE_TOKEN ?? ''
  if (!/^[a-fA-F0-9]{64,128}$/.test(token)) throw new Error('SEARCH_SERVICE_TOKEN must be 64–128 hexadecimal characters')
  const api = env.SEARCH_API ?? ''
  if (!['', 'serper', 'brave', 'google_cse', 'tavily'].includes(api)) throw new Error('Unsupported SEARCH_API')
  const browserMode = env.BROWSER_SEARCH_MODE || 'off'
  if (!['off', 'fallback', 'primary'].includes(browserMode)) throw new Error('Unsupported BROWSER_SEARCH_MODE')
  return { token, api, apiKey: env.SEARCH_API_KEY ?? '', cx: env.SEARCH_CX ?? '', searxng: env.SEARXNG_URL ?? '', browserMode,
    browserUrl: env.BROWSER_SEARCH_URL || 'http://browser-search:8090', browserToken: env.BROWSER_SEARCH_TOKEN ?? '', deadlineMs: 55_000,
    auditPath: env.SEARCH_AUDIT_PATH || '/data/search.sqlite' }
}

class Queue {
  active = 0
  waiting = []
  async acquire(signal) {
    if (signal.aborted) throw new Error('cancelled')
    if (this.active < 2) { this.active++; return }
    if (this.waiting.length >= 8) throw new Error('busy')
    await new Promise((resolve, reject) => {
      const entry = { resolve: () => { cleanup(); resolve() } }
      const fail = () => { this.waiting = this.waiting.filter(item => item !== entry); cleanup(); reject(new Error('busy')) }
      const timer = setTimeout(fail, 5000)
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', fail) }
      signal.addEventListener('abort', fail, { once: true })
      this.waiting.push(entry)
    })
  }
  release() {
    const next = this.waiting.shift()
    if (next) next.resolve()
    else this.active--
  }
}

async function body(req) {
  if (Number(req.headers['content-length']) > 8192) throw new Error('body_too_large')
  let size = 0; const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw new Error('body_too_large')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('invalid_json') }
}

export function createSearchServer(config, dependencies = {}) {
  if (config.auditPath && !dependencies.audit) throw new Error('Durable search history is required')
  const logger = dependencies.logger ?? (entry => console.info('[sinoutx-search]', JSON.stringify(entry)))
  const service = dependencies.service ?? new SearchService(config, { ...dependencies, logger })
  const queue = new Queue()
  const server = http.createServer(async (req, res) => {
    const send = (status, data) => {
      if (res.destroyed) return
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    if (req.method === 'GET' && req.url === '/health') return send(200, { status: 'ok', service: 'sinoutx-search', version: '0.1.0', active: queue.active, queued: queue.waiting.length })
    const supplied = Buffer.from(req.headers.authorization ?? ''), expected = Buffer.from(`Bearer ${config.token}`)
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { req.resume(); return send(401, { error: { code: 'unauthorized' } }) }
    const target = new URL(req.url, 'http://search-service')
    if (req.method === 'GET' && (target.pathname === '/history' || /^\/history\/[a-f0-9-]{36}$/.test(target.pathname))) {
      if (!dependencies.audit) return send(503, { error: { code: 'history_unavailable' } })
      try {
        if (target.pathname === '/history') return send(200, dependencies.audit.list(Object.fromEntries(target.searchParams)))
        const detail = dependencies.audit.detail(target.pathname.split('/').at(-1))
        return send(detail ? 200 : 404, detail ?? { error: { code: 'not_found' } })
      } catch (error) { return send(error.message === 'invalid_filter' || error.message === 'invalid_id' ? 400 : 503, { error: { code: 'history_unavailable' } }) }
    }
    if (req.method !== 'POST' || req.url !== '/search') { req.resume(); return send(404, { error: { code: 'not_found' } }) }
    if (!(req.headers['content-type'] ?? '').includes('application/json')) { req.resume(); return send(415, { error: { code: 'json_required' } }) }
    const abort = new AbortController()
    res.once('close', () => { if (!res.writableEnded) abort.abort() })
    let input
    try { input = validateInput(await body(req)) }
    catch (error) { req.resume(); return send(error.message === 'body_too_large' ? 413 : 400, { error: { code: ['invalid_json', 'body_too_large', 'invalid_query', 'invalid_limit', 'invalid_scope', 'invalid_locale', 'invalid_queries', 'invalid_actor', 'invalid_body'].includes(error.message) ? error.message : 'invalid_body' } }) }
    const requestId = randomUUID(), started = Date.now(), audit = dependencies.audit
    try { audit?.begin(requestId, input); audit?.event(requestId, 'queued', { active: queue.active, waiting: queue.waiting.length }) }
    catch { logger({ requestId, event: 'history_write_failed' }); return send(503, { error: { code: 'history_unavailable' } }) }
    try { await queue.acquire(abort.signal) }
    catch {
      const out = { version: 1, requestId, status: 'unavailable', error: { code: 'busy', retryable: true }, results: [], count: 0, elapsedMs: Date.now() - started }
      try { audit?.event(requestId, 'queue_rejected', { elapsedMs: out.elapsedMs }); audit?.finish(requestId, out) } catch { logger({ requestId, event: 'history_write_failed' }) }
      return send(503, out)
    }
    try {
      audit?.event(requestId, 'queue_acquired', { elapsedMs: Date.now() - started })
      const out = await service.search(input, abort.signal, { requestId, started, managed: !!audit })
      audit?.finish(requestId, out)
      send(200, out)
    }
    catch {
      const out = { version: 1, requestId, status: 'error', error: { code: 'unavailable', retryable: true }, results: [], count: 0, elapsedMs: Date.now() - started }
      try { audit?.finish(requestId, out) } catch { logger({ requestId, event: 'history_write_failed' }) }
      logger({ requestId, event: 'request_failed' }); send(503, out)
    }
    finally { queue.release() }
  })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  server.maxHeadersCount = 30
  server.maxConnections = 32
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = configuration()
    const audit = await openAudit(config.auditPath)
    const server = createSearchServer(config, { audit })
    server.listen(8092, '0.0.0.0', () => console.info('[sinoutx-search] ready; private API, bounded queue'))
    const shutdown = () => { server.close(() => audit.close()); setTimeout(() => process.exit(0), 5000).unref() }
    process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown)
  } catch (error) { console.error('[sinoutx-search]', error.message); process.exitCode = 1 }
}

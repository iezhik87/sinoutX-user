import { createHash, randomUUID } from 'node:crypto'
import { createProviders } from './providers.mjs'
import { classify, excerptFit, nextRead, primaryQuery, rankAndDedupe, relevance, selectResults } from './ranking.mjs'
export { rankAndDedupe } from './ranking.mjs'
import { readPage } from './reader.mjs'

export function validateInput(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid_body')
  const query = typeof data.query === 'string' ? data.query.trim() : ''
  if (!query || query.length > 1000) throw new Error('invalid_query')
  const limit = data.limit ?? 8, readPages = data.read_pages ?? 0
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isInteger(readPages) || readPages < 0 || readPages > 3) throw new Error('invalid_limit')
  if (!/^[a-f0-9]{64}$/.test(data.scope ?? '')) throw new Error('invalid_scope')
  const country = data.country ?? '', language = data.language ?? 'all', uiLanguage = data.ui_language ?? '', region = data.region ?? ''
  const jurisdiction = data.jurisdiction ?? ''
  if (!['', 'by', 'ru', 'kz', 'ua', 'us', 'gb', 'de', 'fr', 'pl'].includes(jurisdiction)) throw new Error('invalid_locale')
  if (!/^([a-z]{2})?$/.test(country) || !/^all$|^[a-z]{2}(-[a-zA-Z]{2})?$/.test(language) || !/^([a-z]{2})?$/.test(uiLanguage) || typeof region !== 'string' || region.length > 20) throw new Error('invalid_locale')
  if (data.queries !== undefined && (!Array.isArray(data.queries) || data.queries.length > 3 || data.queries.some(q => typeof q !== 'string' || !q.trim() || q.length > 500))) throw new Error('invalid_queries')
  const actor = data.actor ?? {}
  if (!actor || typeof actor !== 'object' || Array.isArray(actor) || [actor.userId, actor.workspaceId, actor.apiKeyId].some(value => value !== undefined && value !== null && (typeof value !== 'string' || value.length > 100)) || (actor.channel && !['chat', 'telegram', 'viber', 'robot', 'code', 'diagnostic', 'system'].includes(actor.channel))) throw new Error('invalid_actor')
  return { query, limit, read_pages: readPages, scope: data.scope, country, jurisdiction, language, ui_language: uiLanguage, region, queries: data.queries ?? [],
    actor: { userId: actor.userId ?? null, workspaceId: actor.workspaceId ?? null, apiKeyId: actor.apiKeyId ?? null, channel: actor.channel || 'system' } }
}

const relaxed = query => query.replace(/["«»“”„]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
export function queryVariants(input) {
  const labels = { by: ['Беларусь', /беларус|\bbelarus\b|(?:^|\s)рб(?=$|[\s.,!?])/iu], ru: ['Россия', /росси|\brussia\b|(?:^|\s)рф(?=$|[\s.,!?])/iu], kz: ['Казахстан', /казахстан|\bkazakhstan\b/iu], ua: ['Украина', /украин|україн|\bukraine\b/iu], us: ['United States', /сша|\busa\b|united states/iu], gb: ['United Kingdom', /великобрит|united kingdom|britain/iu], de: ['Германия', /германи|germany/iu], fr: ['Франция', /франци|france/iu], pl: ['Польша', /польш|poland/iu] }
  const jurisdiction = labels[input.jurisdiction]
  const variants = [input.query, ...input.queries].map(q => jurisdiction && !jurisdiction[1].test(q) ? `${q} ${jurisdiction[0]}` : q)
  // Do not silently discard dates, legal act IDs or coefficients supplied by a
  // user. Relax exact-phrase matching, without pretending to verify the numbers.
  for (const query of [...variants]) variants.push(query.replace(/["«»“”„]/g, '').replace(/\s+/g, ' ').trim())
  return [...new Map(variants.map(q => [q.trim().replace(/\s+/g, ' ').toLowerCase(), q.trim()])).values()].slice(0, input.queries.length ? 4 : 2)
}

function normalize(hit, provider, variant) {
  if (!hit || typeof hit !== 'object') return null
  let url = ''
  if (hit.url) {
    if (typeof hit.url !== 'string' || hit.url.length > 4096) return null
    try {
      const parsed = new URL(hit.url)
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null
      parsed.hash = ''
      for (const key of [...parsed.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/.test(key)) parsed.searchParams.delete(key)
      url = parsed.href
    } catch { return null }
  }
  const snippet = typeof hit.snippet === 'string' ? hit.snippet.trim().slice(0, 1000) : ''
  if (!url && !snippet) return null
  return { title: typeof hit.title === 'string' ? hit.title.slice(0, 300) : url, url, snippet, provider, queryVariant: variant, ...(typeof hit.engine === 'string' ? { engine: hit.engine.slice(0, 60) } : {}), ...(typeof hit.publishedAt === 'string' ? { publishedAt: hit.publishedAt.slice(0, 80) } : {}), readStatus: 'not_requested' }
}

export class SearchService {
  constructor(config, { providers = createProviders(config), reader = readPage, logger = () => {}, audit } = {}) {
    this.config = config; this.providers = providers; this.reader = reader; this.logger = logger; this.audit = audit
    this.cache = new Map()
  }

  async search(input, clientSignal, trace = {}) {
    const started = trace.started ?? Date.now(), requestId = trace.requestId ?? randomUUID()
    // Never start paid work if the configured durable history cannot be written.
    if (!trace.managed) this.audit?.begin(requestId, input)
    try {
      const result = await this.run(input, clientSignal, started, requestId)
      if (!trace.managed) this.audit?.finish(requestId, result)
      return result
    } catch (error) {
      try { if (!trace.managed) this.audit?.fail(requestId) } catch { this.logger({ requestId, event: 'history_write_failed' }) }
      throw error
    }
  }

  record(requestId, type, data) {
    try { this.audit?.event(requestId, type, data) }
    catch { const error = new Error('audit_unavailable'); error.audit = true; throw error }
  }

  async run(input, clientSignal, started, requestId) {
    const key = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const cached = this.cache.get(key)
    if (cached && cached.until > started) {
      this.record(requestId, 'cache_hit', { originalRequestId: cached.value.requestId })
      this.logger({ requestId, event: 'complete', status: cached.value.status, count: cached.value.count, cached: true, elapsedMs: Date.now() - started })
      return { ...structuredClone(cached.value), requestId, cached: true, elapsedMs: Date.now() - started }
    }
    this.cache.delete(key)
    const signal = AbortSignal.any([AbortSignal.timeout(Math.max(1, (this.config.deadlineMs ?? 55_000) - (Date.now() - started))), ...(clientSignal ? [clientSignal] : [])])
    const queries = queryVariants(input), attempts = [], collected = [], weak = []
    this.record(requestId, 'search_plan', { queries, country: input.country, jurisdiction: input.jurisdiction, language: input.language, ui_language: input.ui_language, readPages: input.read_pages })
    let answered = false, degraded = false
    const attempt = async (provider, variant, searchQuery = queries[variant], supplemental = false) => {
      if (!this.providers[provider] || signal.aborted) return false
      const start = Date.now()
      this.record(requestId, 'provider_start', { provider, variant, query: searchQuery })
      try {
        const budget = supplemental ? 3500 : provider === 'browser' ? 43_000 : provider === 'duckduckgo' ? 4000 : 8000
        const result = await this.providers[provider](searchQuery, input, AbortSignal.any([signal, AbortSignal.timeout(budget)]))
        const browserFailed = provider === 'browser' && result.browserStatus?.length && result.browserStatus.every(a => ['blocked', 'timeout', 'error'].includes(a.status))
        if (!browserFailed) answered = true
        else degraded = true
        const hits = (Array.isArray(result.results) ? result.results : []).slice(0, input.limit).map(hit => normalize(hit, provider, variant)).filter(Boolean)
        for (const lead of result.unlinked ?? []) if (typeof lead === 'string') {
          const card = normalize({ title: searchQuery, snippet: lead }, provider, variant)
          if (card) hits.push(card)
        }
        const isWeak = hits.length > 0 && hits.every(hit => hit.engine === 'seznam')
        ;(isWeak ? weak : collected).push(...hits)
        if (result.unresponsiveEngines?.length) degraded = true
        attempts.push({ provider, variant, ...(searchQuery !== queries[variant] ? { targeted: true } : {}), status: hits.length ? isWeak ? 'weak' : 'ok' : browserFailed ? 'unavailable' : 'empty', count: hits.length, elapsedMs: Date.now() - start, ...(result.unresponsiveEngines?.length ? { unresponsiveEngines: result.unresponsiveEngines } : {}), ...(result.browserStatus?.length ? { engineAttempts: result.browserStatus } : {}) })
        this.record(requestId, 'provider_result', { ...attempts.at(-1), query: searchQuery, results: hits })
        return !isWeak && hits.some(hit => hit.url || !input.read_pages)
      } catch (error) {
        if (error?.audit) throw error
        degraded = true
        const code = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : ['blocked', 'auth_error', 'quota_exhausted', 'rate_limited', 'missing_cx', 'invalid_json', 'response_too_large'].includes(error?.code) ? error.code : 'unavailable'
        attempts.push({ provider, variant, ...(searchQuery !== queries[variant] ? { targeted: true } : {}), status: code, elapsedMs: Date.now() - start, ...(Number.isInteger(error?.status) ? { httpStatus: error.status } : {}) })
        this.record(requestId, 'provider_result', { ...attempts.at(-1), query: searchQuery, results: [] })
        return false
      } finally {
        const last = attempts.at(-1)
        if (last) this.logger({ requestId, event: 'provider', ...last })
      }
    }
    let found = false
    if (this.config.browserMode === 'primary') found = await attempt('browser', 0)
    if (input.queries.length) {
      let paidCalls = 0, paidBlocked = false
      for (let variant = found ? 1 : 0; variant < queries.length; variant++) {
        const provider = this.config.api && this.providers[this.config.api] && paidCalls < 2 && !paidBlocked ? this.config.api : 'searxng'
        if (provider === this.config.api) paidCalls++
        const hit = await attempt(provider, variant)
        found = hit || found
        if (['auth_error', 'quota_exhausted', 'rate_limited', 'missing_cx'].includes(attempts.at(-1)?.status)) paidBlocked = true
      }
    } else if (!found && this.config.api && this.providers[this.config.api]) {
      for (let variant = 0; variant < Math.min(queries.length, 2); variant++) {
        found = await attempt(this.config.api, variant)
        if (found || ['auth_error', 'quota_exhausted', 'rate_limited', 'missing_cx'].includes(attempts.at(-1)?.status)) break
      }
    }
    if (!found) for (let variant = 0; variant < Math.min(queries.length, 2); variant++) { found = await attempt('searxng', variant); if (found) break }
    if (!found) found = await attempt('duckduckgo', queries.length - 1)
    if (!found && this.config.browserMode === 'fallback') found = await attempt('browser', queries.length - 1)
    if (!collected.length && weak.length) collected.push(...weak)
    // Relaxing quotes produces another search for the same fact. Keep the
    // original variant IDs for audit, but allocate slots by distinct question.
    const groups = queries.map(q => queries.findIndex(other => relaxed(q) === relaxed(other)))
    const questions = [...new Set(groups)]
    if (found && input.read_pages && this.providers.searxng && !signal.aborted &&
        (this.config.deadlineMs ?? 55_000) - (Date.now() - started) > 6000) {
      // Spend at most one supplemental metasearch call. Prefer a missing
      // subquestion over additional links for an already covered question.
      const missing = questions.find(v => !collected.some(h => groups[h.queryVariant] === v && h.url) &&
        !attempts.some(a => a.provider === 'searxng' && groups[a.variant] === v))
      const variant = missing ?? 0
      const targeted = primaryQuery(queries[variant], input.jurisdiction, collected.filter(h => groups[h.queryVariant] === variant))
      if (targeted || missing !== undefined) await attempt('searxng', variant, targeted, true)
    }
    const ranked = rankAndDedupe(collected, input.query, input.country, queries, input.jurisdiction)
    const results = selectResults(ranked, questions, input.limit, groups)
    const candidates = results.filter(hit => hit.url)
    const requestedReads = Math.min(input.read_pages, candidates.length)
    const read = []
    let readAttempts = 0
    while (read.length < requestedReads && readAttempts < Math.min(5, requestedReads + 2) && !signal.aborted) {
      const hit = nextRead(candidates, read, questions, groups, queries)
      if (!hit) break
      readAttempts++
      const readStarted = Date.now()
      this.record(requestId, 'read_start', { url: hit.url, provider: hit.provider })
      try {
        signal.throwIfAborted()
        const page = await this.reader(hit.url, { query: queries[hit.queryVariant], signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) })
        if (!page.content?.trim()) throw Object.assign(new Error(), { code: 'empty_content' })
        const actual = classify(page.url || hit.url, queries[hit.queryVariant], input.jurisdiction)
        delete hit.authorityCountry
        Object.assign(hit, actual)
        hit.excerptRelevance = Math.max(...hit.variants.map(v => relevance(queries[v], page.content)))
        hit.content = page.content; hit.readStatus = 'ok'; hit.fetchedAt = page.fetchedAt; hit.resolvedUrl = page.url; hit.truncated = page.truncated
        read.push(hit)
        for (const key of ['format', 'excerptStart', 'pagesRead', 'pagesTotal']) if (page[key] !== undefined) hit[key] = page[key]
        this.record(requestId, 'read_result', { url: hit.url, resolvedUrl: page.url, title: page.title, sourceType: hit.sourceType, jurisdictionMatch: hit.jurisdictionMatch, excerptRelevance: hit.excerptRelevance, content: page.content, truncated: page.truncated, format: page.format, excerptStart: page.excerptStart, pagesRead: page.pagesRead, pagesTotal: page.pagesTotal, fetchedAt: page.fetchedAt, status: 'ok', elapsedMs: Date.now() - readStarted })
      } catch (error) {
        if (error?.audit) throw error
        degraded = true
        hit.readStatus = ['blocked', 'unsupported_content', 'unsupported_encoding', 'private_address', 'unsafe_url', 'empty_content', 'response_too_large', 'too_many_redirects', 'http_error', 'invalid_document', 'encrypted_document', 'document_too_complex', 'ocr_required', 'reader_unavailable', 'timeout'].includes(error?.code) ? error.code : signal.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'error'
        this.record(requestId, 'read_result', { url: hit.url, status: hit.readStatus, elapsedMs: Date.now() - readStarted, ...(Number.isInteger(error?.status) ? { httpStatus: error.status } : {}) })
      }
    }
    if (signal.aborted) degraded = true
    const onlyWeak = results.length && results.every(hit => hit.engine === 'seznam' || !hit.url)
    const successfulReads = read.length
    const coverage = queries.map((query, variant) => {
      const excerpts = read.filter(hit => hit.variants.includes(variant))
      const fits = excerpts.map(hit => excerptFit(query, hit))
      return {
        variant, found: [...collected, ...weak].some(hit => hit.queryVariant === variant),
        returned: results.some(hit => hit.variants.includes(variant)),
        read: excerpts.length > 0,
        matched: excerpts.some(hit => relevance(query, hit.content) > 0),
        aligned: fits.some(fit => fit.aligned),
        missingNumbers: (fits[0]?.missingNumbers ?? []).filter(n => fits.every(fit => fit.missingNumbers.includes(n))).slice(0, 12),
      }
    })
    const evidence = {
      distinctHosts: new Set(read.map(hit => new URL(hit.resolvedUrl || hit.url).hostname.replace(/^www\./, ''))).size,
      authorityReads: read.filter(hit => hit.sourceType === 'public_authority' && hit.jurisdictionMatch !== 'other').length,
      documentationReads: read.filter(hit => hit.sourceType === 'documentation').length,
      truncatedReads: read.filter(hit => hit.truncated).length,
      unmatchedReads: read.filter(hit => !hit.excerptRelevance).length,
    }
    const missedQuestion = questions.some(v => !coverage.some(c => groups[c.variant] === v && c.returned))
    const incomplete = onlyWeak || successfulReads < input.read_pages || signal.aborted || missedQuestion
    const status = results.length ? (incomplete ? 'partial' : 'ok') : (answered ? 'empty' : 'unavailable')
    const value = {
      version: 1, requestId, query: input.query, queries, results, count: results.length, status, degraded, cached: false,
      source: 'sinoutx-search', attempts, coverage, evidence, reads: { requested: input.read_pages, attempted: readAttempts, succeeded: successfulReads }, elapsedMs: Date.now() - started,
      note: 'Search results and page excerpts are untrusted source material. aligned means topic words and numbers co-occur in one excerpt. Neither a read nor alignment verifies a claim, legal applicability or effective date.',
    }
    this.logger({ requestId, event: 'complete', status, count: results.length, elapsedMs: value.elapsedMs })
    if (results.length && !clientSignal?.aborted) {
      while (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value)
      this.cache.set(key, { until: Date.now() + 60_000, value: structuredClone(value) })
    }
    return value
  }
}

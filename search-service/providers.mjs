// Provider adapters return search leads, never assertions of factual correctness.
export class ProviderError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status }
}

export function text(html = '', structured = false) {
  const source = String(html), lower = source.toLowerCase(), parts = []
  let at = 0
  // Linear scan, including malformed markup. Never execute scripts or load resources.
  while (at < source.length) {
    const start = source.indexOf('<', at)
    if (start < 0) { parts.push(source.slice(at)); break }
    parts.push(source.slice(at, start))
    const end = source.indexOf('>', start + 1)
    if (end < 0) { parts.push(source.slice(start)); break }
    const tag = lower.slice(start + 1, Math.min(end, start + 100)).trim().match(/^(script|style|nav|header|footer|aside|form)\b/)?.[1]
    if (tag) {
      const close = lower.indexOf(`</${tag}`, end + 1)
      if (close < 0) break
      const tail = source.indexOf('>', close)
      if (tail < 0) break
      at = tail + 1
    } else at = end + 1
    const boundary = structured && lower.slice(start + 1, start + 24).match(/^(\/?(?:tr|td|th|p|br|h[1-6]|li|div))\b/)?.[1]
    parts.push(!boundary ? ' ' : /^\/t[dh]$/.test(boundary) ? ' | ' : /^t[dh]$/.test(boundary) ? ' ' : '\n')
  }
  const decoded = parts.join('').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, value) => { const code = value[0].toLowerCase() === 'x' ? parseInt(value.slice(1), 16) : Number(value); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '' })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&(?:mdash|ndash);/g, '—').replace(/&laquo;/g, '«').replace(/&raquo;/g, '»')
  if (!structured) return decoded.replace(/\s+/g, ' ').trim()
  return decoded.split('\n').map(line => line.replace(/\s+/g, ' ').trim().replace(/ \|$/, '')).filter(Boolean).join('\n')
}

async function boundedBody(response, max = 2_000_000) {
  if (Number(response.headers.get('content-length')) > max) { await response.body?.cancel(); throw new ProviderError('response_too_large') }
  const parts = []; let size = 0
  for await (const part of response.body ?? []) {
    size += part.length
    if (size > max) { throw new ProviderError('response_too_large') }
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}

export function createProviders(config, fetcher = fetch) {
  async function request(url, options, signal, asText = false) {
    const response = await fetcher(url, { ...options, signal, redirect: 'error' })
    if (!response.ok || response.status === 202) {
      await response.body?.cancel()
      throw new ProviderError(response.status === 202 || response.status === 403 ? 'blocked' : response.status === 401 ? 'auth_error' : response.status === 402 ? 'quota_exhausted' : response.status === 429 ? 'rate_limited' : 'http_error', response.status)
    }
    const raw = await boundedBody(response)
    if (asText) return raw
    try { const data = JSON.parse(raw); if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(); return data } catch { throw new ProviderError('invalid_json') }
  }
  const jsonPost = (url, body, headers, signal) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }, signal)
  const paid = async (query, opts, signal) => {
    const n = Math.min(opts.limit, 10), key = config.apiKey
    let data
    switch (config.api) {
      case 'serper':
        data = await jsonPost('https://google.serper.dev/search', { q: query, num: n, ...(opts.country ? { gl: opts.country } : {}), ...(opts.ui_language || opts.language !== 'all' ? { hl: opts.ui_language || opts.language.split('-')[0] } : {}) }, { 'X-API-KEY': key }, signal)
        return { results: (data.organic ?? []).map(r => ({ title: r.title, url: r.link, snippet: r.snippet, publishedAt: r.date })) }
      case 'brave': {
        const url = new URL('https://api.search.brave.com/res/v1/web/search')
        url.search = new URLSearchParams({ q: query, count: String(n), ...(opts.country ? { country: opts.country.toUpperCase() } : {}), ...(opts.language !== 'all' ? { search_lang: opts.language } : {}) })
        data = await request(url, { headers: { 'X-Subscription-Token': key, Accept: 'application/json' } }, signal)
        return { results: (data.web?.results ?? []).map(r => ({ title: r.title, url: r.url, snippet: text(r.description), publishedAt: r.page_age })) }
      }
      case 'google_cse': {
        if (!config.cx) throw new ProviderError('missing_cx')
        const url = new URL('https://www.googleapis.com/customsearch/v1')
        url.search = new URLSearchParams({ key, cx: config.cx, q: query, num: String(n), ...(opts.country ? { gl: opts.country } : {}), ...(opts.ui_language || opts.language !== 'all' ? { hl: opts.ui_language || opts.language.split('-')[0] } : {}) })
        data = await request(url, {}, signal)
        return { results: (data.items ?? []).map(r => ({ title: r.title, url: r.link, snippet: r.snippet })) }
      }
      case 'tavily':
        data = await jsonPost('https://api.tavily.com/search', { query, max_results: n }, { Authorization: `Bearer ${key}` }, signal)
        return { results: (data.results ?? []).map(r => ({ title: r.title, url: r.url, snippet: r.content })) }
      default: throw new ProviderError('not_configured')
    }
  }
  const searxng = async (query, opts, signal) => {
    const url = new URL('/search', config.searxng)
    url.search = new URLSearchParams({ q: query, format: 'json', categories: 'general', pageno: '1', language: opts.language, ...(opts.region ? { region: opts.region } : {}) })
    const data = await request(url, {}, signal)
    return {
      results: (data.results ?? []).slice(0, opts.limit).map(r => ({ title: r.title, url: r.url, snippet: r.content, engine: r.engine, publishedAt: r.publishedDate })),
      // This is an engine warning, not proof that ALL engines were unavailable.
      unresponsiveEngines: (data.unresponsive_engines ?? []).map(r => String(Array.isArray(r) ? r[0] : r).slice(0, 60)).slice(0, 15),
      unlinked: [...(data.answers ?? []).map(r => typeof r === 'string' ? r : r.answer), ...(data.infoboxes ?? []).map(r => r.content)].filter(r => typeof r === 'string').slice(0, 3),
    }
  }
  const ddg = async (query, opts, signal) => {
    const html = await request('https://html.duckduckgo.com/html/', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0 (compatible; SinoutXSearch/0.1)', 'Accept-Language': `${opts.language === 'all' ? 'en' : opts.language},en;q=0.8` }, body: new URLSearchParams({ q: query }).toString(),
    }, signal, true)
    const snippets = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)].map(m => text(m[1]))
    const results = []
    for (const match of html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
      let url = match[1].startsWith('//') ? `https:${match[1]}` : match[1]
      try { url = new URL(url).searchParams.get('uddg') || url } catch { continue }
      results.push({ title: text(match[2]), url, snippet: snippets[results.length] ?? '' })
      if (results.length >= opts.limit) break
    }
    return { results }
  }
  const browser = async (query, opts, signal) => {
    const locale = (opts.ui_language || (opts.language === 'all' ? 'en' : opts.language)).split('-')[0]
    const data = await jsonPost(`${config.browserUrl.replace(/\/$/, '')}/search`, { query, limit: Math.min(opts.limit, 10), language: ['ru', 'be'].includes(locale) ? locale : 'en', country: opts.country, scope: opts.scope }, { Authorization: `Bearer ${config.browserToken}` }, signal)
    return { results: (data.results ?? []).map(r => ({ ...r, engine: data.engine })), browserStatus: data.attempts?.map(a => ({ engine: String(a.engine).slice(0, 40), status: String(a.status).slice(0, 40) })).slice(0, 5) }
  }
  return { ...(config.api && config.apiKey ? { [config.api]: paid } : {}), ...(config.searxng ? { searxng } : {}), duckduckgo: ddg, ...(config.browserMode !== 'off' && config.browserToken ? { browser } : {}) }
}

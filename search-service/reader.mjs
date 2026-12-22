import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import http from 'node:http'
import https from 'node:https'
import { text, ProviderError } from './providers.mjs'
import { documentKind, extractDocument, excerpt } from './documents.mjs'

export function publicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113))
  }
  // Global unicast only; reject mapped IPv4, local/link-local, NAT64, 6to4,
  // Teredo and documentation ranges rather than resolving them again later.
  const lower = address.toLowerCase(), groups = lower.split(':')
  const first = parseInt(groups[0], 16), second = parseInt(groups[1] || '0', 16)
  return isIP(address) === 6 && /^[23]/.test(lower) && first !== 0x2002 && first !== 0x3fff && !(first === 0x2001 && (second < 0x200 || second === 0xdb8))
}

export async function publicTarget(rawUrl, resolve = dnsLookup, signal) {
  let url
  try { url = new URL(rawUrl) } catch { throw new ProviderError('invalid_url') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) throw new ProviderError('unsafe_url')
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  let addresses
  if (isIP(hostname)) addresses = [{ address: hostname, family: isIP(hostname) }]
  else {
    signal?.throwIfAborted()
    const pending = resolve(hostname, { all: true, verbatim: true })
    addresses = signal ? await new Promise((done, fail) => {
      const abort = () => fail(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      Promise.resolve(pending).then(done, fail).finally(() => signal.removeEventListener('abort', abort))
    }) : await pending
  }
  if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw new ProviderError('private_address')
  return { url, address: addresses[0] }
}

export function decodeText(buffer, contentType) {
  const head = buffer.subarray(0, 8192).toString('ascii')
  const charset = contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] || head.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1] || 'utf-8'
  try { return new TextDecoder(charset).decode(buffer) } catch { throw new ProviderError('unsupported_encoding') }
}

export function requestPublic(target, signal) {
  return new Promise((resolve, reject) => {
    const request = (target.url.protocol === 'https:' ? https : http).request(target.url, {
      method: 'GET', agent: false, signal,
      headers: { 'User-Agent': 'SinoutXSearch/0.1 (source reader)', Accept: 'text/html,text/plain,application/json,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Accept-Encoding': 'identity' },
      // Pin the validated address. TLS still verifies the original hostname.
      lookup: (_hostname, options, callback) => options.all ? callback(null, [target.address]) : callback(null, target.address.address, target.address.family),
    }, response => {
      const status = response.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status)) { const location = response.headers.location; response.destroy(); resolve({ status, location }); return }
      if (status < 200 || status >= 300) { response.destroy(); reject(new ProviderError(status === 403 || status === 429 ? 'blocked' : 'http_error', status)); return }
      const type = String(response.headers['content-type'] ?? '')
      const kind = documentKind(type, target.url)
      if ((!kind && !/text\/|application\/(json|xhtml\+xml)/i.test(type)) || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) { response.destroy(); reject(new ProviderError('unsupported_content')); return }
      if (Number(response.headers['content-length']) > 2_000_000) { response.destroy(); reject(new ProviderError('response_too_large')); return }
      const parts = []; let size = 0
      response.on('data', part => {
        size += part.length
        if (size > 2_000_000) { response.destroy(new ProviderError('response_too_large')); return }
        parts.push(part)
      })
      response.on('end', () => {
        try { const bytes = Buffer.concat(parts); resolve({ status, type, ...(kind ? { bytes, kind } : { body: decodeText(bytes, type) }) }) } catch (error) { reject(error) }
      })
      response.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })
}

export async function readPage(rawUrl, { signal, resolve, request = requestPublic, query = '', extract = extractDocument } = {}) {
  let url = rawUrl
  for (let hop = 0; hop < 4; hop++) {
    signal?.throwIfAborted()
    const target = await publicTarget(url, resolve, signal)
    signal?.throwIfAborted()
    const response = await request(target, signal)
    if (response.location) { url = new URL(response.location, url).href; continue }
    if (response.kind) {
      const document = await extract(response.bytes, response.kind, signal)
      return { url: target.url.href, title: '', ...excerpt(document.text, query), truncated: document.extractionTruncated || document.text.length > 1600,
        format: document.format, pagesRead: document.pagesRead, pagesTotal: document.pagesTotal, readStatus: 'ok', fetchedAt: new Date().toISOString() }
    }
    const html = response.body ?? ''
    const lower = html.toLowerCase()
    const inner = tag => {
      const start = lower.indexOf(`<${tag}`), end = start < 0 ? -1 : lower.indexOf('>', start), close = end < 0 ? -1 : lower.indexOf(`</${tag}`, end)
      return end >= 0 && close > end ? html.slice(end + 1, close) : ''
    }
    const title = text(inner('title'))
    const main = inner('main') || inner('article') || html
    const content = /html/i.test(response.type) ? text(main, true) : html.trim()
    if (!content) throw new ProviderError('empty_content')
    if (content.length < 4000 && /verify you are human|проверка.{0,10}робот|checking your browser|подтвердите.{0,20}не робот|just a moment\.\.\./i.test(title + ' ' + content)) throw new ProviderError('blocked', response.status)
    return { url: target.url.href, title: title.slice(0, 300), ...excerpt(content, query), format: /html/i.test(response.type) ? 'html' : 'text', readStatus: 'ok', fetchedAt: new Date().toISOString() }
  }
  throw new ProviderError('too_many_redirects')
}

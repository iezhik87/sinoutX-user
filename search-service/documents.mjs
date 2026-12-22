import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { terms } from './ranking.mjs'
import { ProviderError } from './providers.mjs'

export function documentKind(type, url) {
  if (/application\/pdf\b/i.test(type)) return 'pdf'
  if (/application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document\b/i.test(type)) return 'docx'
  if (/application\/octet-stream\b/i.test(type)) return new URL(url).pathname.match(/\.(pdf|docx)$/i)?.[1].toLowerCase()
}

export async function extractDocument(bytes, kind, signal) {
  if (kind === 'pdf' ? !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) : !bytes.subarray(0, 2).equals(Buffer.from('PK'))) throw new ProviderError('invalid_document')
  const out = await new Promise((resolve, reject) => {
    // The parser needs its runtime, not provider tokens or application secrets.
    const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'PYTHONPATH', 'TEMP', 'TMP'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]))
    env.PYTHONDONTWRITEBYTECODE = '1'
    env.PYTHONIOENCODING = 'utf-8'
    const child = execFile(process.env.SEARCH_READER_PYTHON || 'python3', [fileURLToPath(new URL('./extract_document.py', import.meta.url)), kind],
      { signal, env, timeout: 10000, maxBuffer: 2_000_000, encoding: 'utf8', windowsHide: true }, (error, stdout) => {
        if (error) return reject(new ProviderError(signal?.aborted || error.killed ? 'timeout' : error.code === 'ENOENT' ? 'reader_unavailable' : 'document_too_complex'))
        try { resolve(JSON.parse(stdout)) } catch { reject(new ProviderError('invalid_document')) }
      })
    child.stdin.on('error', () => {})
    child.stdin.end(bytes)
  })
  if (out.error) throw new ProviderError(out.error)
  return out
}

// Select one contiguous passage. Never stitch distant table rows together.
// Keep neighbouring rows and the nearest section/table heading for context.
export function excerpt(value, query = '', max = 1600) {
  if (value.length <= max) return { content: value, excerptStart: 0, truncated: false }
  const words = terms(query)
  const tokens = words.filter(t => !/^\d/.test(t))
  const numbers = words.filter(t => /^\d/.test(t)).map(t => t.replace(',', '.'))
  const lower = value.toLowerCase()
  const phrases = tokens.slice(0, -2).map((_, i) => new RegExp(tokens.slice(i, i + 3).map(t => t + '\\p{L}*').join('\\s+'), 'gu'))
  const anchors = new Set([0])
  // Match complete numbers only. In particular, act 71 is not act 171.
  if (numbers.length) for (const match of lower.matchAll(/\d+(?:[.,]\d+)?/g)) {
    if (numbers.includes(match[0].replace(',', '.'))) anchors.add(Math.max(0, match.index - 300))
    if (anchors.size >= 128) break
  }
  for (const phrase of phrases) {
    let matches = 0
    for (const match of lower.matchAll(phrase)) {
      anchors.add(Math.max(0, match.index - 150))
      if (++matches >= 16 || anchors.size >= 512) break
    }
    if (anchors.size >= 512) break
  }
  // A dense legal table can repeat category names for many different jobs. Give
  // adjacent query terms more weight than isolated generic words in its header.
  for (let at = 0; at < value.length; at += Math.max(400, Math.ceil(value.length / 512))) anchors.add(at)
  let best = 0, bestScore = 0
  for (const at of anchors) {
    const block = lower.slice(at, at + max)
    const found = numbers.length ? new Set((block.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => n.replace(',', '.'))) : null
    const score = 2 * numbers.filter(n => found?.has(n)).length + tokens.filter(t => block.includes(t)).length + phrases.filter(p => { p.lastIndex = 0; return p.test(block) }).length * 5
    if (score > bestScore) { best = at; bestScore = score }
  }
  let start = best
  const heading = value.lastIndexOf('\n', start)
  if (heading >= 0 && start - heading < 200) start = heading + 1
  // Keep a numbered group together in DOCX/HTML and PDF layout tables.
  // When the matching row follows subrows of another group, exclude those
  // earlier values and the next group. No rows are concatenated or inferred.
  const window = value.slice(start, start + max)
  for (const row of window.matchAll(/^[ \t]*(\d{1,5})[ \t]+(?:\|[ \t]*)?([^\n]+)/gm)) {
    const label = row[2].toLowerCase()
    if (tokens.filter(t => label.includes(t)).length < 2) continue
    const before = window.slice(0, row.index)
    if (!/^[ \t]*\d+\.\d+[ \t]/m.test(before)) continue
    const group = window.slice(row.index)
    const child = new RegExp('^[ \\t]*' + row[1] + '\\.\\d+[ \\t]', 'm').exec(group)
    if (!child) continue
    const rest = group.slice(child.index)
    const next = rest.search(/^(?:[ \t]*\d{1,5}[ \t]+(?:\||[ \t])|\[\/Table\]|[ \t]*Приложение[ \t]+\d+)/mi)
    start += row.index
    if (next > 0) return { content: group.slice(0, child.index + next).trimEnd(), excerptStart: start, truncated: true }
    break
  }
  const end = Math.min(value.length, start + max)
  const partial = value.lastIndexOf('\n', end)
  if (end < value.length && partial > start + max - 180 && value.slice(partial, end).includes(' | ')) {
    return { content: value.slice(start, partial), excerptStart: start, truncated: true }
  }
  return { content: value.slice(start, end), excerptStart: start, truncated: true }
}

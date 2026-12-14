import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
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
  const tokens = [...new Set((query.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).slice(0, 40).map(t => t.length > 7 ? t.slice(0, -2) : t))]
  const lower = value.toLowerCase()
  const phrases = tokens.slice(0, -2).map((_, i) => new RegExp(tokens.slice(i, i + 3).map(t => t + '\\p{L}*').join('\\s+'), 'gu'))
  const anchors = new Set([0])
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
    const score = tokens.filter(t => block.includes(t)).length + phrases.filter(p => { p.lastIndex = 0; return p.test(block) }).length * 5
    if (score > bestScore) { best = at; bestScore = score }
  }
  let start = best
  const heading = value.lastIndexOf('\n', start)
  if (heading >= 0 && start - heading < 200) start = heading + 1
  const end = Math.min(value.length, start + max)
  return { content: value.slice(start, end), excerptStart: start, truncated: true }
}

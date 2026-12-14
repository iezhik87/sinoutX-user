import test from 'node:test'
import assert from 'node:assert/strict'
import { documentKind, excerpt } from '../documents.mjs'
import { readPage } from '../reader.mjs'
import { SearchService, validateInput, queryVariants } from '../search.mjs'
import { ProviderError } from '../providers.mjs'

const input = patch => validateInput({ query: 'педагог дополнительного образования высшая категория', limit: 8, scope: 'a'.repeat(64), read_pages: 1, ...patch })
const hits = Array.from({ length: 8 }, (_, i) => ({ title: 'Source', url: `https://example.org/${i}`, snippet: 'Lead' }))

test('PDF/DOCX MIME and download names are recognised without accepting arbitrary archives', () => {
  assert.equal(documentKind('application/pdf', 'https://example.org/file'), 'pdf')
  assert.equal(documentKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'https://example.org/file'), 'docx')
  assert.equal(documentKind('application/octet-stream', 'https://example.org/a.docx?download=1'), 'docx')
  assert.equal(documentKind('application/zip', 'https://example.org/a.zip'), undefined)
  assert.equal(documentKind('text/html', 'https://example.org/a.pdf'), undefined)
})

test('reader sends checked binary bytes to offline extractor and returns document metadata', async () => {
  const out = await readPage('https://example.org/rule', {
    query: 'категория', resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => ({ status: 200, kind: 'pdf', bytes: Buffer.from('%PDF-') }),
    extract: async (bytes, kind) => { assert.equal(kind, 'pdf'); assert.equal(bytes.toString(), '%PDF-'); return { text: '[Page 3]\nДолжность | Высшая | 9', format: 'pdf', pagesRead: 3, pagesTotal: 7, extractionTruncated: true } },
  })
  assert.equal(out.readStatus, 'ok'); assert.equal(out.format, 'pdf'); assert.equal(out.pagesTotal, 7); assert.equal(out.truncated, true)
  assert.match(out.content, /Высшая \| 9/)
})

test('excerpt selects a contiguous relevant table passage beyond a long introduction', () => {
  const intro = 'Условия оплаты и квалификационные категории\n'.repeat(150)
  const table = '3 | Педагог дополнительного образования\n3.1 | Без категории | 6\n3.4 | Высшая категория | 9\n'
  const text = intro + table + 'Другой раздел\n'.repeat(200)
  const out = excerpt(text, 'педагог дополнительного образования высшая категория')
  assert.ok(out.excerptStart > 1000); assert.match(out.content, /3\.4 \| Высшая категория \| 9/)
  assert.equal(out.content, text.slice(out.excerptStart, out.excerptStart + 1600))
  assert.equal(out.truncated, true)
})

test('one requested read means one successful source with bounded fallback after read errors', async () => {
  const reads = []
  const out = await new SearchService({ api: 'serper' }, {
    providers: { serper: async () => ({ results: hits }) },
    reader: async url => { reads.push(url); if (reads.length === 1) throw new ProviderError('invalid_document'); return { content: 'Read evidence', url, format: 'pdf', pagesTotal: 4, pagesRead: 4, excerptStart: 200 } },
  }).search(input())
  assert.equal(reads.length, 2); assert.equal(out.status, 'ok'); assert.equal(out.degraded, true)
  assert.equal(out.results[0].readStatus, 'invalid_document'); assert.equal(out.results[1].readStatus, 'ok')
  assert.deepEqual(out.reads, { requested: 1, attempted: 2, succeeded: 1 }); assert.equal(out.results[2].readStatus, 'not_requested')
})

test('all failed reads stop after three attempts for a one-source target, not eight downloads', async () => {
  let count = 0
  const out = await new SearchService({ api: 'serper' }, { providers: { serper: async () => ({ results: hits }) }, reader: async () => { count++; throw new ProviderError('ocr_required') } }).search(input())
  assert.equal(count, 3); assert.equal(out.status, 'partial'); assert.equal(out.reads.succeeded, 0)
})

test('explicit jurisdiction survives a narrow query and quote relaxation without inventing numbers', () => {
  const value = input({ query: '"педагог" тарифный разряд', jurisdiction: 'by', country: 'by' })
  assert.deepEqual(queryVariants(value), ['"педагог" тарифный разряд Беларусь', 'педагог тарифный разряд Беларусь'])
  assert.deepEqual(queryVariants(input({ query: 'оклад в Беларуси', jurisdiction: 'by' })), ['оклад в Беларуси'])
  assert.throws(() => input({ jurisdiction: 'xx' }), /invalid_locale/)
})

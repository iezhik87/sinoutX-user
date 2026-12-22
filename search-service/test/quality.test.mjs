import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SearchService, validateInput } from '../search.mjs'
import { classify, primaryQuery, relevance, excerptFit } from '../ranking.mjs'
import { readPage } from '../reader.mjs'
import { excerpt } from '../documents.mjs'

const cases = JSON.parse(readFileSync(new URL('../evaluation.json', import.meta.url)))
const input = (i, patch = {}) => validateInput({ scope: 'c'.repeat(64), query: cases[i].query, read_pages: 1, ...patch })
const hit = (url, title) => ({ url: 'https://' + url, title, snippet: '' })
const reply = (...results) => async () => ({ results })
const reader = async url => ({ url, content: 'Тарифный оклад педагога', format: 'html', truncated: false })
const run = (request, serper, searxng, read = reader) => new SearchService({ api: 'serper' },
  { providers: { serper, searxng }, reader: read }).search(request)

test('supplemental authority lookup is bounded and does not repeat the paid call', async () => {
  const req = input(0, { jurisdiction: 'by', country: 'by' })
  const calls = []
  const out = await run(req, async q => {
    calls.push(q)
    return { results: [hit('press.by/news', q), hit('example.gov.ru/foreign', q)] }
  }, async q => {
    calls.push(q)
    return { results: [hit('pravo.by/rule', 'Тарифный оклад педагогов дополнительного образования высшая категория')] }
  })
  assert.deepEqual(calls, [req.query, req.query + ' site:pravo.by'])
  assert.equal(out.attempts[1].targeted, true)
  assert.equal(out.results[0].authorityCountry, 'by')
  assert.equal(out.results.at(-1).jurisdictionMatch, 'other')
  assert.equal(out.evidence.authorityReads, 1)
  assert.equal(out.coverage[0].matched, true)
  assert.equal(classify('https://pravo.by.example.org/', req.query, 'by').sourceType, 'web')
  assert.equal(primaryQuery('оклад site:example.com', 'by', []), undefined)
})

test('quoted fallback retains country and distinguishes an unread document from a match', async () => {
  const out = await run(input(1, { jurisdiction: 'by' }), async q => ({
    results: q.includes('"') ? [] : [hit('pravo.by/act', q)],
  }), undefined, async url => ({ url, content: 'Оглавление' }))
  assert.equal(out.coverage[0].found, false)
  assert.equal(out.coverage[1].read, true)
  assert.equal(out.coverage[1].matched, false)
  assert.equal(out.evidence.unmatchedReads, 1)
})

test('year and complete act numbers select the right contiguous table', async () => {
  const table = year => '<table><tr><th>Базовая ставка</th><th>Год</th></tr><tr><td>Бюджетные организации</td><td>' + year + '</td></tr></table>'
  const page = await readPage('https://example.org/', {
    query: cases[2].query, resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: async () => ({ type: 'text/html', body: '<main>' + table(2025) + '<p>Примечание</p>'.repeat(500) + table(2026) + '</main>' }),
  })
  assert.match(page.content, /Базовая ставка \| Год\nБюджетные организации \| 2026/)
  assert.doesNotMatch(page.content, /2025/)
  assert.equal(relevance('71', '171'), 0)
  assert.equal(relevance('1,68', '1.68'), 1)
  assert.match(excerpt('Постановление № 171\n' + 'архив\n'.repeat(1000) + 'Постановление № 71', 'постановление 71').content, /№ 71/)
})

test('weather does not trigger authority targeting and distinct hosts are preferred for reading', async () => {
  const q = cases[3].query
  const out = await run(input(3, { read_pages: 2, jurisdiction: 'by' }), reply(hit('a.by/1', q), hit('a.by/2', q), hit('b.by/1', q)), reply())
  assert.equal(out.attempts.length, 1)
  assert.equal(out.evidence.distinctHosts, 2)
  assert.equal(out.results[1].readStatus, 'not_requested')
})

test('documentation priority is product-specific and rechecked on redirect', async () => {
  const q = cases[4].query
  const search = reply(hit('blog.example/post', q), hit('nodejs.org/api/stream.html', q))
  const out = await run(input(4), search, reply())
  assert.equal(out.evidence.documentationReads, 1)
  assert.equal(out.results[0].sourceType, 'documentation')
  const redirect = await run(input(4), search, reply(), async () => ({ url: 'https://blog.example/', content: 'stream' }))
  assert.equal(redirect.results[0].sourceType, 'web')
  assert.equal(redirect.evidence.documentationReads, 0)
  assert.equal(classify('https://nodejs.org/', 'погода', '').sourceType, 'web')
})

test('no sources yields empty without fabricated evidence', async () => {
  const out = await run(input(5), reply(), reply())
  assert.equal(out.status, 'empty')
  assert.equal(out.evidence.distinctHosts, 0)
  assert.equal(out.coverage[0].read, false)
})

test('multi-query ranking reserves a slot and a read for each question', async () => {
  const search = async q => q === 'alpha' ? { results: [hit('a.org/a', q), hit('a.org/b', q)] }
    : { results: [hit('b.org/b', 'beta')] }
  const req = { query: 'alpha', queries: ['beta price'], limit: 2, read_pages: 2 }
  const out = await run(input(0, req), search, reply(), async url => ({ url, content: url.includes('a.org') ? 'alpha' : 'beta' }))
  assert.equal(out.results[1].relevance, .5)
  assert.ok(out.coverage.every(v => v.found && v.returned && v.read && v.matched))
  const limited = await run(input(0, { ...req, limit: 1, read_pages: 1 }), search, reply())
  assert.equal(limited.status, 'partial')
  assert.equal(limited.coverage[1].found, true)
  assert.equal(limited.coverage[1].returned, false)
  const duplicate = await run(input(0, req), reply(hit('a.org/a', 'alpha beta')), reply())
  assert.deepEqual(duplicate.results[0].variants, [0, 1])
  assert.equal(duplicate.reads.succeeded, 1)
  assert.equal(duplicate.status, 'partial')
})

test('numbered group does not inherit adjacent rows from other occupations', () => {
  for (const sep of [' | ', '    ']) {
    const table = ['2.4 | Высшая категория | 11','3 | Педагог дополнительного образования',
      '3.1 | Без категории | 6','3.4 | Высшая категория | 9','4 | Другая должность','4.1 | Высшая категория | 12'].join('\n').replaceAll(' | ', sep)
    const value = 'Введение\n'.repeat(500) + table + '\nПримечание\n'.repeat(300)
    const part = excerpt(value, 'педагог дополнительного образования высшая категория')
    assert.doesNotMatch(part.content, /2\.4 |4\.1 /)
    assert.match(part.content, /3\.4 .*9/)
    assert.equal(value.slice(part.excerptStart, part.excerptStart + part.content.length), part.content)
  }
})

test('an empty subquestion can recover through one free lookup without losing the first result', async () => {
  const calls = []
  const out = await run(input(0, { query: 'alpha', queries: ['beta'], read_pages: 2 }),
    async q => ({ results: q === 'alpha' ? [hit('a.org', q)] : [] }),
    async q => { calls.push(q); return { results: [hit('b.org', q)] } })
  assert.deepEqual(calls, ['beta'])
  assert.equal(out.status, 'ok')
  assert.equal(out.reads.succeeded, 2)
})

test('a relaxed phrase can fill the same question slot as the original', async () => {
  const out = await run(input(0, { query: '"alpha"', queries: ['beta'], limit: 2, read_pages: 2 }),
    async q => ({ results: q === 'beta' ? [hit('b.org', q)] : [] }), reply(hit('a.org', 'alpha')))
  assert.equal(out.status, 'ok')
  assert.equal(out.coverage[0].returned, false)
  assert.equal(out.coverage[2].read, true)
  assert.equal(out.results[0].title, 'alpha')
})

test('topic, exact numbers and jurisdiction must agree in the same excerpt', async () => {
  const query = 'тарифная ставка 2026 1,68'
  assert.equal(excerptFit(query, {content:'Архив 2026 1.68'}).aligned,false)
  assert.equal(excerptFit(query, {content:query, jurisdictionMatch:'other'}).aligned,false)
  assert.equal(excerptFit(query+' site:pravo.by', {content:'тарифная ставка 2026 1.68'}).aligned,true)
  assert.deepEqual(excerptFit('пастанова 71', {content:'пастанова 171'}).missingNumbers,['71'])
  const out = await run(input(0,{query,read_pages:2}),reply(hit('a.org/a',query),hit('b.org/b',query)),reply(),
    async url=>({url,content:url.includes('a.org')?'тарифная ставка 2026':'тарифная ставка 1.68'}))
  assert.equal(out.coverage[0].aligned,false)
  assert.deepEqual(out.coverage[0].missingNumbers,[])
})

test('spare read goes to an unresolved question before a second strong match',async()=>{
  const provider=async q=>({results:q.startsWith('alpha')?
    [hit('a.org/a',q),hit('b.org/b',q)]:[hit('c.org/c',q),hit('d.org/d',q)]})
  const out=await run(input(0,{query:'alpha 2026',queries:['beta 71'],read_pages:3}),provider,reply(),
    async url=>({url,content:url.includes('c.org')?'beta 171':url.includes('d.org')?'beta 71':'alpha 2026'}))
  assert.equal(out.reads.succeeded,3)
  assert.equal(out.results.find(h=>h.url.includes('d.org')).readStatus,'ok')
  assert.ok(out.coverage.every(c=>c.aligned))
  const limited=await run(input(0,{query:'alpha 2026',queries:['beta 71'],read_pages:2}),provider,reply(),
    async url=>({url,content:url.includes('c.org')?'beta 171':'alpha 2026'}))
  assert.equal(limited.coverage[1].matched,true)
  assert.equal(limited.coverage[1].aligned,false)
  assert.deepEqual(limited.coverage[1].missingNumbers,['71'])
})

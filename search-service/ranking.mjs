// Host classification is a discovery signal, never an endorsement of a claim.
const authorities = {
  by: ['pravo.by', 'etalonline.by', 'gov.by'], ru: ['pravo.gov.ru', 'gov.ru'],
  kz: ['gov.kz', 'adilet.zan.kz'], ua: ['gov.ua'], us: ['gov'], gb: ['gov.uk', 'legislation.gov.uk'],
  de: ['gesetze-im-internet.de', 'bund.de'], fr: ['gouv.fr'], pl: ['gov.pl'],
}
const docs = [
  [/\bnode(?:\.?js)?\b/i, 'nodejs.org'], [/\bpython\b/i, 'docs.python.org'],
  [/\bpostgres(?:ql)?\b/i, 'postgresql.org'], [/\bdocker\b/i, 'docs.docker.com'],
  [/\btypescript\b/i, 'typescriptlang.org'], [/\breact\b/i, 'react.dev'],
  [/\bjavascript\b|\bmdn\b/i, 'developer.mozilla.org'], [/\bkubernetes\b/i, 'kubernetes.io'],
]
const domain = (host, root) => host === root || host.endsWith('.' + root)
const hostOf = url => url ? new URL(url).hostname.replace(/\.$/, '').replace(/^www\./, '') : ''
const legal = /постановлен|закон(?:а|у|ом)?(?=$|\s)|указ(?=$|\s)|норматив|разряд|тарифн|оклад|базов.{0,4} ставк|пастанов|аклад|\b(law|statute|regulation|decree)\b/iu

export function classify(url, query, jurisdiction) {
  const host = hostOf(url)
  const country = Object.keys(authorities).find(code => authorities[code].some(root => domain(host, root)))
  if (country) return { sourceType: 'public_authority', authorityCountry: country,
    jurisdictionMatch: !jurisdiction ? 'unknown' : country === jurisdiction ? 'match' : 'other' }
  const documentation = docs.some(([pattern, root]) => pattern.test(query) && domain(host, root))
  return { sourceType: documentation ? 'documentation' : 'web', jurisdictionMatch: 'unknown' }
}

// One optional, non-paid follow-up through the configured metasearch service.
// Keep the original wording and numbers. Never turn a user site filter into a different one.
export function primaryQuery(query, jurisdiction, hits) {
  if (/\bsite:/i.test(query) || query.length > 930) return
  const site = legal.test(query) && Object.hasOwn(authorities, jurisdiction) ? authorities[jurisdiction][0]
    : docs.find(([pattern]) => pattern.test(query) && /документац|\bdocs?\b|documentation/i.test(query))?.[1]
  if (site && !hits.some(hit => domain(hostOf(hit.url), site) && relevance(query, hit.title + ' ' + hit.snippet) > 0)) return query + ' site:' + site
}

const stop = new Set(['как','для','что','это','мой','мне','the','and','for','with','official','documentation','документация','беларусь','беларуси','россия','россии'])
export function terms(query) {
  return [...new Set((query.toLowerCase().match(/\p{L}{3,}|\d+(?:[.,]\d+)?/gu) ?? [])
    .filter(t => !stop.has(t)).slice(0, 40).map(t => /^[а-яёіў]{7,}$/u.test(t) ? t.slice(0,-2) : t))]
}
export function relevance(query, text) {
  const tokens = terms(query)
  const lower = text.toLowerCase()
  const numbers = new Set((lower.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => n.replace(',', '.')))
  return tokens.length ? Number((tokens.filter(t => /^\d/.test(t) ? numbers.has(t.replace(',', '.')) : lower.includes(t)).length / tokens.length).toFixed(3)) : 0
}

export function rankAndDedupe(results, query, country, queries = [query], jurisdiction = '') {
  const byUrl = new Map()
  for (const item of results) {
    const key = item.url || 'text:' + item.snippet
    const variant = item.queryVariant ?? 0
    const question = queries[variant] ?? query
    const score = relevance(question, item.title + ' ' + item.snippet)
    const type = classify(item.url, question, jurisdiction)
    const preferred = type.sourceType !== 'web' && type.jurisdictionMatch !== 'other'
    const local = country && domain(hostOf(item.url), country === 'gb' ? 'uk' : country)
    const rank = score + (score && preferred ? .35 : 0) + (local ? .04 : 0)
      - (type.jurisdictionMatch === 'other' ? .45 : 0) - (!item.url ? 1.2 : 0)
    const old = byUrl.get(key)
    const variants = old?.variants ?? []
    if (!variants.includes(variant)) variants.push(variant)
    if (!old || rank > old.rank) byUrl.set(key, { ...item, ...type, variants, relevance: score, rank })
  }
  return [...byUrl.values()].sort((a, b) => b.rank - a.rank).map(({ rank, ...hit }) => hit)
}

// Reserve a result per explicit question before filling the remaining slots.
// One URL may have been returned for several questions.
const covers = (hit, variant, groups) => hit.variants.some(id => groups[id] === variant)
export function selectResults(ranked, variants, limit, groups) {
  const selected = new Set()
  for (const v of variants) {
    if (selected.size >= limit || [...selected].some(hit => covers(hit, v, groups) && hit.url)) continue
    const hit = ranked.find(h => h.url && covers(h, v, groups))
    if (hit) selected.add(hit)
  }
  for (const hit of ranked) {
    if (selected.size >= limit) break
    selected.add(hit)
  }
  return [...selected]
}

// A lexical match can be a single year. Require topical words and exact
// numeric tokens together in ONE excerpt before treating a question as covered.
// This still does not establish legal applicability, truth or effective dates.
export function excerptFit(query, hit) {
  const subject = query.replace(/\bsite:\S+/gi, '')
  const words = terms(subject).filter(t => !/^\d/.test(t))
  const text = (hit.content ?? '').toLowerCase()
  const numbers = value => new Set((value.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => n.replace(',', '.')))
  const supplied = numbers(text)
  const expected = [...numbers(subject)]
  const missingNumbers = expected.filter(n => !supplied.has(n))
  const topical = words.length ? words.filter(t => text.includes(t)).length * 2 >= words.length : expected.length > 0
  return { aligned: topical && !missingNumbers.length && hit.jurisdictionMatch !== 'other', missingNumbers }
}

export function nextRead(candidates, read, variants, groups, queries) {
  const remaining = candidates.filter(h => h.readStatus === 'not_requested')
  const missing = variants.find(v => !read.some(h => covers(h, v, groups)) && remaining.some(h => covers(h, v, groups)))
  // Reserve a first read per question before spending remaining slots on weak reads.
  const retry = missing ?? variants.find(v => remaining.some(h => covers(h, v, groups)) &&
    !read.some(h => h.variants.some(id => groups[id] === v && excerptFit(queries[v], h).aligned)))
  const pool = retry === undefined ? remaining : remaining.filter(h => covers(h, retry, groups))
  const hosts = new Set(read.map(h => hostOf(h.resolvedUrl || h.url)))
  const first = pool[0]
  if (!first) return
  return pool.find(h => h.jurisdictionMatch !== 'other' && h.relevance >= first.relevance * .6 && !hosts.has(hostOf(h.url))) ?? first
}

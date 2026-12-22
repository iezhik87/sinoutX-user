// Shared by personal recall and project excerpts. Compare whole tokens so
// short names do not match arbitrary substrings in other people's names.
const noise = new Set(('как где что для про мне тебя меня это уже еще или кто какой какая какие есть было надо давай ' +
  'какие какому зачем где есть сейчас этот этой этом тоже еще было был были будет ли то но так все мы ты они она это могу ' +
  'когда чем нам мой моя мои ты на по из от за об со мы не он она его ее при расскажи знаешь помнишь вспомни ' +
  'пра што хто мне мая гэта ты якія дзе калі раскажы успомні ' +
  'the and for what how are you this that with from who where about tell me is it my to of on in do we remember').split(' '))

export function tokens(text: string): string[] {
  return text.toLowerCase().replace(/ё/g,'е').match(/[\p{L}\p{N}]{2,}/gu) ?? []
}

export function terms(text: string) {
  return [...new Set(tokens(text).filter(w => !noise.has(w)))].slice(0,40)
}

function stem(word: string) {
  // Conservative matching of common inflections: Минск / Минске, Иван / Ивана.
  return word.replace(/^([а-яіў]{4,}?)(?:ами|ями|ах|ях|ом|ем|а|у|е|ы|і|и|я|ю)$/u,'$1')
}

export function matchTerms(query: string[], words: string[]) {
  const exact = new Set(words)
  const stems = new Set(words.map(stem))
  return query.map(w => exact.has(w) ? 1 : stems.has(stem(w)) ? 0.7 : 0)
}

export function mentions(words: string[], name: string) {
  const parts = tokens(name)
  return parts.length > 0 && words.some((w,i) => w === parts[0] && parts.every((p,j) => words[i+j] === p))
}

type Candidate = { id: string; collectionId: string; updatedAt: Date; data: unknown }
type Vector = { recordId: string; score: number }

export function rankMemories<T extends Candidate>(rows: T[], query: string, vectors: Vector[], limit: number,
  options: { entityId?: string; now?: number; proactive?: boolean } = {}) {
  const now = options.now ?? Date.now()
  const keywords = terms(query)
  const semantic = new Map(vectors.map(h => [h.recordId, h.score]))
  const counts = keywords.map(() => 0)
  const docs = rows.flatMap(row => {
    const d = row.data as Record<string,unknown>
    if (!d || d._superseded || String(d.topic ?? '').startsWith('code:')) return []
    const text = Object.entries(d).filter(([k]) => !k.startsWith('_') && !['source','importance','pinned'].includes(k))
      .map(([,v]) => typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')).join(' ').slice(0,8000)
    const words = tokens(text)
    const matches = matchTerms(keywords,words)
    matches.forEach((v,i) => { if (v) counts[i]++ })
    const name = row.collectionId === options.entityId && typeof d.name === 'string' ? d.name.trim().slice(0,120) : ''
    return [{row,d,words,matches,name,linkName:'',score:0,via:''}]
  })
  const weights = counts.map(n => 1 + Math.min(2,Math.log((docs.length+1)/(n+1))))
  const queryWords = tokens(query)
  const phraseText = keywords.join(' ')
  for (const doc of docs) {
    const {row,d,matches,name} = doc
    const lexical = matches.reduce<number>((sum,v,i) => sum + v*weights[i],0)
    const cosine = semantic.get(row.id) ?? 0
    if (!lexical && !cosine) continue
    if (options.proactive && !keywords.length) continue
    if (options.proactive && !cosine && keywords.length >= 3 && matches.filter(Boolean).length === 1 &&
        matches.some((m,i) => m && counts[i] > Math.max(3,docs.length*0.25))) continue
    const direct = name && mentions(queryWords,name)
    const phrase = keywords.length > 1 && mentions(doc.words,phraseText)
    const age = Math.max(0,now-row.updatedAt.getTime())/86400000
    const freshness = 0.12 * Math.exp(-age/60) - (age >= 180 ? 0.08 : 0)
    const importance = d.importance === 'high' ? 0.1 : d.importance === 'low' ? -0.08 : 0
    const exactTerm = keywords.length === 1 && matches[0] === 1
    doc.score = Math.log1p(lexical) + cosine * 1.5 + (direct ? 1.8 : phrase ? 0.7 : exactTerm ? 0.4 : 0) + freshness + importance
    doc.via = lexical && cosine ? 'hybrid' : lexical ? 'keyword' : 'semantic'
  }
  const order = (a: typeof docs[number], b: typeof docs[number]) =>
    b.score-a.score || b.row.updatedAt.getTime()-a.row.updatedAt.getTime() || a.row.id.localeCompare(b.row.id)
  // Only one hop through a matching entity card. Never expand arbitrary
  // "name" fields from unrelated modules or recursively walk a contact list.
  // Keep ambiguous cards searchable, but don't use them as bridges to
  // personal facts or project decisions. Even a non-matching namesake counts.
  const cards = docs.filter(d => d.name)
  const nameCounts = new Map<string,number>()
  for (const card of cards) {
    const key = tokens(card.name).join(' ')
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
  }
  const matchedCards = cards.filter(d => d.score > 0 && d.name.length >= 3 && terms(d.name).length)
  const shared = keywords.map((_,i) => matchedCards.filter(d => d.matches[i]).length > 1)
  for (const card of matchedCards) {
    if (nameCounts.get(tokens(card.name).join(' ')) !== 1) continue
    if (matchedCards.length > 1 && !mentions(queryWords,card.name) &&
        !card.matches.some((m,i) => m && !shared[i])) continue
    card.linkName = card.name
  }
  const names = matchedCards.filter(d => d.linkName).sort(order).slice(0,3).map(d => d.linkName)
  if (names.length) for (const doc of docs) {
    if (doc.name) continue
    const name = names.find(n => mentions(doc.words,n))
    if (!name) continue
    if (!doc.score) {
      if (options.proactive && now - doc.row.updatedAt.getTime() > 180 * 86400000) continue
      doc.via = 'entity: ' + name
      doc.score = 0.35
    } else doc.score += 0.15
  }
  const seen = new Set<string>()
  return docs.filter(d => d.score > 0).sort(order).filter(({d,row}) => {
    const key = typeof d.text === 'string' ? row.collectionId + ':' + d.text.toLowerCase().trim().replace(/\s+/g,' ') : row.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0,limit)
}


// Preserve the relevant part of long entries within the prompt budget.
export function recallExcerpt(text: string, query: string, size = 220) {
  const flat = text.replace(/\s+/g,' ').trim()
  if (flat.length <= size) return flat
  const keys = new Set(terms(query).map(stem))
  const start = [...flat.toLowerCase().replace(/ё/g,'е').matchAll(/[\p{L}\p{N}]{2,}/gu)]
    .find(m => keys.has(stem(m[0])))?.index ?? 0
  const offset = Math.min(Math.max(0,start-Math.floor(size/3)),flat.length-size+1)
  const end = offset+size-(offset ? 1 : 0)
  return (offset ? '…' : '') + (end < flat.length ? flat.slice(offset,end-1)+'…' : flat.slice(offset))
}

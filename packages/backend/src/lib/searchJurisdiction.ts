// Explicit country names only: answer language, IP and assistant guesses are not
// evidence of jurisdiction. Ambiguous multi-country questions stay unrestricted.
const countries: Array<[string, RegExp]> = [
  ['by', /беларус|\bbelarus\b|(?:^|\s)рб(?=$|[\s.,!?])/iu],
  ['ru', /росси|\brussia\b|(?:^|\s)рф(?=$|[\s.,!?])/iu],
  ['kz', /казахстан|\bkazakhstan\b/iu],
  ['ua', /украин|україн|\bukraine\b/iu],
  ['us', /(?:^|\s)сша(?=$|[\s.,!?])|\bunited states\b|\busa\b/iu],
  ['gb', /великобрит|\bunited kingdom\b|\bbritain\b/iu],
  ['de', /германи|\bgermany\b/iu],
  ['fr', /франци|\bfrance\b/iu],
  ['pl', /польш|\bpoland\b/iu],
]
export function explicitSearchCountry(value: string): string | undefined {
  const found = countries.filter(([, pattern]) => pattern.test(value))
  return found.length === 1 ? found[0][0] : undefined
}
export function conversationSearchCountry(messages: Array<{ role: string; content: string }>): string | undefined {
  const users = messages.filter(message => message.role === 'user')
  const latest = users.at(-1)?.content ?? ''
  if (countries.some(([, pattern]) => pattern.test(latest))) return explicitSearchCountry(latest)
  // Carry the original country through an explicit follow-up, not unrelated new
  // topics. Within the current tool loop the server context remains fixed.
  if (!/^\s*(а\s|а если|и\s|что (?:собрано|наш|удалось)|продолж|уточн|пересчитай|проверь|дальше|and\b|continue\b|what (?:did|have)|а калі)/iu.test(latest)) return undefined
  for (const message of users.slice(-6, -1).reverse()) {
    if (countries.some(([, pattern]) => pattern.test(message.content))) return explicitSearchCountry(message.content)
  }
}

// Executed on stdin inside the backend container. No DB or application writes.
// Only this child process uses the old path; .env and running workers are unchanged.
if (!process.env.SEARCH_SERVICE_TOKEN) { console.error('Prepare the private Search service first.'); process.exit(1) }
process.env.SEARCH_SERVICE_ENABLED = 'false'
const { webSearch, regionCountry } = await import('./dist/modules/ai/ai.service.js')
const { serviceSearch } = await import('./dist/lib/searchService.js')
const query = process.env.SEARCH_COMPARE_QUERY || 'педагог дополнительного образования Беларусь оклад'
const opts = { userId: 'search-comparison', searchRegion: 'by-be', userLanguage: 'ru' }
console.log('Сравнение двух путей: расходует квоту провайдера, до 3 платных поисковых обращений. Релевантность и правильность выводов проверяются вручную.')
for (const [name, run] of [
  ['Прежний поиск', () => webSearch(query, 3, opts, {})],
  ['SinoutX Search', () => serviceSearch(query, 3, { userId: opts.userId, country: regionCountry(opts.searchRegion), region: opts.searchRegion, language: 'all', uiLanguage: 'ru', readPages: 1, channel: 'diagnostic' })],
]) {
  const start = Date.now()
  try {
    const out = await run()
    console.log(`\n${name}: ${out.status || (out.results?.length ? 'results' : out.error || out.searchUnavailable ? 'unavailable' : 'empty')}; ${Date.now() - start} мс; результатов: ${out.results?.length ?? 0}`)
    for (const hit of out.results ?? []) console.log(`- ${hit.title}\n  ${hit.url}\n  ${hit.content || hit.snippet}\n  чтение: ${hit.readStatus || 'не выполнялось'}`)
    if (out.attempts) console.log('Попытки: ' + out.attempts.map(a => `${a.provider}/${a.variant + 1}: ${a.status}`).join('; '))
  } catch { console.log(`${name}: unavailable`) }
}

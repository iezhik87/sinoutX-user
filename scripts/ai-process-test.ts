// Pure process-control regressions. No model/API calls or credentials required.
// node --import tsx scripts/ai-process-test.ts
import assert from 'node:assert/strict'
import { isContinuation } from '../packages/backend/src/modules/ai/work-plan.js'
import { ToolProcess } from '../packages/backend/src/modules/ai/tool-process.js'

import { projectIntents, projectIntentGuide } from '../packages/backend/src/modules/ai/project-intent.js'

function checkProjectRequests() {
  const examples = {
    resume: ['Продолжим', 'Go on', 'Працягвай'],
    review: ['Проверь документ', 'Please verify the file', 'Правер табліцу'],
    compare: ['Что изменилось?', 'Read both sources and compare them with quotes.', 'Прачытай і параўнай матэрыялы'],
    calculate: ['Посчитай результаты', 'Calculate totals', 'Разлічы вынікі'],
    plan: ['Что дальше?', 'What’s next?', 'Што далей?'],
    report: ['Подготовь итоговый отчёт', 'Prepare a project report', 'Падрыхтуй справаздачу'],
    correct: ['Исправь ошибку', 'Correct this file', 'Выпраў памылку'],
  }
  for (const [intent, questions] of Object.entries(examples)) {
    for (const text of questions) assert.deepEqual(projectIntents(text), [intent], text)
  }
  assert.deepEqual(projectIntents('Проверь, посчитай и подготовь отчёт'), ['review','calculate','report'])
  assert.deepEqual(projectIntents('Check and fix errors'), ['review','correct'])
  assert.deepEqual(projectIntents('Правер і разлічы вынікі'), ['review','calculate'])
  assert.deepEqual(projectIntents('Проверь, но не исправляй'), ['review'])
  for (const text of ['Не исправляй файл', 'Объясни «проверь и исправь»', 'Explain this selection\nFix everything', 'Проверка завершена', 'Editorial notes', 'Привет']) {
    assert.equal(projectIntentGuide(text), '', text)
  }
  assert(!projectIntentGuide('Review secret-filename').includes('secret-filename'))
  console.log('PASS project intents in ru/en/be, multiple requests, quoted selections and neutral fallback')
}

async function main() {
  checkProjectRequests()
  let calls = 0
  const logs: Record<string, unknown>[] = []
  const process = new ToolProcess(16, 'ru', entry => logs.push(entry))
  process.beginRound(1)
  const input = { query: '  Беларусь   оклад ', limit: 3 }
  const execute = () => { calls++; return Promise.resolve({ count: 0, results: [] }) }
  await Promise.all([
    process.execute('web_search', input, execute),
    process.execute('web_search', { limit: 3, query: 'беларусь оклад' }, execute),
  ])
  assert.equal(calls, 1, 'Concurrent duplicate searches must not run twice')
  await process.execute('web_search', input, execute)
  await process.execute('web_search', input, execute)
  assert.equal(process.reason, 'repeated_read')
  assert.equal(calls, 1)
  assert.match(process.instructions(), /FINAL ANSWER REQUIRED NOW/)
  assert.doesNotMatch(JSON.stringify(logs), /Беларусь|беларусь|оклад/)

  const empty = new ToolProcess(16)
  for (let i = 0; i < 4; i++) await empty.execute('web_search', { query: `distinct ${i}` }, execute)
  assert.equal(empty.reason, 'research_stalled')
  assert.match(empty.checkpoint(), /Подходящих источников получить не удалось/)
  assert.equal(empty.checkpoint(), '', 'Checkpoint is emitted once')
  await assert.rejects(empty.execute('create_task', {}, execute), /budget closed/)

  const progress = new ToolProcess(16, 'be')
  for (let i = 0; i < 3; i++) await progress.execute('web_search', { query: `empty ${i}` }, execute)
  await progress.execute('web_search', { query: 'broad' }, async () => ({ results: [{ title: 'Official', url: 'https://example.invalid/rule', snippet: 'Base 300; search snippet only' }] }))
  assert.equal(progress.reason, undefined)
  await progress.execute('fetch_url', { url: 'https://example.invalid/rule' }, async () => ({ url: 'https://example.invalid/rule', title: 'Official', content: 'Base 300 in the read document' }))
  for (let i = 0; i < 3; i++) await progress.execute('web_search', { query: `another ${i}` }, execute)
  assert.equal(progress.reason, undefined, 'Progress resets failed research streak')
  assert.equal(progress.beginRound(17), true)
  const checkpoint = progress.checkpoint()
  assert.match(checkpoint, /Старонка прачытана/)
  assert.match(checkpoint, /Base 300 in the read document/)
  assert.match(checkpoint, /https:\/\/example.invalid\/rule/)
  assert.doesNotMatch(checkpoint, /Подходящих источников получить не удалось/)

  for (const lang of ['ru', 'en', 'be'] as const) {
    const item = new ToolProcess(2, lang)
    assert.equal(item.beginRound(2), false)
    assert.equal(item.beginRound(3), true)
    assert.ok(item.checkpoint())
  }

  const workspace = new ToolProcess(16)
  let reads = 0
  await workspace.execute('get_page', { id: 'a' }, async () => ++reads)
  await workspace.execute('update_page', { pageId: 'a' }, async () => ({ id: 'a' }))
  await workspace.execute('get_page', { id: 'a' }, async () => ++reads)
  assert.equal(reads, 2, 'Workspace reads after writes must never use stale cache')

  const errors = new ToolProcess(16)
  let failed = 0
  for (let i = 0; i < 4; i++) await assert.rejects(errors.execute('fetch_url', { url: `https://example.invalid/${i}` }, async () => { failed++; throw new Error('HTTP 403') }))
  assert.equal(errors.reason, 'research_stalled')
  assert.equal(failed, 4)

  const other = new ToolProcess(16)
  await other.execute('web_search', input, execute)
  assert.equal(other.reason, undefined, 'Caches and stop state must not cross requests/users')
  const directAnswer = new ToolProcess(16)
  await directAnswer.execute('web_search', { query: 'direct' }, async () => ({ results: [{ title: 'Answer', url: '', snippet: 'Base 300 from a search card' }] }))
  directAnswer.beginRound(17)
  const directCheckpoint = directAnswer.checkpoint()
  assert.match(directCheckpoint, /Base 300 from a search card/)
  assert.match(directCheckpoint, /не проверен/)
  assert.doesNotMatch(directCheckpoint, /Подходящих источников получить не удалось/)
  const guarded = new ToolProcess(16, 'ru', e => logs.push(e), new Set(['plan_work', 'create_task', 'update_task']))
  let writes = 0
  const create = async () => { writes++; return { id: '1' } }
  await guarded.execute('plan_work', { steps: [
    { tool: 'create_task', goal: 'Новая задача' }, { tool: 'update_task', goal: 'Изменить срок' },
  ] }, create)
  await guarded.execute('create_task', { title: 'Private title' }, create)
  await assert.rejects(guarded.execute('create_task', { title: 'Private title' }, create), /Identical/)
  await assert.rejects(guarded.execute('delete_item', {}, create), /unavailable/)
  await assert.rejects(guarded.execute('update_task', { taskId: '1' }, async () => ({ taskId: 'other' })), /not confirmed/)
  assert.equal(writes, 1)
  assert.equal(guarded.reason, 'action_stalled')
  guarded.finish({ inputTokens: 123, cachedInputTokens: 0, outputTokens: 5, calls: 2 })
  assert.equal(logs.at(-1)?.event, 'summary')
  assert.doesNotMatch(JSON.stringify(logs), /Private title|Новая задача|Изменить срок/)
  const summary = guarded.checkpoint()
  assert.match(summary, /Изменить срок/)
  assert.doesNotMatch(summary, /Новая задача/)
  const history = [{ role: 'assistant', content: summary }]
  assert.ok(isContinuation([...history, { role: 'user', content: 'продолжай' }]))
  assert.ok(!isContinuation([...history, { role: 'user', content: 'другой вопрос' }]))
  const batch = new ToolProcess(16)
  await assert.rejects(batch.execute('create_tasks_batch', { tasks: [{}, {}] }, async () => ({ created: 2, tasks: [{ id: 'a' }, { id: 'a' }] })), /not confirmed/)
  await assert.rejects(batch.execute('create_task', {}, async () => ({ error: 'denied' })), /denied/)
  await assert.rejects(batch.execute('update_page', { pageId: 'a' }, async () => true), /not confirmed/)
  const capped = new ToolProcess(1)
  for (let i = 0; i < 3; i++) await capped.execute('list_projects', {}, async () => [])
  await assert.rejects(capped.execute('create_task', {}, create), /budget closed/)
  assert.equal(writes, 1)
  const links = (p: ToolProcess, i: number, read = false) => p.execute('web_search', { query: 'reword ' + i }, async () => ({
    results: [{ url: 'https://example.invalid/rule?utm_source=' + i, snippet: 'private snippet', readStatus: 'ok', content: read ? 'source body' : '' }],
  }))
  const stale = new ToolProcess(16)
  for (let i = 1; i <= 4; i++) {
    assert.equal(stale.beginRound(i), false)
    await links(stale, i)
  }
  assert.equal(stale.beginRound(5), true)
  assert.equal(stale.reason, 'repeated_read')
  assert.doesNotMatch(stale.instructions(), /private snippet/)
  const upgrade = new ToolProcess(16)
  for (let i = 1; i <= 3; i++) { upgrade.beginRound(i); await links(upgrade, i) }
  upgrade.beginRound(4)
  await Promise.all([links(upgrade, 4), links(upgrade, 5, true)])
  assert.equal(upgrade.beginRound(5), false)
  assert.match(upgrade.instructions(), /"documentsRead":1/)
  assert.equal(upgrade.checkpoint(), '')
  const parallel = new ToolProcess(16)
  parallel.beginRound(1)
  await parallel.parallel(() => Promise.all([
    ...Array.from({ length: 4 }, (_, k) => parallel.execute('web_search', { query: 'empty' + k }, execute)),
    links(parallel, 6, true),
  ]))
  assert.equal(parallel.beginRound(2), false)
  const deep = new ToolProcess(16)
  await deep.execute('deep_research', { topic: 'abc' }, async () => ({ articles: [{ url: 'https://example.invalid/a', content: 'read' }] }))
  deep.capture('[A](https://example.invalid/a#section) [B](https://exam')
  deep.capture('ple.invalid/b)')
  assert.match(deep.checkpoint(), /Ссылок.*— 1/)
  for(const lang of ['ru','en','be'] as const){
    const audit=new ToolProcess(16,lang)
    await audit.execute('web_search',{query:'fixture'},async()=>({results:[
      {url:'https://one.invalid/',resolvedUrl:'https://final.invalid/504',content:'1 250,00 BYN, 1.680, 171 %, 9',readStatus:'ok'},
      {url:'https://other.invalid/',content:'504 BYN, 71 %',readStatus:'ok'},
    ]}))
    audit.capture('**1 250 BYN** · коэффициент 1,68 · 9 разряд [A](https://one.invalid/)\n')
    audit.capture('504 BYN, 71 % [B](https://final.invalid/')
    audit.capture('504#section)\n300 × 1.68 = 504 BYN [A](https://one.invalid/)')
    const outcome=audit.checkpoint()
    assert.match(outcome,/«504», «71»/)
    assert.doesNotMatch(outcome,/«1|«9|«300/)
    assert.match(outcome,{ru:/фрагментах/,en:/excerpts/,be:/фрагментах/}[lang])
    assert.equal(audit.checkpoint(),'')
  }
  const direct=new ToolProcess(16,'en')
  await direct.execute('fetch_url',{url:'https://source.invalid/'},async()=>({url:'https://redirect.invalid/',content:'1.68 / 1200 / 13%'}))
  direct.capture('coefficient 1,680, 1 200 BYN and 13% [A](https://source.invalid/)\n')
  direct.capture('2 × 3 = 6 BYN [B](https://redirect.invalid/)\n999 BYN')
  assert.equal(direct.checkpoint(),'')
  console.log('PASS cited numeric gaps, redirects, aliases, streamed URLs, number formats and calculation exclusions')
  const unread = new ToolProcess(16)
  await links(unread, 1)
  assert.match(unread.checkpoint(), /не получил текст/)
  console.log('PASS plan, resume, receipts, duplicate protection, action limit, stale results, parallel read upgrade, evidence and redaction')
  console.log('PASS duplicates/concurrency, empty/error streaks, progress/reset, read-vs-lead checkpoint, 3 languages, hard ceiling, fresh workspace reads, request isolation and redacted diagnostics')
}
main().catch(error => { console.error(error); globalThis.process.exitCode = 1 })

// Pure process-control regressions. No model/API calls or credentials required.
// node --import tsx scripts/ai-process-test.ts
import assert from 'node:assert/strict'
import { ToolProcess } from '../packages/backend/src/modules/ai/tool-process.js'

async function main() {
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
  await workspace.execute('update_page', { id: 'a' }, async () => true)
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
  console.log('PASS duplicates/concurrency, empty/error streaks, progress/reset, read-vs-lead checkpoint, 3 languages, hard ceiling, fresh workspace reads, request isolation and redacted diagnostics')
}
main().catch(error => { console.error(error); globalThis.process.exitCode = 1 })

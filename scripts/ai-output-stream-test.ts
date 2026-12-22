// Real chat loops, local model HTTP streams, mocked search. No paid calls.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

async function main() {
  Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test', MEILI_KEY: 'test', MINIO_PASSWORD: 'test',
    JWT_SECRET: 'test-key-with-at-least-thirty-two-characters', ENCRYPTION_KEY: 'test-encryption-key',
    MANAGED_AI_KEY: '', DEPLOYMENT_MODE: 'self-hosted', SEARCH_SERVICE_ENABLED: 'false', SEARCH_API: '', SEARCH_API_KEY: '', SEARXNG_URL: 'https://output-search.test', BROWSER_SEARCH_MODE: 'off' })
  let scenario = 'normal', provider = 'custom'
  let requests: any[] = [], searchCalls = 0, taskWrites = 0, receipts: any[] = [], logs: string[] = []
  const native = '<｜DSML｜ calls><｜DSML｜ invoke name="execute_code"><｜DSML｜ parameter name="code" string="true">SECRET_CODE_DO_NOT_SHOW</｜DSML｜ parameter></｜DSML｜ invoke></｜DSML｜ calls>'
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw); requests.push(body)
    const round = requests.length
    const isRetry = scenario === 'retry'
    const issueAt = scenario === 'limit' ? 17 : scenario === 'first' ? 1 : isRetry ? 3 : 2
    const repairing = round === issueAt + 1
    if ((isRetry && round === 1) || (scenario === 'repair_error' && repairing)) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: isRetry && round === 1 ? 'input stream error' : 'SECRET_PROVIDER_ERROR' } })); return
    }
    const action = scenario !== 'normal' && round < issueAt && !(isRetry && round === 1) ? 'web_search'
      : (['repair_native', 'repair_bad_args'].includes(scenario) && repairing) || (scenario === 'mixed' && round === issueAt) ? 'create_task' : undefined
    const input = action === 'web_search' ? { query: `query-${round}` } : { title: 'MUST NOT BE CREATED' }
    let text = scenario === 'normal' ? 'Код Python: print(1). 2 < 3. Итог.'
      : round === issueAt || (repairing && scenario === 'repair_repeat') ? 'Сначала пояснение. ' + native
      : repairing && scenario === 'repair_empty' ? '' : repairing ? 'Итог восстановлен: найден источник, точный расчёт пока не подтверждён.' : ''
    if (action === 'web_search' || (repairing && ['repair_native', 'repair_bad_args'].includes(scenario))) text = ''
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const write = (value: unknown, event?: string) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(value)}\n\n`)
    // Split every control token across model delta events, not just TCP chunks.
    const segments = text.match(/.{1,3}/gs) ?? []
    if (req.url?.includes('/messages')) {
      write({ type: 'message_start', message: { id: `m${round}`, type: 'message', role: 'assistant', model: 'fake', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 } } }, 'message_start')
      let index = 0
      if (text || !action) {
        write({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, 'content_block_start')
        for (const part of segments) write({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } }, 'content_block_delta')
        write({ type: 'content_block_stop', index }, 'content_block_stop'); index++
      }
      if (action) {
        write({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `t${round}`, name: action, input: {} } }, 'content_block_start')
        write({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }, 'content_block_delta')
        write({ type: 'content_block_stop', index }, 'content_block_stop')
      }
      if (scenario === 'stream_error' && round === issueAt) {
        write({ type: 'error', error: { type: 'api_error', message: 'input stream error SECRET_PROVIDER_ERROR' } }, 'error'); res.end(); return
      }
      write({ type: 'message_delta', delta: { stop_reason: repairing && scenario === 'repair_length' ? 'max_tokens' : action ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 11 } }, 'message_delta')
      write({ type: 'message_stop' }, 'message_stop')
    } else {
      for (const part of segments) write({ choices: [{ delta: { content: part }, finish_reason: null }] })
      if (scenario === 'stream_error' && round === issueAt) {
        write({ error: { message: 'input stream error SECRET_PROVIDER_ERROR' } }); res.end(); return
      }
      if (action) write({ choices: [{ delta: { tool_calls: [{ index: 0, id: `t${round}`, type: 'function', function: { name: action, arguments: scenario === 'repair_bad_args' && repairing ? '{"code":"SECRET_CODE' : JSON.stringify(input) } }] }, finish_reason: 'tool_calls' }] })
      write({ choices: [{ delta: {}, finish_reason: repairing && scenario === 'repair_length' ? 'length' : action ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 11 } })
      res.write('data: [DONE]\n\n')
    }
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`
  process.env.ANTHROPIC_BASE_URL = baseUrl
  const originalFetch = globalThis.fetch, originalInfo = console.info
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input?.url ?? input)
    if (url.startsWith(baseUrl)) return originalFetch(input, init)
    if (url.startsWith('https://output-search.test')) { searchCalls++; return Response.json({ results: [{ title: 'Collected evidence', url: 'https://evidence.invalid/source' + (scenario === 'limit' ? '/' + searchCalls : ''), content: 'Preserved search lead', engine: 'bing' }] }) }
    throw new Error('Unexpected request in test')
  }) as typeof fetch
  console.info = (...args) => { if (args[0] === '[ai-process]') logs.push(args.join(' ')); else originalInfo(...args) }
  try {
    const { streamChat } = await import('../packages/backend/src/modules/ai/ai.service.js')
    const prisma: any = {
      workspaceMember: { findFirst: async () => null },
      workspace: { findUnique: async () => ({ settings: { ai: { provider, enabledTools: ['web_search', 'create_task'], providers: { [provider]: { model: 'fake', apiKey: 'key', baseUrl } } } } }) },
      project: { findFirst: async () => null, create: async () => ({ id: 'inbox' }) },
      task: { create: async () => { taskWrites++; return { id: 'bad' } } },
      aiUsage: { create: async (row: any) => { receipts.push(row.data); return {} } },
    }
    for (provider of ['custom', 'anthropic']) for (scenario of ['normal', 'first', 'early', 'limit', 'mixed', 'retry', 'stream_error', 'repair_repeat', 'repair_native', 'repair_error', 'repair_empty', 'repair_length', ...(provider === 'custom' ? ['repair_bad_args'] : [])]) {
      requests = []; searchCalls = 0; taskWrites = 0; receipts = []; logs = []
      let output = ''
      for await (const event of streamChat([{ role: 'user', content: 'Calculate using current sources' }], { workspaceId: 'ws', userLanguage: 'ru' }, prisma)) output += event
      // Assert every individual user-visible SSE delta, not just a final string.
      const events = output.split('\n\n').filter(Boolean).map(part => JSON.parse(part.replace(/^data: /, '')))
      const visible = events.filter(e => e.type === 'text').map(e => e.text).join('')
      assert.doesNotMatch(visible, /DSML|SECRET_|execute_code|<｜|<\|/)
      assert.equal(taskWrites, 0); assert.ok(events.some(e => e.type === 'done'))
      if (scenario === 'normal') {
        assert.equal(requests.length, 1); assert.equal(visible, 'Код Python: print(1). 2 < 3. Итог.'); assert.equal(logs.length, 0)
      } else {
        const issueAt = scenario === 'limit' ? 17 : scenario === 'first' ? 1 : scenario === 'retry' ? 3 : 2
        assert.equal(requests.length, issueAt + 1, `${provider}/${scenario}`)
        const repair = requests.at(-1), prompt = provider === 'anthropic' ? repair.system : repair.messages[0].content
        assert.equal(repair.tools?.length ?? 0, 0); assert.match(prompt, /\[Answer recovery\]/)
        assert.ok(!JSON.stringify(repair).includes('SECRET_CODE'), 'Rejected protocol must not enter recovery history')
        assert.ok(JSON.stringify(repair).includes('Calculate using current sources'), 'Original request retained')
        assert.equal(logs.filter(line => line.includes('"event":"answer_recovery","status":"started"')).length, 1)
        assert.doesNotMatch(logs.join(''), /SECRET_|DSML|query-/)
        assert.equal(searchCalls, scenario === 'limit' ? 16 : scenario === 'first' ? 0 : 1, 'No searches or writes during recovery')
        if (scenario.startsWith('repair_')) assert.match(visible, /Не удалось получить корректный итоговый ответ/)
        else assert.match(visible, /Итог восстановлен/)
        if (searchCalls) { assert.match(visible, /evidence.invalid\/source/); assert.ok(JSON.stringify(repair).includes('Preserved search lead')) }
        await new Promise<void>(resolve => setImmediate(resolve))
        const successfulResponses = requests.length - (['retry', 'repair_error', 'stream_error'].includes(scenario) ? 1 : 0)
        assert.equal(receipts[0].calls, successfulResponses, `${provider}/${scenario}: recovery usage is accounted`)
        assert.equal(receipts[0].inputTokens, successfulResponses * 7)
      }
      console.log(`PASS ${provider}/${scenario}: ${requests.length} model calls; no protocol leak, no unauthorised actions`)
    }
  } finally { globalThis.fetch = originalFetch; console.info = originalInfo; server.closeAllConnections(); await new Promise<void>(resolve => server.close(resolve)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })

// Drive the real chat/provider loops with local fake model/search services.
// node --import tsx scripts/ai-process-stream-test.ts
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

async function main() {
  process.env.SEARCH_SERVICE_ENABLED = 'false'
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test', MEILI_KEY: 'test',
    MINIO_PASSWORD: 'test', JWT_SECRET: 'test-key-with-at-least-thirty-two-characters',
    ENCRYPTION_KEY: 'test-encryption-key', MANAGED_AI_KEY: '', DEPLOYMENT_MODE: 'self-hosted',
    SEARCH_API: '', SEARCH_API_KEY: '', SEARXNG_URL: 'https://search.test', BROWSER_SEARCH_MODE: 'off',
  })
  let provider = 'custom'
  let scenario = 'empty'
  let requests: any[] = []
  let searches = 0
  let taskWrites = 0
  let serviceInputs: any[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push(body)
    const round = requests.length
    const finalRound = scenario === 'hard' ? 17 : scenario === 'partial' || scenario === 'recover' ? 6 : 5
    const template = scenario.startsWith('template')
    const planning = scenario === 'plan'
    const finishing = scenario === 'silent' ? round >= 2 : template ? round >= 2 : planning ? round >= 3 : round === finalRound
    if ((scenario === 'recover' && round === 1) || (scenario === 'final_error' && finishing)) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: scenario === 'recover' ? 'input stream error' : 'Final model unavailable' } }))
      return
    }
    // On finalization deliberately ignore the missing tool definitions, too.
    const malicious = finishing && (scenario === 'hard' || scenario === 'repeat')
    const name = scenario === 'silent' ? 'list_projects' : template ? 'create_page' : planning ? (round === 1 ? 'plan_work' : 'create_task') : malicious ? 'create_task' : scenario === 'hard' ? 'list_projects' : 'web_search'
    const input = template ? { projectId: 'p1', title: 'Intro' } : planning ? (round === 1 ?
      { steps: [{ tool: 'create_task', goal: 'Подготовить задачу' }, { tool: 'list_projects', goal: 'Получить проекты' }] } :
      { title: 'Denied', projectId: 'denied' }) : malicious ? { title: 'MUST NOT BE CREATED' } : scenario === 'hard' ? {} : { query: scenario === 'repeat' ? 'same query' : `query ${round}` }
    const tool = !finishing || malicious
    const text = scenario === 'silent' && round === 2 ? '' : finishing && !tool ? 'Итог: точный расчёт пока не подтверждён; нужны недостающие исходные данные.' : ''
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const write = (data: unknown, event?: string) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`)
    if (req.url?.includes('/messages')) {
      write({ type: 'message_start', message: { id: `msg-${round}`, type: 'message', role: 'assistant', model: 'fake', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }, 'message_start')
      write({ type: 'content_block_start', index: 0, content_block: tool ? { type: 'tool_use', id: `call-${round}`, name, input: {} } : { type: 'text', text: '' } }, 'content_block_start')
      write({ type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text } }, 'content_block_delta')
      write({ type: 'content_block_stop', index: 0 }, 'content_block_stop')
      write({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, 'message_delta')
      write({ type: 'message_stop' }, 'message_stop')
    } else {
      write({ choices: [{ delta: tool ? { tool_calls: [{ index: 0, id: `call-${round}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] } : { content: text }, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
      res.write('data: [DONE]\n\n')
    }
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const baseUrl = `http://127.0.0.1:${address.port}`
  process.env.ANTHROPIC_BASE_URL = baseUrl
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input?.url ?? input)
    if (url.startsWith(baseUrl)) return originalFetch(input, init)
    if (url.startsWith('https://search-service.test/')) {
      serviceInputs.push(JSON.parse(init.body))
      return Response.json({ version: 1, source: 'sinoutx-search', status: 'empty', results: [], count: 0 })
    }
    if (url.startsWith('https://search.test')) {
      searches++
      return Response.json({ results: scenario === 'partial' && searches === 1 ? [{ title: 'Official source', url: 'https://example.invalid/rule', content: 'Search snippet: base 300, not verified' , engine: 'bing' }] : [] })
    }
    if (url.includes('duckduckgo.com')) return new Response('blocked', { status: 202 })
    throw new Error('Unexpected external request in test')
  }) as typeof fetch
  try {
    const { streamChat } = await import('../packages/backend/src/modules/ai/ai.service.js')
    const { config } = await import('../packages/backend/src/config/index.js')
    const prisma: any = {
      user: { findUnique: async () => null },
      workspaceMember: { findFirst: async () => null },
      workspace: { findUnique: async () => ({ settings: { ai: { provider, enabledTools: ['web_search', 'list_projects'], providers: { [provider]: { model: 'fake', apiKey: 'test-key', baseUrl } } } } }) },
      page: { findFirst: async () => null, create: async () => scenario === 'template_error' ? { error: 'page failed' } : { id: 'page' } },
      project: { findUnique: async () => null, findFirst: async () => null, findMany: async () => [], create: async () => ({ id: 'inbox' }) },
      task: { create: async () => { taskWrites++; return { id: 'bad' } } },
      aiUsage: { create: async () => ({}) },
    }
    for (provider of ['custom', 'anthropic']) {
      for (scenario of ['empty', 'repeat', 'partial', 'hard', 'recover', 'final_error']) {
        requests = []; searches = 0; taskWrites = 0
        let output = ''
        for await (const event of streamChat([{ role: 'user', content: 'Calculate a salary using current sources' }], { workspaceId: 'ws', userLanguage: 'ru' }, prisma)) output += event
        const expected = scenario === 'hard' ? 17 : scenario === 'partial' || scenario === 'recover' ? 6 : 5
        assert.equal(requests.length, expected, `${provider}/${scenario}: ${output}`)
        const final = requests.at(-1)
        assert.equal(final.tools?.length ?? 0, 0)
        const prompt = provider === 'anthropic' ? final.system : final.messages[0].content
        assert.match(prompt, /FINAL ANSWER REQUIRED NOW/)
        assert.equal(taskWrites, 0, 'Provider must not bypass final no-tools boundary')
        if (scenario === 'final_error') {
          assert.match(output, /"type":"error"/)
          assert.match(output, /Final model unavailable/)
          assert.match(output, /Промежуточный результат поиска/)
        } else assert.match(output, /"type":"done"/)
        if (scenario === 'repeat') assert.equal(searches, 1)
        if (scenario === 'partial') {
          assert.match(output, /example.invalid\/rule/)
          assert.match(output, /содержимое не проверено/)
        }
        if (scenario === 'empty') assert.match(output, /Подходящих источников получить не удалось/)
        console.log(`PASS ${provider}/${scenario}: ${requests.length} model calls, ${searches} real searches; final tools disabled, checkpoint retained`)
      }
    }
    // A template request with an omitted flag may still generate notes. Neither
    // pass may offer task creation unless the caller explicitly enabled it.
    provider = 'custom'
    const originalWorkspace = prisma.workspace.findUnique
    prisma.workspace.findUnique = async () => ({ settings: { ai: { provider, enabledTools: ['list_projects', 'create_task', 'create_tasks_batch', 'create_page'], providers: { custom: { model: 'fake', apiKey: 'test-key', baseUrl } } } } })
    scenario = 'template'
    for (const flag of [undefined, false, true]) {
      requests = []
      for await (const _ of streamChat([{ role: 'user', content: 'Создай проект' }], { workspaceId: 'ws', projectTemplate: 'basic', genTasks: flag }, prisma)) {}
      const offered = requests.map(r => (r.tools ?? []).map((t: any) => t.function.name))
      assert.ok(offered.length > 1)
      for (const tool of ['create_task', 'create_tasks_batch']) {
        assert.ok(!offered[0].includes(tool))
        assert.equal(offered.some(names => names.includes(tool)), flag === true)
      }
      assert.equal(taskWrites, 0)
    }
    for (provider of ['custom', 'anthropic']) {
      prisma.workspace.findUnique = async () => ({ settings: { ai: { provider, enabledTools: ['list_projects', 'create_task', 'create_page'], providers: { [provider]: { model: 'fake', apiKey: 'test-key', baseUrl } } } } })
      scenario = 'silent'; requests = []
      let recovered = ''
      for await (const event of streamChat([{ role: 'user', content: 'Покажи проекты' }], { workspaceId: 'ws' }, prisma)) recovered += event
      assert.equal(requests.length, 3)
      assert.equal(requests.at(-1).tools?.length ?? 0, 0)
      assert.match(recovered, /Итог:/)
      scenario = 'template_error'; requests = []
      let output = ''
      for await (const event of streamChat([{ role: 'user', content: 'Создай проект' }], { workspaceId: 'ws', projectTemplate: 'basic', genTasks: true }, prisma)) output += event
      assert.equal(requests.length, 2)
      assert.match(output, /Дополнения проекта пропущены/)
      assert.doesNotMatch(output, /"type":"tool_done"/)
      assert.equal(output.match(/"type":"done"/g)?.length, 1)
      scenario = 'plan'; requests = []; output = ''
      for await (const event of streamChat([{ role: 'user', content: 'Создай задачу и покажи проекты' }], { workspaceId: 'ws' }, prisma)) output += event
      assert.match(output, /"type":"tool_done","tool":"plan_work"/)
      assert.match(output, /"type":"tool_error","tool":"create_task","text":"Нет доступа/)
      assert.doesNotMatch(output, /"type":"tool_done","tool":"create_task"/)
      assert.match(output, /Без подтверждения — Подготовить задачу/)
      assert.equal(taskWrites, 0)
      const prompt = provider === 'anthropic' ? requests[2].system : requests[2].messages[0].content
      assert.match(prompt, /"planCallsObserved":\[false,false\]/)
      assert.doesNotMatch(prompt, /Подготовить задачу/)
      console.log('PASS ' + provider + ' planning, failed operation, no extras after failed page creation')
    }
    prisma.workspace.findUnique = originalWorkspace
    console.log('PASS template task creation requires explicit opt-in')
    config.SEARCH_SERVICE_ENABLED = true
    config.SEARCH_SERVICE_URL = 'https://search-service.test'
    config.SEARCH_SERVICE_TOKEN = 'a'.repeat(64)
    for (provider of ['custom', 'anthropic']) {
      scenario = 'empty'; requests = []; serviceInputs = []
      for await (const _event of streamChat([{ role: 'user', content: 'Рассчитай оклад педагога дополнительного образования в РБ' }], { workspaceId: 'ws', userId: 'user-a', userLanguage: 'ru', channel: { id: 'telegram', canDelete: false } }, prisma)) {}
      assert.equal(serviceInputs.length, 4)
      assert.ok(serviceInputs.every(input => input.country === 'by' && input.jurisdiction === 'by'))
      assert.ok(serviceInputs.every(input => input.actor.userId === 'user-a' && input.actor.channel === 'telegram'))
      assert.ok(serviceInputs.every(input => !input.query.includes('Беларусь')), 'Fake model queries deliberately omit the country')
      console.log(`PASS ${provider}/jurisdiction: all narrow tool queries carry the original user country and actor`)
    }
  } finally {
    globalThis.fetch = originalFetch
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })

// No paid services or production database. Real policy and Fastify route with
// a transactional store double; PostgreSQL lock/migration need the separate DB check.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

class Store {
  state = { users: new Map([['u', { id: 'u', balanceMicroUsd: 5_000_000, monthlyCapMicroUsd: 50_000_000 }], ['v', { id: 'v', balanceMicroUsd: 5_000_000, monthlyCapMicroUsd: 50_000_000 }]]), buckets: [] as any[], reservations: [] as any[], usage: [] as any[], audit: [] as any[], managed: {} as any }
  tail: Promise<unknown> = Promise.resolve()
  copy = <T>(x: T): T => structuredClone(x)
  patch(row: any, data: any) { for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === 'object' && ('increment' in value || 'decrement' in value) ? row[key] + ((value as any).increment ?? -(value as any).decrement) : value }
  matches(row: any, where: any = {}): boolean {
    return Object.entries(where).every(([key, value]: any) => {
      if (key === 'OR') return value.some((filter: any) => this.matches(row, filter))
      if (!value || typeof value !== 'object' || value instanceof Date) return row[key] === value
      if ('in' in value) return value.in.includes(row[key])
      if ('gt' in value) return row[key] > value.gt
      if ('gte' in value) return row[key] >= value.gte
      if ('startsWith' in value) return row[key]?.startsWith(value.startsWith)
      if ('not' in value) return !this.matches(row, { [key]: value.not })
      return row[key] === value
    })
  }
  client: any = {
    $queryRaw: async (strings: TemplateStringsArray, id: string) => { assert.match(strings.join(''), /FOR UPDATE/); return this.state.users.has(id) ? [{ id }] : [] },
    $transaction: (work: any) => {
      const operation = this.tail.then(async () => { const before = this.copy(this.state); try { return await work(this.client) } catch (e) { this.state = before; throw e } })
      this.tail = operation.catch(() => {}); return operation
    },
    user: {
      findUnique: async ({ where }: any) => this.copy(this.state.users.get(where.id) ?? null),
      findUniqueOrThrow: async ({ where }: any) => { const user = this.state.users.get(where.id); assert.ok(user); return this.copy(user) },
      update: async ({ where, data }: any) => { const user = this.state.users.get(where.id)!; this.patch(user, data); assert.ok(user.balanceMicroUsd >= 0); return this.copy(user) },
      updateMany: async ({ where, data }: any) => {
        const users = [...this.state.users.values()].filter(user => this.matches(user, where))
        users.forEach(user => this.patch(user, data))
        return { count: users.length }
      },
    },
    aiUsage: {
      create: async ({ data }: any) => { this.state.usage.push(this.copy({ ...data, createdAt: new Date() })); return data },
      aggregate: async ({ where }: any) => ({ _sum: { chargedMicroUsd: this.state.usage.filter(r => this.matches(r, where)).reduce((n, r) => n + r.chargedMicroUsd, 0) } }),
    },
    codeBudgetBucket: {
      upsert: async ({ where, create }: any) => { let row = this.state.buckets.find(r => this.matches(r, where.userId_kind_key)); if (!row) { row = { id: randomUUID(), spentMicroUsd: 0, reservedMicroUsd: 0, ...create }; this.state.buckets.push(row) }; return this.copy(row) },
      findFirst: async ({ where }: any) => this.copy(this.state.buckets.filter(r => this.matches(r, where)).sort((a, b) => +b.startsAt - +a.startsAt)[0] ?? null),
      findMany: async ({ where }: any) => this.copy(this.state.buckets.filter(r => this.matches(r, where))),
      updateMany: async ({ where, data }: any) => { for (const row of this.state.buckets.filter(r => this.matches(r, where))) { this.patch(row, data); assert.ok(row.spentMicroUsd >= 0 && row.reservedMicroUsd >= 0 && row.spentMicroUsd + row.reservedMicroUsd <= row.limitMicroUsd) }; return { count: 3 } },
    },
    codeBudgetReservation: {
      findMany: async ({ where }: any) => this.copy(this.state.reservations.filter(r => this.matches(r, where))),
      findUnique: async ({ where }: any) => this.copy(this.state.reservations.find(r => this.matches(r, where)) ?? null),
      findFirst: async ({ where }: any) => this.copy(this.state.reservations.find(r => this.matches(r, where)) ?? null),
      create: async ({ data }: any) => { const row = { id: randomUUID(), state: 'reserved', chargedMicroUsd: 0, overrunMicroUsd: 0, createdAt: new Date(), ...data }; this.state.reservations.push(row); return this.copy(row) },
      findUniqueOrThrow: async ({ where }: any) => { const row = this.state.reservations.find(r => r.id === where.id); assert.ok(row); return this.copy(row) },
      update: async ({ where, data }: any) => { const row = this.state.reservations.find(r => r.id === where.id); assert.ok(row); this.patch(row, data); return this.copy(row) },
      updateMany: async ({ where, data }: any) => { const rows = this.state.reservations.filter(r => this.matches(r, where)); for (const row of rows) this.patch(row, data); return { count: rows.length } },
      aggregate: async ({ where }: any) => ({ _sum: { amountMicroUsd: this.state.reservations.filter(r => this.matches(r, where)).reduce((n, r) => n + r.amountMicroUsd, 0) } }),
    },
    workspaceMember: { findFirst: async () => ({ workspaceId: null }) },
    appSettings: { findUnique: async () => ({ managed: this.state.managed }), upsert: async ({ update }: any) => { this.state.managed = this.copy(update.managed); return { managed: this.state.managed } } },
  }
}

async function main() {
  Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test', MEILI_KEY: 'test', MINIO_PASSWORD: 'test', JWT_SECRET: 'test-key-with-at-least-thirty-two-characters', ENCRYPTION_KEY: 'test-encryption-key', DEPLOYMENT_MODE: 'self-hosted', CODE_BUDGET_ENABLED: 'true' })
  const { config } = await import('../packages/backend/src/config/index.js')
  const { quoteCodeRequest, reserveCodeBudget, settleCodeBudget, releaseCodeBudget, markCodeBudget, codeBudgetSnapshot, recordProtectedUsage } = await import('../packages/backend/src/lib/taskBudget.js')
  const { debit } = await import('../packages/backend/src/lib/wallet.js')
  const usage = { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, calls: 1, costUsd: 0.1 }
  const origin = { userId: 'u', provider: 'openrouter', model: 'test/model', managed: true }
  const quote = { amountMicroUsd: 600_000, maxOutput: 100, promptPrice: 1, completionPrice: 1, margin: 1.5 }
  let checks = 0; const pass = (name: string) => { checks++; console.log('PASS', name) }
  const body = { messages: [{ role: 'user', content: 'Привет' }], max_tokens: 100000 }
  assert.equal(quoteCodeRequest('https://openrouter.ai/api/v1', { prompt: 1, completion: 2 }, body).maxOutput, 4096)
  for (const [url, cap, request] of [
    ['https://fake.test', { prompt: 1, completion: 2 }, body],
    ['https://openrouter.ai/api/v1', { prompt: 0, completion: 2 }, body],
    ['https://openrouter.ai/api/v1', { prompt: 1, completion: 2 }, { messages: [{ content: [{ type: 'image_url' }] }] }],
    ['https://openrouter.ai/api/v1', { prompt: 1, completion: 2 }, { ...body, tools: [{ type: 'web_search' }] }],
  ] as any[]) assert.throws(() => quoteCodeRequest(url, cap, request), /бюджет|версия/)
  pass('quote enforces output/price bounds and rejects unbounded media/providers')

  const db = new Store(), task = randomUUID()
  const results = await Promise.allSettled([reserveCodeBudget(db.client, 'u', task, quote, 'test/model', 'code'), reserveCodeBudget(db.client, 'u', task, quote, 'test/model', 'worker')])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(db.state.reservations.length, 1)
  assert.equal(db.state.users.get('u')!.balanceMicroUsd, 5_000_000)
  const reservation = (results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value
  await settleCodeBudget(db.client, reservation.id, origin, usage)
  await settleCodeBudget(db.client, reservation.id, origin, usage)
  assert.equal(db.state.usage.length, 1); assert.equal(db.state.users.get('u')!.balanceMicroUsd, 4_850_000)
  assert.equal(db.state.buckets[0].spentMicroUsd, 150_000); assert.equal(db.state.buckets[0].reservedMicroUsd, 0)
  pass('parallel workers share one task; settlement is atomic and idempotent')
  const free = await reserveCodeBudget(db.client, 'u', randomUUID(), quote, 'test/model', 'code')
  await settleCodeBudget(db.client, free.id, origin, { ...usage, costUsd: 0 })
  assert.equal(db.state.reservations.at(-1).chargedMicroUsd, 0)
  assert.equal(db.state.users.get('u')!.balanceMicroUsd, 4_850_000)

  const uncertain = await reserveCodeBudget(db.client, 'u', task, quote, 'test/model', 'worker')
  await markCodeBudget(db.client, uncertain.id, 'in_flight')
  await settleCodeBudget(db.client, uncertain.id, origin, { ...usage, calls: 0 })
  assert.equal(db.state.reservations.at(-1).state, 'uncertain')
  assert.equal((await codeBudgetSnapshot(db.client, 'u', task)).buckets.find(b => b.kind === 'task')!.remainingMicroUsd, 250_000)
  await assert.rejects(settleCodeBudget(db.client, uncertain.id, { ...origin, userId: 'v' }, usage), /Чужой/)
  await releaseCodeBudget(db.client, uncertain); await releaseCodeBudget(db.client, uncertain)
  assert.equal(db.state.buckets[0].reservedMicroUsd, 0)
  pass('unknown usage retains durable hold; owner check and explicit release are idempotent')

  const over = await reserveCodeBudget(db.client, 'u', randomUUID(), quote, 'test/model', 'code')
  await settleCodeBudget(db.client, over.id, origin, { ...usage, costUsd: 1 })
  assert.equal(db.state.reservations.at(-1).chargedMicroUsd, 600_000)
  assert.equal(db.state.reservations.at(-1).overrunMicroUsd, 900_000)
  await assert.rejects(reserveCodeBudget(db.client, 'u', randomUUID(), quote, 'test/model', 'code'), (e: any) => e.code === 'budget_accounting_review')
  pass('provider overrun is recorded and never charged beyond the hold')

  const policy = { task: config.CODE_BUDGET_TASK_USD, window: config.CODE_BUDGET_WINDOW_USD, week: config.CODE_BUDGET_WEEK_USD }
  config.CODE_BUDGET_WINDOW_USD = 1; config.CODE_BUDGET_WEEK_USD = 1
  const windows = new Store(), now = new Date('2026-11-25T12:00:00Z')
  await reserveCodeBudget(windows.client, 'u', randomUUID(), quote, 'test/model', 'code', now)
  await assert.rejects(reserveCodeBudget(windows.client, 'u', randomUUID(), quote, 'test/model', 'code', now), (e: any) => e.code === 'window_budget_exceeded')
  await assert.rejects(reserveCodeBudget(windows.client, 'u', randomUUID(), quote, 'test/model', 'code', new Date(+now + 6 * 3600000)), (e: any) => e.code === 'week_budget_exceeded')
  await reserveCodeBudget(windows.client, 'u', randomUUID(), quote, 'test/model', 'code', new Date('2026-11-30T12:00:00Z'))
  assert.equal(windows.state.reservations.length, 2)
  config.CODE_BUDGET_TASK_USD = 10; config.CODE_BUDGET_WINDOW_USD = 10; config.CODE_BUDGET_WEEK_USD = 20
  const legacy = new Store()
  await reserveCodeBudget(legacy.client, 'u', randomUUID(), { ...quote, amountMicroUsd: 4_000_000 }, 'test/model', 'code')
  const protectedResult = await recordProtectedUsage(legacy.client, origin, usage, { costMicroUsd: 2_000_000, chargedMicroUsd: 2_000_000 })
  assert.equal(protectedResult.charged, 1_000_000); assert.equal(legacy.state.usage[0].chargedMicroUsd, 1_000_000)
  assert.equal(await debit(legacy.client, 'u', 1), null)
  Object.assign(config, { CODE_BUDGET_TASK_USD: policy.task, CODE_BUDGET_WINDOW_USD: policy.window, CODE_BUDGET_WEEK_USD: policy.week })
  pass('new task/chat cannot reset work/week limits; old callers cannot consume held funds')

  const { default: Fastify } = await import('fastify')
  const { llmRoutes } = await import('../packages/backend/src/modules/llm/llm.routes.js')
  const { adminRoutes } = await import('../packages/backend/src/modules/admin/admin.routes.js')
  const { errorHandler } = await import('../packages/backend/src/middleware/errorHandler.js')
  const { primeManaged, saveManaged } = await import('../packages/backend/src/lib/managed.js')
  const { setBillingMode } = await import('../packages/backend/src/lib/billingMode.js')
  const { redis } = await import('../packages/backend/src/lib/redis.js')
  const routeDb = new Store()
  await primeManaged(routeDb.client)
  await saveManaged(routeDb.client, { code: { provider: 'openrouter', model: 'test/model', apiKey: 'fake', maxPrice: { prompt: 1, completion: 2 } }, codeRouter: { provider: 'openrouter', model: 'test/router', apiKey: 'fake', maxPrice: { prompt: 1, completion: 2 } } })
  setBillingMode(true)
  const cache = new Map<string, string>(); (redis as any).status = 'ready'
  redis.get = (async (key: string) => cache.get(key) ?? null) as any
  redis.set = (async (key: string, value: string, ...opts: any[]) => { if (opts.includes('NX') && cache.has(key)) return null; cache.set(key, value); return 'OK' }) as any
  redis.expire = (async () => 1) as any; redis.eval = (async () => 1) as any
  const app = Fastify()
  let actor = 'u', fetches = 0, mode = 'json', role = 'MEMBER'; const sent: any[] = []
  routeDb.client.apiKey = { findUnique: async () => ({ id: 'admin-key', name: 'test', workspaceIds: [], user: { id: 'admin', name: 'Admin', email: 'admin@example.invalid', role, isActive: true } }), update: async () => ({}) }
  routeDb.client.auditLog = { create: async ({ data }: any) => { routeDb.state.audit.push(data); return data } }
  app.setErrorHandler(errorHandler)
  app.addHook('onRequest', async req => { req.authVia = 'apikey'; req.authUser = { id: actor } as any; req.authApiKeyId = actor })
  await app.register(async a => llmRoutes(a, routeDb.client), { prefix: '/api/v1' })
  await app.register(async a => adminRoutes(a, routeDb.client), { prefix: '/api/v1' })
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_url: any, init: any) => {
    fetches++; const request = JSON.parse(init.body); sent.push(request)
    if (routeDb.state.users.get(actor)?.codeBillingMode !== 'paygo') {
      assert.equal(request.provider.require_parameters, true); assert.ok(request.max_tokens <= 4096)
    }
    if (mode === 'network') throw new Error('connection reset')
    if (mode === 'timeout') return new Response(JSON.stringify({ error: { message: 'Request timed out' } }), { status: 408 })
    if (mode === 'reject') return new Response(JSON.stringify({ error: { message: 'No endpoints found that satisfy the max price for this request' } }), { status: 404 })
    const u = { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 }
    if (mode.startsWith('sse')) {
      const receipt = `data: ${JSON.stringify({ choices: [], usage: u })}`
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n${receipt}${mode === 'sse-tail' ? '' : '\n\n' + (mode === 'sse-repeat' ? receipt + '\n\n' : '') + 'data: [DONE]\n\n'}`, { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: request.model === 'test/router' ? '{"tier":"medium"}' : 'ok' } }], usage: u }))
  }) as typeof fetch
  const key = randomUUID(), request = { budget_key: key, messages: [{ role: 'user', content: 'hello' }], max_tokens: 100000 }
  try {
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: { messages: request.messages } })).json().error.code, 'budget_key_required')
    assert.equal(fetches, 0)
    for (const transport of ['json', 'sse', 'sse-repeat', 'sse-tail']) {
      mode = transport
      const stream = transport !== 'json'
      const response = await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: { ...request, stream } })
      assert.equal(response.statusCode, 200, response.body)
      await routeDb.tail
    }
    assert.equal(routeDb.state.usage.length, 4)
    assert.equal(routeDb.state.reservations.filter(r => r.state === 'settled').length, 4)
    assert.equal(routeDb.state.buckets.find(b => b.kind === 'task')!.spentMicroUsd, 6000)
    mode = 'reject'
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: request })).json().error.code, 'price_cap_exceeded')
    assert.equal(routeDb.state.reservations.at(-1).state, 'released')
    mode = 'network'
    await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: request })
    assert.equal(routeDb.state.reservations.at(-1).state, 'uncertain')
    mode = 'timeout'
    await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: request })
    assert.equal(routeDb.state.reservations.at(-1).state, 'uncertain')
    actor = 'v'
    const other = (await app.inject({ method: 'GET', url: '/api/v1/llm/budget?task_key=' + key })).json()
    assert.equal(other.buckets.length, 0)
    actor = 'u'; mode = 'json'
    const autoKey = randomUUID()
    const response = await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: { ...request, budget_key: autoKey, model_tier: 'auto', routing_key: randomUUID(), routing_task: 'hello' } })
    assert.equal(response.statusCode, 200, response.body)
    assert.equal(routeDb.state.reservations.at(-1).taskId, routeDb.state.reservations.at(-2).taskId)
    assert.equal(routeDb.state.reservations.at(-2).source, 'code_router')
    await saveManaged(routeDb.client, { codeResearch: { provider: 'openrouter', model: 'test/research', apiKey: 'fake', maxPrice: { prompt: 1, completion: 2 } } })
    const beforeWorker = fetches
    const worker = { ...request, budget_key: autoKey, worker_role: 'research', routing_key: randomUUID() }
    const workerResponse = await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: worker })
    assert.equal(workerResponse.statusCode, 200, workerResponse.body)
    assert.equal(fetches, beforeWorker + 1, 'specialty does not pay a classifier')
    assert.equal(routeDb.state.reservations.at(-1).taskId, routeDb.state.reservations.at(-2).taskId)
    assert.equal(routeDb.state.reservations.at(-1).source, 'code_research')
    const shared = routeDb.state.buckets.find(b => b.id === routeDb.state.reservations.at(-1).taskId)!
    const previousLimit = shared.limitMicroUsd
    shared.limitMicroUsd = shared.spentMicroUsd + shared.reservedMicroUsd
    const noFunds = await app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload: { ...worker, routing_key: randomUUID() } })
    assert.equal(noFunds.json().error.code, 'task_budget_exceeded')
    assert.equal(fetches, beforeWorker + 1, 'exhausted shared task refuses worker before inference')
    shared.limitMicroUsd = previousLimit
    pass('specialty uses the parent task reserve and stops before inference when its shared budget is exhausted')
    pass('real JSON/SSE/Auto routes reserve before fetch, settle usage, retain disconnect holds, isolate accounts')
    const pending = routeDb.state.reservations.find(r => r.state === 'uncertain')
    const reconcileUrl = '/api/v1/admin/code-budget/reservations/' + pending.id + '/reconcile'
    const payload = { action: 'release', confirmedNoCharge: true }
    assert.equal((await app.inject({ method: 'POST', url: reconcileUrl, payload })).statusCode, 401)
    const headers = { 'x-api-key': 'sk_sinoutx_budget-test' }
    assert.equal((await app.inject({ method: 'POST', url: reconcileUrl, headers, payload })).statusCode, 403)
    assert.equal(routeDb.state.reservations.find(r => r.id === pending.id).state, 'uncertain')
    role = 'ADMIN'
    assert.equal((await app.inject({ method: 'POST', url: reconcileUrl, headers, payload: { action: 'release', confirmedNoCharge: false } })).statusCode, 400)
    assert.equal((await app.inject({ method: 'POST', url: reconcileUrl, headers, payload })).statusCode, 200)
    assert.equal(routeDb.state.reservations.find(r => r.id === pending.id).state, 'released')
    assert.equal(routeDb.state.audit.at(-1).action, 'admin.code_budget_reconcile')
    pass('only authenticated admin can reconcile, explicit confirmation and audit are required')
    config.CODE_BUDGET_ENABLED = false
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/llm/budget' })).json().enabled, false)
    pass('feature disabled stays backward compatible')

    config.CODE_SUBSCRIPTION_ENABLED = true
    const billing = '/api/v1/llm/billing-mode'
    const switchMode = (mode: string) => app.inject({ method: 'PATCH', url: billing, payload: { mode } })
    const run = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/llm/chat/completions', payload })
    const activeUntil = new Date(Date.now() + 86400000).toISOString()
    for (const grantId of [randomUUID(), 'c0123456789abcdefghijklmno']) {
      routeDb.state.users.set(grantId, { id: grantId, balanceMicroUsd: 0, monthlyCapMicroUsd: 0 })
      const grant = () => app.inject({ method: 'PATCH', url: '/api/v1/admin/code-billing/users/' + grantId,
        headers, payload: { activeUntil } })
      role = 'MEMBER'
      assert.equal((await grant()).statusCode, 403)
      role = 'ADMIN'
      assert.equal((await grant()).statusCode, 200)
      assert.equal(routeDb.state.audit.at(-1).action, 'admin.code_subscription_access')
      assert.equal((routeDb.state.users.get(grantId) as any).codeBillingMode, undefined)
    }
    assert.equal((await switchMode('subscription')).statusCode, 403)
    const member = routeDb.state.users.get('u')! as any
    member.codeSubscriptionUntil = new Date(Date.now() + 86400000)
    member.balanceMicroUsd = 5_000_000
    assert.equal((await switchMode('subscription')).json().mode, 'subscription')
    const plan = await run({ ...request, model_tier: 'auto', routing_key: randomUUID(), routing_task: 'subscription' })
    assert.equal(plan.statusCode, 200, plan.body)
    const planWorker = await run({ ...worker, routing_key: randomUUID() })
    assert.equal(planWorker.statusCode, 200, planWorker.body)
    const funded = routeDb.state.reservations.slice(-3)
    assert.ok(funded.every(r => r.funding === 'subscription' && r.windowId === funded[0].windowId && r.weekId === funded[0].weekId))
    assert.ok(routeDb.state.usage.slice(-3).every(row => row.chargedMicroUsd === 0 && row.costMicroUsd > 0))
    assert.equal(routeDb.state.users.get('u')!.balanceMicroUsd, 5_000_000)
    assert.deepEqual((await app.inject('/api/v1/llm/budget')).json().buckets.map((b: any) => b.kind).sort(), ['week', 'window'])
    const window = routeDb.state.buckets.find(b => b.id === funded[0].windowId)!
    const weekly = routeDb.state.buckets.find(b => b.id === funded[0].weekId)!
    const before = fetches
    const limit = window.limitMicroUsd
    window.limitMicroUsd = window.spentMicroUsd
    assert.equal((await run({ ...request, budget_key: randomUUID() })).json().error.code, 'window_budget_exceeded')
    assert.equal(fetches, before)
    assert.equal((await switchMode('paygo')).json().mode, 'paygo')
    routeDb.client.workspaceMember.findFirst = async () => ({ workspaceId: 'ws' })
    assert.equal((await run({ ...request, max_tokens: 200 })).statusCode, 200)
    assert.ok(routeDb.state.users.get('u')!.balanceMicroUsd < 5_000_000)
    assert.equal((await switchMode('subscription')).json().mode, 'subscription')
    assert.equal((await run(request)).json().error.code, 'window_budget_exceeded')
    assert.equal(fetches, before + 1)
    routeDb.state.buckets.find(b => b.id === window.id)!.limitMicroUsd = limit
    const currentWeekly = routeDb.state.buckets.find(b => b.id === weekly.id)!
    currentWeekly.limitMicroUsd = currentWeekly.spentMicroUsd
    assert.equal((await run({ ...request, budget_key: randomUUID() })).json().error.code, 'week_budget_exceeded')
    ;(routeDb.state.users.get('u')! as any).codeSubscriptionUntil = new Date(0)
    assert.equal((await run(request)).json().error.code, 'budget_subscription_inactive')
    assert.equal(fetches, before + 1, 'refusals never call the provider or switch modes implicitly')
    pass('subscription shares both limits across router and workers, wallet charging is explicit and switching preserves spent quota')
  } finally { globalThis.fetch = originalFetch; await app.close(); redis.disconnect() }
  console.log(`All ${checks} task budget checks passed`)
}
main().catch(e => { console.error(e); process.exitCode = 1 })

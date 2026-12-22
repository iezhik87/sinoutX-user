import { codeRouterPrompt, ROUTER_MAX_TOKENS } from './router-prompt.js'
import { createHash, randomUUID } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import type { PrismaClient } from '@prisma/client'
import { getManagedCode, getManagedRouter, getManagedWorker, WORKER_ROLES, MODEL_TIERS, type ModelTier, type WorkerRole } from '../../lib/managed.js'
import { redis } from '../../lib/redis.js'
import { MODEL_PRICES } from '../../lib/pricing.js'
import { addUsage, emptyUsage, parseOpenAIUsage, recordUsage } from '../../lib/usage.js'
import { providerBaseUrl, openRouterPriceCap, type AISettings } from '../ai/ai.service.js'
import { isPriceCapRejection, PriceCapError } from '../../lib/openRouterPolicy.js'
import { BudgetError, quoteCodeRequest, reserveCodeBudget, markCodeBudget, releaseCodeBudget, isPreInferenceRejection, type CodeBudgetFunding } from '../../lib/taskBudget.js'

type CodeModel = NonNullable<ReturnType<typeof getManagedCode>>
type ModelIdentity = Pick<CodeModel,'provider'|'model'|'baseUrl'>
interface PinnedRoute { manual?: boolean; tier: ModelTier; fingerprint: string; fallback?: 'router_failed'; failureReason?: string }
const TTL = 24 * 60 * 60
const ROUTER_TIMEOUT = 8_000

class ClassifierFailure extends Error {
  constructor(readonly reason: string) { super(reason) }
}

export class RoutingError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
}

export function modelTiers() {
  return { tiers: [
    { id: 'auto', configured: !!getManagedRouter() && MODEL_TIERS.some((tier) => !!getManagedCode(tier)) },
    ...MODEL_TIERS.map((id) => ({ id, configured: !!getManagedCode(id) })),
  ], specialists: WORKER_ROLES.map(id => ({ id, configured: !!getManagedWorker(id) })) }
}

interface RouteIdentity { userId:string; apiKeyId:string; scope?:string[]; routingKey:string; initial:boolean }

function routeKey(args:RouteIdentity, worker=false){
  const id=createHash('sha256').update(JSON.stringify([args.userId,args.apiKeyId,[...(args.scope??[])].sort(),args.routingKey])).digest('hex')
  return (worker?'sinoutx:code-worker:':'sinoutx:code-route:')+id
}

async function pinSelection(key:string, next:string, initial:boolean){
  if(redis.status!=='ready')throw new RoutingError(503,'routing_unavailable','Хранилище маршрутов временно недоступно.')
  if(initial)await redis.set(key,next,'EX',TTL,'NX')
  const pinned=await redis.get(key)
  if(!pinned)throw new RoutingError(409,'model_route_expired','Маршрут этого хода истёк. Начните новый ход.')
  if(pinned!==next)throw new RoutingError(409,'model_route_changed','Модель или роль этого хода изменилась. Начните новый ход.')
  await redis.expire(key,TTL)
}

/** The strategist chose the specialty; no extra classifier call. Pin all tool steps. */
export async function resolveWorkerModel(args: RouteIdentity & {role:WorkerRole}) {
  const slot = getManagedWorker(args.role)
  if (!slot) throw new RoutingError(503, 'worker_not_configured', `Исполнитель «${args.role}» не настроен. Настройте его модель в админке SinoutX → SinoutX Code → Исполнители.`)
  await pinSelection(routeKey(args,true),JSON.stringify({role:args.role,signature:fingerprint(slot)}),args.initial)
  return slot
}

// Explicit tiers can opt into the same turn boundary without paying a classifier.
// Keep the old unkeyed client contract and never cache credentials or price limits.
export async function pinManualModel(args:RouteIdentity & {tier:ModelTier},slot:ModelIdentity){
  await pinSelection(routeKey(args),JSON.stringify({manual:true,tier:args.tier,fingerprint:fingerprint(slot)}),args.initial)
}

// No secrets in Redis. Detect an admin changing the actual model mid-turn;
// rotating only its key is safe. Never silently switch a pinned conversation.
const fingerprint = (s: ModelIdentity) => createHash('sha256').update(JSON.stringify([s.provider, s.model, s.baseUrl ?? ''])).digest('hex')

/** Only a client advertising the role-aware task contract can delegate; legacy read-only task is insufficient. */
export function availableDelegationRoles(tools: unknown): WorkerRole[] {
  const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  const task = Array.isArray(tools) ? tools.find(t => object(object(t).function).name === 'task') : undefined
  const roles = object(object(object(object(task).function).parameters).properties).role
  const values = object(roles).enum
  return Array.isArray(values) ? WORKER_ROLES.filter(role => values.includes(role) && !!getManagedWorker(role)) : []
}

async function classify(task: string, prisma: PrismaClient, origin: { userId: string; workspaceId?: string; billed: boolean; budgetKey?: string; funding?: CodeBudgetFunding; delegationRoles?: WorkerRole[] }): Promise<ModelTier> {
  const router = getManagedRouter()!
  const options = MODEL_TIERS.flatMap((tier) => {
    const slot = getManagedCode(tier)
    return slot ? [{ tier, model: slot.model, pricePerMillion: MODEL_PRICES()[slot.model] ?? null }] : []
  })
  const system = codeRouterPrompt(options, origin.delegationRoles)
  const usage = emptyUsage()
  const signal = AbortSignal.timeout(ROUTER_TIMEOUT)
  let text = ''
  let truncated = false
  let reservation: Awaited<ReturnType<typeof reserveCodeBudget>> | undefined
  const request = { model: router.model, messages: [{ role: 'system', content: system }, { role: 'user', content: task }], max_tokens: ROUTER_MAX_TOKENS, stream: false }
  if (origin.budgetKey) {
    const base = router.baseUrl || providerBaseUrl(router.provider as AISettings['provider'])
    const quote = quoteCodeRequest(base, router.maxPrice, request)
    request.max_tokens = quote.maxOutput
    reservation = await reserveCodeBudget(prisma, origin.userId, origin.budgetKey, quote, router.model, 'code_router', undefined, origin.funding)
  }
  try {
    if (router.provider === 'anthropic') {
      const client = new Anthropic({ apiKey: router.apiKey, ...(router.baseUrl ? { baseURL: router.baseUrl } : {}), maxRetries: 0 })
      const response = await client.messages.create({ model: router.model, max_tokens: request.max_tokens, system, messages: [{ role: 'user', content: task }] }, { signal })
      text = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('')
      addUsage(usage, { inputTokens: response.usage.input_tokens + (response.usage.cache_creation_input_tokens ?? 0), cachedInputTokens: response.usage.cache_read_input_tokens ?? 0, outputTokens: response.usage.output_tokens })
      truncated = response.stop_reason === 'max_tokens'
    } else {
      const baseUrl = (router.baseUrl || providerBaseUrl(router.provider as AISettings['provider'])).replace(/\/$/, '')
      if (!baseUrl) throw new Error('Router provider has no base URL')
      if (reservation) await markCodeBudget(prisma, reservation.id, 'in_flight')
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', ...(router.apiKey ? { Authorization: `Bearer ${router.apiKey}` } : {}) },
        body: JSON.stringify({ ...request, ...openRouterPriceCap(baseUrl, origin.billed || router.maxPrice != null, router.maxPrice), ...(reservation ? { provider: { ...((openRouterPriceCap(baseUrl, true, router.maxPrice) as { provider: object }).provider), require_parameters: true } } : {}) }),
      })
      if (!response.ok) {
        const error = await response.text()
        if (reservation && isPreInferenceRejection(response.status)) await releaseCodeBudget(prisma, reservation)
        if (isPriceCapRejection(error)) throw new PriceCapError(router.model, router.maxPrice, 'router')
        throw new ClassifierFailure(`http_${response.status}`)
      }
      const data = await response.json() as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }>; usage?: Record<string, unknown>; error?: unknown }
      const u = parseOpenAIUsage(data.usage)
      if (u) addUsage(usage, u)
      if (data.error && isPriceCapRejection(JSON.stringify(data.error))) {
        if (reservation && !u) await releaseCodeBudget(prisma, reservation)
        throw new PriceCapError(router.model, router.maxPrice, 'router')
      }
      text = data.choices?.[0]?.message?.content ?? ''
      if (data.error) throw new ClassifierFailure('provider_error')
      truncated = data.choices?.[0]?.finish_reason === 'length'
    }
    if (!text.trim()) throw new ClassifierFailure(truncated ? 'truncated_response' : 'empty_response')
    const match = /\{[^{}]*\}/.exec(text)
    if (!match) throw new ClassifierFailure(truncated ? 'truncated_response' : 'invalid_response')
    let selected: unknown
    try { selected = JSON.parse(match[0]).tier } catch { throw new ClassifierFailure(truncated ? 'truncated_response' : 'invalid_response') }
    if (!options.some((o) => o.tier === selected)) throw new ClassifierFailure('unavailable_tier')
    return selected as ModelTier
  } finally {
    // Separate row: the classifier's real model and price, not the answer's.
    await recordUsage(prisma, { budgetReservationId: reservation?.id, userId: origin.userId, workspaceId: origin.workspaceId, provider: `sinoutx:${router.provider}`, model: router.model, managed: origin.billed, source: 'code_router' }, usage)
  }
}

export async function resolveAutoModel(args: {
  prisma: PrismaClient; userId: string; apiKeyId: string; scope?: string[]; workspaceId?: string; billed: boolean
  routingKey: string; task: string; initial: boolean
  budgetKey?: string
  funding?: CodeBudgetFunding
  delegationRoles?: WorkerRole[]
}): Promise<{ slot: CodeModel; tier: ModelTier; fallback?: 'router_failed'; failureReason?: string }> {
  if (redis.status !== 'ready') throw new RoutingError(503, 'routing_unavailable', 'Автовыбор временно недоступен: нет связи с хранилищем маршрутов. Повторите запрос.')
  const key = routeKey(args)
  const read = async () => {
    const raw = await redis.get(key)
    if (!raw) return null
    const pinned = JSON.parse(raw) as PinnedRoute
    const slot = getManagedCode(pinned.tier)
    if (pinned.manual || !slot || fingerprint(slot) !== pinned.fingerprint) throw new RoutingError(409, 'model_route_changed', 'Модель этого хода изменена администратором. Начните новый ход.')
    await redis.expire(key, TTL)
    return { slot, tier: pinned.tier, fallback: pinned.fallback, failureReason: pinned.failureReason }
  }
  const old = await read()
  if (old) return old
  // A missing route on a tool continuation must not trigger another classifier:
  // its answer might choose a different model with incompatible tool signatures.
  if (!args.initial) throw new RoutingError(409, 'model_route_expired', 'Маршрут этого хода истёк. Начните новый ход с исходным запросом.')
  if (!modelTiers().tiers[0].configured) throw new RoutingError(503, 'model_tier_not_configured', 'Автовыбор модели не настроен (админка → Ключи SinoutX → Автоматический подбор).')

  const lock = `${key}:lock`
  const owner = randomUUID()
  if (!await redis.set(lock, owner, 'EX', 30, 'NX')) {
    const until = Date.now() + 12_000
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100))
      const pinned = await read()
      if (pinned) return pinned
      if (!await redis.get(lock)) break
    }
    throw new RoutingError(503, 'routing_busy', 'Автовыбор для этого хода ещё выполняется. Повторите запрос с тем же routing_key.')
  }
  try {
    // Another request may have finished between our read and lock acquisition.
    const pinned = await read()
    if (pinned) return pinned
    let tier: ModelTier
    let fallback: 'router_failed' | undefined
    let failureReason: string | undefined
    try {
      tier = await classify(args.task, args.prisma, args)
    } catch (e) {
      // A price policy refusal is permanent until an admin changes the policy.
      // Do not spend on a fallback model to hide a rejected classifier request.
      if (e instanceof PriceCapError || e instanceof BudgetError) throw e
      failureReason = e instanceof ClassifierFailure ? e.reason : e instanceof SyntaxError ? 'invalid_response' : e instanceof Error && ['TimeoutError', 'AbortError'].includes(e.name) ? 'timeout' : 'unknown'
      // No prompts, provider response text or keys in diagnostics.
      console.warn('[code-router] classifier failed', { reason: failureReason })
      if (args.budgetKey) throw new BudgetError('budget_router_failed', 'Автовыбор прерван. Расход проверяется; бюджет не будет обойдён резервной моделью.', 503)
      // A documented fallback, disclosed in the response. Never fall forward to
      // strong, and never silently substitute for an explicit light/strong.
      if (!getManagedCode('medium')) throw new RoutingError(503, 'router_failed', 'Маршрутизатор недоступен, средний уровень для резервного выбора не настроен.')
      tier = 'medium'
      fallback = 'router_failed'
    }
    const slot = getManagedCode(tier)
    if (!slot) throw new RoutingError(409, 'model_route_changed', 'Настройки модели изменились во время автовыбора. Повторите запрос.')
    await redis.set(key, JSON.stringify({ tier, fingerprint: fingerprint(slot), ...(fallback ? { fallback, failureReason } : {}) }), 'EX', TTL, 'NX')
    return (await read())!
  } finally {
    // Never delete a new owner's lock if ours expired in the meantime.
    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0", 1, lock, owner)
  }
}

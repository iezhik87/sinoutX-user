import { randomUUID } from 'node:crypto'
import type { PrismaClient, Prisma, CodeBudgetReservation } from '@prisma/client'
import { config } from '../config/index.js'
import { margin, type UsageCost } from './pricing.js'
import { effectiveMaxPrice, isOpenRouter, type OpenRouterMaxPrice } from './openRouterPolicy.js'
import type { TokenUsage, UsageOrigin } from './usage.js'

const HELD = ['reserved', 'in_flight', 'uncertain']
const MAX = 2_000_000_000
export type CodeBudgetFunding = 'wallet' | 'subscription'
const planPrefix = 'subscription:'
const bucketScope = (funding: CodeBudgetFunding) => funding === 'subscription'
  ? { startsWith: planPrefix } : { not: { startsWith: planPrefix } }
const micro = (value: number) => {
  const result = Math.ceil(value * 1_000_000)
  if (!Number.isSafeInteger(result) || result < 0 || result > MAX) throw new BudgetError('budget_invalid_amount', 'Некорректная сумма бюджета.', 400)
  return result
}
export class BudgetError extends Error {
  readonly retryable = false
  constructor(readonly code: string, message: string, readonly status = 402) { super(message) }
}
export const budgetErrorBody = (e: BudgetError) => ({ error: { code: e.code, message: e.message, retryable: false, type: 'insufficient_quota' } })
export const isPreInferenceRejection = (status: number) => [400, 401, 403, 404, 413, 422, 429].includes(status)

export interface BudgetQuote { amountMicroUsd: number; maxOutput: number; promptPrice: number; completionPrice: number; margin: number }
/** A conservative TEXT-only bound, not a billing tokenizer. Enforced output/price
 * ceilings are mandatory. Unsupported media/providers fail BEFORE inference. */
export function quoteCodeRequest(baseUrl: string, cap: OpenRouterMaxPrice | null | undefined, body: Record<string, unknown>): BudgetQuote {
  const prices = effectiveMaxPrice(cap)
  if (!isOpenRouter(baseUrl) || !Number.isFinite(prices.prompt) || !Number.isFinite(prices.completion) || prices.prompt <= 0 || prices.completion <= 0) {
    throw new BudgetError('budget_pricing_unavailable', 'Для строгого бюджета этой модели нужны конечные положительные потолки входа и выхода OpenRouter.', 503)
  }
  const messages = body.messages as Array<Record<string, unknown>> | undefined
  const tools = (body.tools ?? []) as Array<Record<string, unknown>>
  if (!messages?.length || messages.some(m => m.content != null && typeof m.content !== 'string') || tools.some(t => t.type !== 'function') || /"cache_control"\s*:/.test(JSON.stringify(body))) {
    throw new BudgetError('budget_unsupported_request', 'Первая версия строгого бюджета поддерживает текстовые сообщения без платных медиа и явного кэша.', 400)
  }
  // JSON bytes + per-message overhead deliberately overestimates ordinary BPE
  // text. Provider surprises never increase the user's reserved charge.
  const inputUpper = Buffer.byteLength(JSON.stringify(body), 'utf8') + messages.length * 128 + 1024
  const requested = [body.max_tokens, body.max_completion_tokens].filter((v): v is number => typeof v === 'number')
  if (requested.some(n => !Number.isSafeInteger(n) || n <= 0)) throw new BudgetError('budget_invalid_output', 'Неверный предел ответа.', 400)
  const maxOutput = Math.min(config.CODE_BUDGET_MAX_OUTPUT, ...requested)
  const multiplier = margin()
  if (!Number.isFinite(multiplier) || multiplier < 1) throw new BudgetError('budget_pricing_unavailable', 'На сервере неверно настроена наценка.', 503)
  return { amountMicroUsd: Math.max(1, micro((inputUpper * prices.prompt + maxOutput * prices.completion) / 1_000_000 * multiplier) + 1), maxOutput, promptPrice: prices.prompt, completionPrice: prices.completion, margin: multiplier }
}

async function locked<T>(prisma: PrismaClient, userId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async tx => {
    // One shared account lock, including calls with different task UUIDs. No
    // external I/O in this transaction. READ COMMITTED observes the previous
    // lock holder's committed reservations in the following statements.
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`
    if (!rows.length) throw new BudgetError('budget_account_missing', 'Аккаунт бюджета не найден.', 403)
    return work(tx)
  }, { isolationLevel: 'ReadCommitted' })
}
async function held(tx: Prisma.TransactionClient, userId: string) {
  return (await tx.codeBudgetReservation.aggregate({ where: { userId, funding: 'wallet', state: { in: HELD } }, _sum: { amountMicroUsd: true } }))._sum.amountMicroUsd ?? 0
}
export async function reserveCodeBudget(prisma: PrismaClient, userId: string, taskKey: string, quote: BudgetQuote,
  model: string, source: string, now = new Date(), funding: CodeBudgetFunding = 'wallet') {
  taskKey = taskKey.toLowerCase()
  return locked(prisma, userId, async tx => {
    if (await tx.codeBudgetReservation.findFirst({ where: { userId, state: 'overrun' } })) throw new BudgetError('budget_accounting_review', 'Расход поставщика превысил резерв. Новые запросы приостановлены до проверки администратором.', 503)
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: {
      balanceMicroUsd: true, monthlyCapMicroUsd: true, codeBillingMode: true, codeSubscriptionUntil: true,
    } })
    if (funding === 'subscription') {
      if (user.codeBillingMode !== 'subscription' || !user.codeSubscriptionUntil || user.codeSubscriptionUntil <= new Date()) {
        throw new BudgetError('budget_subscription_inactive', 'Подписка SinoutX Code не активна. Проверьте режим оплаты в настройках.')
      }
    } else {
      const pending = await held(tx, userId)
      if (user.balanceMicroUsd - pending < quote.amountMicroUsd) throw new BudgetError('budget_balance_exceeded', 'Недостаточно свободного баланса для следующего запроса. Задача приостановлена; резервы других запросов учтены.')
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
      const spent = (await tx.aiUsage.aggregate({ where: { userId, managed: true, createdAt: { gte: month } }, _sum: { chargedMicroUsd: true } }))._sum.chargedMicroUsd ?? 0
      const monthlyCap = user.monthlyCapMicroUsd ?? Math.floor(config.WALLET_MONTHLY_CAP_USD * 1_000_000)
      if (!Number.isSafeInteger(monthlyCap) || monthlyCap < 0) throw new BudgetError('budget_pricing_unavailable', 'На сервере неверно настроен месячный лимит.', 503)
      if (spent + pending + quote.amountMicroUsd > monthlyCap) throw new BudgetError('monthly_cap', 'Достигнут месячный лимит с учётом уже зарезервированных запросов.')
    }
    const week = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    week.setUTCDate(week.getUTCDate() - (week.getUTCDay() + 6) % 7)
    const bucket = async (kind: string, key: string, limit: number, startsAt: Date, endsAt: Date | null) => tx.codeBudgetBucket.upsert({
      where: { userId_kind_key: { userId, kind, key } }, create: { userId, kind, key, limitMicroUsd: micro(limit), startsAt, endsAt }, update: {},
    })
    const prefix = funding === 'subscription' ? planPrefix : ''
    const weekly = await bucket('week', prefix + week.toISOString(), config.CODE_BUDGET_WEEK_USD, week, new Date(+week + 7 * 86400000))
    const window = await tx.codeBudgetBucket.findFirst({ where: { userId, kind: 'window', key: bucketScope(funding), endsAt: { gt: now } }, orderBy: { startsAt: 'desc' } })
      ?? await bucket('window', prefix + randomUUID(), config.CODE_BUDGET_WINDOW_USD, now, new Date(+now + config.CODE_BUDGET_WINDOW_SECONDS * 1000))
    // Keep the reservation's task reference. The subscription's shared window
    // is always the effective cap, including across different task UUIDs.
    const task = funding === 'subscription'
      ? await bucket('task', prefix + window.id + ':' + taskKey, window.limitMicroUsd / 1_000_000, now, window.endsAt)
      : await bucket('task', taskKey, config.CODE_BUDGET_TASK_USD, now, null)
    for (const b of funding === 'subscription' ? [window, weekly] : [task, window, weekly]) if (b.spentMicroUsd + b.reservedMicroUsd + quote.amountMicroUsd > b.limitMicroUsd) {
      throw new BudgetError(`${b.kind}_budget_exceeded`, `Лимит ${b.kind === 'task' ? 'задачи' : b.kind === 'week' ? 'недели' : 'рабочего окна'} исчерпан. Работа сохранена и приостановлена.${b.endsAt ? ` Лимит восстановится ${b.endsAt.toISOString()}.` : ''}`)
    }
    await tx.codeBudgetBucket.updateMany({ where: { id: { in: [task.id, window.id, weekly.id] } }, data: { reservedMicroUsd: { increment: quote.amountMicroUsd } } })
    return tx.codeBudgetReservation.create({ data: { userId, taskId: task.id, windowId: window.id, weekId: weekly.id, funding, amountMicroUsd: quote.amountMicroUsd, model, source, margin: quote.margin, promptPrice: quote.promptPrice, completionPrice: quote.completionPrice } })
  })
}

/** Only a known pre-inference rejection releases a reservation. Network loss,
 * disconnect, missing usage and crashes leave a durable, visible hold. */
export async function releaseCodeBudget(prisma: PrismaClient, reservation: CodeBudgetReservation) {
  return locked(prisma, reservation.userId, async tx => {
    const row = await tx.codeBudgetReservation.findUniqueOrThrow({ where: { id: reservation.id } })
    if (!HELD.includes(row.state)) return
    await tx.codeBudgetBucket.updateMany({ where: { id: { in: [row.taskId, row.windowId, row.weekId] } }, data: { reservedMicroUsd: { decrement: row.amountMicroUsd } } })
    await tx.codeBudgetReservation.update({ where: { id: row.id }, data: { state: 'released', settledAt: new Date() } })
  })
}
export async function markCodeBudget(prisma: PrismaClient, id: string, state: 'in_flight' | 'uncertain') {
  await prisma.codeBudgetReservation.updateMany({ where: { id, state: { in: state === 'in_flight' ? ['reserved'] : ['reserved', 'in_flight'] } }, data: { state } })
}

/** Usage row, charge and reservation finalization are one transaction.
 * Replayed completion is a no-op. A provider overrun is recorded but never
 * silently charged beyond the user's hold. */
export async function settleCodeBudget(prisma: PrismaClient, id: string, origin: UsageOrigin, usage: TokenUsage) {
  const reservation = await prisma.codeBudgetReservation.findUniqueOrThrow({ where: { id } })
  if (reservation.userId !== origin.userId) throw new BudgetError('budget_owner_mismatch', 'Чужой резерв.', 403)
  if (![usage.inputTokens, usage.cachedInputTokens, usage.outputTokens, usage.calls].every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isFinite(usage.costUsd ?? 0) || (usage.costUsd ?? 0) < 0 || usage.calls < 1) {
    await markCodeBudget(prisma, id, 'uncertain'); return
  }
  return locked(prisma, reservation.userId, async tx => {
    const row = await tx.codeBudgetReservation.findUniqueOrThrow({ where: { id } })
    if (!HELD.includes(row.state)) return
    const cost = usage.costUsd != null ? micro(usage.costUsd) : Math.ceil((usage.inputTokens + usage.cachedInputTokens) * row.promptPrice + usage.outputTokens * row.completionPrice)
    const requested = Math.ceil(cost * row.margin)
    const subscription = row.funding === 'subscription'
    const balance = subscription ? row.amountMicroUsd
      : (await tx.user.findUniqueOrThrow({ where: { id: row.userId }, select: { balanceMicroUsd: true } })).balanceMicroUsd
    const charged = Math.max(0, Math.min(requested, row.amountMicroUsd, balance))
    await tx.aiUsage.create({ data: { workspaceId: origin.workspaceId ?? null, userId: row.userId, provider: origin.provider, model: row.model,
      source: row.source, managed: true, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens,
      calls: usage.calls, costMicroUsd: cost, chargedMicroUsd: subscription ? 0 : charged } })
    if (!subscription) await tx.user.update({ where: { id: row.userId }, data: { balanceMicroUsd: { decrement: charged } } })
    await tx.codeBudgetBucket.updateMany({ where: { id: { in: [row.taskId, row.windowId, row.weekId] } }, data: { reservedMicroUsd: { decrement: row.amountMicroUsd }, spentMicroUsd: { increment: charged } } })
    await tx.codeBudgetReservation.update({ where: { id }, data: { state: requested > charged ? 'overrun' : 'settled', chargedMicroUsd: charged, overrunMicroUsd: Math.max(0, requested - charged), settledAt: new Date() } })
  })
}

/** Non-Code usage cannot consume Code's holds. The actual charge and its usage
 * row stay consistent even when an older caller failed to reserve in advance. */
export async function recordProtectedUsage(prisma: PrismaClient, origin: UsageOrigin, usage: TokenUsage, cost: UsageCost) {
  return locked(prisma, origin.userId!, async tx => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: origin.userId! }, select: { balanceMicroUsd: true } })
    const available = Math.max(0, user.balanceMicroUsd - await held(tx, origin.userId!))
    const charged = Math.min(cost.chargedMicroUsd, available)
    await tx.aiUsage.create({ data: { workspaceId: origin.workspaceId ?? null, userId: origin.userId, provider: origin.provider, model: origin.model,
      jobId: origin.jobId, source: origin.source ?? 'chat', managed: true, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens,
      outputTokens: usage.outputTokens, calls: usage.calls, costMicroUsd: cost.costMicroUsd, chargedMicroUsd: charged } })
    const result = await tx.user.update({ where: { id: origin.userId! }, data: { balanceMicroUsd: { decrement: charged } }, select: { balanceMicroUsd: true } })
    if (charged < cost.chargedMicroUsd) console.error('[budget] unreserved usage shortfall', origin.userId, cost.chargedMicroUsd - charged)
    return { charged, balance: result.balanceMicroUsd }
  })
}

export async function codeBudgetSnapshot(prisma: PrismaClient, userId: string, taskKey?: string, funding: CodeBudgetFunding = 'wallet') {
  const active = { kind: { in: ['week', 'window'] }, endsAt: { gt: new Date() } }
  const buckets = await prisma.codeBudgetBucket.findMany({ where: {
    userId, key: bucketScope(funding), ...(funding === 'wallet' && taskKey ? { OR: [{ kind: 'task', key: taskKey }, active] } : active),
  }, orderBy: { startsAt: 'desc' } })
  const suspended = !!await prisma.codeBudgetReservation.findFirst({ where: { userId, state: 'overrun' } })
  return { enabled: funding === 'subscription' || config.CODE_BUDGET_ENABLED, suspended, buckets: buckets.map(b => ({ kind: b.kind, key: b.key, limitMicroUsd: b.limitMicroUsd, spentMicroUsd: b.spentMicroUsd, reservedMicroUsd: b.reservedMicroUsd, remainingMicroUsd: Math.max(0, b.limitMicroUsd - b.spentMicroUsd - b.reservedMicroUsd), resetsAt: b.endsAt })) }
}

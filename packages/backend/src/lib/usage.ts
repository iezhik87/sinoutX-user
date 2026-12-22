// ─── Token accounting ─────────────────────────────────────────────────────────
// Nothing here bills anybody yet: it makes the number exist. A wallet cannot be
// built on top of an agent that does not know what its answers cost.
//
// The unit is ONE ANSWER, not one API call. A single answer runs the model
// repeatedly in the tool loop — "look at the tasks", "compute the balance",
// "write the reply" — and the user experienced one answer.
import type { PrismaClient } from '@prisma/client'
import { costOf, margin, toMicroUsd, type UsageCost } from './pricing.js'
import { debit, lowBalanceMicroUsd, usd } from './wallet.js'
import { settleCodeBudget, recordProtectedUsage, markCodeBudget } from './taskBudget.js'
import { config } from '../config/index.js'

export interface TokenUsage {
  /** Fresh input tokens (a cache miss, the expensive kind). */
  inputTokens: number
  /** Input served from the provider's prompt cache. DeepSeek prices these ~30x
   *  lower than a miss, so folding them into `inputTokens` would overstate the
   *  cost of a long system prompt by an order of magnitude. */
  cachedInputTokens: number
  outputTokens: number
  /** Model round-trips inside this one answer. */
  calls: number
  /**
   * What the provider says the call actually cost, in US dollars, when it says
   * so at all. OpenRouter does; a direct provider endpoint does not.
   *
   * This is not a nicety. OpenRouter spreads ONE model id across dozens of
   * hosts whose prices differ severalfold, and picks one per request. A single
   * number in the price table is then a guess that is wrong in both directions
   * — earning 200% on one answer and losing half on the next, by luck of
   * routing. When the real figure arrives, it wins over the table.
   */
  costUsd?: number
}

export const emptyUsage = (): TokenUsage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, calls: 0 })

export const hasUsage = (u: TokenUsage): boolean =>
  u.inputTokens > 0 || u.cachedInputTokens > 0 || u.outputTokens > 0 || u.calls > 0

/** Fold one API call's numbers into the running total for this answer. */
export function addUsage(total: TokenUsage, one: Partial<TokenUsage>): void {
  total.inputTokens += one.inputTokens ?? 0
  total.cachedInputTokens += one.cachedInputTokens ?? 0
  total.outputTokens += one.outputTokens ?? 0
  // Costs add up across the tool loop exactly like tokens do: the user
  // experienced one answer, and paid for every round-trip inside it.
  if (one.costUsd != null) total.costUsd = (total.costUsd ?? 0) + one.costUsd
  total.calls += 1
}

/**
 * Read the usage object of an OpenAI-compatible `usage` chunk.
 *
 * `prompt_tokens` INCLUDES cached tokens, so the cached count is subtracted out
 * — reporting both as billed input would double-count. The cached figure lives
 * under different names: OpenAI puts it in `prompt_tokens_details.cached_tokens`,
 * DeepSeek in `prompt_cache_hit_tokens`.
 */
export function parseOpenAIUsage(u: Record<string, unknown> | undefined): Partial<TokenUsage> | null {
  if (!u) return null
  const prompt = Number(u.prompt_tokens ?? 0)
  const completion = Number(u.completion_tokens ?? 0)
  if (!prompt && !completion) return null

  const details = u.prompt_tokens_details as { cached_tokens?: number } | undefined
  const cached = Number(details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0)

  // OpenRouter returns what it actually charged, in credits (= US dollars), on
  // every response and without being asked. Absent from every other endpoint,
  // A reported zero is real (free/cached request), not an unknown price.
  const reported = Number(u.cost ?? 0)

  return {
    inputTokens: Math.max(0, prompt - cached),
    cachedInputTokens: cached,
    outputTokens: completion,
    ...(u.cost != null && Number.isFinite(reported) && reported >= 0 ? { costUsd: reported } : {}),
  }
}

/**
 * Cost as the provider itself reported it. Returns null when it reported none,
 * and the caller falls back to the price table.
 */
function reportedCost(usage: TokenUsage, managed: boolean): UsageCost | null {
  if (usage.costUsd == null || !Number.isFinite(usage.costUsd) || usage.costUsd < 0) return null
  const costMicroUsd = toMicroUsd(usage.costUsd)
  return { costMicroUsd, chargedMicroUsd: managed ? toMicroUsd(usage.costUsd * margin()) : 0 }
}

export interface UsageOrigin {
  jobId?: string
  budgetReservationId?: string
  workspaceId?: string
  userId?: string
  provider: string
  model: string
  /** true once the tokens are spent on OUR key and must be billed. */
  managed?: boolean
  source?: string
  /** Called once, on the answer that pushes the balance below the warning line. */
  onLowBalance?: (remainingMicroUsd: number) => Promise<void>
  /** For things not sold by the token — a generated image is one picture, not
   *  N tokens. Overrides the token calculation entirely. */
  fixedCost?: { costMicroUsd: number; chargedMicroUsd: number }
}

/**
 * Persist one answer's cost. Never throws into the stream: losing an accounting
 * row is bad, but killing a reply the user already read is worse.
 */
export async function recordUsage(prisma: PrismaClient, origin: UsageOrigin, usage: TokenUsage): Promise<void> {
  if (origin.budgetReservationId) {
    try { await settleCodeBudget(prisma, origin.budgetReservationId, origin, usage) }
    catch {
      // No prompt, key or response text. The durable hold + receipt allow an
      // operator to finish reconciliation after a DB outage without re-inference.
      console.error('[budget] receipt pending', JSON.stringify({ id: origin.budgetReservationId, usage }))
      await markCodeBudget(prisma, origin.budgetReservationId, 'uncertain').catch(() => {})
    }
    return
  }
  if (!origin.workspaceId || !hasUsage(usage)) return
  const managed = origin.managed ?? false
  // An unpriced model (anything we never run on our own key) records zeros
  // rather than a guess — the admin table shows it as unpriced.
  // Order matters: a fixed price (one generated image is one picture, not N
  // tokens) beats everything; then what the provider actually charged; the
  // table is the last resort, for endpoints that report no cost.
  let cost = origin.fixedCost ?? reportedCost(usage, managed) ?? costOf(origin.model, usage, managed)
  let protectedBalance: number | undefined
  if (config.CODE_BUDGET_ENABLED && managed && cost && origin.userId) {
    let result
    try { result = await recordProtectedUsage(prisma, origin, usage, cost) }
    catch { console.error('[budget] protected usage failed', origin.userId); return }
    cost = { ...cost, chargedMicroUsd: result.charged }
    protectedBalance = result.balance
  } else {
    try {
      await prisma.aiUsage.create({
        data: {
          workspaceId: origin.workspaceId,
          userId: origin.userId ?? null,
          provider: origin.provider,
          model: origin.model,
          inputTokens: usage.inputTokens,
          cachedInputTokens: usage.cachedInputTokens,
          outputTokens: usage.outputTokens,
          calls: usage.calls,
          managed,
          jobId: origin.jobId,
          source: origin.source ?? 'chat',
          costMicroUsd: cost?.costMicroUsd ?? 0,
          chargedMicroUsd: cost?.chargedMicroUsd ?? 0,
        },
      })
    } catch (e) {
      console.error('[usage] failed to record', (e as Error).message)
    }
  }

  // Money moves where the cost is written down. Splitting the two would sooner
  // or later grow a path that meters an answer without charging for it.
  if (!managed || !cost || cost.chargedMicroUsd <= 0 || !origin.userId) return

  const left = protectedBalance ?? await debit(prisma, origin.userId, cost.chargedMicroUsd)
  if (left === null) return

  // Spent into the ground → freeze writing too, not just the model. Dynamic
  // import keeps usage.ts out of the subscription→wallet→usage cycle.
  if (left <= 0) {
    const uid = origin.userId
    void import('./subscription.js').then((m) => m.syncFreeze(prisma, uid)).catch(() => {})
  }

  // Warn once per crossing, not on every answer below the line.
  const before = left + cost.chargedMicroUsd
  if (before > lowBalanceMicroUsd() && left <= lowBalanceMicroUsd()) {
    void origin.onLowBalance?.(left).catch(() => {})
    console.warn(`[wallet] low balance for ${origin.userId}: ${usd(left)}`)
  }
}

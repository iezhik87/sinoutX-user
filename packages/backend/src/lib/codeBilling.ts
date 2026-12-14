import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { config } from '../config/index.js'
import { isBillingEnabled } from './billingMode.js'

export const codeBillingModeSchema = z.enum(['paygo', 'subscription'])
export type CodeBillingMode = z.infer<typeof codeBillingModeSchema>

export async function codeBillingState(prisma: PrismaClient, userId: string, now = new Date()) {
  const billed = isBillingEnabled()
  const enabled = billed && config.CODE_SUBSCRIPTION_ENABLED
  const user = billed ? await prisma.user.findUnique({
    where: { id: userId }, select: { codeBillingMode: true, codeSubscriptionUntil: true },
  }) : null
  const mode: CodeBillingMode = user?.codeBillingMode === 'subscription' ? 'subscription' : 'paygo'
  const activeUntil = user?.codeSubscriptionUntil ?? null
  return {
    enabled, billed, mode, explicitMode: !!user?.codeBillingMode,
    subscriptionAvailable: enabled && activeUntil !== null && activeUntil > now,
    activeUntil,
    windowSeconds: config.CODE_BUDGET_WINDOW_SECONDS,
    windowLimitUsd: config.CODE_BUDGET_WINDOW_USD,
    weekLimitUsd: config.CODE_BUDGET_WEEK_USD,
  }
}

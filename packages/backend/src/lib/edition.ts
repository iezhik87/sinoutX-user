import type { FastifyInstance } from 'fastify'
import type { Prisma, PrismaClient } from '@prisma/client'

// Solo self-hosted edition — a single-user instance with no admin panel, no
// billing/cloud, no team/multi-user. Opt-in via the SINOUT_EDITION env var and
// defaults OFF, so existing multi-user and cloud instances are completely
// unchanged. The public "sinoutX-user" repo ships with SINOUT_EDITION=solo.
export const isSoloEdition = (): boolean =>
  String(process.env.SINOUT_EDITION ?? '').trim().toLowerCase() === 'solo'

// «Лаборатория» — personal experiments that must never reach buyers. Three barriers,
// each independent:
//   1. this env flag        → whether the lab loads on this instance at all;
//   2. capability `lab:use` → WHO sees the tools (owner/admin only — it's in
//      ALL_CAPS but never in BASE_CAPS, so a customer on the same instance can't);
//   3. the publish script   → `src/lab/**` is stripped from the public snapshot,
//      so the code isn't merely disabled there — it's absent.
// The lab registers itself (see app.ts): the core never imports it, so removing the
// folder cannot break the build.
export const isLabEnabled = (): boolean =>
  String(process.env.SINOUT_LAB ?? '').trim().toLowerCase() === 'true'

// Apply to the matched route template, independent of query strings and encoded IDs.
// Read-only wallet metadata is used by AI settings even without billing.
export function installEditionGuard(api: FastifyInstance) {
  if (!isSoloEdition()) return
  api.addHook('onRequest', async (req, reply) => {
    const path = (req.routeOptions.url ?? '').replace(/^\/api\/v1(?=\/)/, '')
    const read = req.method === 'GET' || req.method === 'HEAD'
    if (/^\/(admin|billing)(\/|$)/.test(path) ||
        (path.startsWith('/wallet/') || (path === '/wallet' && !read)) ||
        path === '/auth/activate-license' ||
        (!read && req.method !== 'DELETE' && /^\/(projects|workspaces)\/[^/]+\/(members|share)(\/|$)/.test(path))) {
      return reply.code(403).send({ error: 'solo_edition' })
    }
  })
}

// A simultaneous first sign-up can pass the preliminary count in both requests.
// Under READ COMMITTED the second count sees the first transaction's committed owner.
export async function createRegisteredUser(prisma: PrismaClient, data: Prisma.UserCreateInput) {
  if (!isSoloEdition()) return prisma.user.create({ data })
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('sinout:solo-registration', 0))`
    if (await tx.user.count()) return null
    return tx.user.create({ data: { ...data, role: 'OWNER', setupStep: 3 } })
  }, { isolationLevel: 'ReadCommitted' })
}

// Run ONLY against a disposable local database whose name starts with
// sinout_budget_test_. Never defaults to DATABASE_URL or a production DSN.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { PrismaClient } from '@prisma/client'

async function main() {
  const dsn = process.env.TASK_BUDGET_TEST_DATABASE_URL
  if (!dsn) throw new Error('TASK_BUDGET_TEST_DATABASE_URL is required')
  const url = new URL(dsn)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/sinout_budget_test_[a-z0-9_]+$/.test(url.pathname)) throw new Error('Refusing non-disposable/non-local database')
  Object.assign(process.env, { DATABASE_URL: dsn, CODE_BUDGET_ENABLED: 'true', MEILI_KEY: 'test', MINIO_PASSWORD: 'test', JWT_SECRET: 'test-key-with-at-least-thirty-two-characters', ENCRYPTION_KEY: 'test-encryption-key' })
  const { reserveCodeBudget, settleCodeBudget, releaseCodeBudget, markCodeBudget } = await import('../packages/backend/src/lib/taskBudget.js')
  const prisma = new PrismaClient({ datasources: { db: { url: dsn } } })
  try {
    // Empty disposable DB was initialized with `prisma db push`. Replace only
    // the new test tables using the ACTUAL migration, including CHECK clauses.
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS code_budget_reservations')
    await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS code_budget_buckets')
    const migration = fs.readFileSync(new URL('../packages/backend/prisma/migrations/20261125150000_code_task_budgets/migration.sql', import.meta.url), 'utf8')
    for (const sql of migration.split(';').map(s => s.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(sql)
    const subscriptionMigration = fs.readFileSync(new URL('../packages/backend/prisma/migrations/20261205120000_code_billing_modes/migration.sql', import.meta.url), 'utf8')
    // User fields are already present from db push. Restore the reservation's
    // funding field and its SQL constraint after recreating that table.
    const reservationsMigration = subscriptionMigration.split(';').map(s => s.trim())
      .find(sql => sql.startsWith('ALTER TABLE "code_budget_reservations"'))
    assert.ok(reservationsMigration)
    await prisma.$executeRawUnsafe(reservationsMigration)
    const id = randomUUID()
    await prisma.user.create({ data: { id, email: `budget-${id}@example.invalid`, name: 'Budget test', passwordHash: 'not-a-password', balanceMicroUsd: 5_000_000, monthlyCapMicroUsd: 50_000_000 } })
    const task = randomUUID(), quote = { amountMicroUsd: 150_000, maxOutput: 100, promptPrice: 1, completionPrice: 1, margin: 1.5 }
    const started = await Promise.allSettled(Array.from({ length: 12 }, () => reserveCodeBudget(prisma, id, task, quote, 'test/model', 'test')))
    const reservations = started.flatMap(r => r.status === 'fulfilled' ? [r.value] : [])
    assert.equal(reservations.length, 6)
    for (const r of started) if (r.status === 'rejected') assert.equal(r.reason.code, 'task_budget_exceeded')
    const buckets = await prisma.codeBudgetBucket.findMany({ where: { userId: id } })
    assert.ok(buckets.every(b => b.reservedMicroUsd === 900_000))
    console.log('PASS real PostgreSQL FOR UPDATE serializes 12 concurrent workers; 6 fit and 6 are blocked')
    const origin = { userId: id, provider: 'test', model: 'test/model', managed: true }
    const usage = { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, calls: 1, costUsd: 0.01 }
    await Promise.all(reservations.map(r => settleCodeBudget(prisma, r.id, origin, usage)))
    await Promise.all(Array.from({ length: 5 }, () => settleCodeBudget(prisma, reservations[0].id, origin, usage)))
    assert.equal(await prisma.aiUsage.count({ where: { userId: id } }), 6)
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).balanceMicroUsd, 4_910_000)
    assert.ok((await prisma.codeBudgetBucket.findMany({ where: { userId: id } })).every(b => b.spentMicroUsd === 90_000 && b.reservedMicroUsd === 0))
    console.log('PASS settlement and concurrent replay create exactly one usage/debit per reservation')
    await assert.rejects(prisma.codeBudgetBucket.update({ where: { id: buckets[0].id }, data: { spentMicroUsd: buckets[0].limitMicroUsd + 1 } }))
    const failed = await reserveCodeBudget(prisma, id, task, quote, 'test/model', 'test')
    await assert.rejects(settleCodeBudget(prisma, failed.id, { ...origin, provider: null as any }, usage))
    // Fail on the LAST write (overrun exceeds PostgreSQL Int), after the usage
    // insert and debit were executed. The entire settlement must roll back.
    await assert.rejects(settleCodeBudget(prisma, failed.id, origin, { ...usage, costUsd: 2000 }))
    assert.equal(await prisma.aiUsage.count({ where: { userId: id } }), 6)
    assert.equal((await prisma.codeBudgetReservation.findUniqueOrThrow({ where: { id: failed.id } })).state, 'reserved')
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).balanceMicroUsd, 4_910_000)
    await markCodeBudget(prisma, failed.id, 'uncertain')
    const reopened = new PrismaClient({ datasources: { db: { url: dsn } } })
    try { assert.equal((await reopened.codeBudgetReservation.findUniqueOrThrow({ where: { id: failed.id } })).state, 'uncertain') } finally { await reopened.$disconnect() }
    await releaseCodeBudget(prisma, failed)
    assert.equal((await prisma.codeBudgetReservation.findUniqueOrThrow({ where: { id: failed.id } })).state, 'released')
    const over = await reserveCodeBudget(prisma, id, task, quote, 'test/model', 'test')
    await settleCodeBudget(prisma, over.id, origin, { ...usage, costUsd: 1 })
    assert.equal((await prisma.codeBudgetReservation.findUniqueOrThrow({ where: { id: over.id } })).state, 'overrun')
    await assert.rejects(reserveCodeBudget(prisma, id, task, quote, 'test/model', 'test'), (e: any) => e.code === 'budget_accounting_review')
    const { config } = await import('../packages/backend/src/config/index.js')
    config.CODE_BUDGET_WINDOW_USD = 1; config.CODE_BUDGET_WEEK_USD = 1
    const parallelUser = randomUUID()
    await prisma.user.create({ data: { id: parallelUser, email: `budget-${parallelUser}@example.invalid`, name: 'Parallel', passwordHash: 'not-a-password', balanceMicroUsd: 5_000_000, monthlyCapMicroUsd: 50_000_000 } })
    const now = new Date('2026-11-25T12:00:00Z')
    const differentTasks = await Promise.allSettled(Array.from({ length: 12 }, () => reserveCodeBudget(prisma, parallelUser, randomUUID(), quote, 'test/model', 'test', now)))
    assert.equal(differentTasks.filter(r => r.status === 'fulfilled').length, 6)
    for (const r of differentTasks) if (r.status === 'rejected') assert.equal(r.reason.code, 'window_budget_exceeded')
    await assert.rejects(reserveCodeBudget(prisma, parallelUser, randomUUID(), quote, 'test/model', 'test', new Date(+now + 6 * 3600000)), (e: any) => e.code === 'week_budget_exceeded')
    console.log('PASS different task UUIDs cannot bypass the real account window/week limits')
    console.log('PASS SQL constraints, transaction rollback, durable uncertain hold and explicit recovery')
    const subscriber = randomUUID()
    await prisma.user.create({ data: {
      id: subscriber, email: `budget-${subscriber}@example.invalid`, name: 'Subscription',
      passwordHash: 'not-a-password', balanceMicroUsd: 90_000, codeBillingMode: 'subscription',
      codeSubscriptionUntil: new Date(Date.now() + 86_400_000),
    } })
    const next = () => reserveCodeBudget(prisma, subscriber, randomUUID(), quote, 'test/model', 'test', undefined, 'subscription')
    const subscriptionHolds = await Promise.allSettled(Array.from({ length: 10 }, next))
    const accepted = subscriptionHolds.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    assert.equal(accepted.length, 6)
    const first = accepted[0]!
    await settleCodeBudget(prisma, first.id, { ...origin, userId: subscriber }, usage)
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: subscriber } })).balanceMicroUsd, 90_000)
    assert.equal((await prisma.aiUsage.findFirstOrThrow({ where: { userId: subscriber } })).chargedMicroUsd, 0)
    assert.equal((await prisma.codeBudgetReservation.findUniqueOrThrow({ where: { id: first.id } })).chargedMicroUsd, 15_000)
    console.log('PASS subscription reserves across independent task UUIDs and settles without debiting the wallet')
  } finally { await prisma.$disconnect() }
}
main().catch(e => { console.error(e); process.exitCode = 1 })

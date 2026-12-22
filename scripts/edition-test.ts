// Run with node --import tsx scripts/edition-test.ts. Same PGlite setup as admin-usage-test.ts.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import Fastify from 'fastify'
import { createRegisteredUser, installEditionGuard } from '../packages/backend/src/lib/edition.ts'

async function main() {
  Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test',
    MEILI_KEY: 'test', MINIO_PASSWORD: 'test', JWT_SECRET: 'test-key-with-at-least-thirty-two-characters',
    ENCRYPTION_KEY: 'test-encryption-key', DEPLOYMENT_MODE: 'cloud', SINOUT_EDITION: 'solo' })
  const { isBillingEnabled, primeBillingMode, setBillingMode } = await import('../packages/backend/src/lib/billingMode.ts')
  const { canAddMember, canShareProject } = await import('../packages/backend/src/lib/plans.ts')
  assert.equal(isBillingEnabled(), false)
  const settings: any = { appSettings: { findUnique: async () => ({ billingEnabled: true }) } }
  assert.equal(await primeBillingMode(settings), false)
  setBillingMode(true)
  assert.equal(isBillingEnabled(), false)

  const restricted = ['GET /admin/usage', 'POST /admin/users', 'POST /admin/backup/restore',
    'PATCH /admin/settings', 'POST /billing/invoice', 'POST /billing/webhook', 'POST /billing/topup',
    'POST /wallet/storage-packs', 'POST /wallet/cap', 'GET /wallet/topup-status/:orderId',
    'POST /auth/activate-license', 'POST /projects/:id/share', 'POST /workspaces/:id/members',
    'PATCH /projects/:id/members/:userId', 'PATCH /workspaces/:id/members/:userId']
  const personal = ['GET /config', 'GET /wallet', 'GET /workspaces/:id/members', 'POST /backup',
    'POST /auth/register', 'POST /mail/accounts', 'POST /office/save/:id', 'POST /projects',
    'DELETE /projects/:id/members/:userId', 'GET /share/:token']
  for (const edition of ['solo', '']) {
    process.env.SINOUT_EDITION = edition
    const server = Fastify()
    server.register(async api => {
      installEditionGuard(api)
      for (const route of [...restricted, ...personal]) {
        const [method, url] = route.split(' ')
        api.route({ method: method as any, url, handler: async () => ({ reached: true }) })
      }
    }, { prefix: '/api/v1' })
    for (const route of [...restricted, ...personal]) {
      const [method, path] = route.split(' ')
      const url = '/api/v1' + path.replace(/:\w+/g, 'abc') + '?test=1'
      const response = await server.inject({ method: method as any, url })
      const denied = edition === 'solo' && restricted.includes(route)
      assert.equal(response.statusCode, denied ? 403 : 200, route)
      if (denied) assert.equal(response.json().error, 'solo_edition')
    }
    await server.close()
  }
  console.log('PASS API edition guard and solo billing precedence')

  const owner = { id: 'owner', role: 'OWNER', plan: 'free', licenseExpiresAt: null as Date | null }
  const members = Array.from({ length: 9 }, (_, i) => ({ userId: 'u' + i }))
  const prisma: any = { ...settings, user: { findUnique: async () => owner },
    workspaceMember: { findFirst: async () => ({ user: owner }),
      findMany: async ({ where }: any) => where.userId ? [{ workspaceId: 'w' }] : members },
    project: { findMany: async () => [{ id: 'p' }] }, projectMember: { findMany: async () => [members[0]] } }
  setBillingMode(false)
  assert.equal((await canAddMember(prisma, 'w')).limit, 1)
  owner.plan = 'team'
  assert.deepEqual(await canAddMember(prisma, 'w'), { ok: false, current: 10, limit: 10 })
  assert.equal((await canShareProject(prisma, owner.id, 'u0')).ok, true)
  assert.equal((await canShareProject(prisma, owner.id, 'new')).ok, false)
  members.pop()
  assert.equal((await canShareProject(prisma, owner.id, 'new')).ok, true)
  owner.licenseExpiresAt = new Date(0)
  assert.equal((await canAddMember(prisma, 'w')).limit, 1)
  assert.equal(await primeBillingMode(prisma), true)
  assert.equal((await canAddMember(prisma, 'w')).limit, -1)
  assert.equal((await canShareProject(prisma, owner.id, 'new')).ok, true)
  console.log('PASS self-hosted, Team renewal boundary, duplicate collaborators and cloud')

  process.env.SINOUT_EDITION = 'solo'
  const { PGlite } = await import(pathToFileURL(resolve(process.env.PGLITE_MODULE ??
    '.tools/usage-tests/node_modules/@electric-sql/pglite/dist/index.js')).href)
  const db = await PGlite.create()
  try {
    await db.exec("CREATE TABLE users (email text, role text); INSERT INTO users VALUES ('old@example.org','OWNER')")
    await db.exec(readFileSync('packages/backend/prisma/migrations/20261222130000_personal_setup/migration.sql', 'utf8'))
    assert.deepEqual((await db.query('SELECT setup_step FROM users')).rows, [{ setup_step: 0 }])
    await db.exec('TRUNCATE users')
    const adapter: any = { $transaction: (fn: any) => db.transaction((tx: any) => fn({
      $executeRaw: ([sql]: string[]) => tx.query(sql),
      user: {
        count: async () => (await tx.query('SELECT count(*)::int n FROM users')).rows[0].n,
        create: async ({ data }: any) => (await tx.query('INSERT INTO users (email, role, setup_step) VALUES ($1,$2,$3) RETURNING *',
          [data.email, data.role, data.setupStep])).rows[0],
      },
    })) }
    const results = await Promise.all(['one', 'two'].map(name =>
      createRegisteredUser(adapter, { name, email: name + '@example.org', passwordHash: 'test' })))
    assert.equal(results.filter(Boolean).length, 1)
    assert.deepEqual((await db.query('SELECT role, setup_step FROM users')).rows, [{ role: 'OWNER', setup_step: 3 }])
    console.log('PASS one owner after two queued registration transactions')
  } finally { await db.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })

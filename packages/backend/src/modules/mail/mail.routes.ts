import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { draftRoutes } from './drafts.js'
import * as imap from './imap.js'
import * as gmail from './gmail.js'

const callback = z.object({ code: z.string().min(1).max(4096), state: z.string().min(1).max(128), proof: z.string().max(4096) })
const publicFields = { id: true, provider: true, address: true, canSend: true }

// POST keeps mailboxes, message IDs and search terms out of URL logs and the PWA GET cache.
export async function mailRoutes(app: FastifyInstance, db: PrismaClient) {
  app.addHook('preHandler', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!req.authUser || req.authVia !== 'jwt' || !req.headers.authorization?.startsWith('Bearer ')) {
      return reply.code(403).send({ error: 'session_required' })
    }
  })
  await draftRoutes(app, db)
  app.post('/accounts', async req => ({
    configured: gmail.configured, imapConfigured: imap.configured, presets: imap.presets,
    accounts: await db.mailAccount.findMany({ where: { userId: req.authUser!.id }, select: publicFields, orderBy: { createdAt: 'asc' } }),
  }))
  app.post('/disconnect', async (req, reply) => {
    const { account } = z.object({ account: z.string().min(1).max(128) }).parse(req.body)
    await db.mailAccount.deleteMany({ where: { id: account, userId: req.authUser!.id } })
    return reply.code(204).send()
  })
  app.post('/gmail/start', async (req, reply) => {
    if (!gmail.configured) return reply.code(503).send({ error: 'mail_not_configured' })
    return gmail.authorize(req.authUser!.id, z.object({send:z.boolean().optional()}).parse(req.body).send)
  })
  app.post('/gmail/finish', async (req, reply) => {
    if (!gmail.configured) return reply.code(503).send({ error: 'mail_not_configured' })
    const { code, state, proof } = callback.parse(req.body)
    const userId = req.authUser!.id
    try {
      const { address, credentials, canSend } = await gmail.connect(userId, code, state, proof)
      const key = { userId, provider: 'gmail', address }
      return await db.mailAccount.upsert({
        where: { userId_provider_address: key }, create: { ...key, credentials, canSend }, update: { credentials, canSend }, select: publicFields,
      })
    } catch {
      return reply.code(400).send({ error: 'mail_connect_failed' })
    }
  })
  app.post('/imap/connect', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!imap.configured) return reply.code(503).send({ error: 'mail_not_configured' })
    const input = imap.connectSchema.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_settings' })
    const userId = req.authUser!.id
    const result = await imap.connect(userId, input.data)
    if (result.error) return reply.code(400).send({ error: result.error })
    const key = { userId, provider: 'imap', address: input.data.address }
    const { credentials } = result
    return db.mailAccount.upsert({
      where: { userId_provider_address: key }, create: { ...key, credentials, canSend:true }, update: { credentials, canSend:true }, select: publicFields,
    })
  })
  for (const action of ['list', 'read'] as const) {
    app.post('/' + action, async (req, reply) => {
      const input = (action === 'list' ? gmail.listSchema : gmail.readSchema).parse(req.body)
      const account = await db.mailAccount.findFirst({
        where: { userId: req.authUser!.id, id: input.account },
      })
      if (!account) return reply.code(404).send({ error: 'account_not_found' })
      try {
        if (account.provider === 'imap') return await imap.request(account, input)
        if (account.provider !== 'gmail' || !gmail.configured) return reply.code(503).send({ error: 'mail_not_configured' })
        const access = await gmail.accessToken(account)
        return await ('message' in input ? gmail.read(access, input.message, input.file) : gmail.list(access, input))
      } catch {
        return reply.code(502).send({ error: 'mail_unavailable' })
      }
    })
  }
}

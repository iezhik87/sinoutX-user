import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import nodemailer from 'nodemailer'
import { z } from 'zod'
import { decryptSecret, encryptSecret, isEncrypted } from '../../lib/crypto.js'
import * as gmail from './gmail.js'
import * as imap from './imap.js'

const id = z.string().min(1).max(128)
const selector = z.object({ account: id })
const ref = selector.extend({ draft: id, revision: z.number().int().positive() })
const header = z.string().max(500).regex(/^[^\r\n\0]*$/)
const recipient = z.string().trim().max(254).email().regex(/^[^<>,;:\s]+$/)
const content = z.object({
  to: header, subject: header, text: z.string().max(250000),
  inReplyTo: z.string().max(250).regex(/^<[^<>\s]+@[^<>\s]+>$/).optional(),
  files: z.array(z.object({
    name: header.min(1).regex(/^[^\\/]+$/), data: z.string().base64(),
  })).max(10),
}).refine(m => m.files.reduce((n,f) => n + Buffer.byteLength(f.data, 'base64'), 0) <= 5 * 1024 * 1024)
const save = selector.extend({ item: ref.omit({account:true}).optional(), content })
const send = ref.extend({ confirmTo: recipient, confirm: z.literal(true) })
const fields = { id:true, revision:true, locked:true, updatedAt:true }

function unpack(payload: string, account: string) {
  if (!isEncrypted(payload)) throw Error('Encryption required')
  const saved = JSON.parse(decryptSecret(payload)!)
  if (saved.account !== account) throw Error('Account mismatch')
  return content.parse(saved.content)
}

export async function draftRoutes(app: FastifyInstance, db: PrismaClient) {
  app.post('/drafts', async (req, reply) => {
    const { account } = selector.parse(req.body)
    const where = { accountId:account, account:{userId:req.authUser!.id} }
    const rows = await db.mailDraft.findMany({where, select:{...fields,preview:true}, orderBy:{updatedAt:'desc'}})
    return reply.send(rows.map(({preview,...item}) => ({
      ...item, ...JSON.parse(decryptSecret(preview)!),
    })))
  })
  app.post('/draft/open', async (req,reply) => {
    const { account, draft, revision } = ref.parse(req.body)
    const row = await db.mailDraft.findFirst({where:{id:draft, accountId:account, revision, account:{userId:req.authUser!.id}}})
    if (!row) return reply.code(404).send({error:'not_found'})
    return { content:unpack(row.payload, account), locked:row.locked }
  })
  app.post('/draft/save', {bodyLimit: 9 * 1024 * 1024}, async (req,reply) => {
    if (!imap.configured) return reply.code(503).send({error:'mail_not_configured'})
    const parsed = save.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({error:'invalid_draft'})
    const { account, item } = parsed.data
    const userId = req.authUser!.id
    const owned = await db.mailAccount.findFirst({where:{id:account, userId},select:{id:true}})
    if (!owned) return reply.code(404).send({error:'not_found'})
    const payload = encryptSecret(JSON.stringify({account, content:parsed.data.content}))!
    const {to,subject} = parsed.data.content
    const preview = encryptSecret(JSON.stringify({to,subject}))!
    if (!isEncrypted(preview) || !isEncrypted(payload)) return reply.code(503).send({error:'mail_not_configured'})
    if (!item) {
      if (await db.mailDraft.count({where:{account:{userId}}}) >= 30) return reply.code(409).send({error:'draft_limit'})
      return db.mailDraft.create({data:{accountId:account,payload,preview},select:fields})
    }
    const result = await db.mailDraft.updateMany({
      where:{id:item.draft,accountId:account,revision:item.revision,locked:false},
      data:{payload,preview,revision:{increment:1}},
    })
    if (!result.count) return reply.code(409).send({error:'draft_changed'})
    return {id:item.draft,revision:item.revision+1}
  })
  app.post('/draft/delete', async (req,reply) => {
    const { account,draft,revision } = ref.parse(req.body)
    const {count} = await db.mailDraft.deleteMany({
      where:{id:draft,accountId:account,account:{userId:req.authUser!.id},revision},
    })
    if (!count) return reply.code(409).send({error:'draft_changed'})
    return reply.code(204).send()
  })
  app.post('/send', {config:{rateLimit:{max:10,timeWindow:'1 minute'}}}, async (req,reply) => {
    const input = send.safeParse(req.body)
    if (!input.success) return reply.code(400).send({error:'invalid_recipient'})
    const { account,draft,revision,confirmTo } = input.data
    const where = {id:draft,accountId:account,revision,locked:false,account:{userId:req.authUser!.id}}
    const row = await db.mailDraft.findFirst({where,include:{account:true}})
    if (!row) return reply.code(409).send({error:'draft_changed'})
    if (!row.account.canSend) return reply.code(403).send({error:'mail_readonly'})
    const mail = unpack(row.payload,account)
    if (mail.to !== confirmTo || (!mail.text.trim() && !mail.files.length)) return reply.code(400).send({error:'invalid_recipient'})
    let deliver: () => Promise<void>
    try {
      const transport = nodemailer.createTransport({streamTransport:true,buffer:true,newline:'windows'})
      const {message} = await transport.sendMail({
        from: {name:'',address:row.account.address}, to:{name:'',address:confirmTo},
        subject:mail.subject, text:mail.text, inReplyTo:mail.inReplyTo, references:mail.inReplyTo,
        disableFileAccess:true, disableUrlAccess:true,
        attachments:mail.files.map(f => ({ filename:f.name, content:Buffer.from(f.data,'base64') })),
      })
      if (!Buffer.isBuffer(message)) throw Error('MIME encoding failed')
      if (row.account.provider === 'gmail') {
        const access = await gmail.accessToken(row.account)
        deliver = () => gmail.send(access,message)
      } else {
        const submit = await imap.sender(row.account)
        deliver = () => submit(confirmTo,message)
      }
    } catch {
      return reply.code(502).send({error:'mail_unavailable'})
    }
    // Claim the exact confirmed revision once, before crossing the network boundary.
    const claim = await db.mailDraft.updateMany({where,data:{locked:true,revision:{increment:1}}})
    if (!claim.count) return reply.code(409).send({error:'draft_changed'})
    try {
      await deliver()
    } catch {
      // Delivery may have succeeded before a timeout. Do not retry the same draft.
      return reply.code(502).send({error:'delivery_unknown'})
    }
    await db.mailDraft.deleteMany({where:{id:draft,accountId:account,locked:true}})
    return {sent:true}
  })
}

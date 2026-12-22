import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { ImapFlow, type FetchMessageObject } from 'imapflow'
import ipaddr from 'ipaddr.js'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { z } from 'zod'
import { config } from '../../config/index.js'
import { decryptSecret, encryptSecret, isEncrypted } from '../../lib/crypto.js'
import type { listSchema, readSchema } from './gmail.js'

export const configured = !!config.ENCRYPTION_KEY && config.ENCRYPTION_KEY !== 'changeme_encryption_key_min_16_chars'
export const presets = {
  yandex: { imap: 'imap.yandex.ru', smtp: 'smtp.yandex.ru', port: 465 },
  mailru: { imap: 'imap.mail.ru', smtp: 'smtp.mail.ru', port: 465 },
} as const

const domain = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
  .refine(host => !isIP(host) && !/(^|\.)(localhost|local|internal|home|lan|test|invalid)$/.test(host))
const settings = z.object({
  address: z.string().trim().toLowerCase().email().max(254),
  login: z.string().trim().min(1).max(254).regex(/^[^\r\n\0]+$/),
  password: z.string().min(1).max(1024).regex(/^[^\r\n\0]+$/),
  imap: domain, smtp: domain, port: z.union([z.literal(465), z.literal(587)]),
})
export const connectSchema = settings.extend({ preset: z.enum(['yandex', 'mailru', 'custom']) })
  .transform(({ preset, ...data }) => preset === 'custom' ? data : { ...data, ...presets[preset] })
type Settings = z.infer<typeof settings>
type Account = { userId: string, address: string, credentials: string }
type Query = z.infer<typeof listSchema> | z.infer<typeof readSchema>
const limit = 12 * 1024 * 1024

// Pin the checked address for the socket, retaining the original name for TLS.
export async function publicAddress(host: string) {
  const records = await lookup(domain.parse(host), { all: true })
  if (!records.length || records.some(r => ipaddr.parse(r.address).range() !== 'unicast')) {
    throw Error('Invalid mail server')
  }
  return (records.find(r => r.family === 4) ?? records[0]).address
}

function tls(servername: string) {
  return { servername, minVersion: 'TLSv1.2' as const, rejectUnauthorized: true }
}

async function withMailbox<T>(data: Settings, run: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: await publicAddress(data.imap), port: 993, secure: true,
    servername: data.imap, tls: tls(data.imap), auth: { user: data.login, pass: data.password },
    logger: false, disableAutoIdle: true, disableCompression: true, connectionTimeout: 10000,
    greetingTimeout: 10000, socketTimeout: 20000, maxLiteralSize: limit, maxResponseSize: limit + 65536,
  })
  client.on('error', () => client.close())
  const deadline = setTimeout(() => client.close(), 35000)
  try {
    await client.connect()
    return await run(client)
  } finally {
    clearTimeout(deadline)
    client.close()
  }
}

async function smtp(data: Settings) {
  const options = {
    host: await publicAddress(data.smtp), port: data.port, secure: data.port === 465,
    requireTLS: data.port === 587, tls: tls(data.smtp), forceAuth: true,
    auth: { user: data.login, pass: data.password },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
  }
  return nodemailer.createTransport(options)
}

async function verifySmtp(data: Settings) {
  const transport = await smtp(data)
  try {
    await transport.verify()
  } finally {
    transport.close()
  }
}

export async function connect(owner: string, data: Settings) {
  if (!configured) throw Error('Encryption required')
  try {
    await withMailbox(data, client => client.mailboxOpen('INBOX', { readOnly: true }))
  } catch {
    return { error: 'imap_failed' } as const
  }
  try {
    await verifySmtp(data)
  } catch {
    return { error: 'smtp_failed' } as const
  }
  const credentials = encryptSecret(JSON.stringify({ owner, ...data }))!
  if (!isEncrypted(credentials)) throw Error('Encryption required')
  return { credentials } as const
}

function summary(row: FetchMessageObject, prefix: string) {
  const format = (addresses?: { name?: string, address?: string }[]) => addresses?.map(a =>
    a.name ? a.name + (a.address ? ' <' + a.address + '>' : '') : a.address).join(', ').slice(0, 500) ?? ''
  return {
    id: prefix + row.uid, subject: row.envelope?.subject?.slice(0, 500) ?? '',
    from: format(row.envelope?.from), to: format(row.envelope?.to),
    time: new Date(row.internalDate ?? row.envelope?.date ?? 0).getTime(),
    unread: !row.flags?.has('\\Seen'),
  }
}

const fields = { uid: true, flags: true, envelope: true, internalDate: true }
const key = /^(INBOX|SENT|DRAFT|STARRED)_(\d{1,20})_([1-9]\d{0,9})$/

export async function mailboxRequest(client: ImapFlow, query: Query) {
  const match = 'message' in query ? key.exec(query.message) : null
  const folder = 'folder' in query ? query.folder : match?.[1]
  if (!folder) throw Error('Invalid message')
  let path = 'INBOX'
  if (folder === 'SENT' || folder === 'DRAFT') {
    const use = folder === 'SENT' ? '\\Sent' : '\\Drafts'
    const boxes = await client.list()
    const box = boxes.find(b => b.specialUse === use || b.flags.has(use))
    if (!box) {
      if (match) throw Error('Folder missing')
      return { messages: [], next: null }
    }
    path = box.path
  }
  const box = await client.mailboxOpen(path, { readOnly: true })
  const prefix = folder + '_' + box.uidValidity + '_'
  if ('message' in query) {
    if (!query.message.startsWith(prefix)) throw Error('Stale message')
    const uid = match![3]
    const meta = await client.fetchOne(uid, { ...fields, size: true }, { uid: true })
    if (!meta || meta.uid !== Number(uid) || (meta.size ?? 0) > limit) throw Error('Unavailable message')
    const raw = await client.fetchOne(uid, { source: true }, { uid: true })
    if (!raw || !raw.source || raw.source.length > limit) throw Error('Missing message')
    const parsed = await simpleParser(raw.source, { skipImageLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: 500000 })
    if (query.file !== undefined) {
      const attachment = parsed.attachments[query.file]
      if (!attachment || attachment.size > 8 * 1024 * 1024) throw Error('Attachment unavailable')
      return { data: attachment.content.toString('base64') }
    }
    const attachments = parsed.attachments.map(a => ({ name: a.filename || 'file', size: a.size }))
    const body = parsed.text ?? ''
    return { ...summary(meta, prefix), attachments, replyTo: parsed.replyTo?.value[0]?.address || parsed.from?.value[0]?.address,
      messageId: parsed.messageId, body: body.slice(0, 200000), truncated: body.length > 200000 }
  }
  const page = query.page && key.exec(query.page)
  if (query.page && (!page || !query.page.startsWith(prefix))) throw Error('Stale page')
  if (!box.exists) return { messages: [], next: null }
  const results = await client.search({
    ...(query.q ? { text: query.q } : { all: true }),
    ...(folder === 'STARRED' ? { flagged: true } : {}),
    deleted: false,
    ...(page ? { uid: '1:' + page[3] } : {}),
  }, { uid: true })
  if (!results) throw Error('Search failed')
  const ids = results.sort((a,b) => b-a).slice(0, 13)
  if (!ids.length) return { messages: [], next: null }
  const rows = await client.fetchAll(ids.slice(0,12), fields, { uid: true })
  return {
    messages: rows.sort((a,b) => b.uid-a.uid).map(row => summary(row, prefix)),
    next: ids.length > 12 ? prefix + ids[12] : null,
  }
}

function credentials(account: Account) {
  if (!configured || !isEncrypted(account.credentials)) throw Error('Connection unavailable')
  const saved = JSON.parse(decryptSecret(account.credentials)!)
  if (saved.owner !== account.userId || saved.address !== account.address) throw Error('Account mismatch')
  return settings.parse(saved)
}

export async function request(account: Account, query: Query) {
  return withMailbox(credentials(account), client => mailboxRequest(client, query))
}

export async function sender(account: Account) {
  const transport = await smtp(credentials(account))
  return async (to: string, raw: Buffer) => {
    try {
      const result = await transport.sendMail({ envelope: { from: account.address, to: [to] }, raw })
      if (!result.accepted?.length) throw Error('Not accepted')
    } finally {
      transport.close()
    }
  }
}

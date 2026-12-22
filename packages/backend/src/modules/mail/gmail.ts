import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { config } from '../../config/index.js'
import { encryptSecret, decryptSecret, isEncrypted } from '../../lib/crypto.js'

const sendScope = 'https://www.googleapis.com/auth/gmail.send'
const scope = 'https://www.googleapis.com/auth/gmail.readonly'
const client_id = config.GMAIL_CLIENT_ID
const client_secret = config.GMAIL_CLIENT_SECRET
const origin = config.APP_URL && new URL(config.APP_URL).origin
const redirect_uri = origin + '/mail'
export const configured = Boolean(client_id && client_secret && config.ENCRYPTION_KEY &&
  config.ENCRYPTION_KEY !== 'changeme_encryption_key_min_16_chars' &&
  (origin?.startsWith('https://') || origin?.startsWith('http://localhost:')))

export function authorize(owner: string, send = false) {
  const verifier = randomBytes(48).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const params = new URLSearchParams({
    client_id: client_id!, redirect_uri, response_type: 'code', scope: send ? scope + ' ' + sendScope : scope, state,
    access_type: 'offline', prompt: 'select_account consent', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  const proof = encryptSecret(JSON.stringify({ owner, verifier, state, send, until: Date.now() + 600000 }))
  return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params, proof, state }
}

async function google(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) })
  if (!res.ok || !res.body) throw Error('Gmail unavailable')
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > 12 * 1024 * 1024) {
      await reader.cancel()
      throw Error('Message too large')
    }
    chunks.push(value)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function token(params: Record<string,string>) {
  const data = await google('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ client_id: client_id!, client_secret: client_secret!, ...params }),
  })
  return z.object({ access_token: z.string().min(1), scope: z.string().optional(), refresh_token: z.string().min(1).optional() }).parse(data)
}

function gmail(access: string, path: string) {
  return google('https://gmail.googleapis.com/gmail/v1/users/me/' + path, { headers: { Authorization: 'Bearer ' + access } })
}

export async function connect(owner: string, code: string, state: string, proof: string) {
  if (!isEncrypted(proof)) throw Error('Invalid proof')
  const claim = JSON.parse(decryptSecret(proof)!)
  if (claim.owner !== owner || claim.state !== state || !(claim.until > Date.now())) throw Error('Invalid state')
  const result = await token({ code, redirect_uri, grant_type: 'authorization_code', code_verifier: claim.verifier })
  if (!result.refresh_token) throw Error('Reconnect required')
  const profile = await gmail(result.access_token, 'profile')
  const address = z.string().email().parse(profile.emailAddress).toLowerCase()
  const credentials = encryptSecret(JSON.stringify({ owner, address, refresh: result.refresh_token }))!
  if (!isEncrypted(credentials)) throw Error('Encryption required')
  const canSend = claim.send === true && !!result.scope?.split(' ').includes(sendScope)
  return { address, credentials, canSend }
}

export async function accessToken(account: { userId: string, address: string, credentials: string }) {
  if (!isEncrypted(account.credentials)) throw Error('Encryption required')
  const saved = JSON.parse(decryptSecret(account.credentials)!)
  if (saved.owner !== account.userId || saved.address !== account.address || !saved.refresh) throw Error('Account mismatch')
  return (await token({ grant_type: 'refresh_token', refresh_token: saved.refresh })).access_token
}

export async function send(access: string, raw: Buffer) {
  const response = await google('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: raw.toString('base64url') }),
  })
  if (!response.id) throw Error('Unconfirmed')
}

type Part = {
  mimeType?: string, filename?: string, body?: { data?: string, size?: number, attachmentId?: string }, parts?: Part[],
  headers?: { name: string, value: string }[]
}

function summary(message: { id: string, payload?: Part, internalDate: string, labelIds?: string[] }) {
  const header = (key: string) => message.payload?.headers?.find(h => h.name.toLowerCase() === key)?.value?.slice(0, 500) ?? ''
  return { id: message.id, from: header('from'), to: header('to'), subject: header('subject'),
    time: Number(message.internalDate), unread: message.labelIds?.includes('UNREAD') ?? false }
}

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
export const listSchema = z.object({
  account: id, folder: z.enum(['INBOX', 'SENT', 'STARRED', 'DRAFT']),
  q: z.string().max(300).default(''), page: z.string().max(1024).optional(),
})
export const readSchema = z.object({ account: id, message: id, file: z.number().int().min(0).max(999).optional() })

export async function list(access: string, query: z.infer<typeof listSchema>) {
  const params = new URLSearchParams({ labelIds: query.folder, maxResults: '12' })
  if (query.q) params.set('q', query.q)
  if (query.page) params.set('pageToken', query.page)
  const data = await gmail(access, 'messages?' + params)
  const ids = z.array(z.object({ id })).max(12).parse(data.messages ?? [])
  const messages = []
  for (let i = 0; i < ids.length; i += 4) {
    const batch = await Promise.all(ids.slice(i, i+4).map(async row =>
      summary(await gmail(access, 'messages/' + row.id + '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject'))))
    messages.push(...batch)
  }
  return { messages, next: data.nextPageToken ?? null }
}

export async function read(access: string, message: string, file?: number) {
  const data = await gmail(access, 'messages/' + message + '?format=full')
  const text: string[] = []
  const html: string[] = []
  const files: Part[] = []
  function visit(part: Part, depth: number) {
    if (part.filename && part.body) files.push(part)
    if (depth > 15 || part.filename || part.mimeType === 'message/rfc822') return
    if (part.body?.data && ['text/plain', 'text/html'].includes(part.mimeType ?? '')) {
      const target = part.mimeType === 'text/plain' ? text : html
      target.push(Buffer.from(part.body.data, 'base64url').toString('utf8'))
    }
    for (const child of part.parts ?? []) visit(child, depth+1)
  }
  visit(data.payload, 0)
  if (file !== undefined) {
    const part = files[file]?.body
    if (!part || (part.size ?? 0) > 8 * 1024 * 1024) throw Error('Attachment unavailable')
    const payload = part.attachmentId
      ? await gmail(access, 'messages/' + message + '/attachments/' + encodeURIComponent(part.attachmentId))
      : part
    return { data: Buffer.from(payload.data, 'base64url').toString('base64') }
  }
  const attachments = files.map(p => ({ name: p.filename, size: p.body?.size ?? 0 }))
  const header = (name: string) => (data.payload as Part).headers?.find(h => h.name.toLowerCase() === name)?.value
  // The UI renders this as a text node only. Never embed sender markup or load remote images.
  const plain = text.join('\n').trim()
  const markup = plain ? '' : html.join('\n')
  const body = plain || markup.slice(0, 500000)
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div)\b[^>]*>/gi, '\n').replace(/<[^<>]*>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&').trim()
  return { ...summary(data), attachments, replyTo: header('reply-to') || header('from'),
    messageId: header('message-id'), body: body.slice(0, 200000), truncated: markup.length > 500000 || body.length > 200000 }
}

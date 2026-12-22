// Only run against a disposable local DB with the schema applied.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import Fastify from 'fastify'
import { PrismaClient } from '@prisma/client'

async function main() {
  const url = new URL(process.env.MAIL_TEST_DATABASE_URL ?? 'http://invalid')
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && /^\/sinout_mail_test_\w+$/.test(url.pathname))
  Object.assign(process.env, {
    DATABASE_URL: url.href, MEILI_KEY: 'test', MINIO_PASSWORD: 'test', JWT_SECRET: 'x'.repeat(36),
    APP_URL: 'https://example.invalid', ENCRYPTION_KEY: 'isolated-test-key-123', GMAIL_CLIENT_ID: 'test-id', GMAIL_CLIENT_SECRET: 'test-secret',
  })
  const db = new PrismaClient()
  const app = Fastify()
  const { mailRoutes } = await import('../packages/backend/src/modules/mail/mail.routes.js')
  const original = globalThis.fetch
  const requested: string[] = []
  const deliveries: Buffer[] = []
  let failDelivery = false
  let challenge = ''
  let email = 'one@example.invalid'
  globalThis.fetch = async (input, init) => {
    const uri = new URL(String(input))
    requested.push(uri.pathname)
    if (uri.href === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(String(init?.body))
      if (params.has('code')) {
        assert.equal(params.get('redirect_uri'), 'https://example.invalid/mail')
        assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url'), challenge)
      } else assert.equal(params.get('refresh_token'), 'fake-refresh')
      return Response.json({ access_token: 'fake-access', refresh_token: 'fake-refresh', scope:'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly' })
    }
    assert.equal(uri.origin, 'https://gmail.googleapis.com')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake-access')
    if (uri.pathname.endsWith('/messages/send')) {
      assert.equal(init?.method,'POST')
      deliveries.push(Buffer.from(JSON.parse(String(init.body)).raw, 'base64url'))
      if (failDelivery) throw Error('timeout')
      return Response.json({id:'sent'})
    }
    if (uri.pathname.endsWith('/profile')) return Response.json({ emailAddress: email })
    if (uri.pathname.endsWith('/messages')) {
      assert.equal(uri.searchParams.get('labelIds'), 'INBOX')
      assert.equal(uri.searchParams.get('q'), 'a & b')
      return Response.json({ messages: [{ id: 'abc' }], nextPageToken: 'next' })
    }
    assert.ok(uri.pathname.endsWith('/messages/abc'))
    const part = (mimeType: string, text: string) => ({ mimeType, body: { data: Buffer.from(text).toString('base64url') } })
    return Response.json({ id: 'abc', internalDate: '1700000000000', labelIds: ['UNREAD'], payload: {
      headers: [{ name: 'Subject', value: 'Example' }],
      parts: [part('text/html', '<img src="https://invalid/">'), part('text/plain', 'Тэст'), { ...part('text/plain', 'private'), filename: 'ignored.txt' }],
    } })
  }
  try {
    const users = await Promise.all(['a','b'].map(name => db.user.create({
      data: { name, email: name + '@example.invalid', passwordHash: 'dummy' },
    })))
    app.addHook('preHandler', async req => {
      req.authVia = req.headers.api ? 'apikey' : 'jwt'
      req.authUser = users[Number(req.headers.user)] as unknown as typeof req.authUser
    })
    await app.register(r => mailRoutes(r, db))
    const send = async (path: string, payload = {}, user = 0, api = false, status = 200) => {
      const res = await app.inject({ method: 'POST', url: '/' + path, payload,
        headers: { authorization: 'Bearer fake', user: String(user), ...(api ? {api: '1'} : {}) } })
      assert.equal(res.statusCode, status, path)
      assert.match(String(res.headers['cache-control']), /no-store/)
      assert.doesNotMatch(res.body, /fake-refresh|fake-access|test-secret|credentials/)
      return res.body ? res.json() : null
    }
    const attach = async (allow = false) => {
      const { url, state, proof } = await send('gmail/start',{send:allow})
      const params = new URL(url).searchParams
      assert.equal(params.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly'+(allow?' https://www.googleapis.com/auth/gmail.send':''))
      challenge = params.get('code_challenge')!
      const callback = { state, proof, code: 'test' }
      await send('gmail/finish', callback, 1, false, 400)
      await send('gmail/finish', { ...callback, state:'wrong' }, 0, false, 400)
      return send('gmail/finish', callback)
    }
    const { id: account } = await attach()
    assert.equal((await attach()).id, account)
    email = 'two@example.invalid'
    await attach()
    assert.equal((await send('accounts')).accounts.length, 2)
    const saved = await db.mailAccount.findUniqueOrThrow({ where: { id: account } })
    assert.match(saved.credentials, /^enc:v1:/)
    assert.ok(!saved.credentials.includes('fake-refresh'))
    assert.equal((await send('accounts', {}, 1)).accounts.length, 0)
    const count = requested.length
    await send('accounts', {}, 0, true, 403)
    await send('read', { account, message: 'abc' }, 1, false, 404)
    await send('disconnect', { account }, 1, false, 204)
    assert.equal(requested.length, count)
    const list = await send('list', { account, folder: 'INBOX', q: 'a & b' })
    assert.equal(list.next, 'next')
    assert.equal(list.messages[0].subject, 'Example')
    assert.equal(list.messages[0].unread, true)
    assert.equal((await send('read', { account, message: 'abc' })).body, 'Тэст')
    assert.equal(Buffer.from((await send('read',{account,message:'abc',file:0})).data,'base64').toString(),'private')
    const content = {to:'recipient@example.invalid', subject:'Draft test', text:'Тэст', inReplyTo:'<a@example.invalid>',
      files:[{name:'test.txt',data:Buffer.from('sample').toString('base64')}]}
    const draft = await send('draft/save',{account,content})
    const ref = {account,draft:draft.id,revision:draft.revision}
    const delivery = {...ref,confirm:true,confirmTo:content.to}
    await send('send',delivery,0,false,403)
    await send('send',delivery,0,true,403)
    await send('draft/open',ref,1,false,404)
    assert.equal((await send('drafts',{account},1)).length,0)
    assert.equal((await send('drafts',{account}))[0].subject,content.subject)
    assert.deepEqual((await send('draft/open',ref)).content,content)
    const encrypted = await db.mailDraft.findUniqueOrThrow({where:{id:draft.id}})
    assert.ok([encrypted.payload,encrypted.preview].every(s => s.startsWith('enc:v1:') && !s.includes('Draft test')))
    email = 'one@example.invalid'
    assert.equal((await attach(true)).canSend,true)
    await send('send',{...delivery,confirm:false},0,false,400)
    await send('send',{...delivery,confirmTo:'wrong@example.invalid'},0,false,400)
    await send('draft/save',{account,content:{...content,subject:'one\r\nBcc: bad'}},0,false,400)
    const updated = await send('draft/save',{account,item:ref,content})
    await send('send',delivery,0,false,409)
    delivery.revision = updated.revision
    const attempts = await Promise.all([1,2].map(()=>app.inject({method:'POST',url:'/send',payload:delivery,headers:{authorization:'Bearer fake',user:'0'}})))
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409])
    assert.equal(deliveries.length,1)
    const { simpleParser } = await import('mailparser')
    const mime = await simpleParser(deliveries[0])
    assert.equal(mime.from?.value[0].address,email)
    assert.equal(mime.inReplyTo,content.inReplyTo)
    assert.equal(mime.attachments[0].content.toString(),'sample')
    assert.equal(mime.text?.trim(),content.text)
    const uncertain = await send('draft/save',{account,content})
    const second = {...delivery,draft:uncertain.id,revision:uncertain.revision}
    failDelivery = true
    await send('send',second,0,false,502)
    await send('send',second,0,false,409)
    assert.equal(deliveries.length,2)
    assert.ok((await send('drafts',{account}))[0].locked)
    console.log('PASS attachments, draft isolation, revisions, confirmation, MIME, concurrent send and timeout')
    await send('disconnect', { account }, 0, false, 204)
    await send('read', { account, message: 'abc' }, 0, false, 404)
    assert.equal((await send('accounts')).accounts.length, 1)
    const setup = await send('accounts')
    assert.equal(setup.imapConfigured, true)
    assert.equal(setup.presets.mailru.imap, 'imap.mail.ru')
    const form = { preset: 'custom', imap: '127.0.0.1', smtp: 'smtp.example.com', port: 465,
      address:'test@example.invalid', login:'test', password:'test-pass' }
    await send('imap/connect', form, 0, true, 403)
    assert.equal((await send('imap/connect', form, 0, false, 400)).error, 'invalid_settings')
    await send('imap/connect', { ...form, imap:'imap.example.com', port:25 }, 0, false, 400)
    assert.equal((await send('accounts')).accounts.length, 1)
    const stored = await db.mailAccount.create({data:{
      userId: users[0].id, provider:'imap', address:form.address, credentials:saved.credentials,
    }})
    await send('list', { account:stored.id, folder:'INBOX' }, 1, false, 404)
    await send('read', { account:stored.id, message:'INBOX_1_2' }, 0, false, 502)
    await send('disconnect', {account:stored.id}, 1, false, 204)
    assert.equal((await send('accounts')).accounts.length, 2)
    await send('disconnect', {account:stored.id}, 0, false, 204)
    assert.equal((await send('accounts')).accounts.length, 1)
    console.log('PASS IMAP form validation, session guard, encrypted account binding and isolation')
    console.log('PASS Gmail mock OAuth, multiple accounts, encrypted storage, owner isolation, search, text and disconnect')
  } finally {
    globalThis.fetch = original
    await app.close()
    await db.$disconnect()
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })

// Run in a separate process. Use a temporary self-signed certificate for
// imap.example.com and smtp.example.com in TEST_MAIL_CERT and TEST_MAIL_KEY (PEM).
import test from 'node:test'
import assert from 'node:assert/strict'
import tls from 'node:tls'
import net from 'node:net'
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import { once } from 'node:events'
import { createRequire } from 'node:module'

Object.assign(process.env, { DATABASE_URL:'postgresql://127.0.0.1/test', MEILI_KEY:'test',
  MINIO_PASSWORD:'test', JWT_SECRET:'x'.repeat(36), ENCRYPTION_KEY:'isolated-test-key-123' })
const require = createRequire(import.meta.url)
const { connect, request, sender, publicAddress, connectSchema, mailboxRequest } = require('../packages/backend/src/modules/mail/imap.ts')
const input = { address:'user@example.com', login:'user', password:'test-only', imap:'imap.example.com',
  smtp:'smtp.example.com', port:465, preset:'custom' }

test('presets override host values and local destinations are rejected', async t => {
  assert.equal(connectSchema.parse({...input,preset:'yandex'}).imap,'imap.yandex.ru')
  assert.equal(connectSchema.parse({...input,preset:'mailru'}).smtp,'smtp.mail.ru')
  for (const host of ['localhost','127.0.0.1','[::1]','server.local','user:pass@domain.com']) {
    assert.equal(connectSchema.safeParse({...input,imap:host}).success,false)
  }
  for (const address of ['::1','::ffff:127.0.0.1','192.168.1.2','169.254.169.254','10.0.0.1']) {
    const mock = t.mock.method(dns,'lookup', async () => [{address:'8.8.8.8',family:4},{address,family:net.isIP(address)}])
    syncBuiltinESMExports()
    await assert.rejects(publicAddress(input.imap), /Invalid mail server/)
    mock.mock.restore()
    syncBuiltinESMExports()
  }
})

test('encrypted IMAP + SMTP verification and reading through real TLS sockets', {
  timeout: 18000, skip: !process.env.TEST_MAIL_CERT,
}, async t => {
  const cert = process.env.TEST_MAIL_CERT
  const key = process.env.TEST_MAIL_KEY
  const commands = []
  let fail = false
  const body = [
    'Subject: Test','MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="part"','',
    '--part','Content-Type: text/plain; charset=utf-8','','Test message',
    '--part','Content-Type: text/plain','Content-Disposition: attachment; filename="file.txt"',
    'Content-Transfer-Encoding: base64','','YWJj','--part--','',
  ].join('\r\n')
  const serve = async (greeting, handler) => {
    const server = tls.createServer({ key, cert }, socket => {
      socket.on('error', () => {})
      socket.write(greeting + '\r\n')
      let buffer = ''
      socket.on('data', chunk => {
        buffer += chunk.toString()
        while (buffer.includes('\r\n')) {
          const line = buffer.slice(0,buffer.indexOf('\r\n'))
          buffer = buffer.slice(line.length + 2)
          commands.push(line)
          const response = handler(line)
          if (response !== undefined) socket.write(response + '\r\n')
        }
      })
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(() => server.close())
    return server.address().port
  }
  let inData = false
  const smtp = await serve('220 local ESMTP', line => {
    if (inData) {
      if (line !== '.') return
      inData = false
      return '250 received'
    }
    if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) return '250 OK'
    if (line === 'DATA') { inData = true; return '354 send data' }
    if (line.startsWith('EHLO')) return '250-local\r\n250 AUTH PLAIN'
    if (line.startsWith('AUTH')) return fail ? '535 Authentication failed' : '235 Authenticated'
    return '221 Bye'
  })
  const imap = await serve('* OK IMAP server', line => {
    const [tag,cmd] = line.split(' ')
    const done = tag + ' OK completed'
    if (cmd === 'CAPABILITY') return '* CAPABILITY IMAP4rev1\r\n' + done
    if (cmd === 'LIST') return '* LIST (\\HasNoChildren) "/" "INBOX"\r\n' + done
    if (cmd === 'EXAMINE') return '* 1 EXISTS\r\n* OK [UIDVALIDITY 42] UIDs valid\r\n' + tag + ' OK [READ-ONLY] opened'
    if (line.includes('UID SEARCH')) return '* SEARCH 12\r\n' + done
    if (line.includes('UID FETCH')) {
      const data = line.includes('BODY.PEEK') ? 'BODY[] {' + body.length + '}\r\n' + body :
        'FLAGS () INTERNALDATE "21-Dec-2026 10:00:00 +0000" RFC822.SIZE ' + body.length
      return '* 1 FETCH (UID 12 ' + data + ')\r\n' + done
    }
    return done
  })
  t.mock.method(dns, 'lookup', async () => [{address:'8.8.8.8',family:4}])
  // STARTTLS is mandatory on 587. A failed upgrade must not send credentials.
  let refuseUpgrade = false
  const submission = net.createServer(socket => {
    socket.on('error', () => {})
    socket.write('220 local ESMTP\r\n')
    socket.on('data', function handshake(bytes) {
      const line = bytes.toString().trim()
      commands.push(line)
      if (line.startsWith('EHLO')) socket.write('250-local\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n')
      if (line === 'STARTTLS') {
        if (refuseUpgrade) return socket.end('454 TLS unavailable\r\n')
        socket.off('data', handshake)
        socket.write('220 upgrade\r\n')
        const secured = new tls.TLSSocket(socket, { isServer:true, secureContext:tls.createSecureContext({key,cert}) })
        secured.on('error', () => {})
        secured.on('data', data => {
          const cmd = data.toString().trim()
          commands.push(cmd)
          if (cmd.startsWith('EHLO')) secured.write('250-local\r\n250 AUTH PLAIN\r\n')
          else if (cmd.startsWith('AUTH PLAIN')) secured.write('235 Authenticated\r\n')
          else secured.end('221 Bye\r\n')
        })
      }
    })
  })
  submission.listen(0, '127.0.0.1')
  await once(submission, 'listening')
  t.after(() => submission.close())
  const plain = net.connect
  t.mock.method(net, 'connect', (options, callback) => {
    assert.equal(options.port,587)
    assert.equal(options.host,'8.8.8.8')
    return plain({ ...options, host:'127.0.0.1', port:submission.address().port }, callback)
  })
  const original = tls.connect
  t.mock.method(tls, 'connect', (options, callback) => {
    assert.equal(options.host, '8.8.8.8')
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(options.servername, options.port === 993 ? input.imap : input.smtp)
    if (options.socket) return original({ ...options, ca: cert }, callback)
    return original({ ...options, ca: cert, host: '127.0.0.1', port: options.port === 993 ? imap : smtp }, callback)
  })
  syncBuiltinESMExports()
  const data = connectSchema.parse(input)
  const result = await connect('owner', data)
  assert.ok(result.credentials?.startsWith('enc:v1:'), result.error)
  const account = {userId:'owner',address:data.address,credentials:result.credentials}
  const list = await request(account, {folder:'INBOX',q:''})
  assert.equal(list.messages[0].id,'INBOX_42_12')
  const message = await request(account, {message:list.messages[0].id})
  assert.equal(message.body.trim(),'Test message')
  assert.deepEqual(message.attachments,[{name:'file.txt',size:3}])
  const attachment = await request(account,{message:list.messages[0].id,file:0})
  assert.equal(attachment.data,'YWJj')
  await assert.rejects(request(account,{message:'INBOX_99_12'}),/Stale/)
  await assert.rejects(request({...account,userId:'other'},{message:'INBOX_42_12'}),/mismatch/)
  const upgraded = await connect('owner', { ...data, port:587 })
  assert.ok(upgraded.credentials?.startsWith('enc:v1:'), upgraded.error)
  refuseUpgrade = true
  const authCount = () => commands.filter(c => c.startsWith('AUTH ')).length
  const accepted = authCount()
  assert.equal((await connect('owner', { ...data, port:587 })).error, 'smtp_failed')
  assert.equal(authCount(), accepted)
  fail = true
  assert.equal((await connect('owner', data)).error,'smtp_failed')
  assert.ok(commands.some(c=>c.includes('EXAMINE')))
  assert.ok(commands.some(c=>c.includes('BODY.PEEK')))
  assert.ok(commands.some(c=>c.startsWith('AUTH PLAIN')))
  assert.ok(!commands.some(c=>/MAIL FROM|RCPT TO|^DATA| SELECT | STORE /.test(c)))
  fail = false
  const submit = await sender(account)
  await submit('target@example.invalid',Buffer.from('Subject: Test\r\n\r\nSynthetic mail\r\n'))
  assert.equal(commands.filter(c=>c==='DATA').length,1)
  assert.ok(commands.includes('RCPT TO:<target@example.invalid>'))
  assert.ok(commands.includes('Synthetic mail'))
})

test('folder mapping, search, paging and message limits', async () => {
  const paths = []
  const client = {
    list: async () => [{ specialUse:'\\Sent', path:'Enviados', flags:new Set() }],
    mailboxOpen: async (path, options) => {
      paths.push(path)
      assert.equal(options.readOnly, true)
      return { exists:24, uidValidity:345n }
    },
    search: async (query, options) => {
      assert.equal(query.deleted,false)
      assert.equal(options.uid,true)
      if (query.flagged) {
        assert.equal(query.text,'test')
        return [4]
      }
      const max = query.uid ? Number(query.uid.split(':')[1]) : 24
      return Array.from({length:max}, (_,i) => i+1)
    },
    fetchAll: async ids => ids.map(uid => ({uid, flags:new Set(['\\Seen'])})),
    fetchOne: async uid => ({uid:Number(uid), size:14*1024*1024}),
  }
  const first = await mailboxRequest(client,{folder:'SENT'})
  assert.equal(first.messages.length,12)
  assert.equal(first.messages[0].id,'SENT_345_24')
  assert.equal(first.messages[0].unread,false)
  const second = await mailboxRequest(client,{folder:'SENT',page:first.next})
  assert.equal(second.messages[0].id,'SENT_345_12')
  assert.equal(second.next,null)
  assert.deepEqual(paths,['Enviados','Enviados'])
  const marked = await mailboxRequest(client,{folder:'STARRED',q:'test'})
  assert.equal(paths.at(-1),'INBOX')
  assert.equal(marked.messages[0].id,'STARRED_345_4')
  assert.deepEqual((await mailboxRequest(client,{folder:'DRAFT'})).messages,[])
  await assert.rejects(mailboxRequest(client,{message:'SENT_345_1'}),/Unavailable/)
  await assert.rejects(mailboxRequest(client,{folder:'SENT',page:'SENT_344_1'}),/Stale/)
})

// node --import tsx --test scripts/collab-access-test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Server } from '@hocuspocus/server'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { WebSocket } from 'ws'
import { pageAccessHooks } from '../packages/collab-server/src/page-access.js'
import { getProjectAccess } from '../packages/backend/src/lib/requireAccess.ts'

const auth = (hooks, connectionConfig = {}) => hooks.onAuthenticate({
  documentName: 'page', token: 'valid', connectionConfig,
})
function fixture(workspace, project) {
  const roles = { workspace_role: workspace, project_role: project }
  const hooks = pageAccessHooks({
    async query(sql, params) {
      assert.deepEqual(params, ['page', ['me']])
      assert.match(sql, /trashed_at IS NULL/)
      assert.match(sql, /is_deleted = false/)
      return { rows: [{ uid: 'me', ...roles }] }
    },
  }, token => token === 'valid' ? { id: 'me' } : null)
  const db = {
    project: { findUnique: async () => ({ workspaceId: 'ws' }) },
    workspaceMember: { findUnique: async () => workspace && { role: workspace } },
    projectMember: { findUnique: async () => project && { role: project } },
  }
  return { hooks, db, roles }
}

test('HTTP and collaborative access agree, including overlapping roles', async () => {
  for (const [ws, project, level] of [
    ['OWNER', null, 'write'], ['ADMIN', null, 'write'], ['MEMBER', 'VIEWER', 'write'],
    ['VIEWER', 'EDITOR', 'read'], [null, 'VIEWER', 'read'], [null, 'EDITOR', 'write'],
    [null, null, 'none'],
  ]) {
    const { db, hooks } = fixture(ws, project)
    assert.equal(await getProjectAccess(db, 'project', 'me', ['ws']), level)
    assert.equal(await getProjectAccess(db, 'project', 'me', ['other']), 'none')
    const config = {}
    if (level === 'none') await assert.rejects(auth(hooks), /Forbidden/)
    else {
      await auth(hooks, config)
      assert.equal(config.readOnly, level === 'read')
    }
  }
})

test('an editor losing permission cannot sync edits through an existing connection', async () => {
  for (const type of [1, 2]) {
    for (const role of ['VIEWER', null]) {
      const { hooks, roles } = fixture(null, 'EDITOR')
      const connection = {}
      const context = await auth(hooks, connection)
      const sync = () => hooks.beforeSync({ connection, context, document: { getConnections: () => [] }, documentName: 'page', type })
      await sync()
      roles.project_role = role
      await assert.rejects(sync(), /Forbidden/)
    }
  }
})

test('local WebSocket reports the granted scope and syncs editor content to a viewer', { timeout: 10000 }, async t => {
  const hooks = pageAccessHooks({
    async query(_sql, [, ids]) {
      return { rows: ids.map(uid => ({ uid, project_role: uid === 'writer' ? 'EDITOR' : 'VIEWER' })) }
    },
  }, id => ({ id }))
  const server = new Server({ ...hooks, port: 0, address: '127.0.0.1', quiet: true, stopOnSignals: false })
  await server.listen()
  const clients = []
  t.after(async () => {
    for (const client of clients) client.destroy()
    await server.destroy()
  })
  const open = token => new Promise((resolve, reject) => {
    const client = new HocuspocusProvider({
      url: 'ws://127.0.0.1:' + server.address.port, name: 'page', token,
      WebSocketPolyfill: WebSocket,
      onSynced: () => resolve(client),
      onAuthenticationFailed: () => reject(Error('authentication failed')),
    })
    clients.push(client)
  })
  const viewer = await open('reader')
  assert.equal(viewer.authorizedScope, 'readonly')
  const editor = await open('writer')
  assert.equal(editor.authorizedScope, 'read-write')
  const data = viewer.document.getMap('example')
  const received = new Promise(resolve => data.observe(() => resolve()))
  editor.document.getMap('example').set('title', 'shared')
  await received
  assert.equal(data.get('title'), 'shared')
})

test('revoked peers disconnect before the next update is applied', async () => {
  const closed = []
  const peers = ['revoked', 'viewer', 'demoted'].map(id => ({
    context: { user: { id } }, readOnly: id !== 'demoted', close: () => closed.push(id),
  }))
  const hooks = pageAccessHooks({
    async query(_sql, [, ids]) {
      assert.deepEqual(ids, ['writer', 'revoked', 'viewer', 'demoted'])
      return { rows: [
        { uid: 'writer', workspace_role: 'MEMBER' },
        { uid: 'viewer', project_role: 'VIEWER' },
        { uid: 'demoted', workspace_role: 'VIEWER' },
      ] }
    },
  })
  await hooks.beforeSync({
    documentName: 'page', document: { getConnections: () => peers }, type: 2,
    context: { user: { id: 'writer' } }, connection: { readOnly: false },
  })
  assert.deepEqual(closed, ['revoked', 'demoted'])
})

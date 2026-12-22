// Run after building mcp-server and SinoutXCode core. No credentials or database required.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

test('Code → MCP → collections: project scope, search, personal workspace', async t => {
  const root = mkdtempSync(join(tmpdir(), 'sinout-memory-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  Object.assign(process.env, {
    SINOUT_HOME: root, BACKEND_URL: 'https://backend.invalid', MCP_API_KEY: '', BACKEND_API_KEY: '',
  })
  const code = resolve(process.env.SINOUT_CODE_DIR || '../SinoutXCode')
  const { SinoutMemory, remoteMemoryKey } = await import(pathToFileURL(join(code, 'packages/core/dist/memory.js')))
  const { http } = await import('../packages/mcp-server/dist/client.js')
  const { registerAgentTools } = await import('../packages/mcp-server/dist/tools/agent.tools.js')
  const keys = ['a', 'b'].map(parent => {
    const folder = join(root, parent, 'shop')
    mkdirSync(folder, { recursive: true })
    return remoteMemoryKey(folder)
  })
  assert.notEqual(keys[0], keys[1])
  const rows = [{ id: 'private', data: { text: 'EACCES private-note' } }]
  let personal = true
  const reads = []
  const requests = []
  http.defaults.adapter = async config => {
    requests.push(config.url)
    const reply = data => ({ data, status: 200, statusText: 'OK', headers: {}, config })
    switch (config.url) {
      case '/workspaces/personal': return reply(personal ? { id: 'mine' } : null)
      case '/workspaces/mine/projects': return reply([{ id: 'mem', moduleId: 'memory' }])
      case '/projects/mem/collections': return reply([{ id: 'facts', key: 'facts' }])
      case '/collections/facts/records': {
        if (config.method === 'post') {
          const { data } = JSON.parse(config.data)
          const row = { id: String(rows.length), data, updatedAt: new Date().toISOString() }
          rows.push(row)
          return reply(row)
        }
        reads.push(config.params.topic)
        // Simulate an older backend that ignores topic, exercising MCP filtering.
        return reply(rows)
      }
      default: throw Error('Unexpected backend request: ' + config.url)
    }
  }
  const server = new McpServer({ name: 'memory-test', version: '1' })
  registerAgentTools(server)
  const client = new Client({ name: 'code-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  t.after(async () => { await client.close(); await server.close() })
  await server.connect(a)
  await client.connect(b)
  const mcp = {
    async call(service, name, args) {
      assert.equal(service, 'sinout')
      const result = await client.callTool({ name, arguments: args })
      const text = result.content[0].text
      if (result.isError) throw Error(text)
      if (name === 'sinout_recall') {
        assert.ok(text.length < 30000)
        for (const row of JSON.parse(text)) assert.equal(row.data.topic, args.topic)
      }
      return text
    },
  }
  const note = i => ({ title: 'Сборка', type: 'incident', content: 'EACCES: watcher-' + i })
  for (const [i, key] of keys.entries()) {
    await new SinoutMemory(mcp, key).save(note(i))
    assert.equal(rows.at(-1).data.topic, 'code:' + key)
    assert.equal(rows.at(-1).data.memoryTitle, 'Сборка')
    assert.equal(rows.at(-1).data.memoryType, 'incident')
  }
  rows.push({ id: 'old', data: { ...rows[1].data, _superseded: true, text: rows[1].data.text + ' outdated' } })
  for (const [i, key] of keys.entries()) {
    const memory = new SinoutMemory(mcp, key)
    for (const text of [await memory.index(), memory.context('Ошибка EACCES'), await memory.search('EACCES')]) {
      assert.ok(text.includes('watcher-' + i))
      assert.ok(!text.includes('watcher-' + (1 - i)))
      assert.ok(!text.includes('private-note'))
      assert.ok(!text.includes('outdated'))
    }
  }
  assert.deepEqual(reads, keys.flatMap(k => ['code:' + k, 'code:' + k]))
  rows[1].data.text += 'x'.repeat(45000)
  const isolated = new SinoutMemory(mcp, keys[0])
  assert.match(await isolated.search('EACCES'), /watcher-0/)
  personal = false
  requests.length = 0
  await assert.rejects(isolated.search('EACCES'), /personal workspace/)
  await assert.rejects(isolated.save(note(2)), /personal workspace/)
  assert.deepEqual(requests, ['/workspaces/personal', '/workspaces/personal'])
  assert.equal(rows.length, 4)
})

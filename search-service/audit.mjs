import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'

export async function openAudit(filename) {
  const { DatabaseSync } = await import('node:sqlite')
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(filename)
  if (filename !== ':memory:') chmodSync(filename, 0o600)
  return new SearchAudit(db)
}

/** Private, durable search history. No HTTP headers or provider credentials. */
export class SearchAudit {
  constructor(db) {
    this.db = db
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS requests (
        request_id TEXT PRIMARY KEY, started_at TEXT NOT NULL, completed_at TEXT,
        user_id TEXT, workspace_id TEXT, channel TEXT NOT NULL, api_key_id TEXT,
        query TEXT NOT NULL, search_text TEXT NOT NULL, status TEXT NOT NULL,
        cached INTEGER NOT NULL DEFAULT 0, result_count INTEGER NOT NULL DEFAULT 0,
        elapsed_ms INTEGER NOT NULL DEFAULT 0, input_json TEXT NOT NULL, response_json TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL REFERENCES requests(request_id),
        at TEXT NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS request_time ON requests(started_at DESC, request_id DESC);
      CREATE INDEX IF NOT EXISTS request_user_time ON requests(user_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS request_status_time ON requests(status, started_at DESC);
      CREATE INDEX IF NOT EXISTS event_request ON events(request_id, id);`)
    // The previous process cannot finish these requests after a restart.
    db.prepare("UPDATE requests SET status='interrupted', completed_at=? WHERE completed_at IS NULL").run(new Date().toISOString())
  }

  begin(id, input) {
    const actor = input.actor ?? {}, at = new Date().toISOString()
    this.db.prepare(`INSERT INTO requests (request_id,started_at,user_id,workspace_id,channel,api_key_id,query,search_text,status,input_json)
      VALUES (?,?,?,?,?,?,?,?,'running',?)`).run(id, at, actor.userId ?? null, actor.workspaceId ?? null, actor.channel ?? 'system', actor.apiKeyId ?? null,
      input.query, [input.query, ...(input.queries ?? [])].join('\n').toLowerCase(), JSON.stringify(input))
  }

  event(id, type, payload) {
    this.db.prepare('INSERT INTO events (request_id,at,type,payload_json) VALUES (?,?,?,?)').run(id, new Date().toISOString(), type, JSON.stringify(payload))
  }

  finish(id, response) {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE requests SET completed_at=?,status=?,cached=?,result_count=?,elapsed_ms=?,response_json=? WHERE request_id=?')
        .run(new Date().toISOString(), response.status, response.cached ? 1 : 0, response.count ?? 0, response.elapsedMs ?? 0, JSON.stringify(response), id)
      this.event(id, 'completed', { status: response.status, count: response.count ?? 0, elapsedMs: response.elapsedMs ?? 0, cached: !!response.cached })
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  fail(id) {
    this.db.prepare("UPDATE requests SET completed_at=?,status='error' WHERE request_id=?").run(new Date().toISOString(), id)
  }

  list(params = {}) {
    const where = [], values = []
    const add = (clause, ...args) => { where.push(clause); values.push(...args) }
    const limit = Number(params.limit ?? 30)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_filter')
    for (const [field, column] of [['userId', 'user_id'], ['workspaceId', 'workspace_id'], ['channel', 'channel'], ['status', 'status']]) {
      if (params[field]) {
        if (typeof params[field] !== 'string' || params[field].length > 100) throw new Error('invalid_filter')
        add(`${column}=?`, params[field])
      }
    }
    for (const [field, operator] of [['from', '>='], ['to', '<']]) {
      if (params[field]) {
        if (typeof params[field] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(params[field]) || !Number.isFinite(Date.parse(params[field]))) throw new Error('invalid_filter')
        add(`started_at ${operator} ?`, params[field])
      }
    }
    if (params.q) {
      if (typeof params.q !== 'string' || params.q.length > 500) throw new Error('invalid_filter')
      const pattern = `%${params.q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`
      if (/^[a-f0-9-]{36}$/.test(params.q)) add("(request_id=? OR search_text LIKE ? ESCAPE '\\')", params.q, pattern)
      else add("search_text LIKE ? ESCAPE '\\'", pattern)
    }
    if (params.provider) {
      if (!/^[a-z_]{1,40}$/.test(params.provider)) throw new Error('invalid_filter')
      add("EXISTS (SELECT 1 FROM events e WHERE e.request_id=requests.request_id AND e.type='provider_start' AND json_extract(e.payload_json,'$.provider')=?)", params.provider)
    }
    const countWhere = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const total = Number(this.db.prepare('SELECT COUNT(*) AS n FROM requests' + countWhere).get(...values).n)
    if (params.cursor) {
      let cursor
      try { cursor = JSON.parse(Buffer.from(params.cursor, 'base64url').toString('utf8')) } catch { throw new Error('invalid_filter') }
      if (typeof cursor.at !== 'string' || cursor.at.length > 30 || !/^[a-f0-9-]{36}$/.test(cursor.id)) throw new Error('invalid_filter')
      add('(started_at < ? OR (started_at = ? AND request_id < ?))', cursor.at, cursor.at, cursor.id)
    }
    const rows = this.db.prepare(`SELECT request_id AS requestId,started_at AS startedAt,completed_at AS completedAt,
      user_id AS userId,workspace_id AS workspaceId,channel,api_key_id AS apiKeyId,query,status,cached,
      result_count AS resultCount,elapsed_ms AS elapsedMs FROM requests${where.length ? ' WHERE ' + where.join(' AND ') : ''}
      ORDER BY started_at DESC,request_id DESC LIMIT ?`).all(...values, limit + 1)
    const page = rows.slice(0, limit).map(row => ({ ...row, cached: row.cached === 1 }))
    const last = page.at(-1)
    const nextCursor = rows.length > limit ? Buffer.from(JSON.stringify({ at: last.startedAt, id: last.requestId })).toString('base64url') : null
    const actors = this.db.prepare('SELECT DISTINCT user_id AS userId FROM requests WHERE user_id IS NOT NULL ORDER BY user_id LIMIT 200').all()
    return { requests: page, nextCursor, total, actors }
  }

  detail(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('invalid_id')
    const row = this.db.prepare('SELECT * FROM requests WHERE request_id=?').get(id)
    if (!row) return null
    return {
      requestId: row.request_id, startedAt: row.started_at, completedAt: row.completed_at, status: row.status,
      actor: { userId: row.user_id, workspaceId: row.workspace_id, channel: row.channel, apiKeyId: row.api_key_id },
      input: JSON.parse(row.input_json), response: row.response_json ? JSON.parse(row.response_json) : null,
      events: this.db.prepare('SELECT id,at,type,payload_json FROM events WHERE request_id=? ORDER BY id').all(id)
        .map(event => ({ id: Number(event.id), at: event.at, type: event.type, data: JSON.parse(event.payload_json) })),
    }
  }

  close() { this.db.close() }
}

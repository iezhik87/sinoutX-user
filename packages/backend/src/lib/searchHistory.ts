import { config } from '../config/index.js'

export interface SearchHistoryRow {
  requestId: string; startedAt: string; completedAt: string | null; userId: string | null; workspaceId: string | null
  channel: string; apiKeyId: string | null; query: string; status: string; cached: boolean; resultCount: number; elapsedMs: number
}
export interface SearchHistoryList {
  requests: SearchHistoryRow[]; nextCursor: string | null; total: number; actors: Array<{ userId: string }>
}
export interface SearchHistoryDetail {
  requestId: string; startedAt: string; completedAt: string | null; status: string
  actor: { userId: string | null; workspaceId: string | null; channel: string; apiKeyId: string | null }
  input: Record<string, unknown>; response: Record<string, unknown> | null
  events: Array<{ id: number; at: string; type: string; data: Record<string, unknown> }>
}

export async function fetchSearchHistory<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
  if (!config.SEARCH_SERVICE_TOKEN) throw new Error('Search history unavailable')
  const url = new URL(config.SEARCH_SERVICE_URL.replace(/\/$/, '') + path)
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  const response = await fetch(url, { headers: { Authorization: `Bearer ${config.SEARCH_SERVICE_TOKEN}` }, signal: AbortSignal.timeout(10_000) })
  if (response.status === 404) { const error = new Error('Search request not found'); Object.assign(error, { statusCode: 404 }); throw error }
  if (!response.ok) { await response.body?.cancel(); throw new Error('Search history unavailable') }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Search history unavailable')
  const chunks: Uint8Array[] = []; let size = 0
  while (true) {
    const part = await reader.read()
    if (part.done) break
    size += part.value.byteLength
    if (size > 1_000_000) { await reader.cancel(); throw new Error('Search history response too large') }
    chunks.push(part.value)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
}

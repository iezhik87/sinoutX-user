import type { PrismaClient } from '@prisma/client'
import { cosine, embed } from '../../lib/embeddings.js'
import { getProjectAccess } from '../../lib/requireAccess.js'

type Sample = { id: string; type: 'page' | 'file'; title: string; body: string; subject: boolean }
const terms = (s: string) => new Set(s.toLowerCase().replace(/ё/g,'е').match(/[\p{L}][\p{L}\d]{3,}/gu) ?? [])
const sample = (row: Sample) => row.title.slice(0,120) + '\n' + row.body.trim().slice(0,600)

// Explicit user action only. Do not pass these speculative matches to the dependency tool.
export async function suggestMaterials(db: PrismaClient, projectId: string, workspaceId: string,
  userId: string, type: 'page' | 'file', id: string) {
  if (await getProjectAccess(db, projectId, userId) !== 'write') return null
  const aliases = type === 'page' ? ['page'] : ['attachment','file']
  const rows = await db.$queryRaw<Sample[]>`
    WITH materials AS (
      SELECT id, 'page' AS kind, updated_at AS stamp, NULL::text AS parent
      FROM pages WHERE project_id=${projectId} AND type='PAGE' AND NOT is_deleted AND NOT is_memory
      UNION ALL
      SELECT a.id, 'file', coalesce(s.indexed_at,a.created_at), a.page_id
      FROM attachments a JOIN file_search_text s ON s.attachment_id=a.id AND s.storage_path=a.storage_path AND s.state='ok'
      WHERE a.project_id=${projectId} AND a.workspace_id=${workspaceId}
        AND (a.page_id IS NULL OR EXISTS (SELECT 1 FROM pages p WHERE p.id=a.page_id
          AND p.project_id=a.project_id AND NOT p.is_deleted AND NOT p.is_memory))
    ), selected AS (
      SELECT m.*, (m.id=${id} AND m.kind=${type}) AS subject
      FROM materials m WHERE EXISTS (SELECT 1 FROM projects WHERE id=${projectId} AND workspace_id=${workspaceId}
        AND status='ACTIVE' AND trashed_at IS NULL AND module_id IS DISTINCT FROM 'memory')
      AND NOT EXISTS (SELECT 1 FROM materials src WHERE src.id=${id} AND src.kind=${type}
        AND ((m.kind='page' AND src.parent=m.id) OR (src.kind='page' AND m.parent=src.id)))
      AND NOT EXISTS (SELECT 1 FROM links l WHERE l.workspace_id=${workspaceId} AND (
        (l.source_id=${id} AND l.source_type=ANY(${aliases}::text[]) AND l.target_id=m.id
          AND (l.target_type=m.kind OR (m.kind='file' AND l.target_type='attachment'))) OR
        (l.target_id=${id} AND l.target_type=ANY(${aliases}::text[]) AND l.source_id=m.id
          AND (l.source_type=m.kind OR (m.kind='file' AND l.source_type='attachment')))))
      ORDER BY subject DESC, stamp DESC, m.id LIMIT 26
    )
    SELECT m.id,m.kind AS type,m.subject,coalesce(p.title,a.filename) AS title,
      left(coalesce(s.body,sx_page_text(p.content),''),600) AS body
    FROM selected m LEFT JOIN pages p ON m.kind='page' AND p.id=m.id
    LEFT JOIN attachments a ON m.kind='file' AND a.id=m.id
    LEFT JOIN file_search_text s ON s.attachment_id=a.id ORDER BY m.subject DESC,m.stamp DESC,m.id`
  const source = rows.find(row => row.subject)
  if (!source?.body.trim()) return { mode: 'unavailable', compared: 0, items: [], partial: false }
  const candidates = rows.filter(row => !row.subject && row.body.trim()).slice(0,24)
  const partial = rows.length > 25
  if (!candidates.length) return { mode: 'empty', compared: 0, items: [], partial }

  const { getEmbeddingsConfig } = await import('../ai/ai.service.js')
  const config = await getEmbeddingsConfig(workspaceId, db)
  const vectors = config ? await embed([source,...candidates].map(sample),config) : null
  const semantic = vectors?.[0]?.length && vectors.every(v => Array.isArray(v) && v.length === vectors[0].length && v.every(Number.isFinite))
  const words = terms(source.body)
  const ranked = candidates.map((row,i) => {
    const other = terms(row.body)
    const common = [...other].filter(t => words.has(t))
    const score = semantic && vectors ? cosine(vectors[0],vectors[i+1])
      : common.length >= 3 ? common.length / Math.sqrt(words.size * other.size) : 0
    return { id: row.id, type: row.type, title: row.title, excerpt: row.body.trim().slice(0,180), score }
  }).filter(row => row.score >= (semantic ? 0.72 : 0.25)).sort((a,b) => b.score - a.score)
  return { mode: semantic ? 'semantic' : 'words', compared: candidates.length, partial,
    items: ranked.slice(0,5).map(({score, ...item}) => item) }
}

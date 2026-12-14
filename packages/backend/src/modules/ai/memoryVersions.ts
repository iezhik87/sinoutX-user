import { Prisma, type PrismaClient } from '@prisma/client'

type Snapshot = { id: string; updatedAt: Date; data: Prisma.JsonObject }
type Reference = { id: string; updatedAt: string }

export async function lockEntries(tx: Prisma.TransactionClient, collectionId: string, ids: string[]) {
  if (!ids.length) return []
  return tx.$queryRaw<Snapshot[]>`
    SELECT id, updated_at AS "updatedAt", data FROM collection_records
    WHERE collection_id = ${collectionId} AND id IN (${Prisma.join(ids)})
      AND COALESCE(data->>'_superseded','') = ''
      AND COALESCE(data->>'topic','') NOT LIKE 'code:%'
    ORDER BY id FOR UPDATE`
}

// Transfer earlier versions as well, so pruning superseded rows does not
// truncate the timeline of the surviving entry.
export async function archiveVersions(tx: Prisma.TransactionClient, recordId: string, rows: Snapshot[],
  field: 'content' | 'text' | 'attributes', action: 'edit' | 'merge' | 'agent' | 'confirm') {
  const previous = rows.map(r => r.id).filter(id => id !== recordId)
  if (previous.length) {
    await tx.memoryRevision.updateMany({ where: { recordId: { in: previous } }, data: { recordId } })
  }
  await tx.memoryRevision.createMany({ data: rows.map(r => ({
    recordId, action, text: String(r.data[field] ?? ''),
  })) })
}

export function reviseMemory(prisma: PrismaClient, collectionId: string, entries: Reference[],
  text: string, field: 'text' | 'content' | 'attributes', pinned?: boolean) {
  return prisma.$transaction(async tx => {
    const rows = await lockEntries(tx, collectionId, entries.map(r => r.id))
    const first = rows.find(r => r.id === entries[0].id)
    if (!first || rows.length !== entries.length || rows.some(row =>
      typeof row.data[field] !== 'string' ||
      !entries.some(e => e.id === row.id && e.updatedAt === row.updatedAt.toISOString()))) return null
    const action = rows.length > 1 ? 'merge' : first.data[field] === text ? 'confirm' : 'edit'
    await archiveVersions(tx, first.id, rows, field, action)
    if (rows.length > 1) {
      await tx.collectionRecord.deleteMany({ where: { id: { in: rows.filter(r => r !== first).map(r => r.id) } } })
    }
    const data = { ...first.data, [field]: text, ...(field === 'content'
      ? (pinned === undefined ? {} : { pinned: pinned ? 'yes' : 'no' })
      : field === 'text' && action !== 'confirm' ? { source: 'user', date: new Date().toISOString() } : {}) }
    await tx.recordEmbedding.deleteMany({ where: { recordId: first.id } })
    return tx.collectionRecord.update({ where: { id: first.id }, data: { data } })
  })
}

export function saveCoreRule(prisma: PrismaClient, colId: string, key: string, content: string, userId?: string) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM collections WHERE id = ${colId} FOR UPDATE`
    const [existing] = await tx.$queryRaw<{id:string}[]>`
      SELECT id FROM collection_records WHERE collection_id = ${colId}
      AND lower(trim(data->>'key')) = lower(trim(${key}))
      AND COALESCE(data->>'_superseded','') = ''
      AND COALESCE(data->>'topic','') NOT LIKE 'code:%'
      ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`
    if (!existing) {
      const row = await tx.collectionRecord.create({ data: { collectionId: colId, data: { key, content, pinned: true }, createdBy: userId ?? null } })
      return { row, updated: false }
    }
    const [old] = await lockEntries(tx, colId, [existing.id])
    if (old.data.content === content) return { row: { ...old, collectionId: colId }, updated: false }
    await archiveVersions(tx, old.id, [old], 'content', 'agent')
    await tx.recordEmbedding.deleteMany({ where: { recordId: old.id } })
    const row = await tx.collectionRecord.update({ where: { id: old.id }, data: { data: { ...old.data, content } } })
    return { row, updated: true }
  })
}

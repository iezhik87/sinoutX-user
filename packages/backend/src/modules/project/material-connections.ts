import { pairVersion } from './material-review.js'
import type { Prisma, PrismaClient, LinkType } from '@prisma/client'
import { getProjectAccess } from '../../lib/requireAccess.js'

type Kind = 'page' | 'file'
type Item = { type: Kind | 'task' | 'decision'; id: string; title: string; relation: string; via?: string; reason?: string; changedSinceReview?: boolean; pageChangedSinceDecision?: boolean }
const limit = 40
function direction(link: LinkType, outgoing: boolean) {
  if (link === 'DEPENDS_ON') return outgoing ? 'requires' : 'dependent'
  if (link === 'BLOCKS') return outgoing ? 'dependent' : 'requires'
  if (link === 'REFERENCE' || link === 'EMBED') return outgoing ? 'references' : 'referencedBy'
  return 'related'
}

export async function materialConnections(db: PrismaClient, projectId: string, workspaceId: string,
  userId: string, type: Kind, id: string) {
  const access = await getProjectAccess(db, projectId, userId)
  if (access === 'none' || (access === 'read' && type === 'file')) return null
  const project = await db.project.findFirst({ where: { id: projectId, workspaceId, status: 'ACTIVE',
    trashedAt: null, OR: [{ moduleId: null }, { moduleId: { not: 'memory' } }] }, select: { id: true } })
  if (!project) return null

  const page = { projectId, isDeleted: false, isMemory: false }
  const docs = { ...page, type: 'PAGE' as const }
  const files = { workspaceId, projectId, OR: [{ pageId: null }, { page }] }
  const subject = type === 'page'
    ? await db.page.findFirst({ where: { ...docs, id }, select: { title: true, updatedAt: true } })
    : await db.attachment.findFirst({ where: { ...files, id }, select: { filename: true, storagePath: true, pageId: true } })
  if (!subject) return null

  const kinds = type === 'file' ? ['attachment', 'file'] : ['page']
  const links = await db.link.findMany({ where: { workspaceId, OR: [
    { sourceType: { in: kinds }, sourceId: id }, { targetType: { in: kinds }, targetId: id },
  ] }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit + 1 })
  let partial = links.length > limit
  const reviewed = new Map<string,string>()
  const stamp = 'title' in subject
    ? { key:'p-'+id, title:subject.title, stamp:subject.updatedAt.toISOString() }
    : { key:'f-'+id, title:subject.filename, stamp:subject.storagePath }
  const edges = { page: new Map<string,string>(), file: new Map<string,string>(), task: new Map<string,string>() }
  for (const link of links.slice(0, limit)) {
    const outgoing = link.sourceId === id && kinds.includes(link.sourceType)
    const other = outgoing ? link.targetType : link.sourceType
    const key = outgoing ? link.targetId : link.sourceId
    const kind = other === 'attachment' ? 'file' : other
    if (kind !== 'page' && kind !== 'file' && kind !== 'task' || (kind === type && key === id)) continue
    const meta = link.metadata
    if (meta && typeof meta==='object' && !Array.isArray(meta)) {
      const record=meta.materialReview
      if (record && typeof record==='object' && !Array.isArray(record) && typeof record.pair==='string')
        reviewed.set(kind+key,record.pair)
    }
    const relation = direction(link.linkType, outgoing)
    const previous = edges[kind].get(key)
    if (!previous || previous === 'related' || relation === 'dependent' || (relation === 'requires' && previous !== 'dependent'))
      edges[kind].set(key, relation)
  }
  if ('pageId' in subject && subject.pageId && !edges.page.has(subject.pageId)) edges.page.set(subject.pageId, 'parent')

  // Link endpoints have no foreign keys. Resolve every candidate inside the same live project.
  const pages = await db.page.findMany({ where: { ...docs, id: { in: [...edges.page.keys()] } }, select: { id: true, title: true, updatedAt: true } })
  const via = new Map(pages.map(p => [p.id, p.title]))
  const pageIds = type === 'page' ? [id] : [...via.keys()]
  // Keep explicit dependencies even when a page has many more recent tasks or attachments.
  const open: Prisma.TaskWhereInput = { projectId, isDeleted: false, status: { notIn: ['DONE','CANCELLED'] } }
  const taskFields = { id: true, title: true, pageId: true } as const
  const fileFields = { id: true, filename: true, storagePath: true } as const
  const taskIds = [...edges.task.keys()]
  const fileIds = [...edges.file.keys()]
  const [linkedFiles, attachedFiles, linkedTasks, pageTasks, decisions] = await Promise.all([
    access === 'write' && fileIds.length ? db.attachment.findMany({
      where: { ...files, id: { in: fileIds } }, select: fileFields,
    }) : [],
    access === 'write' && type === 'page' ? db.attachment.findMany({
      where: { ...files, pageId: id, id: { notIn: fileIds } }, select: fileFields,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit + 1,
    }) : [],
    taskIds.length ? db.task.findMany({ where: { ...open, id: { in: taskIds } }, select: taskFields }) : [],
    db.task.findMany({ where: { ...open, id: { notIn: taskIds }, pageId: { in: pageIds } },
      select: taskFields, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: limit + 1 }),
    db.projectDecision.findMany({ where: { projectId, archivedAt: null, pageId: { in: pageIds } },
      select: { id: true, text: true, reason: true, pageId: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit + 1 }),
  ])
  const attachments = [...linkedFiles, ...attachedFiles]
  const tasks = [...linkedTasks, ...pageTasks]
  partial ||= [attachments, tasks, decisions].some(group => group.length > limit)
  const items: Item[] = []
  const edited = new Map(pages.map(p=>[p.id,p.updatedAt]))
  if ('updatedAt' in subject) edited.set(id,subject.updatedAt)
  for (const p of pages) items.push({ id:p.id, title:p.title, type:'page', relation:edges.page.get(p.id)!,
    changedSinceReview: reviewed.has('page'+p.id) && reviewed.get('page'+p.id)!==pairVersion(stamp,
      {key:'p-'+p.id,title:p.title,stamp:p.updatedAt.toISOString()}) || undefined })
  for (const f of attachments.slice(0, limit)) items.push({ id:f.id, type:'file', title:f.filename, relation:edges.file.get(f.id) ?? 'attached',
    changedSinceReview: reviewed.has('file'+f.id) && reviewed.get('file'+f.id)!==pairVersion(stamp,
      {key:'f-'+f.id,title:f.filename,stamp:f.storagePath}) || undefined })
  for (const t of tasks.slice(0, limit)) items.push({ id: t.id, type: 'task', title: t.title,
    relation: edges.task.get(t.id) ?? 'task', via: edges.task.has(t.id) ? undefined : via.get(t.pageId ?? '') })
  for (const d of decisions.slice(0, limit)) items.push({ id: d.id, type: 'decision', title: d.text, reason: d.reason,
    pageChangedSinceDecision: (edited.get(d.pageId ?? '')?.getTime() ?? 0) > d.createdAt.getTime() || undefined,
    relation: 'decision', via: via.get(d.pageId ?? '') })
  items.sort((a,b) => Number(b.relation === 'dependent') - Number(a.relation === 'dependent') || Number(!!a.via) - Number(!!b.via))
  return { subject: { type, id, title: 'title' in subject ? subject.title : subject.filename }, items, partial }
}

type Endpoint = { type: Kind; id: string }
const aliases = (kind: Kind) => kind === 'page' ? ['page'] : ['attachment', 'file']

export function confirmConnection(db: PrismaClient, projectId: string, userId: string,
  source: Endpoint, target: Endpoint) {
  return db.$transaction(async tx => {
    // Serialize confirmations in both directions and recheck stale suggestions.
    await tx.$queryRaw`SELECT id FROM projects WHERE id=${projectId} FOR UPDATE`
    const project = await tx.project.findFirst({ where: { id: projectId, status: 'ACTIVE',
      trashedAt: null, OR: [{ moduleId: null }, { moduleId: { not: 'memory' } }] }, select: { workspaceId: true } })
    if (!project) return null
    const { workspaceId } = project
    const page = { projectId, isDeleted: false, isMemory: false }
    const resolve = ({type,id}: Endpoint) => type === 'page'
      ? tx.page.findFirst({ where: { ...page, type: 'PAGE', id }, select: { id: true } })
      : tx.attachment.findFirst({ where: { workspaceId, projectId, id, OR: [{pageId:null},{page}] },
          select: { id: true, pageId: true } })
    const from = await resolve(source)
    const to = await resolve(target)
    if (!from || !to) return null
    const pair = (a: Endpoint,b: Endpoint) => ({
      sourceId: a.id, sourceType: { in: aliases(a.type) }, targetId: b.id, targetType: { in: aliases(b.type) },
    })
    if ((target.type === 'page' && 'pageId' in from && from.pageId === to.id) ||
        (source.type === 'page' && 'pageId' in to && to.pageId === from.id) ||
        await tx.link.findFirst({ where: { workspaceId, OR: [pair(source,target),pair(target,source)] }, select: {id:true} }))
      return { created: false }
    const link = await tx.link.create({ data: {
      workspaceId, sourceType: aliases(source.type)[0], sourceId: source.id,
      targetType: aliases(target.type)[0], targetId: target.id, linkType: 'RELATED',
      metadata: { origin: 'material-suggestion', projectId, userId },
    }, select: {id:true} })
    return { created: true, linkId: link.id }
  })
}

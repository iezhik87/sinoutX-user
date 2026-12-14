import { terms, tokens, matchTerms, mentions } from './memoryRanking.js'
import type { PrismaClient } from '@prisma/client'
import { extractText } from './meilisearch.js'

type Node = Record<string, unknown>
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()

// Previous versions automatically copied every chat turn into the document.
// Keep those blocks in the editor, but don't treat transcripts as decisions.
export function projectContext(content: unknown, query = '', budget = 6000, relatedNames: string[] = []) {
  const nodes = (content as { content?: Node[] } | null)?.content
  if (!Array.isArray(nodes)) return ''
  const words = terms(query)
  const chunks: { title: string; text: string; score: number; index: number }[] = []
  const seen = new Set<string>()
  let title = ''
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    const text = extractText(node).trim()
    if (!text) continue
    if (node.type === 'heading' && /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2} — /.test(text) && nodes[i+1]?.type === 'blockquote') {
      const end = nodes.slice(i+2,i+6).findIndex(n => extractText(n).trim() === '———')
      if (end >= 0) { i += 2 + end; continue }
    }
    if (node.type === 'heading') {
      title = text.slice(0,180)
      if (/^AI · \d{4}-\d\d-\d\d$/.test(title)) continue
    }
    const prefix = title && title !== text ? title + ' · ' : ''
    for (let offset = 0; offset < text.length; offset += 900) {
      const part = prefix + text.slice(offset,offset+900)
      const id = normalize(part)
      if (seen.has(id)) continue
      seen.add(id)
      const contentWords = tokens(part)
      const direct = matchTerms(words, contentWords).reduce<number>((sum,v) => sum+v,0)
      // A person found by role can lead to a decision even if the note
      // mentions only their name. Never follow links outside this document.
      const linked = relatedNames.some(n => mentions(contentWords,n))
      const score = direct + (linked ? 0.5 : 0)
      chunks.push({ title, text: part, score, index: chunks.length })
    }
  }
  // Fill in relevance order, then restore document order for chronological context.
  const picked = []
  for (const chunk of chunks.sort((a,b) => b.score-a.score || b.index-a.index)) {
    if (budget <= 0) break
    const text = chunk.text.slice(0,budget)
    picked.push({ ...chunk, text })
    budget -= text.length + 1
  }
  return picked.sort((a,b) => a.index-b.index).map(c => c.text).join('\n')
}

export async function appendProjectDecision(prisma: PrismaClient, projectId: string, addition: Node) {
  const text = normalize(extractText(addition))
  if (!text || text.length > 8000) throw new Error('Expected a short project decision')
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { aiMemoryPageId: true, workspaceId: true } })
    const page = (project.aiMemoryPageId && await tx.page.findFirst({
      where: { id: project.aiMemoryPageId, projectId, isDeleted: false },
    })) || await tx.page.findFirst({ where: { projectId, isMemory: true, isDeleted: false }, orderBy: { updatedAt: 'desc' } })
    const doc = (page?.content ?? { type: 'doc' }) as Node
    const nodes = Array.isArray(doc.content) ? doc.content : []
    const parts = (addition.content as Node[]).map(n => normalize(extractText(n))).filter(Boolean)
    const existing = nodes.map(n => normalize(extractText(n))).filter(Boolean)
    const duplicate = existing.some((_, i) => parts.every((part,j) => existing[i+j] === part))
    const content = { ...doc, content: [...nodes, { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'AI · ' + new Date().toISOString().slice(0,10) }] }, ...(addition.content as Node[])] }
    const id = page?.id ?? (await tx.page.create({
      data: { projectId, title: 'AI Память', icon: 'lucide:BrainCircuit', isMemory: true, isPublic: false, content: content as object },
    })).id
    if (page && !duplicate) {
      const written = await tx.page.updateMany({
        where: { id, projectId, updatedAt: page.updatedAt, isDeleted: false },
        data: { content: content as object, isMemory: true, yjsState: null },
      })
      if (!written.count) throw new Error('Project memory changed. Read again before saving.')
    }
    if (project.aiMemoryPageId !== id) await tx.project.update({ where: { id: projectId }, data: { aiMemoryPageId: id } })
    return { id, duplicate, workspaceId: project.workspaceId }
  })
}

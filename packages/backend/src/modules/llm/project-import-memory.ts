import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'

export const MAX_MEMORY_CHARS = 8_000
export type ImportedNote = { path: string; text: string }
const notePath = /^notes\/(local|home)\/[^/]+\.md$/i
export const isImportedNote = (path: string) => notePath.test(path) && !/\/memory\.md$/i.test(path)
const baselineSchema = z.record(z.object({ hash: z.string(), chars: z.number().int().nonnegative(), nodeCount: z.number().int().positive() }))
const objectValue = (value: Prisma.JsonValue | null) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {}

function paragraph(text: string): Prisma.JsonObject {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }
}

function noteNodes(note: ImportedNote): Prisma.JsonObject[] {
  return [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: note.path }] },
    ...note.text.split('\n').map(paragraph),
  ]
}

function headingPath(node: Prisma.JsonValue) {
  const { type, content } = objectValue(node)
  if (type !== 'heading' || !Array.isArray(content) || content.length !== 1) return
  const { text } = objectValue(content[0] ?? null)
  if (typeof text === 'string' && isImportedNote(text)) return text
}

function normalized(node: Prisma.JsonValue): Prisma.JsonValue {
  if (Array.isArray(node)) return node.map(normalized)
  if (node === null || typeof node !== 'object') return node
  return Object.fromEntries(Object.keys(node).sort().flatMap(key => {
    const value = node[key] ?? null
    // The editor may add null defaults, empty mark arrays, or omit empty content.
    if (value === null || (Array.isArray(value) && !value.length)) return []
    return [[key, normalized(value)]]
  }))
}

const digest = (nodes: Prisma.JsonValue[]) =>
  createHash('sha256').update(JSON.stringify(normalized(nodes))).digest('hex')
const noteKey = (path: string) => path.normalize('NFC').toLowerCase()

export function mergeImportedNotes(content: Prisma.JsonValue, settings: Prisma.JsonValue, notes: ImportedNote[]) {
  const document = objectValue(content)
  const projectSettings = objectValue(settings)
  const nodes = Array.isArray(document.content) ? [...document.content] : []
  const parsedBaselines = baselineSchema.safeParse(projectSettings.codeImportNotes)
  const baselines = parsedBaselines.success ? parsedBaselines.data : {}
  const conflicts: string[] = []
  let changed = false
  let added = 0
  let updated = 0
  let unchanged = 0
  let chars = Object.values(baselines).reduce((total, item) => total + item.chars, 0)

  for (const note of notes) {
    const next = noteNodes(note)
    const hash = digest(next)
    const key = noteKey(note.path)
    const previous = baselines[key]
    const headings = nodes.flatMap((node, index) => noteKey(headingPath(node) ?? '') === key ? [index] : [])
    const start = headings[0] ?? -1
    const following = start === -1 ? -1 : nodes.findIndex((node, index) => index > start && objectValue(node).type === 'heading')
    const sectionEnd = following === -1 ? nodes.length : following
    const end = previous ? Math.min(sectionEnd, start + previous.nodeCount) : sectionEnd
    const current = start === -1 ? undefined : digest(nodes.slice(start, end))
    // An edited or deleted block, or a legacy block without a known baseline, cannot be overwritten safely.
    if (headings.length > 1 || (current !== hash && (previous ? previous.hash !== current : start !== -1))) {
      conflicts.push(note.path)
      continue
    }
    const noteChars = note.path.length + note.text.length + 2
    const projectedChars = chars - (previous?.chars ?? 0) + noteChars
    if (projectedChars > MAX_MEMORY_CHARS) return { limitExceeded: true } as const
    chars = projectedChars
    baselines[key] = { hash, chars: noteChars, nodeCount: next.length }
    if (current === hash) {
      unchanged++
      continue
    }
    changed = true
    if (start === -1) { nodes.push(...next); added++ }
    else { nodes.splice(start, end - start, ...next); updated++ }
  }
  return {
    content: { ...document, type: 'doc', content: nodes },
    settings: { ...projectSettings, codeImportNotes: baselines },
    changed, added, updated, unchanged, conflicts,
  } as const
}

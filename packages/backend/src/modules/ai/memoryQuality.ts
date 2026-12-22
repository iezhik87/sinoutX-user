type Entry = { id: string; data: unknown; updatedAt: Date }
type Issue = 'conflict' | 'duplicate' | 'old'
const normalize = (v: string) => v.toLowerCase().trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '')

// Compare labeled values, never all facts on the same topic. These are review
// candidates only: multiple values can be valid at the same time.
function attribute(label: string) {
  if (/^(?:language|язык|мова|язык общения|мова зносін)$/.test(label)) return 'language'
  if (/^(?:city|город|горад|место жительства|месца жыхарства)$/.test(label)) return 'city'
  if (/^(?:timezone|time zone|часовой пояс|часавы пояс)$/.test(label)) return 'timezone'
  if (/^(?:name|имя|імя)$/.test(label)) return 'name'
  return label
}

export function memoryIssues(rows: Entry[], now = Date.now()) {
  const groups = new Map<string, Map<string, string[]>>()
  const issues = new Map<string, { issue: Issue; group: string; stale?: boolean }>()
  for (const row of rows) {
    const d = row.data as Record<string, unknown>
    if (!d || d._superseded || String(d.topic).startsWith('code:')) continue
    const core = typeof d.content === 'string'
    const raw = core ? d.content : d.text
    if (typeof raw !== 'string' || !raw.trim()) continue
    const text = normalize(raw)
    const pair = text.match(/^([\p{L} _-]{2,50})\s*[:=]\s*(.+)$/u)
    const city = text.match(/^(?:(?:я )?(?:живу|жыву) [вуў]|i live in) (.+)$/)
    const name = text.match(/^(?:меня зовут|мяне завуць|my name is) (.+)$/)
    const key = core && typeof d.key === 'string' ? normalize(d.key) : ''
    const label = key || pair?.[1]?.trim() || (city ? 'city' : name ? 'name' : '')
    const group = label ? 'key/' + attribute(label) : 'text/' + text
    const value = key ? text : pair?.[2] || city?.[1] || name?.[1] || text
    const values = groups.get(group) ?? new Map<string, string[]>()
    const ids = values.get(value) ?? []
    ids.push(row.id)
    values.set(value, ids)
    groups.set(group, values)
    if (!['yes','true'].includes(String(d.pinned)) && now - row.updatedAt.getTime() >= 180 * 86400000) {
      issues.set(row.id, { issue: 'old', group: '', stale: true })
    }
  }
  for (const [group, values] of groups) {
    const issue = values.size > 1 ? 'conflict' : 'duplicate'
    for (const ids of values.values()) {
      if (values.size > 1 || ids.length > 1) for (const id of ids) issues.set(id, { issue, group, stale: issues.get(id)?.stale })
    }
  }
  return issues
}

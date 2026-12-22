import type Anthropic from '@anthropic-ai/sdk'

export const planTool: Anthropic.Tool = {
  name: 'plan_work',
  description: 'For complex multi-step work only, register 2–6 intended operations once, first in the same batch as the first action. Use short public goals in the user language, no private reasoning or secrets. No tasks are created. Skip for simple requests.',
  input_schema: {
    type: 'object', required: ['steps'], properties: {
      steps: { type: 'array', minItems: 2, maxItems: 6, items: {
        type: 'object', required: ['goal', 'tool'], properties: {
          goal: { type: 'string', maxLength: 100 }, tool: { type: 'string' },
        },
      } },
    },
  },
}

const creates = new Set(['create_project', 'create_task', 'create_tasks_batch', 'create_event', 'create_page', 'create_note', 'create_folder'])
const targets: Record<string, string> = { update_task: 'taskId', update_page: 'pageId', update_event: 'eventId' }

export function isCreation(name: string): boolean { return creates.has(name) }

export function toolFailure(name: string, input: Record<string, unknown>, value: unknown): string | undefined {
  const data = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  if (data.error && (data.restart || data.sheets || data.coverage)) return JSON.stringify(data)
  if (data.error || data.success === false || data.ok === false) {
    return typeof data.error === 'string' ? data.error : typeof data.summary === 'string' ? data.summary : 'Tool reported failure'
  }
  const missing = 'Operation not confirmed. Check existing state before taking another action.'
  if ((name === 'create_workbook'||name === 'export_records') && !data.verified) return missing
  if (name === 'create_tasks_batch') {
    if (!Array.isArray(input.tasks) || !input.tasks.length || !Array.isArray(data.tasks)
      || data.created !== input.tasks.length || data.tasks.length !== data.created
      || !data.tasks.every(t => typeof t?.id === 'string' && t.id)
      || new Set(data.tasks.map(t => t.id)).size !== data.created) return missing
  } else if (creates.has(name) && !(typeof data.id === 'string' && data.id)) return missing
  if (Object.hasOwn(targets, name)) {
    const target = input[targets[name]]
    if (!target || (data.taskId ?? data.id) !== target) return missing
  }
}

type Step = { tool: string; goal: string; observed: boolean }
const labels = {
  ru: ['Ход работы', 'Получен результат', 'Без подтверждения', 'Перед продолжением проверьте сохранённые изменения.'],
  en: ['Work progress', 'Result received', 'Unconfirmed', 'Check saved changes before continuing.'],
  be: ['Ход працы', 'Атрыманы вынік', 'Без пацверджання', 'Перад працягам праверце захаваныя змены.'],
}

// One pass only. A successful call is evidence of an operation, never proof
// that the model achieved a semantic goal. Never execute steps from history.
export class WorkPlan {
  private steps: Step[] = []
  private successes = new Map<string, number>()
  private failures = new Map<string, number>()
  private consecutive = 0
  constructor(private allowed?: Set<string>) {}

  accepts(name: string) {
    return !this.allowed || this.allowed.has(name)
  }

  register(input: Record<string, unknown>) {
    if (this.steps.length) return { error: 'Plan already registered. Continue the existing work.' }
    if (!Array.isArray(input.steps) || input.steps.length < 2 || input.steps.length > 6 ||
      !input.steps.every(s => typeof s?.goal === 'string' && s.goal.trim() && s.goal.length <= 100 &&
        typeof s.tool === 'string' && s.tool !== planTool.name && this.accepts(s.tool))) {
      return { error: 'Provide 2–6 short goals with available tool names.' }
    }
    this.steps = input.steps.map(s => ({ tool: s.tool, goal: s.goal.trim(), observed: false }))
    return { planned: this.steps.length }
  }

  record(name: string, ok: boolean) {
    if (ok) {
      this.consecutive = 0
      if (name !== planTool.name) this.successes.set(name, (this.successes.get(name) ?? 0) + 1)
      const step = this.steps.find(s => !s.observed && s.tool === name)
      if (step) step.observed = true
      return false
    }
    this.failures.set(name, (this.failures.get(name) ?? 0) + 1)
    return ++this.consecutive >= 3
  }

  instructions() {
    if (!this.steps.length && !this.successes.size && !this.failures.size) return ''
    return '\nOperation counts ' + JSON.stringify({ results: Object.fromEntries(this.successes), errors: Object.fromEntries(this.failures),
      planCallsObserved: this.steps.map(s => s.observed), pendingTools: this.steps.filter(s=>!s.observed).map(s=>s.tool) }) +
      '. Compare each requested outcome with actual results. A matching tool name alone proves no goal. Check identifiers and counts. Report gaps and partial writes. Never claim a failed operation succeeded.' +
      (this.consecutive ? ' Change the failing approach or check current state before retrying.' : '') + '\n'
  }

  summary(lang: keyof typeof labels, stopped: boolean, research: boolean) {
    const [title, ok, pending, hint] = labels[lang]
    const clean = (s: string) => s.replace(/[^\p{L}\p{N} ,–_-]/gu, ' ').replace(/\s+/g, ' ').trim()
    const counts = (map: Map<string, number>) => [...map].map(([k,v]) => clean(k) + ' ×' + v).join(', ')
    const lines = []
    const operations = new Map([...this.successes].filter(([name]) => !research || !/^(web_search|search_news|search_wikipedia|search_academic|fetch_url|extract_article|read_document_url|deep_research)$/.test(name)))
    if (stopped && operations.size) lines.push(ok + ' — ' + counts(operations))
    if (this.failures.size) lines.push(pending + ' — ' + counts(this.failures))
    for (const step of this.steps) if (!step.observed) lines.push(pending + ' — ' + clean(step.goal))
    return lines.length ? '\n\n' + title + '\n' + lines.join('\n') + (stopped ? '\n' + hint : '') : ''
  }
}

export function isContinuation(messages: { role: string; content: string }[]): boolean {
  const previous = messages.at(-2)
  const current = messages.at(-1)
  return current?.role === 'user' && typeof current.content === 'string' && previous?.role === 'assistant' && /Ход работы|Work progress|Ход працы|Промежуточный результат поиска|Research checkpoint|Прамежкавы вынік пошуку/i.test(previous.content)
    && /^(продолж|дальше|продоўж|працяг|далей|continue|resume|go on)/i.test(current.content.trim())
}

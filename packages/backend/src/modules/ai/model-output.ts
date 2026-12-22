// Native tool syntax emitted in delta.content is protocol data, not an action.
// Hold only a possible opening-token suffix; ordinary text keeps streaming.
const markers = [
  '<｜dsml｜', '<|dsml|', '</｜dsml｜', '</|dsml|', '<｜tool▁calls▁begin｜>', '<｜tool▁call▁begin｜>',
  '<｜tool▁calls▁end｜>', '<｜tool▁call▁end｜>', '<|tool_calls_section_begin|>', '<|tool_calls_section_end|>',
  '<tool_call>', '</tool_call>', '<function_calls>', '</function_calls>', '<invoke name=', '<function=',
]

export class ModelTextGuard {
  blocked = false
  private pending = ''

  push(text: string): string {
    if (this.blocked) return ''
    this.pending += text
    const lower = this.pending.toLowerCase()
    let first = -1
    for (const marker of markers) {
      const at = lower.indexOf(marker)
      if (at >= 0 && (first < 0 || at < first)) first = at
    }
    if (first >= 0) {
      const safe = this.pending.slice(0, first)
      this.pending = ''; this.blocked = true
      return safe
    }
    let hold = 0
    for (const marker of markers) for (let size = Math.min(marker.length - 1, lower.length); size > hold; size--) {
      if (lower.endsWith(marker.slice(0, size))) { hold = size; break }
    }
    const safe = this.pending.slice(0, this.pending.length - hold)
    this.pending = this.pending.slice(this.pending.length - hold)
    return safe
  }

  finish(): string {
    if (this.blocked) return ''
    const value = this.pending
    this.pending = ''
    // A provider can terminate in the middle of its own opening control token.
    if (value.length >= 8 || (value.length >= 2 && /[｜|]/.test(value))) { this.blocked = true; return '' }
    return value
  }
}

export async function* guardModelText<T extends { type: string; text?: string }>(source: AsyncIterable<T>): AsyncGenerator<T | { type: 'protocol_error' } | { type: 'text'; text: string }> {
  const guard = new ModelTextGuard()
  let reported = false
  try {
    for await (const chunk of source) {
      if (chunk.type === 'text' && chunk.text) {
        const safe = guard.push(chunk.text)
        if (safe) yield { ...chunk, text: safe }
        if (guard.blocked && !reported) { reported = true; yield { type: 'protocol_error' } }
      } else yield chunk
    }
  } finally {
    const tail = guard.finish()
    if (tail) yield { type: 'text', text: tail }
    if (guard.blocked && !reported) yield { type: 'protocol_error' }
  }
}

/** Recovery text is released only after the whole answer passes validation. */
export class PlainAnswerBuffer {
  private guard = new ModelTextGuard()
  private value = ''
  private invalid = false
  push(text: string): void {
    const safe = this.guard.push(text)
    if (this.value.length + safe.length > 64_000) this.invalid = true
    else if (!this.invalid) this.value += safe
  }
  reject(): void { this.invalid = true }
  finish(): string | undefined {
    const tail = this.guard.finish()
    if (this.invalid || this.guard.blocked || this.value.length + tail.length > 64_000) return undefined
    return (this.value + tail).trim() || undefined
  }
}

export function claimAnswerRecovery(budget?: { used: boolean }): boolean {
  if (budget?.used) return false
  if (budget) budget.used = true
  return true
}

export const PLAIN_ANSWER_INSTRUCTION = '\n[Answer recovery]\nThe previous response was empty or contained internal tool protocol instead of a complete user-facing answer. All actions are now disabled. Use only the original question and the evidence already collected above. Give the best supported final answer in the user language; clearly state missing evidence. Do not request or imitate tools, output native control tokens, reveal internal protocol or claim an unexecuted calculation was executed. Do not repeat the search.\n'

export function failedAnswerRecovery(language = 'ru'): string {
  return ({ ru: '\n\nНе удалось получить корректный итоговый ответ модели. Выполнение новых действий остановлено.',
    en: '\n\nThe model could not produce a valid final answer. Further actions stopped.',
    be: '\n\nНе ўдалося атрымаць карэктны выніковы адказ мадэлі. Выкананне новых дзеянняў спынена.',
  } as Record<string, string>)[language] ?? failedAnswerRecovery('ru')
}

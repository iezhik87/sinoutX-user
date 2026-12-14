import type { TaskStatus } from '@prisma/client'

export const CLOSED_TASK_STATUSES: TaskStatus[] = ['DONE', 'CANCELLED']
export function taskStatus(value: unknown): TaskStatus | undefined {
  const status = value === 'IN_REVIEW' ? 'REVIEW' : value
  return ['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CANCELLED'].includes(String(status)) ? status as TaskStatus : undefined
}
export function isOpenTask(status: string): boolean { return !CLOSED_TASK_STATUSES.includes(status as TaskStatus) }
export const RECURRENCE_RULES = ['daily', 'weekly', 'biweekly', 'monthly', 'yearly', 'weekdays'] as const
export type RecurrenceRule = typeof RECURRENCE_RULES[number]
export function isValidRule(value: string | null | undefined): value is RecurrenceRule { return RECURRENCE_RULES.includes(value as RecurrenceRule) }

const formatters = new Map<string, Intl.DateTimeFormat>()
export function validTimeZone(value: string): boolean { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false } }
export function wallDate(date: Date, timeZone = 'UTC'): Date {
  let formatter = formatters.get(timeZone)
  if (!formatter) { formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); if (formatters.size > 32) formatters.clear(); formatters.set(timeZone, formatter) }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]))
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second, date.getUTCMilliseconds()))
}
export function fromWall(date: Date, timeZone: string): Date {
  let guess = date.getTime()
  const guesses: number[] = []
  for (let index = 0; index < 4; index++) { guesses.push(guess); const offset = wallDate(new Date(guess), timeZone).getTime() - guess; const next = date.getTime() - offset; if (next === guess) return new Date(guess); guess = next }
  // Spring-forward gap: move to the later valid local time, never backwards.
  return new Date(Math.max(...guesses.slice(-2)))
}

// Calendar arithmetic in UTC; preserve the anchor's day for monthly/yearly rules
// (Jan 31 -> Feb 28 -> Mar 31, never Mar 3). No process-local timezone dependency.
export function occurrenceAt(anchor: Date, rule: RecurrenceRule, index: number, timeZone = 'UTC'): Date {
  const date = wallDate(anchor, timeZone)
  if (rule === 'monthly' || rule === 'yearly') {
    const day = date.getUTCDate(); date.setUTCDate(1)
    if (rule === 'monthly') date.setUTCMonth(date.getUTCMonth() + index)
    else date.setUTCFullYear(date.getUTCFullYear() + index)
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(day, last))
  } else if (rule === 'weekdays') {
    let remaining = index
    if (remaining > 0 && [0, 6].includes(date.getUTCDay())) { do { date.setUTCDate(date.getUTCDate() + 1) } while ([0, 6].includes(date.getUTCDay())); remaining-- }
    const weeks = Math.floor(remaining / 5); date.setUTCDate(date.getUTCDate() + weeks * 7); remaining %= 5
    while (remaining-- > 0) { date.setUTCDate(date.getUTCDate() + 1); while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1) }
  } else date.setUTCDate(date.getUTCDate() + index * (rule === 'weekly' ? 7 : rule === 'biweekly' ? 14 : 1))
  return fromWall(date, timeZone)
}
function nextIndex(anchor: Date, rule: RecurrenceRule, after: Date, timeZone: string): number {
  // Seek over old series rather than generating thousands of past occurrences.
  let low = 0, high = 1
  while (high < 131072 && occurrenceAt(anchor, rule, high, timeZone) <= after) high *= 2
  while (low + 1 < high) { const mid = Math.floor((low + high) / 2); if (occurrenceAt(anchor, rule, mid, timeZone) <= after) low = mid; else high = mid }
  return high
}
export function nextOccurrence(anchor: Date, rule: RecurrenceRule, after = anchor, timeZone = 'UTC'): Date { return occurrenceAt(anchor, rule, nextIndex(anchor, rule, after, timeZone), timeZone) }
export function recurringDates(anchor: Date, rule: RecurrenceRule, from: Date, to: Date, max = 400, timeZone = 'UTC'): Date[] {
  const dates: Date[] = []
  let index = anchor >= from ? 0 : nextIndex(anchor, rule, new Date(from.getTime() - 1), timeZone)
  let date = occurrenceAt(anchor, rule, index, timeZone)
  while (date < to && dates.length < max) { dates.push(date); date = occurrenceAt(anchor, rule, ++index, timeZone) }
  return dates
}

export function shiftReminders(reminders: Date[], delta: number): Date[] { return reminders.map(date => new Date(date.getTime() + delta)) }
export function shiftedEventEnd(start: Date, end: Date | null, nextStart: Date, allDay: boolean, timeZone = 'UTC'): Date | null {
  if (!end) return null
  if (!allDay) return new Date(end.getTime() + nextStart.getTime() - start.getTime())
  const days = Math.round((wallDate(end, timeZone).getTime() - wallDate(start, timeZone).getTime()) / 86400000)
  return occurrenceAt(nextStart, 'daily', Math.max(1, days), timeZone)
}
export function taskTimeZone(anchor: Date, timeZone = 'UTC'): string { return anchor.getUTCHours() === 0 && anchor.getUTCMinutes() === 0 && anchor.getUTCSeconds() === 0 ? 'UTC' : timeZone }

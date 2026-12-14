import type { PrismaClient } from '@prisma/client'
import { CLOSED_TASK_STATUSES, wallDate, fromWall, validTimeZone } from '../../lib/planning.js'

const sections = { now: 'Сегодня и просроченные', next: 'Ближайшие', later: 'Без срока' }
export type Section = keyof typeof sections
const size = 6

export function taskDate(date: Date, zone: string) {
  return new Intl.DateTimeFormat('ru', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: zone }).format(date)
}

export async function taskMenu(db: PrismaClient, workspaceId: string, section: Section, page: number, tz?: string, notice?: string) {
  const zone = tz && validTimeZone(tz) ? tz : 'UTC'
  const tomorrow = wallDate(new Date(), zone)
  tomorrow.setUTCHours(24, 0, 0, 0)
  const cutoff = fromWall(tomorrow, zone)
  const where = { project: { workspaceId }, isDeleted: false, status: { notIn: CLOSED_TASK_STATUSES },
    dueDate: section === 'now' ? { lt: cutoff } : section === 'next' ? { gte: cutoff } : null }
  const total = await db.task.count({ where })
  const current = Math.min(page, Math.max(0, Math.ceil(total / size) - 1))
  const rows = await db.task.findMany({ where, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], skip: current * size, take: size,
    select: { id: true, title: true, dueDate: true, project: { select: { name: true } } } })
  const button = (text: string, callback_data: string) => ({ text, callback_data })
  const nav = (s: Section, n: number) => 'tl:' + s + ':' + n
  const lines = rows.map((t, i) => (i+1) + '. ' + t.title.slice(0, 130) + ' · ' + t.project.name.slice(0, 45) + (t.dueDate ? ' · ' + taskDate(t.dueDate, zone) : ''))
  const keyboard = rows.map((t,i) => [button('✅ ' + (i+1) + '. ' + t.title.slice(0, 40), nav(section,current) + ':' + t.id)])
  const pages = []
  if (current > 0) pages.push(button('← Назад', nav(section,current-1)))
  if ((current+1)*size < total) pages.push(button('Дальше →', nav(section,current+1)))
  if (pages.length) keyboard.push(pages)
  keyboard.push((Object.keys(sections) as Section[]).filter(s => s !== section).map(s => button(sections[s], nav(s,0))))
  return { text: [notice, sections[section] + ' · ' + total, lines.join('\n') || 'Задач нет.'].filter(Boolean).join('\n\n'), reply_markup: { inline_keyboard: keyboard } }
}

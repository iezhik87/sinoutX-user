import type { PrismaClient } from '@prisma/client'
import { CLOSED_TASK_STATUSES, wallDate, fromWall, validTimeZone } from '../../lib/planning.js'

export const taskLabels = {
  ru: {
    now: 'Сегодня и просроченные', next: 'Ближайшие', later: 'Без срока',
    back: 'Назад', forward: 'Дальше', empty: 'Задач нет.', done: '✅ Закрыто', due: 'Следующий срок',
    unavailable: 'Задача уже закрыта или недоступна.', wrongChat: 'Задачи недоступны в этом чате',
    deleted: '🗑 Удалено', moved: '🕑 Срок +1 день', command: 'Мои задачи',
  },
  en: {
    now: 'Today and overdue', next: 'Upcoming', later: 'No due date',
    back: 'Back', forward: 'Next', empty: 'No tasks.', done: '✅ Completed', due: 'Next due date',
    unavailable: 'Task already closed or unavailable.', wrongChat: 'Tasks are unavailable in this chat',
    deleted: '🗑 Deleted', moved: '🕑 Due date moved by one day', command: 'My tasks',
  },
  be: {
    now: 'Сёння і пратэрмінаваныя', next: 'Найбліжэйшыя', later: 'Без тэрміну',
    back: 'Назад', forward: 'Далей', empty: 'Задач няма.', done: '✅ Закрыта', due: 'Наступны тэрмін',
    unavailable: 'Задача ўжо закрытая або недаступная.', wrongChat: 'Задачы недаступныя ў гэтым чаце',
    deleted: '🗑 Выдалена', moved: '🕑 Тэрмін перанесены на дзень', command: 'Мае задачы',
  },
}
type Language = keyof typeof taskLabels
const commands: Record<Language, { today: string, balance: string, new: string, help: string }> = {
  ru: { today: 'Сегодня: задачи и события', balance: 'Баланс счетов', new: 'Новый диалог (сбросить контекст)', help: 'Помощь' },
  en: { today: 'Today’s tasks and events', balance: 'Account balances', new: 'New chat (reset context)', help: 'Help' },
  be: { today: 'Задачы і падзеі на сёння', balance: 'Баланс рахункаў', new: 'Новы дыялог (скінуць кантэкст)', help: 'Дапамога' },
}

export const telegramCommandMenus = (Object.keys(commands) as Language[]).map(lang => ({
  ...(lang === 'ru' ? {} : { language_code: lang }),
  commands: [
    { command: 'tasks', description: '📋 ' + taskLabels[lang].command },
    { command: 'today', description: '📅 ' + commands[lang].today },
    { command: 'balance', description: '💰 ' + commands[lang].balance },
    { command: 'new', description: '🆕 ' + commands[lang].new },
    { command: 'help', description: 'ℹ️ ' + commands[lang].help },
  ],
}))

export function taskLanguage(from: unknown): Language {
  const code = String((from as {language_code?: string} | null)?.language_code).toLowerCase().split(/[-_]/)[0]
  return Object.hasOwn(taskLabels, code) ? code as Language : 'ru'
}

export function isTaskListCommand(text: string) {
  const command = text.replace(/^📋\s*/u, '').trim().toLowerCase()
  return /^\/tasks(?:@\w+)?$/.test(command) || Object.values(taskLabels).some(t => t.command.toLowerCase() === command)
}

const sections = ['now', 'next', 'later'] as const
export type Section = typeof sections[number]
const size = 6

export function taskDate(date: Date, zone: string, lang: Language = 'ru') {
  return new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: zone }).format(date)
}

export async function taskMenu(db: PrismaClient, workspaceId: string, section: Section, page: number, tz?: string, notice?: string, lang: Language = 'ru') {
  const labels = taskLabels[lang]
  const zone = tz && validTimeZone(tz) ? tz : 'UTC'
  const tomorrow = wallDate(new Date(), zone)
  tomorrow.setUTCHours(24, 0, 0, 0)
  const cutoff = fromWall(tomorrow, zone)
  const where = { project: { workspaceId, trashedAt: null }, isDeleted: false, status: { notIn: CLOSED_TASK_STATUSES },
    dueDate: section === 'now' ? { lt: cutoff } : section === 'next' ? { gte: cutoff } : null }
  const total = await db.task.count({ where })
  const current = Math.min(page, Math.max(0, Math.ceil(total / size) - 1))
  const rows = await db.task.findMany({ where, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], skip: current * size, take: size,
    select: { id: true, title: true, dueDate: true, project: { select: { name: true } } } })
  const button = (text: string, callback_data: string) => ({ text, callback_data })
  const nav = (s: Section, n: number) => 'tl:' + s + ':' + n
  const lines = rows.map((t, i) => (i+1) + '. ' + t.title.slice(0, 130) + ' · ' + t.project.name.slice(0, 45) + (t.dueDate ? ' · ' + taskDate(t.dueDate, zone, lang) : ''))
  const keyboard = rows.map((t,i) => [button('✅ ' + (i+1) + '. ' + t.title.slice(0, 40), nav(section,current) + ':' + t.id)])
  const pages = []
  if (current > 0) pages.push(button('← ' + labels.back, nav(section,current-1)))
  if ((current+1)*size < total) pages.push(button(labels.forward + ' →', nav(section,current+1)))
  if (pages.length) keyboard.push(pages)
  keyboard.push(sections.filter(s => s !== section).map(s => button(labels[s], nav(s,0))))
  return { text: [notice, labels[section] + ' · ' + total, lines.join('\n') || labels.empty].filter(Boolean).join('\n\n'), reply_markup: { inline_keyboard: keyboard } }
}

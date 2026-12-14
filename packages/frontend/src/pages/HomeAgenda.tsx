import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addDays, format, startOfWeek } from 'date-fns'
import { Bell, CalendarDays, ChevronLeft, ChevronRight, Circle, Repeat2, Check, ListChecks, X } from 'lucide-react'
import { calendarApi, taskApi, type AgendaItem, type DashboardStats } from '@/api/client'
import { browserTimeZone } from '@/lib/planning'
import { useLanguageStore } from '@/stores/languageStore'
import { getIntlLocale } from '@/i18n/dateLocale'
import { useT } from '@/i18n'

const key = (date: Date) => format(date, 'yyyy-MM-dd')

function onDay(item: AgendaItem, date: Date) {
  const day = key(date)
  if (item.allDay) {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: item.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    const start = fmt.format(new Date(item.startAt))
    return start === day || (start < day && item.endAt && fmt.format(new Date(item.endAt)) > day)
  }
  const start = new Date(item.startAt)
  return key(start) === day || (start < date && item.endAt && new Date(item.endAt) > date)
}

function useWeek(workspaceId: string, date: Date) {
  const monday = startOfWeek(date, { weekStartsOn: 1 })
  const range = { workspaceId, from: monday.toISOString(), to: addDays(monday, 7).toISOString(), timeZone: browserTimeZone() }
  const agenda = useQuery({
    queryKey: ['calendar-agenda', workspaceId, 'home', range],
    queryFn: () => calendarApi.agenda(range),
    staleTime: 30000,
    refetchInterval: 60000,
  })
  const rows = (agenda.data?.items ?? []).filter(i => i.status !== 'DONE' && i.status !== 'CANCELLED')
  return { monday, agenda, rows, selected: rows.filter(i => onDay(i, date)) }
}

export function TodaySummary({ workspaceId, today, overdue }: { workspaceId: string; today: string; overdue?: number }) {
  const { language } = useLanguageStore()
  const t = useT()
  const { agenda, selected } = useWeek(workspaceId, new Date(today + 'T00:00:00'))
  const count = (kind: AgendaItem['kind']) => selected.filter(i => i.kind === kind).length
  const events = language === 'en' ? 'Events' : language === 'be' ? 'Падзеі' : 'События'
  const reminders = language === 'en' ? 'Reminders' : language === 'be' ? 'Напаміны' : 'Напоминания'
  return <Link to={'/calendar?date=' + today} className="home-summary">
    {agenda.isSuccess && !agenda.data.truncated ? <>
      <span><ListChecks size={15}/>{language === 'en' ? 'Tasks' : language === 'be' ? 'Задачы' : 'Задачи'} · {count('task')}</span>
      <span><CalendarDays size={15}/>{events} · {count('event')}</span>
      <span><Bell size={15}/>{reminders} · {count('reminder')}</span>
    </> : <span>{agenda.isLoading ? '…' : language === 'en' ? 'Open calendar' : language === 'be' ? 'Адкрыць каляндар' : 'Открыть календарь'} ↗</span>}
    {overdue !== undefined && overdue > 0 && <span className="home-late">{t.dashboard.overdueTasks} · {overdue}</span>}
  </Link>
}

export function HomeAgenda({ workspaceId, today, dashboard, writable }: {
  workspaceId: string; today: string; dashboard?: DashboardStats; writable: boolean
}) {
  const { language } = useLanguageStore()
  const l = (ru: string, en: string, be: string) => language === 'en' ? en : language === 'be' ? be : ru
  const intl = getIntlLocale(language)
  const t = useT()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<Date>()
  const date = picked ?? new Date(today + 'T00:00:00')
  const { monday, agenda, rows, selected } = useWeek(workspaceId, date)
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i))
  const complete = useMutation({
    mutationFn: (id: string) => taskApi.update(id, { status: 'DONE' }),
    onSuccess: () => Promise.all(['calendar-agenda', 'dashboard-stats', 'tasks', 'projects', 'dashboard-tasks'].map(name =>
      qc.invalidateQueries({ queryKey: [name] }))),
  })
  const nextDue = complete.data?.nextDue
  // Midnight UTC represents a date-only deadline, including west of UTC.
  const nextDate = nextDue && new Date(/T00:00:00(?:\.000)?Z$/.test(nextDue) ? nextDue.slice(0,10) + 'T00:00:00' : nextDue)
  const late = key(date) === today ? dashboard?.overdueTasks ?? [] : []
  const taskLink = (project: string, id: string) => '/projects/' + project + '/tasks?taskId=' + id
  const check = (id: string, title: string) => <button disabled={!writable || complete.isPending}
    aria-label={l('Завершить ', 'Complete ', 'Завяршыць ') + title} onClick={() => complete.mutate(id)}><Circle size={17}/></button>
  return <>
    <div className="home-line week-nav">
      <button aria-label={l('Предыдущая неделя','Previous week','Папярэдні тыдзень')} onClick={() => setPicked(addDays(date,-7))}><ChevronLeft size={16}/></button>
      <button onClick={() => setPicked(undefined)}>{date.toLocaleDateString(intl, { day:'numeric', month:'long' })} · {l('Сегодня','Today','Сёння')}</button>
      <button aria-label={l('Следующая неделя','Next week','Наступны тыдзень')} onClick={() => setPicked(addDays(date,7))}><ChevronRight size={16}/></button>
      <Link className="ml-auto" to={'/calendar?date=' + key(date)}>{l('Календарь','Calendar','Каляндар')} ↗</Link>
    </div>
    <div className="home-week">{days.map(d => <button key={key(d)} aria-pressed={key(d) === key(date)}
      aria-current={key(d) === today ? 'date' : undefined} onClick={() => setPicked(d)}>
      {d.toLocaleDateString(intl,{ weekday:'short' })}<b>{d.getDate()}</b>
      <i className={rows.some(i => onDay(i,d)) ? 'marked' : ''}/>
    </button>)}</div>
    {agenda.isLoading && '…'}
    {agenda.isError && <button onClick={() => void agenda.refetch()}>{l('Ошибка календаря · Повторить','Calendar error · Retry','Памылка календара · Паўтарыць')}</button>}
    {agenda.data?.truncated && <Link to="/calendar">{l('Показана часть записей','Partial list','Паказана частка запісаў')} ↗</Link>}
    {complete.isError && <p role="alert">{l('Не удалось закрыть задачу','Could not complete task','Не ўдалося закрыць задачу')}</p>}
    {complete.isSuccess && <div className="home-result" role="status">
      <Check size={16}/>
      <div className="min-w-0 flex-1">
        <div className="truncate">{l('Готово','Done','Гатова')} · {complete.data.title}</div>
        {nextDate && <button onClick={() => { setPicked(nextDate); complete.reset() }}>
          {l('Следующий срок','Next due','Наступны тэрмін')} · {nextDate.toLocaleDateString(intl,{day:'numeric',month:'long',year:'numeric'})} →
        </button>}
      </div>
      <button aria-label={t.common.close} onClick={() => complete.reset()}><X size={15}/></button>
    </div>}
    {agenda.isSuccess && !selected.length && !agenda.data.truncated && <p>{l('На этот день ничего не запланировано','Nothing scheduled','Нічога не запланавана')}</p>}
    {selected.map(i => <div className="home-row" key={i.id}>
      {i.kind === 'reminder' ? <Bell size={16}/> : i.kind === 'event' ? <CalendarDays size={16}/> : i.projected ? <Repeat2 size={16}/> : check(i.entityId,i.title)}
      <Link className="min-w-0 flex-1" to={i.entityType === 'task' ? taskLink(i.projectId,i.entityId) : '/projects/' + i.projectId + '/calendar?date=' + key(date)}>
        <div className="truncate">{i.title}</div><small>{i.project.name}{i.recurring && ' ↻'}</small>
      </Link>
      <small>{i.allDay ? l('Весь день','All day','Увесь дзень') : format(new Date(i.startAt),'HH:mm')}</small>
    </div>)}
    {!!late.length && <p className="home-late">{t.dashboard.overdueTasks} · {dashboard?.overdueCount ?? late.length}</p>}
    {late.map(i => <div key={i.id} className="home-row">{check(i.id,i.title)}
      <Link className="flex-1 truncate" to={taskLink(i.projectId,i.id)}>{i.title}</Link><small>{format(new Date(i.dueDate),'dd.MM')}</small>
    </div>)}
  </>
}

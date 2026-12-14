import { useState, useRef } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import FullCalendar from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/daygrid'
import timeGridPlugin from '@fullcalendar/timegrid'
import interactionPlugin from '@fullcalendar/interaction'
import type { EventDropArg } from '@fullcalendar/core'
import { calendarApi, taskApi, projectApi, noteApi, type AgendaItem, type CalendarEvent, type Task } from '@/api/client'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { Header } from '@/components/layout/Header'
import { Modal } from '@/components/common/Modal'
import { ReminderFields } from '@/components/common/ReminderFields'
import { TaskEditModal } from '@/components/tasks/TaskEditModal'
import { browserTimeZone, localDateTime, recurrenceOptions, savedDate } from '@/lib/planning'
import { useLanguageStore } from '@/stores/languageStore'

const labels = { task: 'Задачи', event: 'События', reminder: 'Напоминания' }
const colors = { task: '#6366f1', event: '#059669', reminder: '#d97706' }
const errorText = (e: unknown) => e instanceof Error ? e.message : 'Не удалось сохранить изменения'
function calendarDate(value: string, zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value))
}
function nextDay(value: string) { const d = new Date(`${value}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) }

export function CalendarPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const workspaceId = useWorkspaceStore(s => s.currentWorkspaceId)
  const language = useLanguageStore(s => s.language)
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const date = params.get('date') ?? ''
  const initialDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) ? date : undefined
  const calendarRef = useRef<FullCalendar>(null)
  const [range, setRange] = useState(() => { const n = new Date(); return { from: new Date(n.getFullYear(), n.getMonth(), 1).toISOString(), to: new Date(n.getFullYear(), n.getMonth() + 1, 1).toISOString() } })
  const [includeClosed, setIncludeClosed] = useState(false)
  const [types, setTypes] = useState({ task: true, event: true, reminder: true })
  const [projectFilter, setProjectFilter] = useState('')
  const [search, setSearch] = useState('')
  const [list, setList] = useState(false)
  const [error, setError] = useState('')
  const [task, setTask] = useState<Task | null>(null)
  const [editor, setEditor] = useState<{ start: string; event?: CalendarEvent } | null>(null)
  const [loadingItem, setLoadingItem] = useState(false)
  const projects = useQuery({ queryKey: ['projects', workspaceId], queryFn: () => projectApi.listByWorkspace(workspaceId!), enabled: !!workspaceId })
  const agenda = useQuery({
    queryKey: ['calendar-agenda', workspaceId, projectId, range, includeClosed],
    queryFn: () => calendarApi.agenda({ workspaceId: workspaceId ?? undefined, projectId, ...range, includeClosed, timeZone: browserTimeZone() }),
    enabled: !!(workspaceId || projectId), refetchInterval: 60000,
  })
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['calendar-agenda'] }); void qc.invalidateQueries({ queryKey: ['tasks'] }); void qc.invalidateQueries({ queryKey: ['events'] }) }
  const items = (agenda.data?.items ?? []).filter(i => types[i.kind] && (!projectFilter || i.projectId === projectFilter) && i.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  async function openItem(item: AgendaItem) {
    setLoadingItem(true); setError('')
    try {
      if (item.entityType === 'task') setTask(await taskApi.getById(item.entityId))
      else { const event = await calendarApi.getById(item.entityId); setEditor({ start: event.startAt, event }) }
    } catch (e) { setError(errorText(e)) } finally { setLoadingItem(false) }
  }
  async function move(arg: EventDropArg) {
    const item = arg.event.extendedProps.item as AgendaItem
    try {
      const data = { moveDays: arg.delta.days, moveMilliseconds: arg.delta.milliseconds }
      if (item.entityType === 'task') await taskApi.update(item.entityId, data)
      else await calendarApi.update(item.entityId, data)
      refresh()
    } catch (e) { arg.revert(); setError(errorText(e)) }
  }
  const events = items.map(item => {
    const closed = item.status === 'DONE' || item.status === 'CANCELLED'
    const start = item.allDay ? calendarDate(item.startAt, item.timeZone) : item.startAt
    let end = item.endAt ? item.allDay ? calendarDate(item.endAt, item.timeZone) : item.endAt : undefined
    if (item.allDay && item.kind === 'task') end = nextDay(end ?? start)
    return { id: item.id, title: `${item.kind === 'reminder' ? '⏰ ' : item.kind === 'task' ? '☑ ' : ''}${closed ? '✓ ' : ''}${item.title}${item.projected ? ' ↻' : ''}`, start, end, allDay: item.allDay,
      backgroundColor: closed ? '#64748b' : colors[item.kind], borderColor: 'transparent',
      editable: !item.projected && item.kind !== 'reminder' && !closed,
      durationEditable: false, extendedProps: { item } }
  })
  return <div className="flex flex-col h-full min-h-0">
    <Header title="Календарь" actions={<button className="btn-primary" onClick={() => setEditor({ start: new Date().toISOString() })}>+ Создать</button>} />
    <div className="planning-calendar p-3 sm:p-5 overflow-auto flex-1 space-y-3">
      <style>{'@media(max-width:640px){.planning-calendar .fc-header-toolbar{flex-wrap:wrap;gap:12px}.planning-calendar .fc-toolbar-title{font-size:1.15rem}.planning-calendar .fc-toolbar-chunk:last-child{width:100%}.planning-calendar .fc-toolbar-chunk:last-child .fc-button-group{width:100%}}'}</style>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {Object.entries(labels).map(([kind, label]) => <label key={kind} className="flex gap-1 items-center"><input type="checkbox" checked={types[kind as keyof typeof types]} onChange={e => setTypes({ ...types, [kind]: e.target.checked })} />{label}</label>)}
        <label className="flex gap-1 items-center"><input type="checkbox" checked={includeClosed} onChange={e => setIncludeClosed(e.target.checked)} />Закрытые задачи</label>
        {!projectId && <select aria-label="Проект" className="bg-surface-900 rounded p-2" value={projectFilter} onChange={e => setProjectFilter(e.target.value)}><option value="">Все проекты</option>{projects.data?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <input aria-label="Поиск в календаре" placeholder="Поиск в календаре" value={search} onChange={e => setSearch(e.target.value)} className="bg-surface-900 border border-slate-700 rounded p-2 min-w-0" />
        <button className="btn-ghost" onClick={() => setList(!list)}>{list ? 'Сетка' : 'Список'}</button>
        <button className="btn-ghost" onClick={() => void agenda.refetch()}>Обновить</button>
        <label className="text-xs flex gap-2 items-center">Перейти к дате<input aria-label="Перейти к дате" type="date" className="bg-surface-900 border border-slate-700 rounded p-2" onChange={e => { if (e.target.value) calendarRef.current?.getApi().gotoDate(e.target.value) }} /></label>
        {'Notification' in window && Notification.permission === 'default' && <button className="btn-ghost" onClick={() => void Notification.requestPermission()}>Включить уведомления</button>}
      </div>
      <p className="text-xs text-slate-500">Часовой пояс: {browserTimeZone()}. Повторы ↻ открывают текущую запись серии. При переносе записи напоминания сдвигаются вместе с ней.</p>
      {(agenda.isFetching || loadingItem) && <p role="status" className="text-sm text-slate-400">Загрузка…</p>}
      {(error || agenda.isError) && <div role="alert" className="text-red-400">{error || 'Не удалось загрузить календарь. Повторите запрос кнопкой «Обновить».'}</div>}
      {agenda.data?.truncated && <p role="alert" className="text-amber-400">Записей слишком много. Выберите меньший период или календарь проекта.</p>}
      <div className={list ? 'agenda-list-calendar' : ''}>
      {list && <style>{'.agenda-list-calendar .fc-view-harness { display: none; }'}</style>}
      <FullCalendar initialDate={initialDate} ref={calendarRef} plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]} initialView="dayGridMonth" locale={language} firstDay={1} nowIndicator
        headerToolbar={{ left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,timeGridDay' }}
        buttonText={{ today: 'Сегодня', month: 'Месяц', week: 'Неделя', day: 'День' }} height="auto"
        events={list ? [] : events} editable eventDurationEditable={false} eventDrop={move}
        eventAllow={(drop, dragged) => !dragged || drop.allDay === dragged.allDay}
        datesSet={info => setRange(old => old.from === info.start.toISOString() && old.to === info.end.toISOString() ? old : { from: info.start.toISOString(), to: info.end.toISOString() })}
        dateClick={arg => setEditor({ start: arg.date.toISOString() })}
        eventClick={arg => void openItem(arg.event.extendedProps.item as AgendaItem)} />
      </div>
      {list && <div className="divide-y divide-slate-800">{items.length === 0 && !agenda.isPending && <p className="p-5 text-slate-500">В этом периоде записей нет.</p>}{items.map(item => <button key={item.id} className="w-full text-left py-3 flex gap-3 hover:bg-slate-800/30" onClick={() => void openItem(item)}>
        <span className="text-xs w-36 shrink-0">{new Date(item.startAt).toLocaleString('ru', item.allDay ? { dateStyle: 'medium', timeZone: item.timeZone } : { dateStyle: 'medium', timeStyle: 'short' })}</span>
        <span className="min-w-0 flex-1 break-words">{item.title}<span className="block text-xs text-slate-500">{labels[item.kind]} · {item.project.name}{item.projected ? ' · повтор' : ''}{item.status === 'DONE' ? ' · завершена' : item.status === 'CANCELLED' ? ' · отменена' : ''}</span></span>
      </button>)}</div>}
    </div>
    {task && <TaskEditModal key={task.id} task={task} onClose={() => { setTask(null); refresh() }} />}
    {editor && <CalendarEntryModal key={editor.event?.id ?? editor.start} event={editor.event} start={editor.start} projectId={projectId} projects={projects.data ?? []} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); refresh() }} />}
  </div>
}

function CalendarEntryModal({ event, start, projectId, projects, onClose, onSaved }: { event?: CalendarEvent; start: string; projectId?: string; projects: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const workspaceId = useWorkspaceStore(s => s.currentWorkspaceId)
  const [kind, setKind] = useState('event')
  const [project, setProject] = useState(event?.projectId ?? projectId ?? projects[0]?.id ?? '')
  const [title, setTitle] = useState(event?.title ?? '')
  const [description, setDescription] = useState(event?.description ?? '')
  const [location, setLocation] = useState(event?.location ?? '')
  const [from, setFrom] = useState(localDateTime(event?.startAt ?? start))
  const [to, setTo] = useState(localDateTime(event?.endAt))
  const [allDay, setAllDay] = useState(event?.allDay ?? false)
  const [rule, setRule] = useState(event?.isRecurring ? event.recurrenceRule ?? '' : '')
  const [reminders, setReminders] = useState(event?.reminderAt ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = 'w-full bg-surface-950 border border-slate-700 rounded p-2 text-sm'
  async function save() {
    setBusy(true); setError('')
    try {
      const startAt = savedDate(from, event?.startAt)!
      const endAt = savedDate(to, event?.endAt)
      if (kind === 'note') await noteApi.create({ workspaceId: workspaceId!, projectId: project, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: title }] }] } })
      else if (kind === 'task' && !event) await taskApi.create({ projectId: project, title, startDate: endAt ? startAt : null, dueDate: endAt ?? startAt, isRecurring: !!rule, recurrenceRule: rule || null, reminderAt: reminders, timeZone: browserTimeZone() })
      else {
        const data = { title, description, location, startAt, endAt, allDay, isRecurring: !!rule, recurrenceRule: rule || null, timeZone: event?.timeZone ?? browserTimeZone(), reminderAt: event && JSON.stringify(event.reminderAt) === JSON.stringify(reminders) ? undefined : reminders }
        if (event) await calendarApi.update(event.id, data)
        else await calendarApi.create({ ...data, endAt: endAt ?? undefined, projectId: project })
      }
      onSaved()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  return <Modal open onClose={onClose} title={event ? 'Редактировать событие' : 'Новая запись'}>
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); void save() }}>
      {!event && <><select aria-label="Тип записи" className={input} value={kind} onChange={e => setKind(e.target.value)}><option value="event">Событие</option><option value="task">Задача</option><option value="note">Заметка</option></select>
        <select aria-label="Проект записи" className={input} required value={project} onChange={e => setProject(e.target.value)}><option value="" disabled>Выберите проект</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></>}
      <input aria-label="Название" placeholder="Название" className={input} required maxLength={500} value={title} onChange={e => setTitle(e.target.value)} />
      {kind !== 'note' && <><label className="block text-xs">{kind === 'task' ? 'Начало / срок' : 'Начало'}<input className={input} required type={allDay && kind === 'event' ? 'date' : 'datetime-local'} value={allDay && kind === 'event' ? from.slice(0, 10) : from} onChange={e => setFrom(e.target.value.length === 10 ? `${e.target.value}T00:00` : e.target.value)} /></label>
      <label className="block text-xs">{kind === 'task' ? 'Конечный срок (необязательно)' : 'Окончание (необязательно)'}<input className={input} type={allDay && kind === 'event' ? 'date' : 'datetime-local'} min={allDay && kind === 'event' ? from.slice(0, 10) : from} value={allDay && kind === 'event' ? to.slice(0, 10) : to} onChange={e => setTo(e.target.value.length === 10 ? `${e.target.value}T00:00` : e.target.value)} /></label></>}
      {kind === 'event' && <><label className="flex gap-2 text-sm"><input type="checkbox" checked={allDay} onChange={e => { setAllDay(e.target.checked); if (e.target.checked) { setFrom(`${from.slice(0, 10)}T00:00`); if (to) setTo(`${to.slice(0, 10)}T00:00`) } }} />Весь день (окончание — начало следующего дня)</label>
        <input aria-label="Место" placeholder="Место" className={input} value={location} onChange={e => setLocation(e.target.value)} />
        <textarea aria-label="Описание" placeholder="Описание" className={input} value={description} onChange={e => setDescription(e.target.value)} /></>}
      {kind !== 'note' && <label className="block text-xs">Повтор<select aria-label="Повтор" className={input} value={rule} onChange={e => setRule(e.target.value)}>{recurrenceOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      {event?.isRecurring && <p className="text-xs text-amber-400">Изменения относятся к текущей записи и будущим повторам. Прошедшие записи сохраняются.</p>}
      {kind !== 'note' && <ReminderFields value={reminders} onChange={setReminders} />}
      {error && <p role="alert" className="text-red-400 text-sm">{error}</p>}
      <div className="flex gap-2 justify-end">
        {event && <button type="button" disabled={busy} className="btn-danger mr-auto" onClick={async () => { if (!confirm(event.isRecurring ? 'Удалить событие и его будущие повторы?' : 'Удалить событие?')) return; setBusy(true); try { await calendarApi.delete(event.id); onSaved() } catch (e) { setError(errorText(e)) } finally { setBusy(false) } }}>Удалить</button>}
        <button type="button" className="btn-ghost" onClick={onClose}>Отмена</button><button disabled={busy || !project || !title.trim()} className="btn-primary">{busy ? 'Сохранение…' : 'Сохранить'}</button>
      </div>
    </form>
  </Modal>
}

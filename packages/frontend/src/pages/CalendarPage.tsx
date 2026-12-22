import { calendarLoad } from '@/lib/calendarLoad'
import { useT } from '@/i18n'
import { getIntlLocale } from '@/i18n/dateLocale'
import { projectDisplayName } from '@/lib/projectName'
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
import { browserTimeZone, localDateTime, savedDate } from '@/lib/planning'
import { useLanguageStore } from '@/stores/languageStore'

const colors = { task: '#6366f1', event: '#059669', reminder: '#d97706' }
function calendarDate(value: string, zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value))
}
function nextDay(value: string) { const d = new Date(`${value}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) }

export function CalendarPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const workspaceId = useWorkspaceStore(s => s.currentWorkspaceId)
  const language = useLanguageStore(s => s.language)
  const t = useT(), a = t.calendar
  const labels = { task: a.tasks, event: a.events, reminder: a.reminders }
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
  const [error, setError] = useState<'openFailed' | 'saveFailed' | 'deleteFailed' | ''>('')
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
  const load=calendarLoad(items,range)
  const duration=(minutes:number)=>[
    minutes>=60?new Intl.NumberFormat(getIntlLocale(language),{style:'unit',unit:'hour',unitDisplay:'short'}).format(Math.floor(minutes/60)):'',
    minutes%60||!minutes?new Intl.NumberFormat(getIntlLocale(language),{style:'unit',unit:'minute',unitDisplay:'short'}).format(minutes%60):'',
  ].filter(Boolean).join(' ')
  const [slot,setSlot]=useState<AgendaItem|null>(null)
  const skipped=(agenda.data?.skipped??[]).filter(i=>types[i.kind]&&(!projectFilter||i.projectId===projectFilter)&&i.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const slotDate=(item:AgendaItem)=>new Date(item.startAt).toLocaleString(getIntlLocale(language),
    item.allDay?{dateStyle:'medium',timeZone:item.timeZone}:{dateStyle:'medium',timeStyle:'short'})
  async function changeSlot(item:AgendaItem,skip:boolean){
    setLoadingItem(true)
    setError('')
    try{
      await calendarApi.exception(item,skip)
      setSlot(null)
    }catch{setError('saveFailed')}
    finally{setLoadingItem(false);refresh()}
  }
  async function openItem(item: AgendaItem,series=false) {
    if(item.projected&&item.occurrenceAt&&!series){setError('');setSlot(item);return}
    setSlot(null)
    setLoadingItem(true); setError('')
    try {
      if (item.entityType === 'task') setTask(await taskApi.getById(item.entityId))
      else { const event = await calendarApi.getById(item.entityId); setEditor({ start: event.startAt, event }) }
    } catch { setError('openFailed') } finally { setLoadingItem(false) }
  }
  async function move(arg: EventDropArg) {
    const item = arg.event.extendedProps.item as AgendaItem
    try {
      const data = { moveDays: arg.delta.days, moveMilliseconds: arg.delta.milliseconds }
      if (item.entityType === 'task') await taskApi.update(item.entityId, data)
      else await calendarApi.update(item.entityId, data)
      refresh()
    } catch { arg.revert(); setError('saveFailed') }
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
    <Header title={a.title} actions={<button className="btn-primary" onClick={() => setEditor({ start: new Date().toISOString() })}>+ {t.sidebar.create}</button>} />
    <div className="planning-calendar p-3 sm:p-5 overflow-auto flex-1 space-y-3">
      <style>{'@media(max-width:640px){.planning-calendar .fc-header-toolbar{flex-wrap:wrap;gap:12px}.planning-calendar .fc-toolbar-title{font-size:1.15rem}.planning-calendar .fc-toolbar-chunk:last-child{width:100%}.planning-calendar .fc-toolbar-chunk:last-child .fc-button-group{width:100%}}'}</style>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {Object.entries(labels).map(([kind, label]) => <label key={kind} className="flex gap-1 items-center"><input type="checkbox" checked={types[kind as keyof typeof types]} onChange={e => setTypes({ ...types, [kind]: e.target.checked })} />{label}</label>)}
        <label className="flex gap-1 items-center"><input type="checkbox" checked={includeClosed} onChange={e => setIncludeClosed(e.target.checked)} />{a.closed}</label>
        {!projectId && <select aria-label={a.project} className="bg-surface-900 rounded p-2" value={projectFilter} onChange={e => setProjectFilter(e.target.value)}><option value="">{a.allProjects}</option>{projects.data?.map(p => <option key={p.id} value={p.id}>{projectDisplayName(p, language)}</option>)}</select>}
        <input aria-label={a.search} placeholder={a.search} value={search} onChange={e => setSearch(e.target.value)} className="bg-surface-900 border border-slate-700 rounded p-2 min-w-0" />
        <button className="btn-ghost" onClick={() => setList(!list)}>{list ? a.grid : a.list}</button>
        <button className="btn-ghost" onClick={() => void agenda.refetch()}>{a.refresh}</button>
        <label className="text-xs flex gap-2 items-center">{a.jump}<input aria-label={a.jump} type="date" className="bg-surface-900 border border-slate-700 rounded p-2" onChange={e => { if (e.target.value) calendarRef.current?.getApi().gotoDate(e.target.value) }} /></label>
        {'Notification' in window && Notification.permission === 'default' && <button className="btn-ghost" onClick={() => void Notification.requestPermission()}>{a.notifications}</button>}
      </div>
      <p className="text-xs text-slate-500">{a.zone}: {browserTimeZone()}. {a.hint}</p>
      {(agenda.isFetching || loadingItem) && <p role="status" className="text-sm text-slate-400">{a.loading}</p>}
      {(error || agenda.isError) && <div role="alert" className="text-red-400">{error ? a[error] : a.loadFailed}</div>}
      {agenda.data?.truncated && <p role="alert" className="text-amber-400">{a.tooMany}</p>}
      {agenda.data&&!agenda.data.truncated&&!agenda.isError&&<details className="text-xs">
        <summary className="cursor-pointer">
          <strong>{a.workload}</strong> · {a.openLoad} {load.tasks} · {a.events} {load.events} · {a.bookedTime} {duration(load.busy)}
          {load.overlap>0&&<span className="font-semibold text-amber-600"> · {a.overlapTime} {duration(load.overlap)}</span>}
        </summary>
        <p className="py-2">{a.loadHint}</p>
      </details>}
      <div className={list ? 'agenda-list-calendar' : ''}>
      {list && <style>{'.agenda-list-calendar .fc-view-harness { display: none; }'}</style>}
      <FullCalendar initialDate={initialDate} ref={calendarRef} plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]} initialView="dayGridMonth" locale={language} firstDay={1} nowIndicator
        headerToolbar={{ left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,timeGridDay' }}
        buttonText={{ today: a.today, month: a.month, week: a.week, day: a.day }}
        buttonHints={{ prev: a.prev, next: a.next, today: a.today, month: a.month, week: a.week, day: a.day }}
        allDayText={a.allDay} moreLinkText={a.more} noEventsText={a.noEvents} height="auto"
        events={list ? [] : events} editable eventDurationEditable={false} eventDrop={move}
        eventAllow={(drop, dragged) => !dragged || drop.allDay === dragged.allDay}
        datesSet={info => setRange(old => old.from === info.start.toISOString() && old.to === info.end.toISOString() ? old : { from: info.start.toISOString(), to: info.end.toISOString() })}
        dateClick={arg => setEditor({ start: arg.date.toISOString() })}
        eventClick={arg => void openItem(arg.event.extendedProps.item as AgendaItem)} />
      </div>
      {skipped.length>0&&<details className="text-sm">
        <summary className="cursor-pointer">{a.skippedSlots} ({skipped.length})</summary>
        {skipped.map(item=><div key={item.id} className="flex items-center justify-between gap-3 py-1">
          <span className="break-words">{slotDate(item)} · {item.title} · {projectDisplayName(item.project,language)}</span>
          <button className="btn-ghost" disabled={loadingItem} onClick={()=>void changeSlot(item,false)}>{a.restoreSlot}</button>
        </div>)}
      </details>}
      {list && <div className="divide-y divide-slate-800">{items.length === 0 && !agenda.isPending && <p className="p-5 text-slate-500">{a.empty}</p>}{items.map(item => <button key={item.id} className="w-full text-left py-3 flex gap-3 hover:bg-slate-800/30" onClick={() => void openItem(item)}>
        <span className="text-xs w-36 shrink-0">{new Date(item.startAt).toLocaleString(getIntlLocale(language), item.allDay ? { dateStyle: 'medium', timeZone: item.timeZone } : { dateStyle: 'medium', timeStyle: 'short' })}</span>
        <span className="min-w-0 flex-1 break-words">{item.title}<span className="block text-xs text-slate-500">{labels[item.kind]} · {projectDisplayName(projects.data?.find(p => p.id === item.projectId) ?? item.project, language)}{item.projected ? ' · ' + a.repeated : ''}{item.status === 'DONE' ? ' · ' + a.done : item.status === 'CANCELLED' ? ' · ' + a.cancelled : ''}</span></span>
      </button>)}</div>}
    </div>
    {slot&&<Modal open title={slot.title} onClose={()=>setSlot(null)}>
      <p>{slotDate(slot)} · {projectDisplayName(slot.project,language)}</p>
      <p className="py-3 text-sm">{a.skipHint}</p>
      {error&&<p role="alert">{a[error]}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" disabled={loadingItem} onClick={()=>void openItem(slot,true)}>{a.openSeries}</button>
        <button className="btn-primary" disabled={loadingItem} onClick={()=>void changeSlot(slot,true)}>{a.skipSlot}</button>
      </div>
    </Modal>}
    {task && <TaskEditModal key={task.id} task={task} onClose={() => { setTask(null); refresh() }} />}
    {editor && <CalendarEntryModal key={editor.event?.id ?? editor.start} event={editor.event} start={editor.start} projectId={projectId} projects={projects.data ?? []} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); refresh() }} />}
  </div>
}

export function CalendarEntryModal({ event, start, projectId, projects, onClose, onSaved }: { event?: CalendarEvent; start: string; projectId?: string; projects: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const workspaceId = useWorkspaceStore(s => s.currentWorkspaceId)
  const language = useLanguageStore(s => s.language)
  const t = useT(), a = t.calendar
  const r = t.tasks.recurrenceOptions
  const recurrenceOptions = [['', r.none], ['daily', r.daily], ['weekdays', r.workdays], ['weekly', r.weekly], ['biweekly', r.biweekly], ['monthly', r.monthly], ['yearly', r.yearly]]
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
  const [error, setError] = useState<'openFailed' | 'saveFailed' | 'deleteFailed' | ''>('')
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
    } catch { setError('saveFailed') } finally { setBusy(false) }
  }
  return <Modal open onClose={onClose} title={event ? a.edit : a.newEntry}>
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); void save() }}>
      {!event && <><select aria-label={a.kind} className={input} value={kind} onChange={e => setKind(e.target.value)}><option value="event">{a.newEvent}</option><option value="task">{a.task}</option><option value="note">{a.note}</option></select>
        <select aria-label={a.project} className={input} required value={project} onChange={e => setProject(e.target.value)}><option value="" disabled>{a.choose}</option>{projects.map(p => <option key={p.id} value={p.id}>{projectDisplayName(p, language)}</option>)}</select></>}
      <input aria-label={a.name} placeholder={a.name} className={input} required maxLength={500} value={title} onChange={e => setTitle(e.target.value)} />
      {kind !== 'note' && <><label className="block text-xs">{kind === 'task' ? a.startDue : a.startDate}<input className={input} required type={allDay && kind === 'event' ? 'date' : 'datetime-local'} value={allDay && kind === 'event' ? from.slice(0, 10) : from} onChange={e => setFrom(e.target.value.length === 10 ? `${e.target.value}T00:00` : e.target.value)} /></label>
      <label className="block text-xs">{kind === 'task' ? a.deadline : a.endOptional}<input className={input} type={allDay && kind === 'event' ? 'date' : 'datetime-local'} min={allDay && kind === 'event' ? from.slice(0, 10) : from} value={allDay && kind === 'event' ? to.slice(0, 10) : to} onChange={e => setTo(e.target.value.length === 10 ? `${e.target.value}T00:00` : e.target.value)} /></label></>}
      {kind === 'event' && <><label className="flex gap-2 text-sm"><input type="checkbox" checked={allDay} onChange={e => { setAllDay(e.target.checked); if (e.target.checked) { setFrom(`${from.slice(0, 10)}T00:00`); if (to) setTo(`${to.slice(0, 10)}T00:00`) } }} />{a.wholeDay}</label>
        <input aria-label={a.place} placeholder={a.place} className={input} value={location} onChange={e => setLocation(e.target.value)} />
        <textarea aria-label={a.description} placeholder={a.description} className={input} value={description} onChange={e => setDescription(e.target.value)} /></>}
      {kind !== 'note' && <label className="block text-xs">{a.repeat}<select aria-label={a.repeat} className={input} value={rule} onChange={e => setRule(e.target.value)}>{recurrenceOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      {event?.isRecurring && <p className="text-xs text-amber-400">{a.series}</p>}
      {kind !== 'note' && <ReminderFields value={reminders} onChange={setReminders} />}
      {error && <p role="alert" className="text-red-400 text-sm">{a[error]}</p>}
      <div className="flex gap-2 justify-end">
        {event && <button type="button" disabled={busy} className="btn-danger mr-auto" onClick={async () => { if (!confirm(event.isRecurring ? a.deleteSeries : a.deleteConfirm)) return; setBusy(true); try { await calendarApi.delete(event.id); onSaved() } catch { setError('deleteFailed') } finally { setBusy(false) } }}>{t.common.delete}</button>}
        <button type="button" className="btn-ghost" onClick={onClose}>{t.common.cancel}</button><button disabled={busy || !project || !title.trim()} className="btn-primary">{busy ? a.saving : t.common.save}</button>
      </div>
    </form>
  </Modal>
}

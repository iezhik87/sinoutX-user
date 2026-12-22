import { useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Sparkles, Archive, ArchiveRestore, ArrowUpRight, BookOpen, CheckSquare, FileText, Flag, History, Pencil, Pin, Plus, Target, TriangleAlert } from 'lucide-react'
import { api, type Project } from '@/api/client'
import { Modal } from '@/components/common/Modal'
import { useBillingStore } from '@/stores/billingStore'
import { useLanguageStore } from '@/stores/languageStore'

type Ref = { id: string; title: string }
type Brief = { rules: string; goal: string; stage: string; blocker: string; nextStep: string; pageId: string | null; taskId: string | null; version: number }
type Decision = { id: string; text: string; reason: string; createdAt: string; archivedAt: string | null; page: Ref | null }
export type Snapshot = {
  brief: Brief; writable: boolean; staleTask: boolean; stalePage: boolean; page: Ref | null
  recent: Ref[]; decisions: Decision[]; openCount: number
  tasks: (Ref & { dueDate: string | null; status: string; page: Ref | null; blockedBy: Ref[] })[]
}

const copy = {
  ru: {
    rules: 'Правила проекта', example: 'Как выполнять работу, какие источники использовать и что проверить перед ответом',
    resume: 'Продолжить с ИИ', prompt: 'По паспорту проекта, действующим решениям и открытым задачам коротко скажи, где мы остановились. Предложи один следующий шаг с учётом зависимостей. Если данных не хватает, скажи об этом. Ничего не создавай и не изменяй.',
    title: 'Паспорт проекта', edit: 'Изменить', setup: 'Заполнить', goal: 'Цель', stage: 'Текущий этап', nextStep: 'Следующий шаг',
    blocker: 'Что мешает', task: 'Закрепить задачу', page: 'Связанная страница', find: 'Найти открытую задачу', none: 'Не выбрано',
    decisions: 'Решения', add: 'Записать решение', reason: 'Почему так решили', text: 'Решение', save: 'Сохранить',
    history: 'История решений', archive: 'В архив', restore: 'Вернуть', archived: 'В архиве', recent: 'Недавние страницы',
    open: 'Открытые задачи', empty: 'Укажите цель и точку продолжения работы.', noTasks: 'Нет открытых задач', noPages: 'Нет страниц',
    stale: 'Закреплённая задача или страница уже недоступна. Обновите паспорт.', error: 'Не удалось загрузить данные', retry: 'Повторить',
    conflict: 'Проект изменился. Откройте форму заново и проверьте связи.', duplicate: 'Такое решение уже действует.', failed: 'Не удалось сохранить изменения.',
    older: 'Ранее', newer: 'Новее', memory: 'Память проекта', shared: 'Видно участникам проекта. Задачи автоматически не создаются.',
    noDecisions: 'Сохраняйте договорённости вместе с причинами и ссылками на документы.', progress: 'В работе',
  },
  en: {
    rules: 'Project rules', example: 'Describe the method, sources and checks required before answering',
    resume: 'Continue with AI', prompt: 'Use the project brief, active decisions and open tasks to summarize where we left off. Suggest one next step considering dependencies. Identify missing information. Do not create or change anything.',
    title: 'Project brief', edit: 'Edit', setup: 'Set up', goal: 'Goal', stage: 'Current stage', nextStep: 'Next step',
    blocker: 'Blocker', task: 'Pin a task', page: 'Related page', find: 'Find an open task', none: 'None',
    decisions: 'Decisions', add: 'Record decision', reason: 'Rationale', text: 'Decision', save: 'Save',
    history: 'Decision history', archive: 'Archive', restore: 'Restore', archived: 'Archived', recent: 'Recent pages',
    open: 'Open tasks', empty: 'Set a goal and a place to resume work.', noTasks: 'No open tasks', noPages: 'No pages',
    stale: 'A pinned task or page is no longer available. Update the brief.', error: 'Could not load data', retry: 'Retry',
    conflict: 'Project changed. Reopen the form and check the links.', duplicate: 'This decision is already active.', failed: 'Could not save changes.',
    older: 'Older', newer: 'Newer', memory: 'Project memory', shared: 'Visible to project members. No tasks are created automatically.',
    noDecisions: 'Record agreements with their rationale and supporting documents.', progress: 'In progress',
  },
  be: {
    rules: 'Правілы праекта', example: 'Як выконваць працу, якія крыніцы выкарыстоўваць і што праверыць перад адказам',
    resume: 'Працягнуць з ШІ', prompt: 'Паводле пашпарта праекта, дзейных рашэнняў і адкрытых задач коратка скажы, дзе мы спыніліся. Прапануй адзін наступны крок з улікам залежнасцей. Назаві адсутныя даныя. Нічога не стварай і не змяняй.',
    title: 'Пашпарт праекта', edit: 'Змяніць', setup: 'Запоўніць', goal: 'Мэта', stage: 'Бягучы этап', nextStep: 'Наступны крок',
    blocker: 'Што перашкаджае', task: 'Замацаваць задачу', page: 'Звязаная старонка', find: 'Знайсці адкрытую задачу', none: 'Не выбрана',
    decisions: 'Рашэнні', add: 'Запісаць рашэнне', reason: 'Чаму так вырашылі', text: 'Рашэнне', save: 'Захаваць',
    history: 'Гісторыя рашэнняў', archive: 'У архіў', restore: 'Вярнуць', archived: 'У архіве', recent: 'Нядаўнія старонкі',
    open: 'Адкрытыя задачы', empty: 'Укажыце мэту і пункт працягу працы.', noTasks: 'Няма адкрытых задач', noPages: 'Няма старонак',
    stale: 'Замацаваная задача ці старонка ўжо недаступная. Абнавіце пашпарт.', error: 'Не ўдалося загрузіць даныя', retry: 'Паўтарыць',
    conflict: 'Праект змяніўся. Адкрыйце форму зноў і праверце сувязі.', duplicate: 'Такое рашэнне ўжо дзейнічае.', failed: 'Не ўдалося захаваць змены.',
    older: 'Раней', newer: 'Навейшыя', memory: 'Памяць праекта', shared: 'Бачна ўдзельнікам праекта. Задачы аўтаматычна не ствараюцца.',
    noDecisions: 'Захоўвайце дамоўленасці разам з прычынамі і спасылкамі на дакументы.', progress: 'У працы',
  },
}
const field = 'w-full min-w-0 mt-1 bg-surface-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-primary-500'
const row = 'flex items-center gap-2 min-w-0 rounded-md py-1.5 hover:text-primary-400 text-sm text-slate-300'
const caption = 'text-xs font-medium text-slate-400'

export function ProjectBrief({ project, onAsk, aiBusy, compact }: { compact?:boolean; project: Project; onAsk?: (text: string) => void; aiBusy: boolean }) {
  const frozen = useBillingStore(s => s.frozen)
  const lang = useLanguageStore(s => s.language)
  const t = copy[lang]
  const qc = useQueryClient()
  const root = '/projects/' + project.id
  const key = ['project', project.id, 'brief']
  const [mode, setMode] = useState<'brief' | 'decide' | 'history' | null>(null)
  const [draft, setDraft] = useState<Brief | null>(null)
  const [chosen, setChosen] = useState<Ref | null>(null)
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const summary = useQuery({ queryKey: key, queryFn: () => api.get<Snapshot>(root + '/brief').then(r => r.data), staleTime: 0, retry: false })
  const choices = useQuery({ queryKey: [...key, 'options', q], enabled: mode === 'brief',
    queryFn: ({ signal }) => api.get<Ref[]>(root + '/brief/tasks', { params: { q }, signal }).then(r => r.data) })
  const history = useQuery({ queryKey: [...key, 'decisions', offset], enabled: mode === 'history',
    queryFn: () => api.get<{ rows: Decision[]; more: boolean }>(root + '/decisions', { params: { offset } }).then(r => r.data) })
  const save = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.patch(root + '/brief', payload),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: ['dashboard-stats'] })])
      if (mode !== 'history') setMode(null)
    },
    onError: () => { void qc.invalidateQueries({ queryKey: key }) },
  })
  const close = () => { if (!save.isPending) { setMode(null); save.reset() } }
  const data = summary.data
  if (summary.isError) return <button className="btn-ghost" onClick={() => summary.refetch()}>{t.error} · {t.retry}</button>
  if (!data?.brief) return <div className="h-16 rounded-xl bg-surface-900 animate-pulse"/>
  const { brief, tasks, decisions } = data
  const writable = data.writable && !frozen && project.status === 'ACTIVE'
  const date = (s: string) => new Date(s).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' })
  const pageLink = (page: Ref) => <Link key={page.id} className={row} to={root + '?item=p-' + page.id}><FileText className="shrink-0 text-primary-400" size={14}/><span className="truncate">{page.title}</span></Link>
  const entry = (decision: Decision, inHistory = false) => <div key={decision.id} className="border-t border-slate-800 py-3 text-sm break-words">
    <div className="flex items-center justify-between gap-2 mb-1">
      <small className={caption}>{date(decision.createdAt)}{decision.archivedAt && ' · ' + t.archived + ' ' + date(decision.archivedAt)}</small>
      {inHistory && writable && <button disabled={save.isPending} className="btn-ghost text-xs" onClick={() => save.mutate({ action: 'archive', id: decision.id, archived: !decision.archivedAt })}>
        {decision.archivedAt ? <ArchiveRestore size={14}/> : <Archive size={14}/>}{decision.archivedAt ? t.restore : t.archive}
      </button>}
    </div>
    <p className="font-medium text-slate-200 whitespace-pre-wrap">{decision.text}</p>
    {decision.reason && <p className="text-slate-400 mt-1 whitespace-pre-wrap">{decision.reason}</p>}
    {decision.page && pageLink(decision.page)}
  </div>
  const error = (save.error as { response?: { data?: { error?: string } } } | null)?.response?.data?.error
  const options = new Map([...(chosen ? [chosen] : []), ...(q ? [] : tasks), ...(choices.data ?? [])].map(task => [task.id, task.title]))
  return <section className="space-y-4 min-w-0" data-testid="project-brief">
    <div className="rounded-2xl border border-slate-800 bg-surface-900 p-4 sm:p-5 space-y-3 break-words">
      <div className="flex items-center gap-2 flex-wrap">
        <Target className="text-primary-400" size={18}/><h2 className="text-slate-100 font-semibold">{t.title}</h2>
        {writable && <button className="btn-ghost text-xs ml-auto" onClick={() => { setDraft(brief); setChosen(tasks.find(t => t.id === brief.taskId) ?? null); setQ(''); setMode('brief') }}><Pencil size={13}/>{brief.version ? t.edit : t.setup}</button>}
      </div>
      {brief.stage && <p className="text-sm text-slate-400 font-medium">{brief.stage}</p>}
      {brief.goal && <p className="text-slate-200 whitespace-pre-wrap text-sm">{brief.goal}</p>}
      {brief.rules && <details className="rounded-lg bg-primary-500/5 px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium text-primary-400">{t.rules}</summary>
        {brief.rules && <p className="mt-2 whitespace-pre-wrap">{brief.rules}</p>}
      </details>}
      {!brief.version && writable && <p className="text-sm text-slate-400">{t.empty}</p>}
      {(data.staleTask || data.stalePage) && <p className="text-sm text-amber-500">{t.stale}</p>}
      {!data.staleTask && brief.nextStep && <div className="border-l-2 border-primary-500 pl-3">
        <span className={caption}>{t.nextStep}</span><p className="text-sm whitespace-pre-wrap text-slate-200">{brief.nextStep}</p>
      </div>}
      {brief.blocker && <div className="flex gap-2 text-sm text-amber-500"><TriangleAlert size={15} className="shrink-0 mt-0.5"/><p className="min-w-0 whitespace-pre-wrap">{brief.blocker}</p></div>}
      {compact && data.page && pageLink(data.page)}
      {!compact&&<div className="grid sm:grid-cols-2 gap-4 border-t border-slate-800 pt-4">
        <div className="min-w-0">
          <Link className="flex items-center gap-1 text-xs text-slate-400 mb-1 hover:text-primary-400" to={root + '/tasks'}>{t.open} · {data.openCount}<ArrowUpRight size={13}/></Link>
          {!tasks.length && <p className={caption}>{t.noTasks}</p>}
          {tasks.slice(0,3).map(task => <div key={task.id}>
            <Link className={row} to={root + '/tasks?taskId=' + task.id}>
              {task.id === brief.taskId ? <Pin size={14} className="shrink-0 text-primary-400"/> : <CheckSquare size={14} className="shrink-0"/>}
              <span className="truncate">{task.title}</span>
              {task.dueDate ? <small className="ml-auto shrink-0">{date(task.dueDate)}</small> : task.status === 'IN_PROGRESS' && <small className="ml-auto shrink-0 text-primary-400">{t.progress}</small>}
            </Link>
            {task.blockedBy.map(b => <Link key={b.id} className="block ml-5 truncate text-xs text-amber-500 hover:underline" to={root + '/tasks?taskId=' + b.id}>
              {['Сначала','First','Спачатку'][lang === 'ru' ? 0 : lang === 'en' ? 1 : 2]} · {b.title}
            </Link>)}
            {task.page && <div className="ml-5">{pageLink(task.page)}</div>}
          </div>)}
        </div>
        <div className="min-w-0">
          <p className={caption}>{data.page ? t.page : t.recent}</p>
          {data.page && pageLink(data.page)}
          {data.recent.filter(r => r.id !== data.page?.id).slice(0, data.page ? 2 : 3).map(pageLink)}
          {!data.page && !data.recent.length && <p className={caption}>{t.noPages}</p>}
        </div>
      </div>}
      {writable && onAsk && (brief.version > 0 || !!tasks.length || !!decisions.length || !!data.recent.length) &&
        <button className="btn-primary text-xs" disabled={aiBusy} onClick={() => onAsk(t.prompt)}><Sparkles size={14}/>{t.resume}</button>}
    </div>
    <div>
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <Flag size={16} className="text-primary-400"/><h2 className="font-semibold text-sm text-slate-200 mr-auto">{t.decisions}</h2>
        <button className="btn-ghost text-xs" onClick={() => { setOffset(0); setMode('history') }}><History size={14}/>{t.history}</button>
        {writable && <button className="btn-ghost text-xs" onClick={() => setMode('decide')}><Plus size={14}/>{t.add}</button>}
      </div>
      {decisions.slice(0,2).map(d => entry(d))}
      {!decisions.length && <p className={caption}>{t.noDecisions}</p>}
      {writable && <Link className="inline-flex items-center gap-2 mt-2 text-xs text-primary-400" to={root + '?item=memory'}><BookOpen size={14}/>{t.memory}</Link>}
    </div>
    <Modal open={!!mode} onClose={close} title={mode === 'history' ? t.history : mode === 'brief' ? t.title : t.add} className="max-w-lg">
      {mode === 'history' ? <>
        {history.isLoading ? '…' : history.isError ? t.error : !history.data?.rows.length ? t.noDecisions : history.data.rows.map(d => entry(d, true))}
        <div className="flex justify-between">
          {offset > 0 && <button className="btn-ghost" onClick={() => setOffset(offset-20)}>{t.newer}</button>}
          {history.data?.more && <button className="btn-ghost ml-auto" onClick={() => setOffset(offset+20)}>{t.older}</button>}
        </div>
      </> : <form className="space-y-3" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        const get = (k: string) => String(fields.get(k) ?? '').trim()
        const pageId = get('pageId') || null
        save.mutate(mode === 'brief' ? { action: mode, version: draft?.version, rules: get('rules'), goal: get('goal'), stage: get('stage'), nextStep: get('nextStep'), blocker: get('blocker'), pageId, taskId: get('taskId') || null }
          : { action: mode, text: get('text'), reason: get('reason'), pageId })
      }}>
        <p className={caption}>{t.shared}</p>
        {mode === 'brief' && draft ? <>
          {(['goal','stage','nextStep','blocker'] as const).map(k => <label key={k} className={'block ' + caption}>{t[k]}
            <textarea className={field} name={k} defaultValue={draft[k]} maxLength={k === 'stage' ? 120 : 500} rows={k === 'stage' ? 1 : 2}/>
          </label>)}
          <label className={'block ' + caption}>{t.rules}
            <textarea className={field} name="rules" rows={3} maxLength={2000} defaultValue={draft.rules} placeholder={t.example}/>
          </label>
          <label className={'block ' + caption}>{t.task}
            <input className={field} placeholder={t.find} value={q} maxLength={100} onChange={e => setQ(e.target.value)}/>
            <select className={field} name="taskId" value={chosen?.id ?? ''} onChange={e => setChosen(e.target.value ? { id: e.target.value, title: e.target.selectedOptions[0].text } : null)}>
              <option value="">{t.none}</option>{[...options].map(([id,title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          {choices.isError && <p role="alert">{t.error}</p>}
        </> : <>
          <label className={'block ' + caption}>{t.text}<textarea autoFocus className={field} name="text" maxLength={500} required rows={3}/></label>
          <label className={'block ' + caption}>{t.reason}<textarea className={field} name="reason" maxLength={500} rows={2}/></label>
        </>}
        <label className={'block ' + caption}>{t.page}
          <select className={field} name="pageId" defaultValue={mode === 'brief' ? draft?.pageId ?? '' : ''}>
            <option value="">{t.none}</option>{project.pages?.filter(p => p.type === 'PAGE').map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <button disabled={save.isPending || !writable} className="btn-primary ml-auto" type="submit">{save.isPending ? '…' : t.save}</button>
      </form>}
      {save.isError && <p role="alert" className="mt-3 text-sm text-red-400">{error === 'duplicate' ? t.duplicate : error === 'conflict' || error === 'stale_link' ? t.conflict : t.failed}</p>}
    </Modal>
  </section>
}

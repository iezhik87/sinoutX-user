import {useProjectLayout,notifyLayout} from '@/lib/projectLayout'
import './home.css'
import { HomeAgenda, TodaySummary } from './HomeAgenda'
import { AuroraDay } from './AuroraDay'
import { themes, type Theme, useThemeStore } from '@/stores/themeStore'
import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Pin, PinOff, Search, FolderKanban, FileText, Plus, Loader2, Sparkles, Cpu, Send, Blocks, ChevronRight, ArrowUp, ArrowDown, ArrowUpRight, Palette, SlidersHorizontal, CalendarDays, Globe, ListChecks } from 'lucide-react'
import { workspaceApi, projectApi, pageApi, taskApi, type Project } from '@/api/client'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useAuthStore } from '@/stores/authStore'
import { useBillingStore } from '@/stores/billingStore'
import { Header } from '@/components/layout/Header'
import { Modal } from '@/components/common/Modal'
import { CreateProjectModal } from '@/components/project/CreateProjectModal'
import { renderIcon } from '@/components/common/EmojiPicker'
import { stripLeadingEmoji } from '@/lib/displayText'
import { useT } from '@/i18n'
import { format, formatDistanceToNow } from 'date-fns'
import { getDateLocale, getIntlLocale } from '@/i18n/dateLocale'
import { useLanguageStore } from '@/stores/languageStore'

import { blocks, loadLayout, type Layout } from '@/lib/homeLayout'

export function DashboardPage({ aiBusy, onAsk, onSearch }: { onSearch: () => void; aiBusy: boolean; onAsk: (text: string, project?: Project, projectResume?: boolean) => void }) {
  const { currentWorkspaceId } = useWorkspaceStore()
  const { language } = useLanguageStore()
  const t = useT()

  const [showCreate, setShowCreate] = useState(false)

  // Первый запуск. Панель рассчитана на заполненный воркспейс: у нового аккаунта
  // она показывала пять строк «ничего нет» и ни одной кнопки — правда, с которой
  // нечего делать. Пропуск помнится по аккаунту, а не по браузеру.
  const { user } = useAuthStore()
  // Замороженному эти карточки показывать нельзя: каждая ведёт к записи, а
  // сервер ответит 402. Ему уже показан экран оплаты и висит плашка — второй раз
  // обещать то, чего нельзя, незачем.
  const frozen = useBillingStore((s) => s.frozen)
  const [firstRunSkipped, setFirstRunSkipped] = useState(
    () => !!(user && localStorage.getItem(`sinoutx-firstrun-${user.id}`)),
  )

  const { data: workspaces = [], isLoading: wsLoading } = useQuery({
    queryKey: ['workspaces'],
    queryFn: workspaceApi.list,
  })

  const { data: allProjects = [], isLoading: projectsLoading } = useQuery({
    queryKey: ['projects', currentWorkspaceId],
    queryFn: () => projectApi.listByWorkspace(currentWorkspaceId!),
    enabled: !!currentWorkspaceId,
  })
  const projects = allProjects.filter(p => !p.isModule && !p.isSystem && p.status === 'ACTIVE')

  const { data: recentPages = [], isLoading: pagesLoading } = useQuery({
    queryKey: ['recent-pages', currentWorkspaceId],
    queryFn: () => pageApi.getRecent(currentWorkspaceId!, 8),
    enabled: !!currentWorkspaceId,
  })

  const { data: activeTasks } = useQuery({
    queryKey: ['dashboard-tasks', currentWorkspaceId],
    queryFn: () => taskApi.list({ workspaceId: currentWorkspaceId!, limit: 10, includeClosed: false }),
    enabled: !!currentWorkspaceId,
    select: (d) => d.items.filter((t) => t.status === 'TODO' || t.status === 'IN_PROGRESS').slice(0, 6),
  })

  const { data: dashboard, isError: dashboardError } = useQuery({
    queryKey: ['dashboard-stats', currentWorkspaceId],
    refetchInterval: 60000,
    queryFn: () => projectApi.getDashboard(currentWorkspaceId!),
    enabled: !!currentWorkspaceId,
  })

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(timer)
  }, [])
  const today = format(now, 'yyyy-MM-dd')
  const locale = getDateLocale(language)
  const intl = getIntlLocale(language)
  const timeAgo = (date: string) => formatDistanceToNow(new Date(date), { addSuffix: true, locale })

  const statsMap = new Map(dashboard?.projectStats.map((s) => [s.id, s]))

  const storageKey = 'sinoutx-home-' + user?.id + '-' + currentWorkspaceId
  const {cover,pinned,pin}=useProjectLayout()
  const [savedLayout, setLayout] = useState(() => loadLayout(storageKey))
  const layout={...savedLayout,pinned}
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [scope, setScope] = useState('')
  const invalidScope = !!scope && !projects.some(p => p.id === scope)
  const [web, setWeb] = useState(false)
  const { theme, setTheme } = useThemeStore()
  const l = (ru: string, en: string, be: string) => language === 'en' ? en : language === 'be' ? be : ru
  const workspace = workspaces.find(w => w.id === currentWorkspaceId)
  const viewer = workspace?.memberRole === 'VIEWER'
  const writable = !!workspace && !frozen && !viewer
  const canAsk = writable && !aiBusy
  const save = (next: Layout) => {
    setLayout(next)
    localStorage.setItem(storageKey, JSON.stringify(next))
    notifyLayout()
  }
  const move = (index: number, delta: number) => {
    const order = [...layout.order]
    order.splice(index + delta, 0, ...order.splice(index, 1))
    save({ ...layout, order })
  }

  if (wsLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-primary-500" />
      </div>
    )
  }

  if (workspaces.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4">
        <FolderKanban size={40} className="text-slate-600" />
        <h2 className="text-xl font-semibold text-slate-200">{t.dashboard.welcome}</h2>
        <p className="text-slate-500 text-sm">{t.dashboard.welcomeHint}</p>
      </div>
    )
  }

  // Пусто — значит человек только зашёл. Показываем, что делать, а не пять
  // сообщений о том, чего нет. Ждём ответа запросов: иначе панель мигнёт и у
  // заполненного аккаунта, пока списки едут.
  const isEmpty = !projectsLoading && !pagesLoading
    && projects.length === 0 && recentPages.length === 0
  if (isEmpty && !firstRunSkipped && writable) {
    const skip = () => {
      if (user) localStorage.setItem(`sinoutx-firstrun-${user.id}`, '1')
      setFirstRunSkipped(true)
    }
    const f = t.dashboard.firstRun
    return (
      <div className="flex flex-col h-full">
        <Header title={t.dashboard.title} />
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto p-5 pt-10">
            <h2 className="text-xl font-semibold text-slate-100 mb-2">{f.title}</h2>
            <p className="text-sm text-slate-400 mb-8 max-w-xl">{f.desc}</p>

            <div className="grid gap-3 sm:grid-cols-2">
              <FirstRunCard
                icon={<FolderKanban size={20} className="text-emerald-400" />}
                title={f.projectTitle} desc={f.projectDesc}
                onClick={() => setShowCreate(true)}
              />
              <FirstRunCard
                icon={<Cpu size={20} className="text-primary-400" />}
                title={f.aiTitle} desc={f.aiDesc}
                to="/settings?tab=ai"
              />
              <FirstRunCard
                icon={<Send size={20} className="text-sky-400" />}
                title={f.tgTitle} desc={f.tgDesc}
                to="/settings?tab=integrations"
              />
              <FirstRunCard
                icon={<Blocks size={20} className="text-violet-400" />}
                title={f.modulesTitle} desc={f.modulesDesc}
                to="/modules"
              />
            </div>

            <button onClick={skip}
              className="mt-8 text-xs text-slate-500 hover:text-slate-300 transition-colors">
              {f.skip}
            </button>
          </div>
        </div>
        <CreateProjectModal open={showCreate} onClose={() => setShowCreate(false)} />
      </div>
    )
  }

  const titles = {
    day: l('Мой день','My day','Мой дзень'),
    tasks: t.dashboard.recentTasks,
    pages: l('Недавние документы','Recent documents','Апошнія дакументы'),
  }
  const icons = { day: CalendarDays, pages: FileText, tasks: ListChecks }
  const settings = l('Настроить главную','Customize home','Наладзіць галоўную')
  const pinRanks = new Map(layout.pinned.map((id, i) => [id, i]))
  const cards = projects.map(project => {
    const page = recentPages.find(p => p.projectId === project.id)
    const brief = statsMap.get(project.id)?.brief
    const date = page && (!project.updatedAt || Date.parse(page.updatedAt) > Date.parse(project.updatedAt)) ? page.updatedAt : project.updatedAt
    return { project, page, brief, date: brief && Date.parse(brief.updatedAt) > Date.parse(date) ? brief.updatedAt : date }
  }).sort((a,b) => (pinRanks.get(a.project.id) ?? layout.pinned.length) - (pinRanks.get(b.project.id) ?? layout.pinned.length) || Date.parse(b.date) - Date.parse(a.date))
  const [hour, name] = [now.getHours(), user?.name?.trim().split(/\s+/)[0]]
  const greeting = hour < 6 ? l('Доброй ночи','Good evening','Добрай ночы') : hour < 12 ? l('Доброе утро','Good morning','Добрай раніцы')
    : hour < 18 ? l('Добрый день','Good afternoon','Добры дзень') : l('Добрый вечер','Good evening','Добры вечар')
  const failure = l('Не удалось получить данные','Could not load data','Не ўдалося загрузіць даныя')
  const ask = (text: string, project?: Project) => {
    onAsk(text, project)
    setPrompt('')
  }
  const resumePrompt = l('Сверь паспорт, действующие решения и открытые задачи. Ничего не меняй. На чём остановились и какой следующий шаг?',
          'Review the brief, active decisions and open tasks without making changes. Where did we leave off and what is next?',
          'Правер пашпарт, дзейныя рашэнні і адкрытыя задачы. Нічога не змяняй. На чым спыніліся і які наступны крок?')
  const continueLabel = l('Продолжить с ИИ','Continue with AI','Працягнуць з ШІ')
  const searchLabel = t.sidebar.search
  const panels = {
    day: currentWorkspaceId && <HomeAgenda {...{ today, dashboard, writable }} workspaceId={currentWorkspaceId}/>,
    pages: recentPages.length ? recentPages.map(p => <Link key={p.id} className="home-row" to={projects.some(project => project.id === p.projectId) ? '/projects/' + p.projectId + '?item=p-' + p.id : '/pages/' + p.id}>
      <FileText size={15}/><span className="truncate">{p.title}</span><small className="ml-auto truncate">{p.project.name}</small>
    </Link>) : <p>{t.dashboard.noRecentPages}</p>,
    tasks: activeTasks?.length ? activeTasks.map(task => <Link key={task.id} className="home-row" to={'/projects/' + task.projectId + '/tasks?taskId=' + task.id}>
      <ListChecks size={16}/><span className="truncate">{task.title}</span>
      {task.dueDate && <small className="ml-auto">{format(new Date(task.dueDate),'dd.MM')}</small>}</Link>) : <p>{t.dashboard.noRecentTasks}</p>,
  }
  return (
    <div className="flex flex-col h-full">
      <Header title={<span className="max-[359px]:sr-only">{t.dashboard.title}</span>} actions={<>
        <button className="btn-ghost text-xs" onClick={onSearch} aria-label={searchLabel} title={searchLabel + ' (Ctrl+K)'}>
          <Search size={16}/><span className="hidden lg:inline">{searchLabel}</span>
        </button>
        <label className="btn-ghost relative focus-within:ring-2 focus-within:ring-primary-400" title={t.settings.general.theme}>
          <Palette size={16}/>
          <select className="absolute inset-0 w-full opacity-0 cursor-pointer" aria-label={t.settings.general.theme}
            value={theme} onChange={e => setTheme(e.target.value as Theme)}>
            {themes.map(key => <option key={key} value={key}>{t.sidebar.themes[key]}</option>)}
          </select>
        </label>
        <button className="btn-ghost" title={settings} onClick={() => setEditing(true)}><SlidersHorizontal size={16}/></button>
      </>}/>
      <div className="home-scroll flex-1 overflow-y-auto">
        <div className="sx-home">
          <div className="home-hero">
            {(theme === 'aurora' || theme === 'aurora-light') && <AuroraDay day={now.getDate()}/>}
            <div>{now.toLocaleDateString(intl,{ weekday:'long',day:'numeric',month:'long' })}</div>
            <h1>{greeting}{name && ', ' + name}</h1>
            {currentWorkspaceId && <TodaySummary workspaceId={currentWorkspaceId} today={today}
              overdue={dashboardError ? undefined : dashboard?.overdueCount ?? dashboard?.overdueTasks.length}/>}
            {dashboardError && <p role="alert">{failure}</p>}
          </div>
          <form className="home-box home-ask" onSubmit={e => {
            e.preventDefault()
            if (prompt.trim() && canAsk && !invalidScope) ask((web ? l('Найди в интернете: ','Search the web: ','Знайдзі ў інтэрнэце: ') : '') + prompt.trim(), projects.find(p => p.id === scope))
          }}>
            <textarea rows={2} value={prompt} onChange={e => setPrompt(e.target.value)}
              placeholder={l('Спросите SinoutX или поручите задачу…','Ask SinoutX or delegate a task…','Спытайце SinoutX або даручыце задачу…')}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}/>
            <div className="home-line">
              <label className="home-scope"><FolderKanban size={15}/>
                <select aria-label={t.dashboard.projectsSection} value={scope} onChange={e => setScope(e.target.value)}>
                  <option value="">{l('Всё пространство','Workspace','Уся прастора')}</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <button type="button" className="home-scope" aria-pressed={web} onClick={() => setWeb(!web)}><Globe size={15}/>{l('Веб','Web','Вэб')}</button>
              <button className="home-send ml-auto" disabled={!prompt.trim() || !canAsk || invalidScope} aria-label={l('Отправить','Send','Адправіць')}><ArrowUp size={20}/></button>
            </div>
          </form>
          <div className="home-line home-heading">
            <h2>{l('Продолжить работу','Continue working','Працягнуць працу')}</h2>
            {cards.length > 3 && <button className="ml-auto" onClick={() => setExpanded(!expanded)}>{expanded ? l('Свернуть','Collapse','Згарнуць') : t.dashboard.projectsSection + ' · ' + cards.length}</button>}
            {writable && <button className={cards.length > 3 ? '' : 'ml-auto'} title={t.dashboard.newProject} onClick={() => setShowCreate(true)}><Plus size={16}/><span className="hidden sm:inline">{t.dashboard.newProject}</span></button>}
          </div>
          <div className="home-cards">
            {cards.slice(0, expanded ? cards.length : 3).map(({project:p,page,date,brief},i) =>
              <article className="home-box home-project" key={p.id}>
                <Link className="home-card" to={'/projects/' + p.id}>
                  <div style={cover(p)} className={'home-cover c' + i%3}>{renderIcon(p.icon || 'lucide:FolderKanban',32,'text-white','FolderKanban')}</div>
                  <div className="home-copy"><div className="home-line"><h3 className="truncate">{stripLeadingEmoji(p.name)}</h3><ArrowUpRight className="ml-auto" size={16}/></div>
                    <p className="truncate">{brief?.stage || brief?.goal || page?.title || t.dashboard.tasks + ' · ' + (statsMap.get(p.id)?.totalTasks ?? 0)}</p>
                    <small>{date && timeAgo(date)}</small></div>
                </Link>
                <button className="home-pin" aria-pressed={layout.pinned.includes(p.id)}
                  aria-label={l('Закрепить проект','Pin project','Замацаваць праект') + ' · ' + p.name}
                  title={layout.pinned.includes(p.id) ? l('Открепить','Unpin','Адмацаваць') : l('Закрепить','Pin','Замацаваць')}
                  onClick={() => pin(p.id)}>{layout.pinned.includes(p.id) ? <PinOff size={15}/> : <Pin size={15}/>}</button>
                <div className="home-links">
                  <Link to={'/projects/' + p.id + '/tasks'}><ListChecks size={15}/>{t.projectViews.tasks}</Link>
                  {writable && <button disabled={!canAsk} onClick={() => onAsk(resumePrompt, p, true)}>
                    <Sparkles size={14}/>{continueLabel}
                  </button>}
                </div>
              </article>)}
          </div>
          <div className="home-grid">{layout.order.filter(id => !layout.hidden.includes(id)).map(id => {
            const Icon = icons[id]
            return <section key={id} data-panel={id} className="home-box home-panel"><h2><Icon size={18}/>{titles[id]}</h2>{panels[id]}</section>
          })}</div>
        </div>
      </div>
      {editing && <Modal open title={settings} onClose={() => setEditing(false)}>
        {layout.order.map((id,index) => <div key={id} className="flex items-center gap-2 py-2 text-sm">
          <label className="flex items-center gap-2 flex-1"><input type="checkbox" checked={!layout.hidden.includes(id)}
            onChange={e => save({...layout, hidden: e.target.checked ? layout.hidden.filter(b => b !== id) : [...layout.hidden,id]})}/>{titles[id]}</label>
          <button className="btn-ghost" aria-label={titles[id] + ' ↑'} disabled={!index} onClick={() => move(index,-1)}><ArrowUp size={16}/></button>
          <button className="btn-ghost" aria-label={titles[id] + ' ↓'} disabled={index === layout.order.length-1} onClick={() => move(index,1)}><ArrowDown size={16}/></button>
        </div>)}
        <div className="flex items-center justify-between gap-3 mt-4">
          <button className="btn-ghost text-sm" onClick={() => save({ ...layout, order: [...blocks], hidden: [] })}>
            {l('Сбросить виджеты','Reset widgets','Скінуць віджэты')}
          </button>
          <button className="btn-primary" onClick={() => setEditing(false)}>{t.common.close}</button>
        </div>
      </Modal>}


      <CreateProjectModal open={showCreate} onClose={() => setShowCreate(false)} />
    </div>
  )
}

function FirstRunCard({ icon, title, desc, to, onClick }: {
  icon: React.ReactNode; title: string; desc: string; to?: string; onClick?: () => void
}) {
  const inner = (
    <>
      <div className="flex items-center gap-2.5 mb-1.5">
        {icon}
        <span className="text-sm font-medium text-slate-100">{title}</span>
        <ChevronRight size={14} className="ml-auto text-slate-600 group-hover:text-slate-400 transition-colors" />
      </div>
      <p className="text-xs text-slate-400 leading-relaxed">{desc}</p>
    </>
  )
  const cls = 'group text-left bg-surface-800 border border-slate-700/50 rounded-xl p-4 hover:border-slate-600 transition-colors'
  return to
    ? <Link to={to} className={cls}>{inner}</Link>
    : <button onClick={onClick} className={cls}>{inner}</button>
}

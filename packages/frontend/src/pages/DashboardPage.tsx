import './home.css'
import { HomeAgenda, TodaySummary } from './HomeAgenda'
import { useThemeStore } from '@/stores/themeStore'
import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { FolderKanban, FileText, Plus, Loader2, Sparkles, Check, Cpu, Send, Blocks, ChevronRight, ArrowUp, ArrowDown, ArrowUpRight, Sun, Moon, SlidersHorizontal, Brain, Bot, CalendarDays, Flame, Globe, History, ListChecks } from 'lucide-react'
import { workspaceApi, projectApi, pageApi, taskApi, calendarApi, habitApi, aiApi, type Project } from '@/api/client'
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

const blocks = ['day', 'resume', 'actions', 'memory', 'pages', 'tasks', 'habits'] as const
type Block = typeof blocks[number]
type Layout = { order: Block[]; hidden: Block[] }

function loadLayout(key: string): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}')
    const order = new Set<Block>(saved.order)
    return { order: [...order, ...blocks.filter(b => !order.has(b))].filter(b => blocks.includes(b)),
      hidden: blocks.filter(b => saved.hidden?.includes(b)) }
  } catch { return { order: [...blocks], hidden: [] } }
}

export function DashboardPage({ aiBusy, onAsk }: { aiBusy: boolean; onAsk: (text: string, project?: Project) => void }) {
  const { currentWorkspaceId } = useWorkspaceStore()
  const { language } = useLanguageStore()
  const t = useT()
  const qc = useQueryClient()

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

  const { data: upcomingEvents = [] } = useQuery({
    queryKey: ['upcoming-events', currentWorkspaceId],
    queryFn: () => calendarApi.getUpcoming(currentWorkspaceId!),
    enabled: !!currentWorkspaceId,
  })

  const { data: dashboard, isError: dashboardError } = useQuery({
    queryKey: ['dashboard-stats', currentWorkspaceId],
    refetchInterval: 60000,
    queryFn: () => projectApi.getDashboard(currentWorkspaceId!),
    enabled: !!currentWorkspaceId,
  })

  const { data: habits = [] } = useQuery({
    queryKey: ['habits', currentWorkspaceId],
    queryFn: () => habitApi.list(currentWorkspaceId!),
    enabled: !!currentWorkspaceId,
  })

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(timer)
  }, [])
  const today = format(now, 'yyyy-MM-dd')
  const toggleHabit = useMutation({
    mutationFn: (id: string) => habitApi.toggle(id, today),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['habits', currentWorkspaceId] }),
  })

  const locale = getDateLocale(language)
  const intl = getIntlLocale(language)
  const timeAgo = (date: string) => formatDistanceToNow(new Date(date), { addSuffix: true, locale })

  const statsMap = new Map(dashboard?.projectStats.map((s) => [s.id, s]))

  const storageKey = 'sinoutx-home-' + user?.id + '-' + currentWorkspaceId
  const [layout, setLayout] = useState(() => loadLayout(storageKey))
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [scope, setScope] = useState('')
  const invalidScope = !!scope && !projects.some(p => p.id === scope)
  const [web, setWeb] = useState(false)
  const { theme, setTheme } = useThemeStore()
  const dark = theme === 'dark' || theme === 'hud'
  const l = (ru: string, en: string, be: string) => language === 'en' ? en : language === 'be' ? be : ru
  const workspace = workspaces.find(w => w.id === currentWorkspaceId)
  const viewer = workspace?.memberRole === 'VIEWER'
  const writable = !!workspace && !frozen && !viewer
  const canAsk = writable && !aiBusy
  const save = (next: Layout) => {
    setLayout(next)
    localStorage.setItem(storageKey, JSON.stringify(next))
  }
  const move = (index: number, delta: number) => {
    const order = [...layout.order]
    order.splice(index + delta, 0, ...order.splice(index, 1))
    save({ ...layout, order })
  }

  const [weeklyReport, setWeeklyReport] = useState<string | null>(null)
  const [showReport, setShowReport] = useState(false)

  const generateReport = useMutation({
    mutationFn: async () => {
      const projectSummary = projects.map((p) => {
        const stats = statsMap.get(p.id)
        const pct = stats && stats.totalTasks > 0 ? Math.round((stats.doneTasks / stats.totalTasks) * 100) : 0
        return `- ${p.name}: ${stats?.totalTasks ?? 0} tasks, ${pct}% done`
      }).join('\n')
      const overdueList = (dashboard?.overdueTasks ?? []).map((t) => `- ${t.title}`).join('\n')
      const upcomingList = upcomingEvents.slice(0, 5).map((e) => `- ${e.title} (${new Date(e.startAt).toLocaleDateString()})`).join('\n')

      const prompt = `You are a project management assistant. Generate a concise weekly status report in the user's language.

Projects:
${projectSummary || 'No projects'}

Overdue tasks:
${overdueList || 'None'}

Upcoming events:
${upcomingList || 'None'}

Write a short executive summary (3-5 sentences), highlight risks, and give 2-3 recommendations. Use markdown formatting.`

      const result: { report?: string } = {}
      await aiApi.streamChat(
        [{ role: 'user', content: prompt }],
        { workspaceId: currentWorkspaceId ?? undefined },
        (event) => {
          if (event.type === 'text' && event.text) {
            result.report = (result.report ?? '') + event.text
          }
        },
      )
      return result.report ?? 'No response from AI'
    },
    onSuccess: (report) => {
      setWeeklyReport(report)
      setShowReport(true)
    },
  })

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
    day: l('Мой день','My day','Мой дзень'), resume: l('На чём остановились','Where you left off','На чым спыніліся'),
    actions: l('Действия агента','Agent activity','Дзеянні агента'), memory: l('Память проектов','Project memory','Памяць праектаў'),
    pages: t.dashboard.recentPages, tasks: t.dashboard.recentTasks, habits: t.growth.habitsTab,
  }
  const icons = { day: CalendarDays, resume: History, actions: Bot, memory: Brain, pages: FileText, tasks: ListChecks, habits: Flame }
  const settings = l('Настроить главную','Customize home','Наладзіць галоўную')
  const memories = dashboard?.memories ?? []
  const latest = memories[0]
  const actions = dashboard?.agentActions ?? []
  const labels: Record<string, string> = {
    web_search: l('Поиск в интернете','Web search','Пошук у інтэрнэце'),
    create_task: l('Создание задачи','Create task','Стварэнне задачы'),
    update_task: l('Обновление задачи','Update task','Абнаўленне задачы'),
    create_page: l('Создание страницы','Create page','Стварэнне старонкі'),
    update_page: l('Изменение страницы','Edit page','Змена старонкі'),
    list_tasks: l('Просмотр задач','List tasks','Прагляд задач'),
  }
  const cards = projects.map(project => {
    const page = recentPages.find(p => p.projectId === project.id)
    return { project, page, date: page?.updatedAt || project.updatedAt }
  }).sort((a,b) => Date.parse(b.date) - Date.parse(a.date))
  const [hour, name] = [now.getHours(), user?.name?.trim().split(/\s+/)[0]]
  const greeting = hour < 6 ? l('Доброй ночи','Good evening','Добрай ночы') : hour < 12 ? l('Доброе утро','Good morning','Добрай раніцы')
    : hour < 18 ? l('Добрый день','Good afternoon','Добры дзень') : l('Добрый вечер','Good evening','Добры вечар')
  const failure = l('Не удалось получить данные','Could not load data','Не ўдалося загрузіць даныя')
  const empty = dashboardError ? failure : dashboard ? l('Пока нет записей','No entries yet','Пакуль няма запісаў') : '…'
  const ask = (text: string, project?: Project) => {
    onAsk(text, project)
    setPrompt('')
  }
  const panels = {
    day: currentWorkspaceId && <HomeAgenda {...{ today, dashboard, writable }} workspaceId={currentWorkspaceId}/>,
    resume: latest ? <>
      <Link className="home-row" to={'/projects/' + latest.projectId + '/memory'}>
        <strong className="truncate">{latest.name}</strong><small className="ml-auto">{timeAgo(latest.updatedAt)}</small>
      </Link>
      <p className="home-excerpt">{latest.excerpt}</p>
      <button className="home-action" disabled={!canAsk || !projects.some(p => p.id === latest.projectId)} onClick={() => ask(
        l('Прочитай память проекта и открытые задачи. На чём остановились и какой следующий шаг?',
          'Review project memory and open tasks. Where did we leave off and what is next?',
          'Прачытай памяць праекта і адкрытыя задачы. На чым спыніліся і які наступны крок?'),
        projects.find(p => p.id === latest.projectId))}><Sparkles size={15}/>{l('Продолжить с ИИ','Continue with AI','Працягнуць з ШІ')}</button>
    </> : recentPages[0] ? <Link className="home-row" to={'/pages/' + recentPages[0].id}><FileText size={16}/>{recentPages[0].title}</Link> : <p>{empty}</p>,
    actions: actions.length ? actions.map((a,i) => <div key={i} className="home-row">
      <i className={'home-dot ' + a.status}/><span className="truncate">{labels[a.name] ?? a.name.replaceAll('_',' ')}</span>
      {a.status === 'error' && <span className="home-late">{l('Ошибка','Error','Памылка')}</span>}
      <small className="ml-auto">{timeAgo(a.createdAt)}</small></div>) : <p>{empty}</p>,
    memory: memories.length ? memories.slice(0,4).map(m => <Link key={m.projectId} className="home-row" to={'/projects/' + m.projectId + '/memory'}>
      <div className="min-w-0"><strong>{m.name}</strong><p className="line-clamp-2">{m.excerpt}</p></div><ArrowUpRight size={15}/></Link>) : <p>{empty}</p>,
    pages: recentPages.length ? recentPages.map(p => <Link key={p.id} className="home-row" to={'/pages/' + p.id}>
      <FileText size={15}/><span className="truncate">{p.title}</span><small className="ml-auto truncate">{p.project.name}</small>
    </Link>) : <p>{t.dashboard.noRecentPages}</p>,
    tasks: activeTasks?.length ? activeTasks.map(task => <Link key={task.id} className="home-row" to={'/projects/' + task.projectId + '/tasks?taskId=' + task.id}>
      <ListChecks size={16}/><span className="truncate">{task.title}</span>
      {task.dueDate && <small className="ml-auto">{format(new Date(task.dueDate),'dd.MM')}</small>}</Link>) : <p>{t.dashboard.noRecentTasks}</p>,
    habits: habits.length ? habits.map(h => {
      const done = !!h.entries?.some(e => e.date === today)
      return <button className="home-row w-full" key={h.id} aria-pressed={done} disabled={!writable || toggleHabit.isPending}
        onClick={() => toggleHabit.mutate(h.id)}><span className="home-check">{done && <Check size={14}/>}</span>{stripLeadingEmoji(h.name)}</button>
    }) : <p>{empty}</p>,
  }
  return (
    <div className="flex flex-col h-full">
      <Header title={t.dashboard.title} actions={<>
        <button onClick={() => generateReport.mutate()} disabled={generateReport.isPending || !writable} className="btn-ghost text-xs" title={t.dashboard.weeklyReport}>
          {generateReport.isPending ? <Loader2 size={15} className="animate-spin"/> : <Sparkles size={15}/>}
          <span className="hidden md:inline">{t.dashboard.weeklyReport}</span>
        </button>
        <button className="btn-ghost" title={l('Сменить тему','Switch theme','Змяніць тэму')} onClick={() => setTheme(dark ? 'light' : 'dark')}>{dark ? <Sun size={16}/> : <Moon size={16}/>}</button>
        <button className="btn-ghost" title={settings} onClick={() => setEditing(true)}><SlidersHorizontal size={16}/></button>
      </>}/>
      <div className="home-scroll flex-1 overflow-y-auto">
        <div className="sx-home">
          <div className="home-hero">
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
            {cards.slice(0, expanded ? cards.length : 3).map(({project:p,page,date},i) =>
              <Link key={p.id} className="home-box home-card" to={page ? '/pages/' + page.id : '/projects/' + p.id}>
                <div className={'home-cover c' + i%3}>{renderIcon(p.icon || 'lucide:FolderKanban',32,'text-white','FolderKanban')}</div>
                <div className="home-copy"><div className="home-line"><h3 className="truncate">{stripLeadingEmoji(p.name)}</h3><ArrowUpRight className="ml-auto" size={16}/></div>
                  <p className="truncate">{page?.title || t.dashboard.tasks + ' · ' + (statsMap.get(p.id)?.totalTasks ?? 0)}</p>
                  <small>{date && timeAgo(date)}</small></div>
              </Link>)}
          </div>
          <div className="home-grid">{layout.order.filter(id => !layout.hidden.includes(id) && (!viewer || !['resume','actions','memory'].includes(id)) && (id !== 'habits' || habits.length)).map(id => {
            const Icon = icons[id]
            return <section key={id} className="home-box home-panel"><h2><Icon size={18}/>{titles[id]}</h2>{panels[id]}</section>
          })}</div>
          {(toggleHabit.isError || generateReport.isError) && <p role="alert">{failure}</p>}
        </div>
      </div>
      {editing && <Modal open title={settings} onClose={() => setEditing(false)}>
        {layout.order.map((id,index) => <div key={id} className="flex items-center gap-2 py-2 text-sm">
          <label className="flex items-center gap-2 flex-1"><input type="checkbox" checked={!layout.hidden.includes(id)}
            onChange={e => save({...layout, hidden: e.target.checked ? layout.hidden.filter(b => b !== id) : [...layout.hidden,id]})}/>{titles[id]}</label>
          <button className="btn-ghost" aria-label={titles[id] + ' ↑'} disabled={!index} onClick={() => move(index,-1)}><ArrowUp size={16}/></button>
          <button className="btn-ghost" aria-label={titles[id] + ' ↓'} disabled={index === layout.order.length-1} onClick={() => move(index,1)}><ArrowDown size={16}/></button>
        </div>)}
        <button className="btn-primary mt-4" onClick={() => setEditing(false)}>{t.common.close}</button>
      </Modal>}


      {showReport && weeklyReport && (
        <Modal open onClose={() => setShowReport(false)} title={t.dashboard.weeklyReport} className="max-w-2xl">
          <div className="max-h-[70vh] overflow-y-auto">
            <ReportMarkdown text={weeklyReport} />
          </div>
          <div className="flex justify-end pt-3 border-t border-slate-800 mt-3">
            <button onClick={() => setShowReport(false)} className="btn-ghost">{t.common.close}</button>
          </div>
        </Modal>
      )}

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

function ReportMarkdown({ text }: { text: string }) {
  const lines = text.split('\n')
  return (
    <div className="prose prose-invert prose-sm max-w-none space-y-2 text-slate-300">
      {lines.map((line, i) => {
        if (line.startsWith('## ')) return <h2 key={i} className="text-base font-semibold text-slate-100 mt-4">{line.slice(3)}</h2>
        if (line.startsWith('# ')) return <h1 key={i} className="text-lg font-bold text-slate-100 mt-4">{line.slice(2)}</h1>
        if (line.startsWith('### ')) return <h3 key={i} className="text-sm font-semibold text-slate-200 mt-3">{line.slice(4)}</h3>
        if (line.startsWith('- ') || line.startsWith('* ')) return <li key={i} className="ml-4 list-disc text-sm">{line.slice(2)}</li>
        if (line.startsWith('**') && line.endsWith('**')) return <p key={i} className="font-semibold text-slate-100 text-sm">{line.slice(2, -2)}</p>
        if (!line.trim()) return <div key={i} className="h-2" />
        return <p key={i} className="text-sm">{line}</p>
      })}
    </div>
  )
}

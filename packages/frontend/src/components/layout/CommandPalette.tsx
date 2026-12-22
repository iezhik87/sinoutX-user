import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { stripLeadingEmoji } from '@/lib/displayText'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Paperclip, MessageSquare, X, CalendarDays, Search, FileText, CheckSquare, StickyNote, Loader2, ArrowRight, Hash,
  LayoutDashboard, FolderOpen, LayoutTemplate, Settings, Sparkles, PenLine,
} from 'lucide-react'
import { searchApi, projectApi, type SearchResult } from '@/api/client'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { projectDisplayName } from '@/lib/projectName'
import { useLanguageStore } from '@/stores/languageStore'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
}

const TYPE_ICON: Record<SearchResult['type'], typeof FileText> = {
  file:Paperclip,chat:MessageSquare,page: FileText,
  task: CheckSquare,
  note: StickyNote,
}

// Подсветка совпадений в сниппете (маркеры ==текст==)
function HighlightedSnippet({ text }: { text: string }) {
  const parts = text.split(/(==.+?==)/g)
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('==') && part.endsWith('==')
          ? <mark key={i} className="bg-primary-500/30 text-primary-200 rounded-sm px-0.5 not-italic font-medium">{part.slice(2, -2)}</mark>
          : <span key={i}>{part}</span>
      )}
    </>
  )
}

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const { language } = useLanguageStore()
  type Filter = 'all' | 'project' | SearchResult['type']
  const [filter, setFilter] = useState<Filter>('all')
  const [semantic,setSemantic]=useState(false)
  const [term, setTerm] = useState('')
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const { currentWorkspaceId,workspaces } = useWorkspaceStore()
  const viewer=workspaces.find(w=>w.id===currentWorkspaceId)?.memberRole==='VIEWER'
  const t = useT()

  const l = (ru: string, en: string, be: string) => language === 'en' ? en : language === 'be' ? be : ru
  const filters: Record<Filter, string> = {
    all: l('Все', 'All', 'Усе'), project: t.dashboard.projectsSection, task: t.projectViews.tasks,
    page: t.projectViews.pages, note: t.projectViews.notes,
    file:t.sidebar.files,chat:l('Чаты','Chats','Чаты'),
  }
  const TYPE_LABEL: Record<SearchResult['type'], string> = {
    file:l('Файл','File','Файл'),chat:l('Чат','Chat','Чат'),
    page: t.search.page,
    task: t.search.task,
    note: t.search.note,
  }

  const QUICK_ACTIONS: Array<{ id: string; label: string; icon: typeof Hash; to: string }> = [
    { id: 'dashboard', label: t.sidebar.dashboard, icon: LayoutDashboard, to: '/' },
    { id: 'calendar', label: t.projectViews.calendar, icon: CalendarDays, to: '/calendar' },
    { id: 'files', label: t.sidebar.files, icon: FolderOpen, to: '/files' },
    { id: 'growth', label: t.sidebar.growth, icon: Sparkles, to: '/growth' },
    { id: 'canvas', label: t.sidebar.canvas, icon: PenLine, to: '/canvas' },
    { id: 'templates', label: t.sidebar.templates, icon: LayoutTemplate, to: '/templates' },
    { id: 'settings', label: t.sidebar.settings, icon: Settings, to: '/settings' },
  ]

  const { data: projects, isError: projectsError, isLoading: loadingProjects } = useQuery({
    queryKey: ['projects', currentWorkspaceId],
    queryFn: () => projectApi.listByWorkspace(currentWorkspaceId!),
    enabled: open && !!currentWorkspaceId,
    staleTime: 60_000,
  })
  const projectName = (id?: string) => id ? projectDisplayName(projects?.find((p) => p.id === id), language) : ''

  const trimmed = query.trim()
  const q = trimmed.toLowerCase()
  const showQuickActions = filter === 'all' && q.length < 2
  const searchContent = open && !!currentWorkspaceId && q.length >= 2 && filter !== 'project'
  useEffect(() => {
    if (!searchContent) { setTerm(''); return }
    const timer = setTimeout(() => setTerm(trimmed), 220)
    return () => clearTimeout(timer)
  }, [trimmed, searchContent])

  const { data, isFetching, isError } = useQuery({
    queryKey: ['search','workspace',currentWorkspaceId,filter,term,semantic],
    queryFn: ({signal}) => searchApi.workspace({
      q:term,workspaceId:currentWorkspaceId!,types:filter==='all'?undefined:filter,semantic,
    },signal),
    enabled:searchContent&&term===trimmed,
    staleTime:semantic?Infinity:0,
    gcTime:0,
    refetchOnWindowFocus:false,
    refetchOnReconnect:false,
    refetchInterval:q=>!semantic&&q.state.data?.index?.pending?15000:false,
    retry: false,
  })
  const results = searchContent && term === trimmed ? data?.results ?? [] : []
  const showProjects = filter === 'project' || (filter === 'all' && !showQuickActions)
  const matchedProjects = showProjects ? (projects ?? []).filter(project =>
    !project.isSystem && !project.isModule && project.status === 'ACTIVE' &&
    projectDisplayName(project, language).toLowerCase().includes(q)) : []
  const pending = (searchContent && (term !== trimmed || isFetching)) || (showProjects && loadingProjects)
  const failed = (searchContent && term === trimmed && isError) || (showProjects && projectsError)
  const matchedActions = filter !== 'all' ? [] : showQuickActions
    ? QUICK_ACTIONS : QUICK_ACTIONS.filter(a => a.label.toLowerCase().includes(q))

  type Item = { id: string; label: string; icon?: typeof Hash; category?: string; type?: SearchResult['type']; snippet?: string; projectId?: string; action: () => void }
  const allItems: Item[] = [
    ...matchedProjects.map(project => ({
      id: 'project:' + project.id, label: projectDisplayName(project, language),
      icon: FolderOpen, category: filters.project,
      action: () => { navigate('/projects/' + project.id); onClose() },
    })),
    ...matchedActions.map((a) => ({
      id: `action:${a.id}`,
      label: a.label,
      icon: a.icon,
      action: () => { navigate(a.to); onClose() },
    })),
    ...(showQuickActions
      ? []
      : results.map((r) => ({
          id: r.type + ':' + r.id,
          label: stripLeadingEmoji(r.title),
          type: r.type,
          category: r.type === 'task' && r.status && Object.prototype.hasOwnProperty.call(t.tasks.statuses, r.status)
            ? t.tasks.statuses[r.status as keyof typeof t.tasks.statuses] : undefined,
          snippet: r.snippet,
          projectId: r.projectId,
          action: () => {
            if (r.type === 'page') navigate(projects?.some(p=>p.id===r.projectId&&!p.isSystem&&!p.isModule) ? `/projects/${r.projectId}?item=p-${r.id}` : `/pages/${r.id}`)
            else if (r.type === 'task') navigate(projects?.some(p=>p.id===r.projectId&&!p.isSystem&&!p.isModule) ? `/projects/${r.projectId}?item=tasks&taskId=${r.id}` : `/projects/${r.projectId}/tasks?taskId=${r.id}`)
            else {
              const studio=projects?.some(p=>p.id===r.projectId&&!p.isSystem&&!p.isModule)
              const base='/projects/'+r.projectId+'?item='
              if(r.type==='note')navigate((studio?base+'notes&':'/notes?')+'noteId='+r.id)
              if(r.type==='file')navigate(studio?base+'f-'+r.id:'/files?file='+r.id)
              if(r.type==='chat')navigate((r.projectId?base+'chat&':'/assistant?')+'conversation='+r.id)
            }
            onClose()
          },
        }))),
    // Offer the assistant only after workspace search has settled successfully.
    ...(filter === 'all' && q.length >= 2 && !pending && !failed
      ? [{
          id: 'ask-agent',
          label: t.search.askAgent.replace('{query}', query.trim()),
          icon: Sparkles,
          action: () => {
            document.dispatchEvent(new CustomEvent('ai:open', { detail: { prompt: query.trim() } }))
            onClose()
          },
        }]
      : []),
  ]

  // Reset before paint so the opening effect cannot erase the first input.
  useLayoutEffect(() => {
    if (open) {
      setSemantic(false)
      setFilter('all')
      setTerm('')
      setQuery('')
      setActiveIndex(0)
      const previous = document.activeElement
      inputRef.current?.focus()
      return () => {
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
      }
    }
  }, [open, currentWorkspaceId])

  useEffect(() => setActiveIndex(0), [query, filter, term, data, projects])
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, query, filter, data])

  // Keyboard handler
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!open || e.isComposing) return
      if (e.key === 'Escape') { onClose(); return }
      if (e.key === 'Tab') {
        const nodes = inputRef.current?.closest('[role="dialog"]')?.querySelectorAll<HTMLElement>('input, button')
        if (nodes?.length) {
          const first = nodes[0], last = nodes[nodes.length - 1]
          if (e.shiftKey && e.target === first) { e.preventDefault(); last.focus() }
          if (!e.shiftKey && e.target === last) { e.preventDefault(); first.focus() }
        }
        return
      }
      if (e.target !== inputRef.current) return
      if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => (i + 1) % Math.max(allItems.length, 1)) }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => (i - 1 + Math.max(allItems.length, 1)) % Math.max(allItems.length, 1)) }
      if (e.key === 'Enter' && allItems[activeIndex]) { e.preventDefault(); allItems[activeIndex].action() }
    },
    [open, allItems, activeIndex, onClose],
  )

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center pt-3 sm:pt-[12dvh] bg-black/60 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog" aria-modal="true" aria-label={t.search.results}
        className="sx-palette flex flex-col min-w-0 max-h-[90dvh] sm:max-h-[80dvh] w-full max-w-xl mx-2 sm:mx-4 bg-surface-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden animate-pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search input */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-800">
          {pending ? (
            <Loader2 size={16} className="text-slate-400 animate-spin flex-shrink-0" />
          ) : (
            <Search size={16} className="text-slate-400 flex-shrink-0" />
          )}
          <input
            ref={inputRef}
            maxLength={200}
            aria-label={t.search.results}
            value={query}
            onChange={(e) => {setSemantic(false);setQuery(e.target.value)}}
            placeholder={l('Найти в пространстве…', 'Search workspace…', 'Знайсці ў прасторы…')}
            className="flex-1 min-w-0 bg-transparent text-base sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          <button className="btn-ghost p-2" onClick={onClose} aria-label={t.common.close}><X size={17}/></button>
        </div>
        <div className="flex flex-wrap gap-1 px-2 sm:px-3 py-2 border-b border-slate-800">
          {(Object.keys(filters) as Filter[]).filter(k=>!viewer||(k!=='file'&&k!=='chat')).map(key =>
            <button key={key} aria-pressed={key === filter} onClick={() => { setSemantic(false); setFilter(key); inputRef.current?.focus() }}
              className={cn('rounded-lg px-1.5 sm:px-2.5 py-2 text-xs', key === filter ? 'bg-primary-600/20 text-primary-400' : 'text-slate-400 hover:bg-slate-800')}>
              {filters[key]}
            </button>)}
          {searchContent&&!viewer&&<button type="button" aria-pressed={semantic} disabled={pending} className={cn('flex items-center gap-1 rounded-lg px-2 text-xs',semantic?'bg-primary-600/20 text-primary-400':'text-slate-400')} onClick={()=>{
            if(semantic||confirm(l('Провайдер эмбеддингов получит запрос и до 24 отрывков по 450 символов. Возможна оплата по тарифу. Продолжить?','Send the query and up to 24 excerpts of 450 characters to the embedding provider? Charges may apply.','Адправіць запыт і да 24 урыўкаў па 450 сімвалаў правайдару эмбедынгаў? Магчымая аплата.')))setSemantic(!semantic)
          }}><Sparkles size={13}/>{l('По смыслу','Semantic','Па сэнсе')}</button>}
        </div>
        {searchContent&&term===trimmed&&data&&!pending&&<div className="text-xs px-4 text-slate-400">
          {semantic&&<p className="py-1">{data.compared?l('Сравнено по смыслу','Compared semantically','Параўнана па сэнсе')+' · '+data.compared:l('Поиск по смыслу недоступен. Показаны совпадения по тексту.','Semantic search unavailable. Showing text matches.','Пошук па сэнсе недаступны. Паказаны тэкставыя супадзенні.')}</p>}
          {!!data.index?.pending&&<p className="py-1">{l('Файлы в очереди на индексацию','Files waiting for indexing','Файлы ў чарзе на індэксацыю')} · {data.index.pending}</p>}
          {!!data.index?.unreadable&&<p className="py-1">{l('Не удалось извлечь текст','No extractable text','Не атрымалася выняць тэкст')} · {data.index.unreadable}</p>}
        </div>}
        <div ref={listRef} className="min-h-0 max-h-[400px] overflow-y-auto overscroll-contain py-1">
          {showQuickActions && (
            <p className="px-4 py-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wider">
              {t.search.quickActions}
            </p>
          )}

          {failed && <p role="alert" className="px-4 py-3 text-sm text-amber-500">
            {l('Часть результатов недоступна', 'Some results are unavailable', 'Частка вынікаў недаступная')}
          </p>}
          {!showQuickActions && filter !== 'project' && q.length < 2 && <p className="px-4 py-3 text-sm text-slate-400">
            {l('Введите хотя бы два символа', 'Enter at least two characters', 'Увядзіце хаця б два знакі')}
          </p>}
          {(q.length >= 2 || filter === 'project') && !matchedActions.length && !matchedProjects.length && !results.length && !pending && !failed && (
            <p className="px-4 py-6 text-center text-sm text-slate-500">
              {t.search.noResults.replace('{query}', query)}
            </p>
          )}

          {allItems.map((item, i) => {
            const Icon = item.type ? TYPE_ICON[item.type] : (item.icon ?? Hash)
            return (
              <button
                key={item.id}
                onMouseEnter={()=>setActiveIndex(i)}
                data-active={i === activeIndex}
                onClick={item.action}
                className={cn(
                  'w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors',
                  i === activeIndex ? 'bg-primary-600/20 text-slate-100' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100',
                )}
              >
                <div className="flex-shrink-0">
                  <Icon size={15} className={cn(i === activeIndex ? 'text-primary-400' : 'text-slate-500')} />
                </div>
                <div className="flex-1 min-w-0">
                  <span className="text-sm truncate block text-slate-100">{item.label}</span>
                  {item.snippet && (
                    <span className={cn('text-xs text-slate-400 mt-1',i===activeIndex?'line-clamp-4 break-words leading-relaxed':'truncate block')}>
                      <HighlightedSnippet text={item.snippet} />
                    </span>
                  )}
                  <div className="flex items-center gap-2 mt-0.5">
                    {item.category && <span className="text-xs text-slate-400">{item.category}</span>}
                    {item.type && (
                      <span className="text-xs text-slate-400 truncate">{TYPE_LABEL[item.type]}</span>
                    )}
                    {item.projectId && projectName(item.projectId) && (
                      <span className="text-xs text-slate-400 truncate">· {projectName(item.projectId)}</span>
                    )}
                  </div>
                </div>
                <ArrowRight size={13} className={cn('flex-shrink-0 transition-opacity', i === activeIndex ? 'opacity-100' : 'opacity-0')} />
              </button>
            )
          })}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-slate-800 hidden sm:flex items-center gap-4 text-xs text-slate-400">
          <span><kbd className="bg-slate-800 px-1 rounded">↑↓</kbd> {t.search.navHint}</span>
          <span><kbd className="bg-slate-800 px-1 rounded">Enter</kbd> {t.search.selectHint}</span>
          <span><kbd className="bg-slate-800 px-1 rounded">ESC</kbd> {t.search.closeHint}</span>
        </div>
      </div>
    </div>
  )
}

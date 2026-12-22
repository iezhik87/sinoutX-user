import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, RefreshCw, Search, ChevronLeft, ChevronRight } from 'lucide-react'
import { api } from '@/api/client'
import { Modal } from '@/components/common/Modal'
import { useLanguageStore } from '@/stores/languageStore'
import { useThemeStore } from '@/stores/themeStore'
import { cn } from '@/lib/utils'

interface Row {
  requestId: string; startedAt: string; completedAt: string | null; userId: string | null; workspaceId: string | null
  channel: string; query: string; status: string; cached: boolean; resultCount: number; elapsedMs: number
}
interface History {
  requests: Row[]; total: number; nextCursor: string | null; actors: { userId: string }[]
  users: { id: string; name: string; email: string }[]; workspaces: { id: string; name: string }[]
}
interface Detail {
  requestId: string; startedAt: string; completedAt: string | null; status: string
  actor: { userId: string | null; workspaceId: string | null; channel: string; apiKeyId: string | null }
  input: Record<string, unknown>; response: Record<string, unknown> | null
  events: { id: number; at: string; type: string; data: Record<string, unknown> }[]
}
const labels = {
  ru: { title: 'История SinoutX Search', description: 'Кто искал, какие запросы и источники использованы, что прочитано и какой результат вернул поиск. По умолчанию — весь период.', refresh: 'Обновить', from: 'С даты', to: 'По дату', user: 'Пользователь', channel: 'Канал', status: 'Статус', provider: 'Провайдер', query: 'Запрос или ID', apply: 'Применить', reset: 'Сбросить', all: 'Все', system: 'Система / оператор', loading: 'Загрузка…', error: 'История поиска недоступна. Проверьте сервис SinoutX Search.', empty: 'Подходящих запросов пока нет.', total: 'Запросов', cached: 'Кэш', results: 'результатов', seconds: 'с', details: 'Подробности поиска', input: 'Исходный запрос', timeline: 'Ход поиска', output: 'Итог Search', raw: 'Все данные события', export: 'Скачать JSON', next: 'Далее', prev: 'Назад', dateError: 'Начальная дата должна быть не позже конечной.', noFinal: 'Итог ещё не получен.', key: 'ID API-ключа', workspace: 'Пространство', source: 'Источник', excerpt: 'Прочитанный фрагмент', sourceNote: 'Чтение страницы не подтверждает истинность или применимость её утверждений.' },
  en: { title: 'SinoutX Search history', description: 'Who searched, which queries and sources were used, what was read, and what Search returned. All time by default.', refresh: 'Refresh', from: 'From date', to: 'Through date', user: 'User', channel: 'Channel', status: 'Status', provider: 'Provider', query: 'Query or ID', apply: 'Apply', reset: 'Reset', all: 'All', system: 'System / operator', loading: 'Loading…', error: 'Search history is unavailable. Check the SinoutX Search service.', empty: 'No matching requests yet.', total: 'Requests', cached: 'Cache', results: 'results', seconds: 's', details: 'Search details', input: 'Original request', timeline: 'Search timeline', output: 'Search response', raw: 'Full event data', export: 'Download JSON', next: 'Next', prev: 'Back', dateError: 'The start date must not follow the end date.', noFinal: 'No final response yet.', key: 'API key ID', workspace: 'Workspace', source: 'Source', excerpt: 'Read excerpt', sourceNote: 'Reading a page does not establish the truth or applicability of its claims.' },
  be: { title: 'Гісторыя SinoutX Search', description: 'Хто шукаў, якія запыты і крыніцы выкарыстаны, што прачытана і які вынік вярнуў пошук. Па змаўчанні — увесь перыяд.', refresh: 'Абнавіць', from: 'З даты', to: 'Па дату', user: 'Карыстальнік', channel: 'Канал', status: 'Статус', provider: 'Правайдар', query: 'Запыт ці ID', apply: 'Ужыць', reset: 'Скінуць', all: 'Усе', system: 'Сістэма / аператар', loading: 'Загрузка…', error: 'Гісторыя пошуку недаступная. Праверце сэрвіс SinoutX Search.', empty: 'Прыдатных запытаў пакуль няма.', total: 'Запытаў', cached: 'Кэш', results: 'вынікаў', seconds: 'с', details: 'Падрабязнасці пошуку', input: 'Зыходны запыт', timeline: 'Ход пошуку', output: 'Вынік Search', raw: 'Усе даныя падзеі', export: 'Спампаваць JSON', next: 'Далей', prev: 'Назад', dateError: 'Пачатковая дата павінна быць не пазней за канчатковую.', noFinal: 'Вынік яшчэ не атрыманы.', key: 'ID API-ключа', workspace: 'Прастора', source: 'Крыніца', excerpt: 'Прачытаны фрагмент', sourceNote: 'Чытанне старонкі не пацвярджае праўдзівасць ці дастасавальнасць яе сцвярджэнняў.' },
}
const statusLabels: Record<string, [string, string, string]> = {
  running: ['В работе', 'Running', 'У працы'], ok: ['Найдено', 'Found', 'Знойдзена'], partial: ['Частично', 'Partial', 'Часткова'], empty: ['Пусто', 'Empty', 'Пуста'],
  unavailable: ['Недоступно', 'Unavailable', 'Недаступна'], error: ['Ошибка', 'Error', 'Памылка'], interrupted: ['Прервано', 'Interrupted', 'Перапынена'],
}
const eventLabels: Record<string, [string, string, string]> = {
  queued: ['Запрос принят', 'Request received', 'Запыт прыняты'], queue_acquired: ['Начало обработки', 'Processing started', 'Пачатак апрацоўкі'], queue_rejected: ['Очередь переполнена', 'Queue rejected', 'Чарга перапоўнена'], completed: ['Поиск завершён', 'Search completed', 'Пошук завершаны'],
  search_plan: ['Формулировки поиска', 'Search plan', 'Фармулёўкі пошуку'], provider_start: ['Обращение к провайдеру', 'Provider request', 'Зварот да правайдара'],
  provider_result: ['Ответ провайдера', 'Provider response', 'Адказ правайдара'], read_start: ['Чтение страницы', 'Reading page', 'Чытанне старонкі'],
  read_result: ['Результат чтения', 'Page read result', 'Вынік чытання'], cache_hit: ['Результат из кэша', 'Cache hit', 'Вынік з кэша'],
}
const blank = { from: '', to: '', userId: '', channel: '', status: '', provider: '', q: '' }
const fieldClass = 'mt-1 w-full min-w-0 bg-surface-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-primary-500'
const str = (value: unknown) => typeof value === 'string' ? value : ''
const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : []
const safeLink = (value: unknown) => { try { const url = new URL(str(value)); return /^https?:$/.test(url.protocol) ? url.href : '' } catch { return '' } }

export function SearchHistoryTab() {
  const language = useLanguageStore(s => s.language)
  const light = useThemeStore(s => !['dark', 'hud', 'aurora'].includes(s.theme))
  const t = labels[language], index = language === 'ru' ? 0 : language === 'en' ? 1 : 2
  const [draft, setDraft] = useState(blank), [filters, setFilters] = useState(blank)
  const [cursor, setCursor] = useState<string>(), [pages, setPages] = useState<(string | undefined)[]>([])
  const [selected, setSelected] = useState<string>(), [dateError, setDateError] = useState(false)
  const params = useMemo(() => {
    const start = filters.from ? new Date(filters.from + 'T00:00:00').toISOString() : undefined
    const end = filters.to ? new Date(filters.to + 'T00:00:00') : undefined
    if (end) end.setDate(end.getDate() + 1)
    return { ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), from: start, to: end?.toISOString(), limit: 30, cursor }
  }, [filters, cursor])
  const history = useQuery({ queryKey: ['admin-search-history', params], queryFn: () => api.get<History>('/admin/search/history', { params }).then(r => r.data), refetchInterval: cursor ? false : 10000, retry: false })
  const detail = useQuery({ queryKey: ['admin-search-detail', selected], queryFn: () => api.get<Detail>(`/admin/search/history/${selected}`).then(r => r.data), enabled: !!selected, retry: false, refetchInterval: query => query.state.data?.status === 'running' ? 1500 : false })
  const users = new Map((history.data?.users ?? []).map(user => [user.id, user]))
  const workspaces = new Map((history.data?.workspaces ?? []).map(ws => [ws.id, ws.name]))
  const formatDate = (value: string) => new Date(value).toLocaleString(language === 'be' ? 'be-BY' : language === 'ru' ? 'ru-RU' : 'en-US')
  const statusText = (value: string) => statusLabels[value]?.[index] ?? value
  const badgeColors: Record<string, string> = {
    ok: light ? 'bg-emerald-500/10 text-emerald-700' : 'bg-emerald-500/10 text-emerald-300',
    running: light ? 'bg-blue-500/10 text-blue-700' : 'bg-blue-500/10 text-blue-300',
    partial: light ? 'bg-amber-500/10 text-amber-700' : 'bg-amber-500/10 text-amber-300',
    error: light ? 'bg-red-500/10 text-red-700' : 'bg-red-500/10 text-red-300',
  }
  const status = (value: string) => <span className={cn('text-xs rounded-full px-2 py-1 inline-block', badgeColors[value === 'empty' ? 'partial' : value] ?? badgeColors.error)}>{statusText(value)}</span>
  const quality = (response: Record<string, unknown>) => {
    const queries = Array.isArray(response.queries) ? response.queries : []
    const coverage = list(response.coverage).filter(item => typeof item.returned === 'boolean')
    if (!coverage.length) return null
    return <div className="mt-3 space-y-2 text-xs">
      <p className="text-slate-400">{['Проверка по запросам', 'Coverage by query', 'Праверка па запытах'][index]}</p>
      {coverage.map((item, i) => {
        const label = item.matched ? ['Есть совпадения в тексте', 'Text matches', 'Ёсць супадзенні ў тэксце']
          : item.read ? ['Прочитано без совпадений', 'Read without matches', 'Прачытана без супадзенняў']
          : item.returned ? ['Только выдача', 'Search leads only', 'Толькі выдача']
          : item.found ? ['Не вошло в ответ', 'Omitted from results', 'Не ўвайшло ў адказ']
          : ['Нет результатов', 'No results', 'Няма вынікаў']
        return <div key={i} className="flex flex-wrap items-baseline justify-between gap-1">
          <span className="text-slate-300 break-words min-w-0">{str(queries[Number(item.variant)])}</span>
          <span className={item.matched ? 'text-primary-400' : light ? 'text-amber-700' : 'text-amber-300'}>{label[index]}</span>
        </div>
      })}
      <p className="text-slate-500">{['Совпадение слов или чисел не подтверждает вывод.', 'Matching terms or numbers do not establish a claim.', 'Супадзенне слоў ці лічбаў не пацвярджае выснову.'][index]}</p>
    </div>
  }
  const source = (value: Record<string, unknown>, key: string | number) => {
    const href = safeLink(value.url)
    return <div key={key} className="border border-slate-800 rounded-lg p-3 space-y-1 min-w-0">
      <div className="text-sm text-slate-200 break-words">{str(value.title) || t.source}</div>
      {href && <a href={href} target="_blank" rel="noopener noreferrer" className="block text-xs text-primary-400 break-all">{href}</a>}
      <div className="flex flex-wrap gap-x-3 text-xs text-slate-400">
        {value.sourceType === 'public_authority' && <span>{['Государственный ресурс', 'Public authority', 'Дзяржаўны рэсурс'][index]} {str(value.authorityCountry).toUpperCase()}</span>}
        {value.sourceType === 'documentation' && <span>{['Документация', 'Documentation', 'Дакументацыя'][index]}</span>}
        {value.jurisdictionMatch === 'other' && <span className={light ? 'text-amber-700' : 'text-amber-300'}>{['Другая страна', 'Different jurisdiction', 'Іншая краіна'][index]}</span>}
        {typeof value.pagesRead === 'number' && typeof value.pagesTotal === 'number' && <span>{['Прочитано страниц', 'Pages read', 'Прачытана старонак'][index]} {value.pagesRead}/{value.pagesTotal}</span>}
        {value.truncated === true && <span>{['Неполный текст', 'Partial text', 'Няпоўны тэкст'][index]}</span>}
      </div>
      {str(value.snippet) && <p className="text-xs text-slate-400 whitespace-pre-wrap break-words">{str(value.snippet)}</p>}
      {str(value.content) && <div className="mt-2"><p className="text-xs text-slate-500">{t.excerpt}</p><pre className="text-xs text-slate-300 whitespace-pre-wrap break-words max-h-60 overflow-y-auto">{str(value.content)}</pre></div>}
      {str(value.readStatus) && <p className="text-xs text-slate-500">readStatus: {str(value.readStatus)}{str(value.provider) ? ` · ${str(value.provider)}` : ''}</p>}
    </div>
  }
  const exportJSON = () => {
    if (!detail.data) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(detail.data, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `sinoutx-search-${detail.data.requestId}.json`; anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <section className="space-y-4" aria-label={t.title}>
    <div className="flex items-start justify-between gap-4">
      <div><h2 className="text-lg font-semibold text-slate-100">{t.title}</h2><p className="text-sm text-slate-400 mt-1">{t.description}</p></div>
      <button type="button" onClick={() => void history.refetch()} className="btn-ghost p-2 shrink-0" aria-label={t.refresh}><RefreshCw size={17} className={history.isFetching ? 'animate-spin' : ''} /></button>
    </div>
    <form className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 rounded-xl border border-slate-800 bg-surface-900 p-4" onSubmit={event => {
      event.preventDefault()
      if (draft.from && draft.to && draft.from > draft.to) { setDateError(true); return }
      setDateError(false); setFilters({ ...draft }); setCursor(undefined); setPages([])
    }}>
      {(['from', 'to'] as const).map(key => <label key={key} className="text-xs text-slate-400">{t[key]}<input aria-label={t[key]} type="date" value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} className={fieldClass} style={{ colorScheme: light ? "light" : "dark" }} /></label>)}
      <label className="text-xs text-slate-400">{t.user}<select aria-label={t.user} className={fieldClass} style={{ colorScheme: light ? "light" : "dark" }} value={draft.userId} onChange={event => setDraft({ ...draft, userId: event.target.value })}>
        <option value="">{t.all}</option>{(history.data?.actors ?? []).map(actor => <option key={actor.userId} value={actor.userId}>{users.get(actor.userId)?.name || users.get(actor.userId)?.email || actor.userId}</option>)}
      </select></label>
      <label className="text-xs text-slate-400">{t.channel}<select aria-label={t.channel} className={fieldClass} style={{ colorScheme: light ? "light" : "dark" }} value={draft.channel} onChange={event => setDraft({ ...draft, channel: event.target.value })}><option value="">{t.all}</option>{['chat', 'telegram', 'viber', 'robot', 'code', 'diagnostic', 'system'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="text-xs text-slate-400">{t.status}<select aria-label={t.status} className={fieldClass} style={{ colorScheme: light ? "light" : "dark" }} value={draft.status} onChange={event => setDraft({ ...draft, status: event.target.value })}><option value="">{t.all}</option>{Object.keys(statusLabels).map(value => <option key={value} value={value}>{statusText(value)}</option>)}</select></label>
      <label className="text-xs text-slate-400">{t.provider}<select aria-label={t.provider} className={fieldClass} style={{ colorScheme: light ? "light" : "dark" }} value={draft.provider} onChange={event => setDraft({ ...draft, provider: event.target.value })}><option value="">{t.all}</option>{['serper', 'brave', 'google_cse', 'tavily', 'searxng', 'duckduckgo', 'browser'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="text-xs text-slate-400 sm:col-span-2">{t.query}<input aria-label={t.query} className={fieldClass} style={{ colorScheme: light ? "light" : "dark" }} value={draft.q} onChange={event => setDraft({ ...draft, q: event.target.value })} maxLength={500} /></label>
      <div className="sm:col-span-2 md:col-span-4 flex gap-3"><button className="btn-primary px-3 py-2 text-sm flex gap-2 items-center"><Search size={15} />{t.apply}</button><button type="button" className="btn-ghost text-sm" onClick={() => { setDraft(blank); setFilters(blank); setCursor(undefined); setPages([]); setDateError(false) }}>{t.reset}</button></div>
      {dateError && <p className="sm:col-span-2 md:col-span-4 text-sm text-red-400">{t.dateError}</p>}
    </form>
    {history.isError ? <p role="alert" className="text-red-400 text-sm">{t.error}</p> : history.isPending ? <p className="text-slate-400">{t.loading}</p> : <>
      <p className="text-sm text-slate-400">{t.total}: {history.data?.total ?? 0}</p>
      {!history.data?.requests.length && <p className="p-8 text-center text-slate-500 border border-slate-800 rounded-xl">{t.empty}</p>}
      <div className="space-y-2">{history.data?.requests.map(row => <button key={row.requestId} type="button" onClick={() => setSelected(row.requestId)} className="w-full text-left grid grid-cols-1 md:grid-cols-[145px_160px_minmax(0,1fr)_115px] gap-3 rounded-xl border border-slate-800 bg-surface-900 p-4 hover:border-slate-600 transition-colors" aria-label={`${t.details}: ${row.query}`}>
        <div className="text-xs text-slate-400">{formatDate(row.startedAt)}<div className="mt-1">{(row.elapsedMs / 1000).toFixed(1)} {t.seconds}</div></div>
        <div className="min-w-0"><div className="text-sm text-slate-200 truncate">{row.userId ? users.get(row.userId)?.name || row.userId : t.system}</div><div className="text-xs text-slate-500">{row.channel}</div>{row.userId && users.get(row.userId)?.email && <div className="text-xs text-slate-500 truncate" title={users.get(row.userId)!.email}>{users.get(row.userId)!.email}</div>}{row.workspaceId && <div className="text-xs text-slate-500 truncate">{workspaces.get(row.workspaceId) || row.workspaceId}</div>}</div>
        <div className="text-sm text-slate-200 break-words line-clamp-3 min-w-0">{row.query}</div>
        <div>{status(row.status)}<div className="text-xs text-slate-500 mt-2">{t.results}: {row.resultCount}{row.cached ? ` · ${t.cached}` : ''}</div></div>
      </button>)}</div>
      <div className="flex justify-between gap-4"><button type="button" className="btn-ghost text-sm flex items-center gap-1 disabled:opacity-30" disabled={!pages.length} onClick={() => { const next = [...pages]; setCursor(next.pop()); setPages(next) }}><ChevronLeft size={16} />{t.prev}</button><button type="button" className="btn-ghost text-sm flex items-center gap-1 disabled:opacity-30" disabled={!history.data?.nextCursor} onClick={() => { setPages([...pages, cursor]); setCursor(history.data?.nextCursor ?? undefined) }}>{t.next}<ChevronRight size={16} /></button></div>
    </>}
    <Modal open={!!selected} onClose={() => setSelected(undefined)} title={t.details} className="max-w-5xl">
      {detail.isPending ? <p>{t.loading}</p> : detail.isError ? <p role="alert" className="text-red-400">{t.error}</p> : detail.data && <div className="space-y-5 min-w-0">
        <div className="flex items-start justify-between gap-3"><div className="min-w-0 text-xs text-slate-400"><p className="break-all">{detail.data.requestId}</p><p>{formatDate(detail.data.startedAt)} · {detail.data.actor.channel}</p><p>{detail.data.actor.userId ? users.get(detail.data.actor.userId)?.name || detail.data.actor.userId : t.system}</p>{detail.data.actor.apiKeyId && <p className="break-all">{t.key}: {detail.data.actor.apiKeyId}</p>}</div><button type="button" onClick={exportJSON} className="btn-secondary text-xs flex gap-2 items-center shrink-0"><Download size={15} />{t.export}</button></div>
        <div><h3 className="text-sm font-semibold text-slate-200 mb-2">{t.input}</h3><pre className="whitespace-pre-wrap break-words text-sm text-slate-300">{str(detail.data.input.query)}</pre><p className="text-xs text-slate-500 mt-2">{t.sourceNote}</p></div>
        <div><h3 className="text-sm font-semibold text-slate-200 mb-3">{t.timeline}</h3><ol className="space-y-3">{detail.data.events.map(event => <li key={event.id} className="rounded-lg border border-slate-800 p-3 min-w-0 space-y-2">
          <div className="flex flex-wrap justify-between gap-2"><span className="text-sm text-slate-200">{eventLabels[event.type]?.[index] ?? event.type}{str(event.data.provider) ? ` · ${str(event.data.provider)}` : ''}</span><span className="text-xs text-slate-500">{formatDate(event.at)}</span></div>
          {str(event.data.query) && <p className="text-sm text-slate-300 whitespace-pre-wrap break-words">{str(event.data.query)}</p>}
          {str(event.data.status) && <p className="text-xs text-slate-400">{str(event.data.status)}{typeof event.data.elapsedMs === 'number' ? ` · ${event.data.elapsedMs} ms` : ''}</p>}
          {Array.isArray(event.data.queries) && <ul className="text-sm text-slate-400 space-y-1">{event.data.queries.map((q, i) => <li key={i} className="break-words">{str(q)}</li>)}</ul>}
          {event.type === 'read_start' && safeLink(event.data.url) && <a className="text-xs text-primary-400 break-all block" href={safeLink(event.data.url)} target="_blank" rel="noopener noreferrer">{str(event.data.url)}</a>}
          {event.type === 'read_result' && source({ ...event.data, readStatus: event.data.status }, event.id)}
          {list(event.data.results).map((hit, i) => source(hit, i))}
          <details><summary className="text-xs text-slate-500 cursor-pointer">{t.raw}</summary><pre className="text-xs text-slate-400 whitespace-pre-wrap break-words max-h-80 overflow-y-auto mt-2">{JSON.stringify(event.data, null, 2)}</pre></details>
        </li>)}</ol></div>
        <div><h3 className="text-sm font-semibold text-slate-200 mb-2">{t.output}</h3>{detail.data.response ? <>{status(str(detail.data.response.status))}{quality(detail.data.response)}<div className="space-y-2 mt-3">{list(detail.data.response.results).map((hit, i) => source(hit, i))}</div><details className="mt-3"><summary className="text-xs text-slate-500 cursor-pointer">JSON</summary><pre className="text-xs text-slate-400 whitespace-pre-wrap break-words max-h-96 overflow-y-auto mt-2">{JSON.stringify(detail.data.response, null, 2)}</pre></details></> : <p className="text-sm text-slate-500">{t.noFinal}</p>}</div>
      </div>}
    </Modal>
  </section>
}

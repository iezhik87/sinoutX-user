import { SettingsSectionTitle } from '@/components/settings/WorkspaceSettings'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { BrainCircuit, ListChecks, ChevronRight, CodeXml, FolderKanban, History, Lightbulb, Pencil, Plus, Search, Star, Trash2, Users } from 'lucide-react'
import { api, collectionApi, projectApi } from '@/api/client'
import { Header } from '@/components/layout/Header'
import { Modal } from '@/components/common/Modal'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useLanguageStore } from '@/stores/languageStore'
import { useAuthStore } from '@/stores/authStore'
import { useBillingStore } from '@/stores/billingStore'
import { getIntlLocale } from '@/i18n/dateLocale'
import { useT } from '@/i18n'

type Row = { issue?: "old" | "conflict" | "duplicate"; id: string; updatedAt: string; data: Record<string, unknown> }
type Revision = { id: string; action: string; createdAt: string; text: string }
type Draft = { revisionId?:string; merge?: Row[]; row?: Row; value: string; key?: string; pinned?: boolean }
type Kind = 'facts' | 'core' | 'episodes' | 'entities' | 'projects' | 'code' | 'review'

export function AgentMemoryPage() {
  const language = useLanguageStore(s => s.language)
  const l = (ru: string, en: string, be: string) => language === 'en' ? en : language === 'be' ? be : ru
  const t = useT()
  const uid = useAuthStore(s => s.user?.id)
  const wid = useWorkspaceStore(s => s.currentWorkspaceId)
  const frozen = useBillingStore(s => s.frozen)
  const qc = useQueryClient()
  const [selected, setSelected] = useState<Row[]>([])
  const [copyOpen, setCopyOpen] = useState(false)
  const [kind, setKind] = useState<Kind>('facts')
  const [historyRow, setHistoryRow] = useState<Row>()
  const [historyOffset, setHistoryOffset] = useState(0)
  const history = useQuery({
    queryKey: ['agent-memory',uid,'history',historyRow?.id,historyOffset],
    queryFn: () => api.get<{items:Revision[];more:boolean}>('/ai/memory/history',
      {params:{id:historyRow!.id,offset:historyOffset,code:kind==='code'?'1':undefined}}).then(r=>r.data),
    enabled: !!uid && !!historyRow,
    gcTime: 0,
  })
  const [filter, setFilter] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [editor, setEditor] = useState<Draft>()
  useEffect(() => {
    const timer = setTimeout(() => { setQ(filter.trim()); setOffset(0) }, 250)
    return () => clearTimeout(timer)
  }, [filter])
  const tabs = {
    facts: [Lightbulb,l('Факты','Facts','Факты'),l('Личные предпочтения и сведения, которые агент подбирает по теме разговора.','Personal preferences and facts recalled by topic.','Асабістыя перавагі і звесткі па тэме размовы.')],
    core: [Star,l('Ядро','Core','Ядро'),l('Постоянные правила и предпочтения. Закреплённые записи попадают в контекст первыми.','Stable rules and preferences. Pinned entries come first.','Сталыя правілы і перавагі. Замацаваныя запісы ідуць першымі.')],
    entities: [Users,l('Люди и объекты','People and objects','Людзі і аб’екты'),l('Что агент знает о людях, организациях и других объектах.','People, organizations and other entities.','Звесткі пра людзей, арганізацыі і іншыя аб’екты.')],
    episodes: [History,l('Эпизоды','Episodes','Эпізоды'),l('Сохранённые события и краткие итоги бесед. Статус задач смотрите в календаре.','Saved events and conversation summaries. See the calendar for current tasks.','Падзеі і вынікі размоў. Статус задач глядзіце ў календары.')],
    projects: [FolderKanban,l('Проекты','Projects','Праекты'),l('Решения и импортированные заметки Code хранятся в памяти соответствующего проекта.','Decisions and imported Code notes stay with their project.','Рашэнні і імпартаваныя нататкі Code захоўваюцца ў сваім праекце.')],
    code: [CodeXml,'SinoutX Code',l('Здесь видны записи Code, сохранённые через MCP. Локальные файлы остаются на компьютере.','Code notes saved through MCP. Local files stay on your computer.','Тут запісы Code праз MCP. Лакальныя файлы застаюцца на камп’ютары.')],
    review: [ListChecks,l('Проверка','Review','Праверка'),l(
      'Возможные расхождения, повторы и незакреплённые записи без изменений 180 дней. Проверьте факты и ядро. Чтобы подтвердить актуальность старой записи, откройте её и сохраните.',
      'Possible conflicts, duplicates and unpinned entries unchanged for 180 days in facts and core. Open and save an old entry to confirm it.',
      'Магчымыя разыходжанні, паўторы і незамацаваныя запісы без змен 180 дзён у фактах і ядры. Адкрыйце і захавайце стары запіс, каб пацвердзіць яго.')],
  } as const
  const records = useQuery({
    queryKey: ['agent-memory',uid,kind,q,offset],
    queryFn: () => api.get<{ items: Row[]; more: boolean }>('/ai/memory',{ params:{kind,q,offset} }).then(r => r.data),
    enabled: !!uid && kind !== 'projects',
  })
  const projects = useQuery({
    queryKey: ['projects',wid], queryFn: () => projectApi.listByWorkspace(wid!), enabled: !!wid && kind === 'projects',
  })
  const items = (projects.data ?? []).filter(p => !p.isModule && !p.isSystem && p.status === 'ACTIVE' && p.name.toLowerCase().includes(q.toLowerCase()))
  const isCore = (row: Row) => kind === 'core' || (kind === 'review' && typeof row.data.content === 'string')
  const field = (row: Row) => isCore(row) ? 'content' : kind === 'episodes' ? 'event' : kind === 'entities' ? 'attributes' : 'text'
  const [notice, setNotice] = useState('')
  const change = useMutation({
    mutationFn: async ({ row, value, key, pinned, merge, revisionId }: Partial<Draft>) => {
      if (!row) return (await api.post<{ duplicate: boolean }>('/ai/memory', { text: value, key, pinned })).data.duplicate
      if (revisionId) await api.post('/ai/memory/code/restore',{id:row.id,updatedAt:row.updatedAt,revisionId})
      else if (value === undefined) await collectionApi.deleteRecord(row.id)
      else if (kind !== 'episodes') {
        await api.post('/ai/memory/revise', {
          kind: isCore(row) ? 'core' : kind === 'entities' ? 'entities' : 'facts',
          entries: (merge ?? [row]).map(({id,updatedAt})=>({id,updatedAt})), text:value, pinned,
        })
      }
      else await collectionApi.updateRecord(row.id, { ...row.data, [field(row)]: value, ...(pinned !== undefined ? { pinned: pinned ? 'yes' : 'no' } : {}) })
      return false
    },
    onSuccess: (duplicate, draft) => {
      if (draft.revisionId) setHistoryRow(undefined)
      setSelected([])
      setEditor(undefined)
      setNotice(draft.revisionId ? l('Текст восстановлен','Text restored','Тэкст адноўлены') : draft.merge ? l('Факты объединены. Исходные тексты доступны в истории.','Facts merged. Original texts are in history.','Факты аб’яднаны. Зыходныя тэксты ў гісторыі.') : duplicate ? l('Такая запись уже есть. Измените её в списке.','Already saved. Edit the existing entry.','Запіс ужо ёсць. Адрэдагуйце яго ў спісе.') : '')
      setOffset(0)
      setFilter('')
      void qc.invalidateQueries({ queryKey: ['agent-memory',uid] })
      void qc.invalidateQueries({ queryKey: ['records'] })
    },
  })
  const title = l('Память агента','Agent memory','Памяць агента')
  const add = kind === 'core' ? l('Добавить правило','Add rule','Дадаць правіла') : l('Добавить факт','Add fact','Дадаць факт')
  const error = (change.error as { response?: { status?: number } } | null)?.response?.status === 409
    ? l('Записи изменились. Обновите страницу и повторите выбор.','Entries changed. Reload and select again.','Запісы змяніліся. Абнавіце старонку і выберыце зноў.')
    : l('Не удалось выполнить действие','Action failed','Не ўдалося выканаць дзеянне')
  const noteKinds: Record<string,string> = {
    architecture: l('Архитектура','Architecture','Архітэктура'),
    decision: l('Решение','Decision','Рашэнне'),
    incident: l('Ошибка и исправление','Issue and fix','Памылка і выпраўленне'),
    feedback: l('Правила работы','Working agreements','Правілы працы'),
    project: l('Проект','Project','Праект'),
    reference: l('Справка','Reference','Даведка'),
    user: l('Предпочтения','Preferences','Перавагі'),
  }
  const current = kind === 'projects' ? projects : records
  return <div className="flex flex-col h-full">
    <Header title={<SettingsSectionTitle section="memory"/>}/>
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-4xl mx-auto px-4 sm:px-8 pt-8 pb-28">
        <div className="flex gap-3 items-center mb-6">
          <BrainCircuit size={28} className="text-primary-400"/>
          <h1 className="font-semibold text-xl sm:text-2xl text-slate-100">{title}</h1>
          {(kind === 'facts' || kind === 'core') && !frozen && <button className="btn-primary ml-auto" title={add} onClick={() => { change.reset(); setEditor(kind === 'core' ? { value:'', key:'', pinned:true } : {value:''}) }}><Plus size={16}/><span className="hidden sm:inline">{add}</span></button>}
        </div>
        <nav className="flex flex-wrap gap-1">{(Object.keys(tabs) as Kind[]).map(id => {
          const [Icon,label] = tabs[id]
          return <button key={id} aria-pressed={kind===id} onClick={() => {
            setSelected([]); setKind(id); setFilter(''); setQ(''); setOffset(0); setNotice(''); change.reset()
          }} className={'flex gap-2 items-center text-sm rounded-xl px-3 py-2 ' + (kind===id ? 'bg-primary-600 text-white' : 'text-slate-400 hover:bg-surface-800')}><Icon size={15}/>{label}</button>
        })}</nav>
        <p className="text-sm text-slate-400 my-5">{tabs[kind][2]}</p>
        <label className="flex items-center rounded-xl border border-slate-700 bg-surface-900 p-3 mb-4 gap-3">
          <Search size={16} className="text-slate-400"/>
          <input type="search" maxLength={200} className="flex-1 min-w-0 bg-transparent text-sm text-slate-100 outline-none" value={filter} onChange={e=>setFilter(e.target.value)} placeholder={l('Найти в разделе','Search this section','Пошук у раздзеле')}/>
        </label>
        {(kind === 'facts' || kind === 'review') && !frozen && <div className="flex gap-2 items-center mb-4 text-sm flex-wrap">
          <span className="text-slate-400">{l('Выбрано фактов','Facts selected','Выбрана фактаў')} · {selected.length}/40</span>
          {!!selected.length && <button className="btn-ghost" onClick={()=>setSelected([])}>{l('Сбросить','Reset','Скінуць')}</button>}
          <button className="btn-primary ml-auto" disabled={selected.length < 2 || change.isPending} onClick={()=>{
            change.reset()
            setEditor({row:selected[0],merge:selected,value:[...new Set(selected.map(r=>String(r.data.text)))].join('\n')})
          }}>{l('Объединить','Merge','Аб’яднаць')}</button>
        </div>}
        {kind === 'code' && !frozen && <div className="flex gap-2 items-center mb-4 text-sm">
          <span className="text-slate-400">{l('Выбрано','Selected','Выбрана')} · {selected.length}/40</span>
          {!!selected.length && <button className="btn-ghost" onClick={()=>setSelected([])}>{l('Сбросить','Reset','Скінуць')}</button>}
          <button className="btn-primary ml-auto" disabled={!selected.length || change.isPending} onClick={()=>setCopyOpen(true)}>
            {l('В другую папку','Copy to folder','У іншую папку')}
          </button>
        </div>}
        {notice && <p role="status" className="text-sm mb-3">{notice}</p>}
        {current.isLoading ? '…' : current.isError ? <button role="alert" onClick={()=>void current.refetch()}>{error} · ↻</button>
          : !(kind === 'projects' ? items.length : records.data?.items.length) && <p className="py-10 text-center text-slate-400">{q ? l('Ничего не найдено','No matches','Нічога не знойдзена') : l('В этом разделе пока нет записей','No entries yet','Тут пакуль няма запісаў')}</p>}
        {change.isError && !editor && <p role="alert">{error}</p>}
        {kind === 'projects' ? items.map(p => <Link className="flex items-center gap-3 py-4 px-4 rounded-xl hover:bg-surface-800" key={p.id} to={'/projects/'+p.id+'/memory'}><FolderKanban size={17}/>{p.name}<ChevronRight className="ml-auto" size={16}/></Link>)
        : records.data?.items.map(row => {
          const d = row.data
          const source = d.source === 'user' ? l('Добавлено вручную','Manual entry','Дададзена ўручную')
            : d.source === 'auto' || d.source === 'assistant' ? l('Агент','Agent','Агент')
            : d.source === 'consolidation' ? l('Из эпизодов','From episodes','З эпізодаў') : d.source
          const value = d[field(row)]
          const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
          return <article key={row.id} className="bg-surface-900 border border-slate-700/50 rounded-2xl p-4 mb-3">
            {kind==='code' && typeof d.memoryTitle==='string' && <p className="mb-1 break-words text-sm text-primary-400">
            {Object.hasOwn(noteKinds,String(d.memoryType)) ? noteKinds[String(d.memoryType)] : 'Code'} · {d.memoryTitle}
          </p>}
          {row.issue && <p className="text-xs text-amber-400 mb-2">
              {isCore(row) ? tabs.core[1] : tabs.facts[1]} · {row.issue === 'old' ? l('Проверить актуальность','Check freshness','Праверыць актуальнасць')
                : row.issue === 'duplicate' ? l('Возможный повтор','Possible duplicate','Магчымы паўтор')
                : l('Разные значения','Different values','Розныя значэнні')}
            </p>}
            <div className="flex items-center gap-2 text-xs text-slate-400 mb-2">
              {(kind === 'code' || kind === 'facts' || (kind === 'review' && !isCore(row))) && !frozen && <input type="checkbox" className="w-4 h-4 shrink-0" aria-label={text.slice(0,120)}
                checked={selected.some(r=>r.id===row.id)} disabled={selected.length>=40 && !selected.some(r=>r.id===row.id)}
                onChange={e=>{ setNotice(''); setSelected(e.target.checked ? [...selected,row] : selected.filter(r=>r.id!==row.id)) }}/>}
              <strong className="truncate" title={String(d.topic ?? '')}>{String(d.key || d.name || d.topic || source || tabs[kind][1])}</strong>
              {['yes','true'].includes(String(d.pinned)) && <Star size={13}/>}
              <time className="ml-auto whitespace-nowrap">{new Date(row.updatedAt).toLocaleDateString(getIntlLocale(language))}</time>
              {['core','entities','facts','review','code'].includes(kind) && <button className="btn-ghost" title={l('История изменений','Version history','Гісторыя змен')} onClick={()=>{
                setHistoryOffset(0); setHistoryRow(row)
              }}><History size={14}/></button>}
              {!frozen && <>
                {kind !== 'code' && typeof value === 'string' && <button disabled={change.isPending} className="btn-ghost" title={l('Изменить','Edit','Змяніць')} onClick={()=>{ change.reset(); setEditor({row,value:text,pinned:isCore(row) ? ['yes','true'].includes(String(d.pinned)) : undefined}) }}><Pencil size={14}/></button>}
                <button disabled={change.isPending} className="btn-ghost" title={l('Удалить','Delete','Выдаліць')} onClick={()=>{ if(confirm(l('Удалить запись из памяти?','Delete this memory?','Выдаліць запіс?')+'\n'+text.slice(0,160))) change.mutate({row}) }}><Trash2 size={14}/></button>
              </>}
            </div>
            <div className="text-sm whitespace-pre-wrap break-words text-slate-200">{text}</div>
            {typeof d.notes === 'string' && <p className="text-sm break-words text-slate-400">{d.notes}</p>}
          </article>
        })}
        {kind !== 'projects' && (offset>0 || records.data?.more) && <div className="flex justify-between"><button disabled={!offset} className="btn-ghost" onClick={()=>setOffset(offset-40)}>←</button>{1+offset/40}<button className="btn-ghost" disabled={!records.data?.more} onClick={()=>setOffset(offset+40)}>→</button></div>}
      </div>
    </div>
    {copyOpen && <CopyCodeNotes rows={selected} onClose={()=>setCopyOpen(false)} onDone={message=>{
      setCopyOpen(false); setSelected([]); setNotice(message); setOffset(0); setFilter('')
      void qc.invalidateQueries({queryKey:['agent-memory',uid,'code']})
    }}/>}
    {historyRow && <Modal open title={l('История изменений','Version history','Гісторыя змен')} onClose={()=>setHistoryRow(undefined)}>
      <div className="text-sm max-h-[65vh] overflow-y-auto space-y-4">
        <div><strong>{l('Сейчас','Current','Цяпер')}</strong>
          <p className="whitespace-pre-wrap break-words">{String(historyRow.data[field(historyRow)])}</p>
        </div>
        {history.isLoading ? '…' : history.isError ? <button onClick={()=>void history.refetch()}>{error} ↻</button>
          : !history.data?.items.length && <p className="text-slate-400">{l('Предыдущих версий пока нет','No previous versions yet','Папярэдніх версій пакуль няма')}</p>}
        {history.data?.items.map(v=><div key={v.id} className="border-t border-slate-700 pt-3">
          <p className="text-xs text-slate-400 mb-1">{new Date(v.createdAt).toLocaleString(getIntlLocale(language))} · {
            v.action==='code' ? 'SinoutX Code' :
            v.action==='merge' ? l('До объединения','Before merge','Да аб’яднання') :
            v.action==='agent' ? l('До изменения агентом','Before agent update','Да змены агентам') :
            v.action==='confirm' ? l('Подтверждено','Confirmed','Пацверджана') : l('До правки','Before edit','Да праўкі')}</p>
          <p className="whitespace-pre-wrap break-words">{v.text}</p>
          {!frozen && kind==='code' && v.text!==historyRow.data.text && <button disabled={change.isPending} className="text-primary-400 mt-2" onClick={()=>{
            if (confirm(l('Восстановить этот текст? Текущий останется в истории.','Restore this text? The current version will stay in history.','Аднавіць тэкст? Бягучая версія застанецца ў гісторыі.'))) change.mutate({row:historyRow,revisionId:v.id})
          }}>{l('Восстановить текст','Restore text','Аднавіць тэкст')}</button>}
          {kind!=='code' && !frozen && v.text !== historyRow.data[field(historyRow)] && <button className="text-primary-400 mt-2" onClick={()=>{
            change.reset()
            setEditor({row:historyRow,value:v.text,pinned:isCore(historyRow) ? ['yes','true'].includes(String(historyRow.data.pinned)) : undefined})
            setHistoryRow(undefined)
          }}>{l('Взять этот текст','Use this text','Узяць гэты тэкст')}</button>}
        </div>)}
        {change.isError && <p role="alert">{error}</p>}
        {(historyOffset>0 || history.data?.more) && <div className="flex justify-between">
          <button disabled={!historyOffset} onClick={()=>setHistoryOffset(historyOffset-20)}>←</button>
          <button disabled={!history.data?.more} onClick={()=>setHistoryOffset(historyOffset+20)}>→</button>
        </div>}
      </div>
    </Modal>}
    {editor && <Modal open title={editor.merge ? l('Объединить факты','Merge facts','Аб’яднаць факты') : editor.row ? tabs[kind][1] : add} onClose={()=>setEditor(undefined)}>
      {(editor.row ? isCore(editor.row) : kind === 'core') && <div className="mb-4 space-y-3 text-sm">
        {editor.row ? <strong>{String(editor.row.data.key ?? '')}</strong> :
          <input className="rounded-lg border border-slate-700/70 bg-surface-900 px-3 py-2.5 text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500 w-full" value={editor.key} maxLength={100} placeholder={l('Название правила','Rule name','Назва правіла')} onChange={e=>setEditor({...editor,key:e.target.value})}/>}
        <label className="flex gap-2 items-center"><input type="checkbox" checked={editor.pinned} onChange={e=>setEditor({...editor,pinned:e.target.checked})}/>
          {l('Учитывать в первую очередь','Prioritize this rule','Улічваць найперш')}</label>
      </div>}
      {editor.merge && <p className="text-sm text-slate-400 mb-3">{l(
        'Оставьте актуальные сведения. Выбранные факты заменятся одной записью. Исходные тексты останутся в её истории.',
        'Keep the current details. One entry will replace all selected facts. Original texts will remain in its history.',
        'Пакіньце актуальныя звесткі. Адзін запіс заменіць выбраныя факты. Зыходныя тэксты застануцца ў гісторыі.')}</p>}
      <textarea autoFocus className="rounded-lg border border-slate-700/70 bg-surface-900 px-3 py-2.5 text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500 w-full" rows={7} maxLength={editor.row ? undefined : 4000} value={editor.value} onChange={e=>setEditor({...editor,value:e.target.value})}/>
      {editor.row && kind !== 'episodes' && editor.value.length > 16000 && <p role="alert">{editor.value.length} / 16000</p>}
      {change.isError && <p role="alert">{error}</p>}
      <div className="flex justify-end mt-4 gap-2"><button className="btn-ghost" onClick={()=>setEditor(undefined)}>{t.common.close}</button>
        <button disabled={!editor.value.trim() || (!!editor.row && kind !== 'episodes' && editor.value.length > 16000) || (editor.key !== undefined && !editor.key.trim()) || change.isPending} className="btn-primary" onClick={()=>change.mutate({...editor,value:editor.value.trim()})}>{t.common.save}</button></div>
    </Modal>}
  </div>
}


function CopyCodeNotes({rows,onDone,onClose}:{ rows:Row[]; onDone:(message:string)=>void; onClose:()=>void }) {
  const language = useLanguageStore(s => s.language)
  const l = (ru:string,en:string,be:string) => language==='en' ? en : language==='be' ? be : ru
  const [topic,setTopic] = useState('')
  const [entries,setEntries] = useState(()=>rows.map(({id,updatedAt,data})=>{
    const prefix = '[SinoutX Code · проект ' + String(data.topic).slice(5) + ']'
    const text = String(data.text ?? '')
    const body = text.startsWith(prefix) ? text.slice(prefix.length).trim() : text
    return {id,updatedAt,title:String(data.memoryTitle || body.split(/ — |: |\n/)[0]).slice(0,500)}
  }))
  const valid = /^code:[^/\\\r\n]+@[a-f0-9]{16}$/.test(topic) && !rows.some(row=>row.data.topic===topic)
  const copy = useMutation({
    mutationFn: async () => (await api.post<{copied:number;skipped:string[]}>('/ai/memory/code/copy',{topic,entries})).data,
    onSuccess: ({copied,skipped})=>onDone([
      l('Скопировано','Copied','Скапіявана') + ' · ' + copied,
      skipped.length ? l('Уже есть','Already present','Ужо ёсць') + ' · ' + skipped.join(', ') : '',
    ].filter(Boolean).join(' — ')),
  })
  return <Modal open title={l('Копирование в память Code','Copy to Code memory','Капіяванне ў памяць Code')}
    className="max-w-xl" onClose={()=>{ if(!copy.isPending) onClose() }}>
    <form className="space-y-4 text-sm" onSubmit={e=>{
      e.preventDefault()
      if (valid && entries.every(e=>e.title.trim()) && !copy.isPending) copy.mutate()
    }}>
      <label className="block">{l('ID памяти целевой папки','Destination memory ID','ID памяці мэтавай папкі')}
        <input autoFocus className="rounded-lg border border-slate-700/70 bg-surface-900 px-3 py-2.5 text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500 w-full mt-2" maxLength={512} value={topic} placeholder="code:shop@0123456789abcdef"
          disabled={copy.isPending} onChange={e=>setTopic(e.target.value.trim())}/>
      </label>
      <p className="text-slate-400">{l('Скопируйте ID из настроек памяти Code или выполните в нужной папке','Copy the ID from Code memory settings or run in the target folder','Скапіруйце ID з налад памяці Code або выканайце ў патрэбнай папцы')} <code>sinout memory id</code></p>
      {topic && !valid && <p role="alert">{l('Укажите корректный ID другой папки','Enter a valid ID for a different folder','Укажыце сапраўдны ID іншай папкі')}</p>}
      <p>{l('Проверьте заголовки. Оригиналы сохранятся. Если заголовок уже занят, запись будет пропущена.',
        'Review titles. Originals are kept. Existing titles are skipped.',
        'Праверце загалоўкі. Арыгіналы застануцца. Занятыя загалоўкі будуць прапушчаны.')}</p>
      {entries.map((entry,i)=><div className="rounded-xl p-3 bg-surface-800" key={entry.id}>
        <label className="block break-all">{String(rows[i].data.topic)}
          <input aria-label={l('Заголовок копии','Copy title','Загаловак копіі')} className="rounded-lg border border-slate-700/70 bg-surface-900 px-3 py-2.5 text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500 w-full my-2"  value={entry.title} maxLength={500} required disabled={copy.isPending}
            onChange={e=>setEntries(entries.map(v=>v.id===entry.id?{...v,title:e.target.value}:v))}/>
        </label>
        <p className="text-slate-400 text-xs line-clamp-3 break-words">{String(rows[i].data.text)}</p>
      </div>)}
      {copy.isError && <p role="alert">{l('Не удалось скопировать. Обновите список и проверьте выбранные записи.',
        'Copy failed. Refresh the list and check your selection.','Не ўдалося скапіяваць. Абнавіце спіс і праверце выбраныя запісы.')}</p>}
      <button type="submit" className="btn-primary w-full" disabled={!valid || !entries.every(e=>e.title.trim()) || copy.isPending}>
        {l('Скопировать','Copy','Скапіяваць')} · {entries.length}
      </button>
    </form>
  </Modal>
}

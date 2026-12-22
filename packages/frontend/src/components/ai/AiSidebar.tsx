import { jobRequestKey } from '@/lib/jobRequestKey'
import {OfficeChatDialog,type OfficeChoice} from './OfficeChanges'
import { getIntlLocale } from '@/i18n/dateLocale'
import {Link} from 'react-router-dom'
import {createPortal} from 'react-dom'
import {api,pageApi,type BackgroundJob} from '@/api/client'
import {Modal} from '@/components/common/Modal'
import { MoveConversation } from './MoveConversation'
import { useUIStore } from '@/stores/uiStore'
import type { MemoryContext } from '@/api/client'
import { Fragment, useState, useRef, useEffect, useCallback } from 'react'
import {
  PanelLeft, FileText, X, Send, Sparkles, RotateCcw, CheckCircle2, AlertCircle,
  Loader2, ChevronRight, Clock, Mic, MicOff, FolderKanban,
  History, Trash2, ChevronLeft, MessageSquare, Plus,
} from 'lucide-react'
import {
  aiApi, aiSettingsApi, aiConversationApi,
  type AiChatMessage, type AiContext, type ProjectTemplate, type AiConversationSummary,
} from '@/api/client'
import { cn } from '@/lib/utils'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLanguageStore } from '@/stores/languageStore'
import { useT, type Language, type Localized } from '@/i18n'

// ── Types ─────────────────────────────────────────────────────────────────────

interface ToolCallItem {
  id: string
  name: string
  status: 'running' | 'done' | 'error'
  error?: string
  startedAt: number
  durationMs?: number
}

interface Message {
  reads?:ProjectRead[]
  suggestedFile?:string
  memory?: MemoryContext
  id: string
  role: 'user' | 'assistant'
  content: string
  toolCalls?: ToolCallItem[]
  isStreaming?: boolean
  isThinking?: boolean   // waiting for first token / between tool calls
  startedAt?: number
  durationMs?: number
}

type ProjectRead = { key:string; version:string; sheet?:string; complete:boolean; offset:number; end:number }
function projectReads(raw:unknown): ProjectRead[] {
  if(typeof raw==='string'){
    try { raw=JSON.parse(raw) } catch { return [] }
  }
  if(!Array.isArray(raw))return []
  return raw.slice(0,32).filter(row=>row && typeof row.key==='string' && /^[pf]-[a-zA-Z0-9_-]+$/.test(row.key)
    && typeof row.version==='string' && typeof row.complete==='boolean'
    && (!row.sheet || typeof row.sheet==='string') && Number.isSafeInteger(row.offset) && Number.isSafeInteger(row.end))
}

interface AiSidebarProps {
  recentTitles?:string[]
  onClearRecent?:()=>void
  sourceIndex?:ReadonlyMap<string,{title:string;folder?:boolean}>
  onOpenSource?:(key:string)=>void
  officeFiles?:OfficeChoice[]
  onOpenOffice?:(id:string)=>void
  embedded?: boolean
  onDetach?: () => void
  onBusyChange?: (busy: boolean) => void
  conversation?:string|null
  allowSavePage?: boolean
  homeRequest?: { text: string; projectResume?: boolean; draft?: boolean }
  open: boolean
  onClose: () => void
  context: AiContext
  initialTemplate?: ProjectTemplate
  initialTemplateName?: string
  initialPrompt?: string
  initialInstructions?: string
  initialGenTasks?: boolean
  initialGenNotes?: boolean
  onWidthChange?: (width: number) => void
  /** Phone: cover the screen instead of docking as a resizable right panel. */
  fullScreen?: boolean
}

// ── Project template definitions ─────────────────────────────────────────────

interface TemplateInfo extends Localized<string> {
  id: ProjectTemplate
  icon: string
}

const PROJECT_TEMPLATES: TemplateInfo[] = [
  { id: 'basic',        ru: 'Базовый',        en: 'Basic',        be: 'Базавы',         icon: 'lucide:FolderKanban' },
  { id: 'deep',         ru: 'Углублённый',    en: 'Deep',         be: 'Паглыблены',     icon: 'lucide:Layers' },
  { id: 'educational',  ru: 'Образовательный',en: 'Educational',  be: 'Адукацыйны',     icon: 'lucide:BookOpen' },
  { id: 'economic',     ru: 'Экономический',  en: 'Economic',     be: 'Эканамічны',     icon: 'lucide:Database' },
  { id: 'research',     ru: 'Исследование',   en: 'Research',     be: 'Даследаванне',   icon: 'lucide:Compass' },
  { id: 'essay',        ru: 'Реферат',        en: 'Essay',        be: 'Рэферат',        icon: 'lucide:FileText' },
  { id: 'presentation', ru: 'Презентация',    en: 'Presentation', be: 'Прэзентацыя',    icon: 'lucide:LayoutDashboard' },
  { id: 'coursework',   ru: 'Курсовая',       en: 'Course work',  be: 'Курсавая',       icon: 'lucide:BookMarked' },
  { id: 'dissertation', ru: 'Диссертация',    en: 'Dissertation', be: 'Дысертацыя',     icon: 'lucide:Award' },
  { id: 'engineering',  ru: 'Инженерный',     en: 'Engineering',  be: 'Інжынерны',      icon: 'lucide:Wrench' },
  { id: 'dossier',      ru: 'Досье',          en: 'Dossier',      be: 'Дасье',          icon: 'lucide:ClipboardList' },
]

// ── Constants ─────────────────────────────────────────────────────────────────

function getWelcome(lang: Language): string {
  const WELCOME: Localized<string> = {
    en: `Hello! I'm the SinoutX AI assistant. I can:
• Create projects with content
• Add pages, tasks, notes, budget
• Download and save sources by URL
• Build connections between pages on the graph

Try: *"Create a project on the history of Rome"* or *"Download sources on the topic of climate"*`,
    be: `Прывітанне! Я AI-асістэнт SinoutX. Магу:
• Ствараць праекты з кантэнтам
• Дадаваць старонкі, задачы, нататкі, бюджэт
• Спампоўваць і захоўваць крыніцы па URL
• Будаваць сувязі паміж старонкамі на графе

Паспрабуй: *«Стварыць праект па гісторыі Рыма»* або *«Спампаваць крыніцы па тэме клімату»*`,
    ru: `Привет! Я AI-ассистент SinoutX. Могу:
• Создавать проекты с содержимым
• Добавлять страницы, задачи, заметки, бюджет
• Скачивать и сохранять источники по URL
• Строить связи между страницами на графе

Попробуй: *«Создай проект по истории Рима»* или *«Скачай источники по теме климата»*`,
  }
  return WELCOME[lang]
}

// ── Tool label + icon ─────────────────────────────────────────────────────────

function toolLabel(tool: string, lang: Language): string {
  const ru: Record<string, string> = {
    project_connections: 'Проверяю связи проекта',
    suggest_office_edit: 'Предлагаю файл для правок',
    create_project: 'Создаю проект',
    create_folder: 'Создаю папку',
    create_workbook: 'Создаю книгу Excel',
    list_sources: 'Проверяю список файлов',
    read_attachment: 'Читаю файл',
    export_records: 'Выгружаю реестр в Excel',
    create_page: 'Создаю страницу',
    update_page: 'Обновляю страницу',
    create_task: 'Создаю задачу',
    create_tasks_batch: 'Создаю задачи',
    create_note: 'Создаю заметку',
    add_budget_entry: 'Добавляю запись в бюджет',
    create_link: 'Создаю связь',
    list_workspaces: 'Загружаю рабочие пространства',
    plan_work: 'Планирую работу',
    list_projects: 'Загружаю проекты',
    list_pages: 'Загружаю страницы',
    list_tasks: 'Загружаю задачи',
    get_page: 'Читаю страницу',
    fetch_and_save_source: 'Скачиваю источник',
    create_event: 'Создаю событие',
    create_workspace: 'Создаю рабочее пространство',
    list_page_templates: 'Загружаю шаблоны страниц',
    create_page_from_template: 'Создаю страницу по шаблону',
    save_page_as_template: 'Сохраняю страницу как шаблон',
    list_project_templates: 'Загружаю шаблоны проектов',
    save_project_as_template: 'Сохраняю проект как шаблон',
    create_project_from_template: 'Создаю проект по шаблону',
    get_project_memory: 'Читаю память проекта',
    update_project_memory: 'Обновляю память проекта',
  }
  const en: Record<string, string> = {
    project_connections: 'Checking project links',
    suggest_office_edit: 'Suggesting a file to edit',
    create_project: 'Creating project',
    create_folder: 'Creating folder',
    create_workbook: 'Creating Excel workbook',
    list_sources: 'Checking file list',
    read_attachment: 'Reading file',
    export_records: 'Exporting records to Excel',
    create_page: 'Creating page',
    update_page: 'Updating page',
    create_task: 'Creating task',
    create_tasks_batch: 'Creating tasks',
    create_note: 'Creating note',
    add_budget_entry: 'Adding budget entry',
    create_link: 'Creating link',
    list_workspaces: 'Loading workspaces',
    plan_work: 'Planning work',
    list_projects: 'Loading projects',
    list_pages: 'Loading pages',
    list_tasks: 'Loading tasks',
    get_page: 'Reading page',
    fetch_and_save_source: 'Downloading source',
    create_event: 'Creating event',
    create_workspace: 'Creating workspace',
    list_page_templates: 'Loading page templates',
    create_page_from_template: 'Creating page from template',
    save_page_as_template: 'Saving page as template',
    list_project_templates: 'Loading project templates',
    save_project_as_template: 'Saving project as template',
    create_project_from_template: 'Creating project from template',
    get_project_memory: 'Reading project memory',
    update_project_memory: 'Updating project memory',
  }
  const be: Record<string, string> = {
    project_connections: 'Правяраю сувязі праекта',
    suggest_office_edit: 'Прапаную файл для правак',
    create_project: 'Стваральны праект',
    create_folder: 'Стварую папку',
    create_workbook: 'Ствараю кнігу Excel',
    list_sources: 'Правяраю спіс файлаў',
    read_attachment: 'Чытаю файл',
    export_records: 'Экспартую запісы ў Excel',
    create_page: 'Стварую старонку',
    update_page: 'Абнаўляю старонку',
    create_task: 'Стварую задачу',
    create_tasks_batch: 'Стварую задачы',
    create_note: 'Стварую нататку',
    add_budget_entry: 'Дадаю запіс у бюджэт',
    create_link: 'Стварую сувязь',
    list_workspaces: 'Загружаю прасторы',
    plan_work: 'Планую працу',
    list_projects: 'Загружаю праекты',
    list_pages: 'Загружаю старонкі',
    list_tasks: 'Загружаю задачы',
    get_page: 'Чытаю старонку',
    fetch_and_save_source: 'Спампоўваю крыніцу',
    create_event: 'Стварую падзею',
    create_workspace: 'Стварую прастору',
    list_page_templates: 'Загружаю шаблоны старонак',
    create_page_from_template: 'Стварую старонку па шаблоне',
    save_page_as_template: 'Захоўваю старонку як шаблон',
    list_project_templates: 'Загружаю шаблоны праектаў',
    save_project_as_template: 'Захоўваю праект як шаблон',
    create_project_from_template: 'Стварую праект па шаблоне',
    get_project_memory: 'Чытаю памяць праекта',
    update_project_memory: 'Абнаўляю памяць праекта',
  }
  const LABELS: Localized<Record<string, string>> = { ru, en, be }
  return LABELS[lang][tool] ?? tool
}

// ── Main component ────────────────────────────────────────────────────────────

export function AiSidebar({ sourceIndex,onOpenSource,recentTitles,onClearRecent,officeFiles,onOpenOffice,conversation,allowSavePage=false, embedded=false, onDetach, onBusyChange, homeRequest, open, onClose, context, initialTemplate, initialTemplateName, initialPrompt, initialInstructions, initialGenTasks, initialGenNotes, onWidthChange, fullScreen }: AiSidebarProps) {
  const { language } = useLanguageStore()
  const [messages, setMessages] = useState<Message[]>(() => [
    { id: 'welcome', role: 'assistant', content: getWelcome(language) },
  ])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  useEffect(() => onBusyChange?.(isLoading), [isLoading, onBusyChange])
  const [selectedTemplate, setSelectedTemplate] = useState<ProjectTemplate | undefined>(initialTemplate)
  const [customTemplateName, setCustomTemplateName] = useState<string | undefined>(initialTemplateName)
  const [customInstructions, setCustomInstructions] = useState<string | undefined>(initialInstructions)
  const [genTasks, setGenTasks] = useState<boolean>(initialGenTasks ?? false)
  const [genNotes, setGenNotes] = useState<boolean>(initialGenNotes ?? true)
  const [scopeLocked, setScopeLocked] = useState(embedded)
  const [restoring,setRestoring]=useState(embedded)
  const [loadFailed,setLoadFailed]=useState(false)
  const [saveFailed,setSaveFailed]=useState(false)
  const [retry,setRetry]=useState(0)
  const [waiting,setWaiting]=useState(false)
  const [job,setJob]=useState<BackgroundJob|null>(null)
  const [officeDraft,setOfficeDraft]=useState<{text:string;file?:string}|null>(null)
  useEffect(()=>{if(!open)setOfficeDraft(null)},[open])
  const [jobDialog,setJobDialog]=useState(false)
  const [jobPending,setJobPending]=useState(false)
  const [jobError,setJobError]=useState(false)
  const [telegram,setTelegram]=useState(false)
  const jobKey=useRef('')
  const [reviewer,setReviewer]=useState('')
  const reviewOptions=useQuery({
    queryKey:['job-reviewers',context.workspaceId],enabled:jobDialog&&!!context.workspaceId,retry:false,
    queryFn:()=>api.get<{id:string;provider:string;model:string}[]>('/ai/jobs/reviewers',
      {params:{workspaceId:context.workspaceId}}).then(r=>r.data),
  })
  const telegramOption=useQuery({
    queryKey:['job-telegram',context.workspaceId],enabled:jobDialog&&!!context.workspaceId,retry:false,
    queryFn:()=>api.get<{available:boolean}>('/ai/jobs/telegram',{params:{workspaceId:context.workspaceId}}).then(r=>r.data.available===true),
  })
  const ready=!restoring&&!loadFailed&&!waiting&&!jobPending
  const label=(ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
  const [historyOpen, setHistoryOpen] = useState(false)
  const general=embedded&&!context.projectId
  const toggleSidebar=useUIStore(s=>s.toggleSidebar)
  const [moving,setMoving]=useState(false)
  const [search,setSearch]=useState('')
  const [query,setQuery]=useState('')
  useEffect(()=>{
    if(!historyOpen){setSearch('');setQuery('');return}
    const timer=setTimeout(()=>setQuery(search.trim()),250)
    return ()=>clearTimeout(timer)
  },[search,historyOpen])
  const chatTitle=general?label('Ассистент','Assistant','Асістэнт'):label('Чат проекта','Project chat','Чат праекта')

  // History panel

  const [currentConvId, setCurrentConvId] = useState<string | null>(null)
  const convIdRef = useRef<string | null>(null)
  convIdRef.current = currentConvId

  // Load history list
  const { data: conversations, refetch: refetchConversations, isFetching: searching, isError: historyError } = useQuery({
    queryKey: ['ai-conversations', context.workspaceId, embedded?context.projectId??'general':null,query],
    queryFn: () => aiConversationApi.list({ workspaceId: context.workspaceId!,projectId:embedded?context.projectId:undefined,scope:general?'general':undefined,q:query||undefined }),
    enabled: !!context.workspaceId && historyOpen,
    staleTime: 0,
  })

  const qc = useQueryClient()
  // Save completed exchange (user + assistant) to current conversation
  const saveExchange = useCallback(async (userContent: string, assistantContent: string, toolCallItems: ToolCallItem[]) => {
    if (!context.workspaceId) {
      console.warn('[AiSidebar] saveExchange: no workspaceId, skipping history save')
      return
    }
    try {
      let id = convIdRef.current
      if (!id) {
        // Create new conversation, title = first 60 chars of user message
        const title = userContent.slice(0, 60) + (userContent.length > 60 ? '…' : '')
        const conv = await aiConversationApi.create({
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          title,
        })
        id = conv.id
        setCurrentConvId(id)
        convIdRef.current = id
      }
      const msgs: { role: string; content: string; toolCalls?: unknown }[] = [
        { role: 'user', content: userContent },
      ]
      if (toolCallItems.length > 0) {
        msgs.push({ role: 'assistant', content: '', toolCalls: toolCallItems.map((t) => ({ name: t.name, status: t.status })) })
      }
      msgs.push({ role: 'assistant', content: assistantContent })
      await aiConversationApi.addMessages(id, msgs)
      refetchConversations()
      if (toolCallItems.length) void qc.invalidateQueries({ queryKey: ['dashboard-stats', context.workspaceId] })
    } catch (err) {
      console.error('[AiSidebar] saveExchange failed:', err)
    }
  }, [context.workspaceId, context.projectId, refetchConversations, qc])

  // Load a past conversation
  const loadConversation = useCallback(async (convId: string, cancelled:()=>boolean=()=>false, poll=false) => {
    if(!poll){setRestoring(true);setHistoryOpen(false)}
    setLoadFailed(false)
    try {
      const conv = await aiConversationApi.get(convId)
      if(cancelled())return
      if(embedded&&(conv.workspaceId!==context.workspaceId||conv.projectId!==(context.projectId??null)))throw new Error('Project mismatch')
      const tail=conv.messages.at(-1)
      setJob(conv.background??null)
      if(poll&&!conv.background){
        for(const key of ['ai-conversations','pages','attachments','project','dashboard-stats'])void qc.invalidateQueries({queryKey:[key]})
      }
      setWaiting(!!conv.background||!!(embedded&&tail?.role==='assistant'&&!tail.content&&!tail.toolCalls&&Date.now()-Date.parse(tail.createdAt)<300000))
      setSaveFailed(false)
      const loaded: Message[] = [{ id: 'welcome', role: 'assistant', content: getWelcome(language)}]
      for (const m of conv.messages) {
        if (m.role === 'user' || m.role === 'assistant') {
          if (m.role === 'assistant' && !m.content) continue // skip tool-call-only messages
          const suggestedFile=m.role==='assistant'&&Array.isArray(m.toolCalls)
            ?m.toolCalls.find(t=>t?.name==='suggest_office_edit'&&t.status==='done'&&typeof t.attachmentId==='string')?.attachmentId:undefined
          const reads=m.role==='assistant'&&Array.isArray(m.toolCalls)
            ?projectReads(m.toolCalls.find(t=>t?.name==='project_reads'&&t.status==='done')?.reads):undefined
          loaded.push({id:m.id,role:m.role,content:m.content,suggestedFile,reads})
        }
      }
      setMessages(loaded)
      setCurrentConvId(convId)
      convIdRef.current = convId
      if(!poll)setHistoryOpen(false)
    } catch { if(!cancelled())setLoadFailed(true) }
    finally{if(!cancelled())setRestoring(false)}
  }, [context.workspaceId,context.projectId,embedded,language,qc])

  useEffect(()=>{
    if(!embedded)return
    let cancelled=false
    setLoadFailed(false)
    setRestoring(true)
    if(conversation){
      void loadConversation(conversation,()=>cancelled)
      return ()=>{cancelled=true}
    }
    void aiConversationApi.list({workspaceId:context.workspaceId!,projectId:context.projectId,scope:general?'general':undefined}).then(list=>{
      if(cancelled)return
      const last=list.find(c=>c.projectId===(context.projectId??null)&&c.workspaceId===context.workspaceId)
      if(last)return loadConversation(last.id,()=>cancelled)
      setRestoring(false)
    }).catch(()=>{if(!cancelled){setRestoring(false);setLoadFailed(true)}})
    return ()=>{cancelled=true}
  },[embedded,context.workspaceId,context.projectId,retry,loadConversation,conversation])

  useEffect(()=>{
    if(!waiting||!open||!currentConvId||restoring||loadFailed)return
    let cancelled=false
    const timer=setTimeout(()=>void loadConversation(currentConvId,()=>cancelled,true),3000)
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[waiting,currentConvId,open,restoring,loadFailed,loadConversation,messages])

  const enqueue=async()=>{
    if(!ready||!input.trim()||jobPending)return
    setJobPending(true)
    setJobError(false)
    try{
      const {data}=await api.post<{conversationId:string}>('/ai/jobs',{
        requestKey:jobKey.current,reviewer:reviewer||undefined,text:input.trim(),language,telegram:!!telegramOption.data&&telegram,
        workspaceId:context.workspaceId,projectId:context.projectId??undefined,conversationId:convIdRef.current,
        pageId:context.pageId,attachmentId:context.attachmentId,
      })
      setInput('')
      setJobDialog(false)
      setCurrentConvId(data.conversationId)
      convIdRef.current=data.conversationId
      await loadConversation(data.conversationId)
      void qc.invalidateQueries({queryKey:['ai-conversations']})
    }catch{setJobError(true)}finally{setJobPending(false)}
  }
  const stopJob=async()=>{
    if(!job?.canStop||job.stopping)return
    setJobError(false)
    try{
      await api.post('/ai/jobs/'+job.id+'/stop')
      setJob(current=>current?.id===job.id?{...current,stopping:true}:current)
    }catch{setJobError(true)}
  }

  // Start new chat
  const newChat = useCallback(() => {
    setSaveFailed(false)
    setWaiting(false)
    setJob(null)
    setJobError(false)
    setLoadFailed(false)
    setInput('')
    setMessages([{ id: 'welcome', role: 'assistant', content: getWelcome(language)}])
    setCurrentConvId(null)
    convIdRef.current = null
    setHistoryOpen(false)
  }, [])

  // Apply initial template/prompt/instructions when sidebar opens with them
  useEffect(() => {
    setSelectedTemplate(initialTemplate)
    if (initialTemplateName !== undefined) setCustomTemplateName(initialTemplateName)
    if (open && initialPrompt) setInput(initialPrompt)
    if (open && initialInstructions !== undefined) setCustomInstructions(initialInstructions)
    if (open) { setGenTasks(initialGenTasks ?? false); setGenNotes(initialGenNotes ?? true) }
    // Opening for a template/prompt (e.g. project creation) starts a FRESH chat
    // instead of appending generation to whatever conversation was open.
    if (open && (initialTemplate || initialPrompt)) {
      setMessages([{ id: 'welcome', role: 'assistant', content: getWelcome(language) }])
      setCurrentConvId(null)
      convIdRef.current = null
    }
    if (!open && !embedded) setScopeLocked(false)
  }, [open, initialTemplate, initialTemplateName, initialPrompt, initialInstructions, initialGenTasks, initialGenNotes, language])
  const [width, setWidth] = useState(360)
  const runRef=useRef<{id?:string;requested:boolean}>({requested:false})
  const [stopping,setStopping]=useState(false)
  const [stopFailed,setStopFailed]=useState(false)
  const cancelRun=useCallback(async(run:{id?:string;requested:boolean})=>{
    if(!run.id)return
    try{await aiApi.stopChat(run.id)}
    catch{
      if(runRef.current!==run)return
      run.requested=false
      setStopping(false)
      setStopFailed(true)
    }
  },[])
  const t = useT()
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  const streamContentRef = useRef('')
  const streamToolCallsRef = useRef<ToolCallItem[]>([])

  // ── Voice input ───────────────────────────────────────────────────────────────
  const [isRecording, setIsRecording] = useState(false)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null)
  const finalTranscriptRef = useRef('')

  const toggleMic = useCallback(() => {
    if (isRecording) {
      recognitionRef.current?.stop()
      return
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!SR) {
      alert(t.aiSidebar.speechNotSupported)
      return
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec: any = new SR()
    rec.lang = language === 'en' ? 'en-US' : 'ru-RU'
    rec.continuous = true
    rec.interimResults = true
    // Fixed base = whatever was typed before dictation started. It is NEVER
    // mutated, so nothing can accumulate into itself.
    finalTranscriptRef.current = input

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rec.onresult = (e: any) => {
      // Browsers disagree wildly here. Some (desktop Chrome) give distinct final
      // segments to concatenate; others (Samsung Internet / this device) emit each
      // GROWING guess — "теперь", "теперь ты", "теперь ты можешь" — as its OWN
      // entry, even marked final, so summing them gives «теперьтеперь ты…».
      //
      // Universal rule: walk the results and DEDUPE growth. If a chunk is a prefix
      // extension of the previous one (either contains the other), it's the same
      // phrase growing → keep the longer, don't append. Only a chunk that doesn't
      // overlap the previous is a genuinely new segment → append it.
      const segs: string[] = []
      let interim = ''
      for (let i = 0; i < e.results.length; i++) {
        const t = String(e.results[i][0].transcript)
        if (e.results[i].isFinal) {
          const prev = segs[segs.length - 1]
          if (prev !== undefined && (t.startsWith(prev) || prev.startsWith(t))) {
            segs[segs.length - 1] = t.length >= prev.length ? t : prev
          } else {
            segs.push(t)
          }
        } else {
          interim = t // only the latest interim guess
        }
      }
      const base = finalTranscriptRef.current
      const spoken = `${segs.join(' ')} ${interim}`.replace(/\s+/g, ' ').trim()
      setInput(base && spoken ? `${base} ${spoken}` : base || spoken)
    }
    rec.onend = () => setIsRecording(false)
    // On error just stop — the last onresult already left the correct text in the
    // input; overwriting it here would wipe what was dictated.
    rec.onerror = () => setIsRecording(false)

    rec.start()
    recognitionRef.current = rec
    setIsRecording(true)
  }, [isRecording, input, language])

  const { data: settingsData } = useQuery({
    queryKey: ['ai-settings', context.workspaceId],
    queryFn: () => aiSettingsApi.get(context.workspaceId!),
    enabled: !!context.workspaceId && open,
    staleTime: 60_000,
  })

  const currentModel = (() => {
    const s = settingsData?.settings
    if (!s) return null
    // On the built-in model the actual provider/model is our business, not the
    // user's — the header just says «SinoutX». Only BYOK shows the real name.
    if (s.provider === 'sinoutx') return 'SinoutX'
    const model = s.providers?.[s.provider]?.model ?? s.provider
    return model.includes('/') ? model.split('/').pop()! : model
  })()

  useEffect(() => {
    if (open) {
      inputRef.current?.focus()
      bottomRef.current?.scrollIntoView({block:"nearest"})
      onWidthChange?.(width)
    } else {
      onWidthChange?.(0)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // Update welcome message when language changes
  useEffect(() => {
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].id === 'welcome') {
        return [{ id: 'welcome', role: 'assistant', content: getWelcome(language) }]
      }
      return prev
    })
  }, [language])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // ── Resize drag ──────────────────────────────────────────────────────────────
  const onMouseDown = useCallback((e: { preventDefault(): void; clientX: number }) => {
    e.preventDefault()
    dragRef.current = { startX: e.clientX, startWidth: width }
    const onMove = (me: MouseEvent) => {
      if (!dragRef.current) return
      const newWidth = Math.max(320, Math.min(720, dragRef.current.startWidth + dragRef.current.startX - me.clientX))
      setWidth(newWidth)
      onWidthChange?.(newWidth)
    }
    const onUp = () => {
      dragRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [width])

  // ── Send ─────────────────────────────────────────────────────────────────────
  const send = useCallback(async (projectResume = false) => {
    const text = input.trim()
    if (!text || isLoading || !ready) return
    setSaveFailed(false)
    setInput('')

    const userMsg: Message = { id: Date.now().toString(), role: 'user', content: text }
    const assistantId = (Date.now() + 1).toString()
    const assistantMsg: Message = {
      id: assistantId,
      role: 'assistant',
      content: '',
      isStreaming: true,
      isThinking: true,
      toolCalls: [],
      startedAt: Date.now(),
    }

    setMessages((prev: Message[]) => [...prev, userMsg, assistantMsg])
    setIsLoading(true)
    streamContentRef.current = ''
    streamToolCallsRef.current = []

    const history: AiChatMessage[] = [
      ...messages.filter((m) => m.id !== 'welcome').map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: text },
    ]

    const run:{id?:string;requested:boolean}={requested:false}
    runRef.current=run
    setStopFailed(false)
    setStopping(false)

    try {
      await aiApi.streamChat(
        embedded?history.slice(-1):history,
        {
          ...context,
          attachmentName: undefined,
          userLanguage: language,
          projectResume,
          projectTemplate: selectedTemplate,
          projectTemplateInstructions: selectedTemplate === 'custom' ? customInstructions : undefined,
          genTasks: selectedTemplate ? genTasks : undefined,
          genNotes,
          scopeProjectId: scopeLocked && context.projectId ? context.projectId : undefined,
          scopeProjectName: scopeLocked && context.projectId ? (context.projectName ?? undefined) : undefined,
        },
        (event) => {
          if(event.type==='run'&&event.text){
            run.id=event.text
            if(run.requested)void cancelRun(run)
          }else if(event.type==='stopped'){
            const calls=streamToolCallsRef.current.map(tc=>tc.status==='running'?{...tc,status:'error' as const,error:event.text}:tc)
            streamToolCallsRef.current=calls
            setMessages(prev=>prev.map(m=>m.id===assistantId?{...m,toolCalls:calls}:m))
          }else if(embedded&&event.type==='conversation'&&event.text){
            setCurrentConvId(event.text)
            convIdRef.current=event.text
          }else if(embedded&&event.type==='project_reads'){
            const reads=projectReads(event.text)
            setMessages(prev=>prev.map(m=>m.id===assistantId?{...m,reads}:m))
          }else if(embedded&&event.type==='office_suggestion'&&event.text){
            setMessages(prev=>prev.map(m=>m.id===assistantId?{...m,suggestedFile:event.text}:m))
          }else if(embedded&&event.type==='save_failed'){
            setSaveFailed(true)
            setMessages(prev=>prev.map(m=>m.id===assistantId?{...m,isThinking:false,isStreaming:false}:m))
          }else if (event.type === 'memory_context' && event.memory) {
            setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, memory: event.memory } : m))
          } else if (event.type === 'text' && event.text) {
            streamContentRef.current += event.text
            setMessages((prev: Message[]) =>
              prev.map((m: Message) =>
                m.id === assistantId
                  ? { ...m, content: m.content + event.text, isThinking: false }
                  : m,
              ),
            )
          } else if (event.type === 'tool_start' && event.tool) {
            const toolItem: ToolCallItem = {
              id: `${event.tool}-${Date.now()}`,
              name: event.tool,
              status: 'running',
              startedAt: Date.now(),
            }
            streamToolCallsRef.current = [...streamToolCallsRef.current, toolItem]
            setMessages((prev: Message[]) =>
              prev.map((m: Message) =>
                m.id === assistantId
                  ? {
                      ...m,
                      isThinking: false,
                      toolCalls: [...(m.toolCalls ?? []), toolItem],
                    }
                  : m,
              ),
            )
          } else if (event.type === 'tool_done' && event.tool) {
            streamToolCallsRef.current = streamToolCallsRef.current.map((tc) =>
              tc.name === event.tool && tc.status === 'running'
                ? { ...tc, status: 'done' as const, durationMs: Date.now() - tc.startedAt }
                : tc,
            )
            setMessages((prev: Message[]) =>
              prev.map((m: Message) => {
                if (m.id !== assistantId) return m
                const calls = (m.toolCalls ?? []).map((tc: ToolCallItem) => {
                  if (tc.name === event.tool && tc.status === 'running') {
                    return { ...tc, status: 'done' as const, durationMs: Date.now() - tc.startedAt }
                  }
                  return tc
                })
                return { ...m, toolCalls: calls, isThinking: true }
              }),
            )
          } else if (event.type === 'tool_error' && event.tool) {
            streamToolCallsRef.current = streamToolCallsRef.current.map((tc) =>
              tc.name === event.tool && tc.status === 'running'
                ? { ...tc, status: 'error' as const, error: event.text, durationMs: Date.now() - tc.startedAt }
                : tc,
            )
            setMessages((prev: Message[]) =>
              prev.map((m: Message) => {
                if (m.id !== assistantId) return m
                const calls = (m.toolCalls ?? []).map((tc: ToolCallItem) => {
                  if (tc.name === event.tool && tc.status === 'running') {
                    return { ...tc, status: 'error' as const, error: event.text, durationMs: Date.now() - tc.startedAt }
                  }
                  return tc
                })
                return { ...m, toolCalls: calls }
              }),
            )
          } else if (event.type === 'done') {
            setMessages((prev: Message[]) =>
              prev.map((m: Message) =>
                m.id === assistantId
                  ? {
                      ...m,
                      isStreaming: false,
                      isThinking: false,
                      durationMs: m.startedAt ? Date.now() - m.startedAt : undefined,
                    }
                  : m,
              ),
            )
            if(!embedded)void saveExchange(text, streamContentRef.current, streamToolCallsRef.current)
            else {
              void qc.invalidateQueries({queryKey:['ai-conversations']})
              void qc.invalidateQueries({queryKey:['dashboard-stats',context.workspaceId]})
              void qc.invalidateQueries({queryKey:['attachments']})
            }
            qc.invalidateQueries({ queryKey: ['projects'] })
            qc.invalidateQueries({ queryKey: ['pages'] })
            qc.invalidateQueries({ queryKey: ['page'] })
            qc.invalidateQueries({ queryKey: ['tasks'] })
            qc.invalidateQueries({ queryKey: ['notes'] })
          } else if (event.type === 'error') {
            setMessages((prev: Message[]) =>
              prev.map((m: Message) =>
                m.id === assistantId
                  ? { ...m, content: `❌ ${t.aiSidebar.errorPrefix}: ${event.text}`, isStreaming: false, isThinking: false }
                  : m,
              ),
            )
          }
        },
        undefined,
        embedded?convIdRef.current:undefined,
      )
    } catch (err) {
      const e = err as Error
      if (e.name !== 'AbortError') {
        if(embedded)setSaveFailed(true)
        const msg = e.message?.toLowerCase().includes('fetch failed') || e.message?.toLowerCase().includes('failed to fetch')
          ? '🌐 Соединение с сервером оборвалось. Проверьте интернет-соединение и повторите запрос.'
          : `❌ ${e.message}`
        setMessages((prev: Message[]) =>
          prev.map((m: Message) =>
            m.id === assistantId
              ? { ...m, content: msg, isStreaming: false, isThinking: false }
              : m,
          ),
        )
      }
    } finally {
      setIsLoading(false)
      setStopping(false)
      setStopFailed(false)
    }
  }, [cancelRun,input, isLoading, messages, context, language, selectedTemplate, customInstructions, genTasks, genNotes, qc, saveExchange, scopeLocked, embedded, ready])

  // Only a direct submission from Home can start a fresh chat and send automatically.
  const handled = useRef<AiSidebarProps['homeRequest']>()
  const [pending, setPending] = useState<AiSidebarProps['homeRequest']>()
  useEffect(() => {
    if (!open || !ready || !homeRequest || homeRequest === handled.current) return
    handled.current = homeRequest
    if (homeRequest.draft && embedded) {
      setHistoryOpen(false)
      setInput(previous=>previous?previous+'\n\n'+homeRequest.text:homeRequest.text)
      return
    }
    if (isLoading) {
      setInput(homeRequest.text)
      return
    }
    setHistoryOpen(false)
    if(!embedded){
      setMessages([{ id: 'welcome', role: 'assistant', content: getWelcome(language) }])
      setCurrentConvId(null)
      convIdRef.current = null
    }
    setSelectedTemplate(undefined)
    setScopeLocked(!!context.projectId)
    setInput(homeRequest.text)
    if(!homeRequest.draft)setPending(homeRequest)
  }, [open, homeRequest, isLoading, language, context.projectId,embedded,ready])

  useEffect(() => {
    if (!pending) return
    setPending(undefined)
    if (open && pending === homeRequest && input === pending.text) void send(pending.projectResume)
  }, [open, pending, homeRequest, input, send])

  const stop = () => {
    const run=runRef.current
    if(run.requested)return
    run.requested=true
    setStopping(true)
    setStopFailed(false)
    void cancelRun(run)
  }

  const clear = () => {
    setMessages([{ id: 'welcome', role: 'assistant', content: getWelcome(language)}])
  }

  if (!open) return null

  // Count tool calls in progress across all messages
  const runningTools = messages.flatMap((m) => m.toolCalls ?? []).filter((t) => t.status === 'running')

  return (
    <div
      className={cn(
        'sx-assistant flex flex-col bg-surface-900 relative',
        embedded ? 'ps-chat' : fullScreen
          ? 'fixed inset-0 z-50 w-full h-[100dvh]'
          : 'h-screen border-l border-slate-800 flex-shrink-0',
      )}
      style={embedded||fullScreen ? undefined : { width }}
    >
      {/* Resize handle — desktop dock only. */}
      {!embedded&&!fullScreen && (
        <div
          onMouseDown={onMouseDown}
          className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary-500/50 transition-colors z-10"
        />
      )}

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {general&&<button type="button" className="btn-ghost p-1" onClick={toggleSidebar} title={t.sidebar.projects}><PanelLeft size={16}/></button>}
          <Sparkles size={15} className={cn('flex-shrink-0', isLoading ? 'text-primary-400 animate-pulse' : 'text-primary-400')} />
          <span className="text-sm font-semibold text-slate-100 truncate">{embedded?(messages.find(m=>m.role==='user')?.content || chatTitle):t.ai.title}</span>
          {!embedded&&currentModel && (
            <span className="text-xs text-slate-500 font-normal">({currentModel})</span>
          )}
          {!embedded&&context.projectName && !context.attachmentName && !context.pageName && (
            <span className="text-xs text-slate-500 truncate">· {context.projectName}</span>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          {embedded&&<Link to="/assistant/jobs" className="btn-ghost flex items-center gap-1 p-1.5 text-xs"
            title={label('Поручения','Jobs','Даручэнні')}>
            <Clock size={14}/><span>{label('Поручения','Jobs','Даручэнні')}</span>
          </Link>}
          {general&&currentConvId&&<button className="btn-ghost p-1.5 whitespace-nowrap" disabled={isLoading||!ready||saveFailed}
            title={label('Перенести в проект','Move to project','Перанесці ў праект')} onClick={()=>setMoving(true)}>
            <FolderKanban size={15}/><span className="hidden md:inline text-xs">{label('В проект','Move to project','У праект')}</span>
          </button>}
          <button
            disabled={isLoading||restoring||jobPending||(waiting&&!job)}
            onClick={() => setHistoryOpen((v) => !v)}
            title={t.aiSidebar.chatHistory}
            className={cn(
              'p-1.5 rounded transition-colors',
              historyOpen
                ? 'text-primary-400 bg-primary-900/40'
                : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800',
            )}
          >
            <History size={13} />
          </button>
          <button
            disabled={isLoading||restoring}
            onClick={newChat}
            title={t.common.newChat}
            className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-800 rounded transition-colors"
          >
            <Plus size={13} />
          </button>
          {!embedded&&<button
            onClick={clear}
            title={t.ai.clear}
            className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-800 rounded transition-colors"
          >
            <RotateCcw size={13} />
          </button>}
          <button
            title={t.common.close}
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-800 rounded transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {(context.attachmentName||context.pageName)&&(
        <div className="flex items-center gap-2 px-4 py-2 text-xs shrink-0" style={{background:'rgb(var(--color-primary-500) / .08)'}}>
          <FileText size={14} className="shrink-0 text-primary-400"/>
          <span className="truncate" style={{color:'var(--text-primary)'}} title={context.attachmentName||context.pageName}>{context.attachmentName||context.pageName}</span>
          {onDetach&&<button type="button" title={t.common.close} onClick={onDetach}><X size={14}/></button>}
          <span className="ml-auto truncate max-w-[40%]" style={{color:'var(--text-secondary)'}}>{context.projectName}</span>
        </div>
      )}
      {/* Global progress bar */}
      {isLoading && (
        <div className="h-0.5 bg-slate-800 overflow-hidden flex-shrink-0">
          <div className="h-full bg-primary-500 animate-progress-indeterminate" />
        </div>
      )}

      {/* Active tool banner */}
      {runningTools.length > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 bg-primary-950/60 border-b border-primary-800/40 flex-shrink-0">
          <Loader2 size={12} className="text-primary-400 animate-spin flex-shrink-0" />
          <span className="text-xs text-primary-300 truncate">
            {toolLabel(runningTools[runningTools.length - 1].name, language)}…
          </span>
        </div>
      )}

      {/* Messages */}
      <div className="ps-transcript flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {embedded&&messages.length===1&&ready&&<div className="ps-chat-start">
          <Sparkles size={26}/><h2>{general?label('Чем помочь?','How can I help?','Чым дапамагчы?'):context.projectName}</h2>
          <p>{general?label('Спросите о делах, найдите документ или обсудите идею. Чат сохранится в этом рабочем пространстве.',
            'Ask about tasks, find a document or explore an idea. This chat stays in this workspace.',
            'Спытайце пра справы, знайдзіце дакумент або абмяркуйце ідэю. Чат захаваецца ў гэтай працоўнай прасторы.'):label('Обсудите материалы или поручите задачу. Переписка сохранится в проекте.',
            'Discuss files or assign a task. This conversation stays in the project.',
            'Абмяркуйце матэрыялы або даручыце задачу. Перапіска захаваецца ў праекце.')}</p>
        </div>}
        {messages.map((msg,i) => {
          if(embedded&&msg.id==='welcome')return null
          const sources=msg.reads?.filter(r=>sourceIndex?.has(r.key)&&!sourceIndex.get(r.key)?.folder)
          const file=msg.suggestedFile&&officeFiles?.find(f=>f.id===msg.suggestedFile)
          const question=messages[i-1]
          return <Fragment key={msg.id}>
            <MessageBubble msg={msg} projectId={allowSavePage?context.projectId:undefined}/>
            {!!sources?.length&&onOpenSource&&<details className="rounded-lg border border-current/15 p-2 text-xs">
              <summary className="cursor-pointer">{label('Прочитанные материалы','Materials read','Прачытаныя матэрыялы')} · {sources.length}</summary>
              {sources.map((r,i)=><button key={i} type="button" className="block text-left w-full py-2 hover:underline break-words"
                onClick={()=>onOpenSource(r.key)}>
                <strong>{sourceIndex?.get(r.key)?.title}</strong>{r.sheet&&' · '+r.sheet}
                <span className="block opacity-75">{r.complete?label('Прочитано полностью','Read in full','Прачытана цалкам'):
                  label('Частично · последний фрагмент','Partial · last excerpt','Часткова · апошні ўрывак')+' '+(r.offset+1)+'–'+r.end}</span>
              </button>)}
              <p className="opacity-75">{label('Откроется текущая версия.','Opens the current version.','Адкрыецца бягучая версія.')}</p>
            </details>}
            {file&&question?.role==='user'&&<button type="button" disabled={isLoading||!ready}
              className="btn-ghost max-w-full text-sm text-primary-400" title={file.path+' / '+file.name}
              onClick={()=>setOfficeDraft({text:question.content,file:file.id})}>
              <FileText size={15}/><span className="truncate">{label('Проверить правки','Review edits','Прагледзець праўкі')} · {file.name}</span>
            </button>}
          </Fragment>
        })}
        {job&&<div className="rounded-xl border border-primary-500/30 bg-primary-500/5 p-3 text-sm space-y-2">
          <div className="flex gap-2 items-center">
            <Clock size={15}/>
            <strong role="status" className="flex-1">{job.stopping?label('Останавливаю…','Stopping…','Спыняю…'):
              job.status==='queued'?label('В очереди','Queued','У чарзе'):job.attempts>1?label('Продолжаю после сбоя','Resuming after interruption','Працягваю пасля збою'):label('Работаю в фоне','Running in background','Працую ў фоне')}</strong>
            {job.canStop&&<button className="btn-ghost text-xs" disabled={job.stopping} onClick={()=>void stopJob()}>{t.aiSidebar.stop}</button>}
          </div>
          {job.steps.filter(s=>s.goal).map((step,i)=><div key={i} className="text-xs">{step.status==='done'?'✓':'○'} {step.goal}</div>)}
          <p className="text-xs opacity-80">{label('Можно закрыть приложение. Ответ останется в этом чате.','You can close the app. The answer will stay in this chat.','Можна закрыць праграму. Адказ застанецца ў гэтым чаце.')}</p>
          {jobError&&<p role="alert">{label('Не удалось остановить поручение','Could not stop the job','Не ўдалося спыніць даручэнне')}</p>}
        </div>}
        {waiting&&!job&&<p role="status">{label('Жду ответ агента…','Waiting for the agent…','Чакаю адказу агента…')}</p>}
        {restoring&&!waiting&&<p role="status">{label('Загрузка чата…','Loading chat…','Загрузка чата…')}</p>}
        {loadFailed&&<button className="btn-ghost" onClick={()=>embedded?setRetry(n=>n+1):setLoadFailed(false)}>{label('Не удалось загрузить чат. Повторить','Chat unavailable. Retry','Чат недаступны. Паўтарыць')}</button>}
        {saveFailed&&<p role="alert">{label('Не удалось подтвердить сохранение. Проверьте историю.','Save not confirmed. Check history.','Захаванне не пацверджана. Праверце гісторыю.')}</p>}
        <div ref={bottomRef} />
      </div>

      {moving&&currentConvId&&general&&<MoveConversation workspaceId={context.workspaceId!} id={currentConvId} onClose={()=>setMoving(false)}/>}
      {/* History panel — slides over the chat area */}
      {historyOpen && (
        <div className="absolute inset-0 bg-surface-900 z-20 flex flex-col">
          {/* Panel header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 flex-shrink-0">
            <div className="flex items-center gap-2">
              <History size={14} className="text-primary-400" />
              <span className="text-sm font-semibold text-slate-100">{t.aiSidebar.chatHistory}</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={newChat}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-primary-600 hover:bg-primary-500 text-white rounded-lg transition-colors"
              >
                <Plus size={12} />
                {t.common.newChat}
              </button>
              <button
                onClick={() => setHistoryOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-800 rounded transition-colors ml-1"
              >
                <ChevronLeft size={14} />
              </button>
            </div>
          </div>

          {embedded&&<div className="px-4 pt-3">
            <input type="search" className="input w-full" maxLength={150} autoFocus value={search}
              onChange={e=>setSearch(e.target.value)}
              placeholder={label('Поиск по сообщениям и названиям','Search messages and titles','Пошук па паведамленнях і назвах')}/>
          </div>}
          {/* Conversation list */}
          <div className="flex-1 overflow-y-auto py-2">
            {historyError ? <button className="btn-ghost" onClick={()=>void refetchConversations()}>{label('Повторить загрузку','Retry','Паўтарыць загрузку')}</button>
              : searching || query!==search.trim() ? <Loader2 className="animate-spin mx-auto my-6" size={18}/>
              : query && !conversations?.length ? <p className="p-6 text-center text-sm">{label('Совпадений нет','No matching chats','Супадзенняў няма')}</p>
              : !conversations || conversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full gap-3 text-slate-500">
                <MessageSquare size={32} className="opacity-30" />
                <p className="text-sm">{t.aiSidebar.noSavedChats}</p>
              </div>
            ) : (
              <div className="space-y-0.5 px-2">
                {conversations.map((conv) => (
                  <ConversationRow
                    key={conv.id}
                    conv={conv}
                    isActive={conv.id === currentConvId}
                    onLoad={() => loadConversation(conv.id)}
                    onDelete={async () => {
                      try {
                        await aiConversationApi.delete(conv.id)
                        if (conv.id === currentConvId) newChat()
                        refetchConversations()
                      } catch { /* ignore */ }
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Input */}
      <div className="px-4 py-3 border-t border-slate-800 flex-shrink-0">
        {/* Active template label */}
        {!embedded&&(() => {
          const builtinTmpl = selectedTemplate
            ? PROJECT_TEMPLATES.find((p) => p.id === selectedTemplate)
            : null
          const displayName = builtinTmpl
            ? (language === 'en' ? builtinTmpl.en : language === 'be' ? builtinTmpl.be : builtinTmpl.ru)
            : (selectedTemplate === 'custom' && customTemplateName)
              ? customTemplateName
              : null
          const label = displayName
            ? `${t.ai.templateLabel}: ${displayName}`
            : t.ai.templateNone
          return (
            <div className="mb-2 flex items-center gap-1.5">
              <span className={cn('text-[11px]', displayName ? 'text-primary-400' : 'text-slate-600')}>
                {label}
              </span>
              {displayName && (
                <button
                  onClick={() => { setSelectedTemplate(undefined); setCustomInstructions(undefined); setCustomTemplateName(undefined) }}
                  className="p-0.5 text-slate-600 hover:text-slate-400 transition-colors"
                  title={t.ai.clearTemplate}
                >
                  <X size={10} />
                </button>
              )}
            </div>
          )
        })()}

        {/* Project scope toggle — only shown when inside a project */}
        {!embedded&&context.projectId && (
          <div className="mb-2 flex items-center gap-1.5">
            <button
              onClick={() => setScopeLocked((v) => !v)}
              className={cn(
                'flex items-center gap-1 text-[11px] rounded px-1.5 py-0.5 transition-colors',
                scopeLocked
                  ? 'bg-emerald-900/40 text-emerald-400 hover:bg-emerald-900/60'
                  : 'text-slate-600 hover:text-slate-400',
              )}
              title={scopeLocked
                ? (language === 'en' ? 'Click to work across all projects' : language === 'be' ? 'Націснуць каб працаваць па ўсіх праектах' : 'Нажмите чтобы работать по всем проектам')
                : (language === 'en' ? 'Click to restrict AI to current project' : language === 'be' ? 'Націснуць каб абмежаваць AI бягучым праектам' : 'Нажмите чтобы ограничить AI текущим проектом')}
            >
              <FolderKanban size={10} />
              {scopeLocked
                ? (language === 'en' ? `Locked: ${context.projectName ?? 'project'}` : language === 'be' ? `Праект: ${context.projectName ?? 'праект'}` : `Проект: ${context.projectName ?? 'проект'}`)
                : (language === 'en' ? 'Work in current project' : language === 'be' ? 'Працаваць у бягучым праекце' : 'Работать в текущем проекте')}
            </button>
          </div>
        )}

        {context.pageName && (
          <div className="flex items-center gap-1 mb-2 text-xs text-slate-500">
            <ChevronRight size={11} />
            <span className="truncate">{language === 'en' ? 'Context' : language === 'be' ? 'Кантэкст' : 'Контекст'}: {context.pageName}</span>
          </div>
        )}
        {!!recentTitles?.length&&<details className="mb-1 text-xs text-slate-400">
          <summary className="cursor-pointer">{label('Недавно открытые материалы','Recently opened materials','Нядаўна адкрытыя матэрыялы')} · {recentTitles.length}</summary>
          <div className="py-1 space-y-1">
            <p>{label('Агент получает названия и идентификаторы этих материалов.','The agent receives these item names and IDs.','Агент атрымлівае назвы і ідэнтыфікатары гэтых матэрыялаў.')}</p>
            {recentTitles.map((title,i)=><div key={i} className="truncate">{title}</div>)}
            <button type="button" className="btn-ghost text-xs" onClick={onClearRecent}>{label('Очистить список','Clear list','Ачысціць спіс')}</button>
          </div>
        </details>}
        {!!officeFiles?.length&&onOpenOffice&&open&&<>
          <button type="button" className="btn-ghost text-xs mb-1 px-2" disabled={!ready||isLoading}
            onClick={()=>setOfficeDraft({text:input})}>
            <FileText size={14}/>{label('Правки в файле','Edit a file','Праўкі ў файле')}
          </button>
          {officeDraft!==null&&createPortal(<OfficeChatDialog files={officeFiles} attachedId={officeDraft.file??context.attachmentId} initial={officeDraft.text}
            onClose={()=>setOfficeDraft(null)}
            onSaved={()=>setInput(current=>!officeDraft.file&&current===officeDraft.text?'':current)}
            onOpen={fileId=>{setOfficeDraft(null);onOpenOffice(fileId)}}/>,document.body)}
        </>}
        <div className="flex gap-2 items-end">
          <textarea
            disabled={!ready}
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
            placeholder={isRecording ? (language === 'en' ? 'Listening…' : language === 'be' ? 'Слухаю…' : 'Слушаю…') : `${t.ai.placeholder} (Enter)`}
            rows={1}
            className={cn(
              'min-w-0 flex-1 resize-none bg-surface-950 border rounded-lg px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 max-h-32 overflow-y-auto transition-colors',
              isRecording
                ? 'border-red-500/60 focus:ring-red-500/40'
                : 'border-slate-700 focus:ring-primary-500',
            )}
            style={{ minHeight: '38px' }}
            onInput={(e) => {
              const t = e.currentTarget
              t.style.height = 'auto'
              t.style.height = `${Math.min(t.scrollHeight, 128)}px`
            }}
          />
          {embedded&&!isLoading&&ready&&!!input.trim()&&!selectedTemplate&&<button
            type="button" className="btn-ghost flex-shrink-0 text-xs px-2 h-9" onClick={()=>{
              jobKey.current=jobRequestKey()
              setJobError(false);setTelegram(false);setReviewer('');setJobDialog(true)
            }}><Clock size={14}/>{label('В фоне','Background','У фоне')}</button>}
          {jobDialog&&createPortal(<Modal open onClose={()=>{if(!jobPending)setJobDialog(false)}}
            title={label('Фоновое поручение','Background job','Фонавае даручэнне')}>
            <div className="space-y-4 text-sm text-slate-200">
              <p>{label('Агент сможет искать информацию, читать материалы и создавать документы. Можно закрыть приложение. Расходы на ИИ учитываются как в чате.',
                'The agent can research, read sources and create documents while the app is closed. Normal chat usage charges apply.',
                'Агент можа шукаць інфармацыю, чытаць матэрыялы і ствараць дакументы. Праграму можна закрыць. Выдаткі на ШІ ўлічваюцца як у чаце.')}</p>
              <p className="whitespace-pre-wrap break-words max-h-40 overflow-auto rounded-lg p-3 bg-surface-800">{input.trim()}</p>
              <div className="space-y-2 text-xs">
                <p>{label('Автоматически сверю простые равенства, ссылки и шаги плана.',
                  'Simple equations, links and planned steps are checked automatically.',
                  'Аўтаматычна праверу простыя роўнасці, спасылкі і крокі плана.')}</p>
                {!!reviewOptions.data?.length&&<label className="block">
                  {label('Дополнительная проверка','Additional review','Дадатковая праверка')}
                  <select value={reviewer} onChange={e=>setReviewer(e.target.value)} disabled={jobPending}
                    className="mt-1 block w-full rounded-lg bg-surface-800 p-2">
                    <option value="">{label('Без второй модели','No second model','Без другой мадэлі')}</option>
                    {reviewOptions.data.map(o=><option value={o.id} key={o.id}>{o.provider} · {o.model}</option>)}
                  </select>
                </label>}
                {reviewer&&<p>{label('Выбранному провайдеру будут переданы запрос, ответ и выдержки из материалов. Дополнительный вызов оплачивается по вашему ключу.',
                  'The selected provider receives the request, answer and source excerpts. The extra call uses your own API key and may incur charges.',
                  'Абраны правайдар атрымае запыт, адказ і вытрымкі з матэрыялаў. Дадатковы выклік аплачваецца па вашым ключы.')}</p>}
              </div>
              {telegramOption.data&&<label className="flex items-center gap-2">
                <input type="checkbox" checked={telegram} onChange={e=>setTelegram(e.target.checked)}/>
                {label('Уведомить в подключённом Telegram','Notify me in the connected Telegram chat','Паведаміць у падключаным Telegram')}
              </label>}
              {input.trim().length>32000&&<p role="alert">{label('Максимум 32 000 символов','Maximum 32,000 characters','Не больш за 32 000 сімвалаў')}</p>}
              {jobError&&<p role="alert">{label('Не удалось подтвердить запуск. Проверьте историю чата.','Could not confirm launch. Check chat history.','Не ўдалося пацвердзіць запуск. Праверце гісторыю чата.')}</p>}
              <button type="button" disabled={jobPending||input.trim().length>32000} className="btn-primary ml-auto" onClick={()=>void enqueue()}>
                {jobPending?'…':label('Запустить в фоне','Run in background','Запусціць у фоне')}
              </button>
            </div>
          </Modal>,document.body)}
          {/* Mic button */}
          <button
            onClick={toggleMic}
            title={isRecording ? (language === 'en' ? 'Stop recording' : language === 'be' ? 'Спыніць запіс' : 'Остановить запись') : (language === 'en' ? 'Voice input' : language === 'be' ? 'Галасавы ўвод' : 'Голосовой ввод')}
            className={cn(
              'p-2 rounded-lg transition-all flex-shrink-0',
              isRecording
                ? 'bg-red-600/20 text-red-400 hover:bg-red-600/30 animate-pulse'
                : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800',
            )}
          >
            {isRecording ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          {isLoading&&stopFailed&&<span role="alert" className="text-xs text-red-500">{label('Не удалось остановить. Повторите.','Could not stop. Retry.','Не ўдалося спыніць. Паўтарыце.')}</span>}
          {isLoading ? (
            <button
              disabled={stopping}
              onClick={stop}
              className="p-2 bg-red-600/20 hover:bg-red-600/40 text-red-400 rounded-lg transition-colors flex-shrink-0"
              title={stopping?label('Останавливаю…','Stopping…','Спыняю…'):t.aiSidebar.stop}
            >
              <X size={16} />
            </button>
          ) : (
            <button
              onClick={() => void send()}
              disabled={!ready||!input.trim()}
              className="p-2 bg-primary-600 hover:bg-primary-500 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg transition-colors flex-shrink-0"
            >
              <Send size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ── MessageBubble ─────────────────────────────────────────────────────────────

function ProjectRule({projectId,text}:{projectId:string;text:string}){
  const language=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
  const label=l('В правила проекта','Add to project rules','У правілы праекта')
  const qc=useQueryClient()
  const [draft,setDraft]=useState<{version:number;rules:string}|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const url='/projects/'+projectId+'/brief'
  const edit=async()=>{
    setBusy(true)
    setError('')
    try{
      const {data}=await api.get<{brief:{rules?:string;version:number}}>(url)
      const previous=data.brief.rules?.trim()||''
      const addition=text.trim()
      const rules=previous.split('\n').includes(addition)?previous:[previous,addition].filter(Boolean).join('\n')
      setDraft({rules,version:data.brief.version})
    }catch{
      setError(l('Не удалось загрузить правила','Could not load rules','Не ўдалося загрузіць правілы'))
    }finally{setBusy(false)}
  }
  const save=async()=>{
    if(!draft)return
    setBusy(true)
    setError('')
    try{
      await api.patch(url,{action:'rules',...draft})
      setDraft(null)
      setSaved(true)
      void qc.invalidateQueries({queryKey:['project',projectId,'brief']})
    }catch(e){
      setError((e as {response?:{status:number}}).response?.status===409
        ?l('Паспорт изменился. Скопируйте правку и откройте форму заново.','The brief changed. Copy your edit and reopen the form.','Пашпарт змяніўся. Скапіруйце праўку і адкрыйце форму зноў.')
        :l('Не удалось сохранить правила','Could not save rules','Не ўдалося захаваць правілы'))
    }finally{setBusy(false)}
  }
  return <>
    <button type="button" disabled={busy} className="mt-1 text-xs opacity-80 hover:opacity-100 hover:underline" onClick={()=>void edit()}>
      {saved?l('Правила обновлены','Rules updated','Правілы абноўлены'):label}
    </button>
    {!draft&&error&&<p role="alert" className="text-xs">{error}</p>}
    {draft&&createPortal(<Modal open={!!draft} title={label} onClose={()=>{if(!busy){setDraft(null);setError('')}}}>
      {draft&&<div className="space-y-3 text-slate-200">
        <p className="text-sm">{l('Проверьте правила перед сохранением. Их увидят все участники проекта. Агент учтёт их со следующего запроса.',
          'Review the rules before saving. All project members can see them. They apply from the next request.',
          'Праверце правілы перад захаваннем. Іх убачаць усе ўдзельнікі праекта. Агент улічыць іх з наступнага запыту.')}</p>
        <textarea aria-label={label} className="w-full rounded-lg p-3 bg-surface-800 border border-slate-700" rows={8}
          value={draft.rules} disabled={busy} onChange={e=>setDraft({...draft,rules:e.target.value})}/>
        {error&&<p role="alert" className="text-red-400">{error}</p>}
        <div className="flex items-center justify-between">
          <small className={draft.rules.length>2000?'text-red-400':''}>{draft.rules.length} / 2000</small>
          <button type="button" className="btn-primary" disabled={busy||!draft.rules.trim()||draft.rules.length>2000} onClick={()=>void save()}>
            {l('Сохранить','Save','Захаваць')}
          </button>
        </div>
      </div>}
    </Modal>,document.body)}
  </>
}

function SaveResponse({projectId,text}:{projectId:string;text:string}){
  const qc=useQueryClient()
  const lang=useLanguageStore(s=>s.language)
  const t=useT()
  const [saved,setSaved]=useState('')
  const [busy,setBusy]=useState(false)
  const [failed,setFailed]=useState(false)
  const label=lang==='en'?'Save as document':lang==='be'?'Захаваць як дакумент':'Сохранить как документ'
  async function save(){
    const title=window.prompt(label,text.trim().split('\n')[0].replace(/^[#* ]+/,'').slice(0,90))?.trim()
    if(!title)return
    setBusy(true)
    setFailed(false)
    try{
      const content=text.split(/\r?\n/).map(line=>({type:'paragraph',content:line?[{type:'text',text:line}]:[]}))
      const out=await pageApi.create({projectId,title:title.slice(0,255),content:{type:'doc',content}})
      setSaved(out.id)
      void qc.invalidateQueries({queryKey:['pages','tree',projectId]})
      void qc.invalidateQueries({queryKey:['project',projectId]})
    }catch{setFailed(true)}finally{setBusy(false)}
  }
  return <div className="mt-2 text-xs text-primary-500">
    {saved?<Link to={'/projects/'+projectId+'?item=p-'+saved}>{lang==='en'?'Open document':lang==='be'?'Адкрыць дакумент':'Открыть документ'} ↗</Link>
      :<button disabled={busy} onClick={()=>void save()}>{busy?'…':label}</button>}
    {failed&&<span role="alert">{t.common.error}</span>}
  </div>
}

function MessageBubble({ msg,projectId }: { msg: Message;projectId?:string }) {
  const { language } = useLanguageStore()
  const tr = useT()
  const isUser = msg.role === 'user'
  const doneTools = msg.toolCalls?.filter((t) => t.status === 'done') ?? []
  const runningTools = msg.toolCalls?.filter((t) => t.status === 'running') ?? []
  const errorTools = msg.toolCalls?.filter((t) => t.status === 'error') ?? []

  return (
    <div className={cn('flex flex-col gap-1.5', isUser ? 'items-end' : 'items-start')}>
      {/* Tool call activity log (only for assistant messages) */}
      {!isUser && msg.toolCalls && msg.toolCalls.length > 0 && (
        <div className="w-full max-w-[95%] rounded-xl bg-slate-800/50 border border-slate-700/50 px-3 py-2.5 space-y-1.5">
          {/* Header */}
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] font-medium text-slate-500 uppercase tracking-wider">
              {language === 'en' ? 'AI actions' : language === 'be' ? 'Дзеянні AI' : 'Действия AI'}
            </span>
            {msg.durationMs && (
              <span className="flex items-center gap-0.5 text-[10px] text-slate-600">
                <Clock size={9} />
                {(msg.durationMs / 1000).toFixed(1)}{tr.interfaceLabels.seconds}
              </span>
            )}
          </div>

          {/* Done tools */}
          {doneTools.map((tc) => (
            <div key={tc.id} className="flex items-center gap-2">
              <CheckCircle2 size={12} className="text-emerald-500 flex-shrink-0" />
              <span className="text-xs text-slate-400 flex-1 min-w-0 truncate">{toolLabel(tc.name, language)}</span>
              {tc.durationMs !== undefined && (
                <span className="text-[10px] text-slate-600 flex-shrink-0">{tc.durationMs}{tr.aiSidebar.ms}</span>
              )}
            </div>
          ))}

          {/* Running tools */}
          {runningTools.map((tc) => (
            <div key={tc.id} className="flex items-center gap-2">
              <Loader2 size={12} className="text-primary-400 animate-spin flex-shrink-0" />
              <span className="text-xs text-primary-300 flex-1 min-w-0">
                {toolLabel(tc.name, language)}
                <span className="animate-ellipsis">…</span>
              </span>
              <RunningTimer startedAt={tc.startedAt} />
            </div>
          ))}

          {/* Error tools */}
          {errorTools.map((tc) => (
            <div key={tc.id} className="flex items-start gap-2">
              <AlertCircle size={12} className="text-red-400 flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <span className="text-xs text-red-400">{toolLabel(tc.name, language)}</span>
                {tc.error && (
                  <p className="text-[10px] text-red-500/70 mt-0.5 truncate">{tc.error}</p>
                )}
              </div>
            </div>
          ))}

          {/* Summary line */}
          {(doneTools.length > 0 || errorTools.length > 0) && runningTools.length === 0 && !msg.isStreaming && (
            <div className="pt-1 mt-0.5 border-t border-slate-700/50 flex items-center gap-1.5">
              <span className="text-[10px] text-slate-500">
                {language === 'en'
                  ? `Done: ${doneTools.length} operations${errorTools.length > 0 ? `, ${errorTools.length} errors` : ''}`
                  : language === 'be'
                  ? `Выканана: ${doneTools.length} аперацый${errorTools.length > 0 ? `, ${errorTools.length} памылак` : ''}`
                  : `Выполнено: ${doneTools.length} операций${errorTools.length > 0 ? `, ${errorTools.length} ошибок` : ''}`}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Thinking placeholder — spinning wheel */}
      {!isUser && msg.isThinking && !msg.content && runningTools.length === 0 && (
        <div className="flex items-center gap-2.5 px-3 py-2.5 bg-surface-800/60 rounded-xl">
          {/* Animated SVG spinner */}
          <svg width="18" height="18" viewBox="0 0 18 18" className="flex-shrink-0">
            <circle cx="9" cy="9" r="7" fill="none" stroke="#334155" strokeWidth="2" />
            <circle
              cx="9" cy="9" r="7"
              fill="none"
              stroke="url(#spinGrad)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray="28"
              strokeDashoffset="20"
              style={{ transformOrigin: '9px 9px', animation: 'spin 0.9s linear infinite' }}
            />
            <defs>
              <linearGradient id="spinGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#818cf8" />
                <stop offset="100%" stopColor="#c084fc" />
              </linearGradient>
            </defs>
          </svg>
          <span className="text-xs text-slate-400">{tr.aiSidebar.thinking}</span>
        </div>
      )}

      {msg.memory && msg.content && <details className="max-w-[90%] text-xs text-slate-400 mb-1">
        <summary className="cursor-pointer hover:text-primary-400">{language === 'en' ? 'Memory in context' : language === 'be' ? 'Памяць у кантэксце' : 'Память в контексте'}</summary>
        <div className="mt-2 max-h-60 overflow-y-auto rounded-xl bg-surface-900 p-3 space-y-2">
          <p>{language === 'en' ? 'Sent to the model automatically. Only visible in this session.' : language === 'be' ? 'Перададзена мадэлі аўтаматычна. Бачна толькі ў гэтым сеансе.' : 'Передано модели автоматически. Видно только в этом сеансе.'}</p>
          {([
            [language === 'en' ? 'Core' : 'Ядро', msg.memory.core],
            [language === 'en' ? 'By topic' : language === 'be' ? 'Па тэме' : 'По теме', msg.memory.recalled],
            [language === 'en' ? 'Project' : language === 'be' ? 'Праект' : 'Проект', msg.memory.project],
          ] as const).map(([title, value]) => value && <div key={title}>
            <strong>{title}</strong><p className="whitespace-pre-wrap break-words text-slate-300">{value}</p>
          </div>)}
        </div>
      </details>}
      {/* Main message bubble */}
      {(msg.content || (!msg.isThinking && !isUser)) && (
        <div
          className={cn(
            'sx-message max-w-[90%] rounded-xl px-3 py-2 text-sm',
            isUser
              ? 'bg-primary-600 text-white'
              : 'bg-surface-800 text-slate-200',
          )}
        >
          <MarkdownText text={msg.content} />
          {projectId&&isUser&&msg.content.trim()&&<ProjectRule projectId={projectId} text={msg.content}/>}
          {projectId&&!isUser&&!msg.isStreaming&&!msg.isThinking&&msg.content.trim()&&<SaveResponse projectId={projectId} text={msg.content}/>}
          {/* Streaming cursor */}
          {msg.isStreaming && msg.content && (
            <span className="inline-block w-1.5 h-3.5 bg-current ml-0.5 animate-pulse rounded-sm" />
          )}
        </div>
      )}
    </div>
  )
}

// ── Conversation row ──────────────────────────────────────────────────────────

function ConversationRow({
  conv, isActive, onLoad, onDelete,
}: {
  conv: AiConversationSummary
  isActive: boolean
  onLoad: () => void
  onDelete: () => void
}) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const t = useT()
  const date = new Date(conv.updatedAt)
  const dateStr = date.toLocaleDateString(getIntlLocale(useLanguageStore(s => s.language)), { day: '2-digit', month: '2-digit' })

  return (
    <div
      className={cn(
        'group flex items-start gap-2 px-3 py-2.5 rounded-lg cursor-pointer transition-colors',
        isActive
          ? 'bg-primary-900/40 text-primary-200'
          : 'hover:bg-slate-800/60 text-slate-300',
      )}
      onClick={onLoad}
    >
      <MessageSquare size={13} className="flex-shrink-0 mt-0.5 opacity-50" />
      <div className="flex-1 min-w-0">
        <p className="text-xs font-medium truncate">{conv.title}</p>
        <p className="text-[10px] text-slate-500 mt-0.5">{dateStr}</p>
      </div>
      {confirmDelete ? (
        <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete() }}
            className="text-[10px] text-red-400 hover:text-red-300 px-1.5 py-0.5 rounded bg-red-900/30 transition-colors"
          >
            {t.common.delete}
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); setConfirmDelete(false) }}
            className="text-[10px] text-slate-500 hover:text-slate-300 px-1.5 py-0.5 rounded transition-colors"
          >
            {t.common.cancel}
          </button>
        </div>
      ) : (
        <button
          onClick={(e) => { e.stopPropagation(); setConfirmDelete(true) }}
          className="flex-shrink-0 p-1 text-slate-600 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-all rounded"
          title={t.common.delete}
        >
          <Trash2 size={11} />
        </button>
      )}
    </div>
  )
}

// ── Running timer ─────────────────────────────────────────────────────────────

function RunningTimer({ startedAt }: { startedAt: number }) {
  const tr = useT()
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setElapsed(Date.now() - startedAt), 100)
    return () => clearInterval(id)
  }, [startedAt])
  return (
    <span className="text-[10px] text-primary-500/60 flex-shrink-0 tabular-nums">
      {(elapsed / 1000).toFixed(1)}{tr.interfaceLabels.seconds}
    </span>
  )
}

// ── Minimal markdown renderer ─────────────────────────────────────────────────

function MarkdownText({ text }: { text: string }) {
  if (!text) return null
  const lines = text.split('\n')
  return (
    <div className="whitespace-pre-wrap break-words leading-relaxed">
      {lines.map((line, i) => (
        <span key={i}>
          {i > 0 && <br />}
          <InlineMd text={line} />
        </span>
      ))}
    </div>
  )
}

function InlineMd({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g)
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**'))
          return <strong key={i}>{part.slice(2, -2)}</strong>
        if (part.startsWith('*') && part.endsWith('*'))
          return <em key={i}>{part.slice(1, -1)}</em>
        if (part.startsWith('`') && part.endsWith('`'))
          return <code key={i} className="bg-black/30 px-1 rounded text-xs font-mono">{part.slice(1, -1)}</code>
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

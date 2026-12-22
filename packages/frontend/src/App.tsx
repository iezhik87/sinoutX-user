import { FirstOwner, SetupGate } from '@/components/setup/FirstRun'
import { BrowserRouter, Routes, Route, Navigate, useParams, useNavigate, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useStudioStore } from '@/stores/studioStore'
import { Sidebar } from '@/components/layout/Sidebar'
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary'
import { MobileNav } from '@/components/layout/MobileNav'
import { MobileInstallBanner } from '@/components/layout/MobileInstallBanner'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsCloud, useIsSolo } from '@/stores/instanceStore'
import { CommandPalette } from '@/components/layout/CommandPalette'
import {JobCenter} from '@/components/ai/JobCenter'
import { AiSidebar } from '@/components/ai/AiSidebar'
import type { Project, ProjectTemplate } from '@/api/client'
import { useUIStore } from '@/stores/uiStore'
import { useAuthStore } from '@/stores/authStore'
import { useInstanceStore } from '@/stores/instanceStore'
import { cn } from '@/lib/utils'
import { useQuery } from '@tanstack/react-query'
import { projectApi } from '@/api/client'
import { Timer } from 'lucide-react'
import { DashboardPage } from '@/pages/DashboardPage'
import { ProjectPage } from '@/pages/ProjectPage'
import { PageEditorPage } from '@/pages/PageEditorPage'
import { TasksPage } from '@/pages/TasksPage'
import { BoardGallery } from '@/pages/BoardGallery'
import { MailPage } from '@/pages/MailPage'
import { CalendarPage } from '@/pages/CalendarPage'
import { BudgetPage } from '@/pages/BudgetPage'
import { NotesPage } from '@/pages/NotesPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { BillingPage } from '@/pages/BillingPage'
import { LoginPage } from '@/pages/LoginPage'
import { TemplatesPage } from '@/pages/TemplatesPage'
import { DrawPage } from '@/pages/DrawPage'
import { FileManager } from '@/pages/FileManager'
import { FilesPage } from '@/pages/FilesPage'
import { AgentMemoryPage } from '@/pages/AgentMemoryPage'
import { ProjectMemoryPage } from '@/pages/ProjectMemoryPage'
import { ModulesPage } from '@/pages/ModulesPage'
import { CollectionPage } from '@/pages/CollectionPage'
import { ModuleOverviewPage } from '@/pages/ModuleOverviewPage'
import { BrowserPage } from '@/pages/BrowserPage'
import { GrowthPage } from '@/pages/GrowthPage'
import { CanvasPage } from '@/pages/CanvasPage'
import { PublicPagePage } from '@/pages/PublicPagePage'
import { BuyPage } from '@/pages/BuyPage'
import { AdminPage } from '@/pages/AdminPage'
import { ForgotPasswordPage } from '@/pages/ForgotPasswordPage'
import { ResetPasswordPage } from '@/pages/ResetPasswordPage'
import { VerifyEmailPage } from '@/pages/VerifyEmailPage'
import { HelpPage } from '@/pages/HelpPage'
import { useState, useEffect } from 'react'
import { useRealtimeUpdates } from '@/hooks/useRealtimeUpdates'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { useTaskReminders } from '@/hooks/useTaskReminders'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { Toaster } from '@/components/common/Toaster'
import { QuickCapture } from '@/components/common/QuickCapture'
import { KeyboardShortcutsOverlay } from '@/components/common/KeyboardShortcutsOverlay'
import { OfflineIndicator } from '@/components/common/OfflineIndicator'
import { PomodoroTimer } from '@/components/common/PomodoroTimer'
import { OnboardingModal } from '@/components/common/OnboardingModal'

import { initTheme } from '@/stores/themeStore'
import { initAccent } from '@/stores/accentStore'
import { useLanguageStore } from '@/stores/languageStore'
import { useBillingStore } from '@/stores/billingStore'
import { projectDisplayName } from '@/lib/projectName'

// Init theme and accent color before render
initTheme()
initAccent()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        // Don't retry on 4xx errors
        const status = (error as { response?: { status?: number } })?.response?.status
        if (status && status >= 400 && status < 500) return false
        return failureCount < 1
      },
      staleTime: 30_000,
    },
  },
})

// Old bookmarks and links from other tools should keep the project explorer.
function ProjectSection({item,children}:{item:string;children:React.ReactNode}) {
  const {projectId}=useParams()
  const location=useLocation()
  const {data:project,isLoading}=useQuery({queryKey:['project',projectId],
    queryFn:()=>projectApi.getById(projectId!),enabled:!!projectId,staleTime:60000,retry:false})
  if(isLoading)return null
  if(!project||project.isSystem||project.isModule)return <>{children}</>
  const search=new URLSearchParams(location.search)
  search.set('item',item==='graph'?'ideas':item)
  if(item==='graph')search.set('view','3d')
  return <Navigate replace to={{pathname:'/projects/'+projectId,search:'?'+search,hash:location.hash}}/>
}

function ProjectMapRedirect(){
  const {projectId}=useParams()
  return <ProjectSection item="graph"><BoardGallery projectId={projectId} start3d/></ProjectSection>
}

function ProjectSourcesPage() {
  const { projectId } = useParams<{ projectId: string }>()
  return <FilesPage projectId={projectId} />
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuthStore()
  const location = useLocation()
  if (!isAuthenticated) {
    // Remember a non-trivial target (e.g. a /modules?install=… deep-link from
    // the landing) so the user lands there after logging in.
    try {
      const target = location.pathname + location.search
      if (location.pathname !== '/') sessionStorage.setItem('redirectAfterLogin', target)
    } catch { /* sessionStorage unavailable */ }
    return <Navigate to="/login" replace />
  }
  return <>{children}</>
}

function useAiContext() {
  const focus=useStudioStore(s=>s.focus)
  const { currentWorkspaceId, currentProjectId } = useWorkspaceStore()

  const { data: project } = useQuery({
    queryKey: ['project', currentProjectId],
    queryFn: () => projectApi.getById(currentProjectId!),
    enabled: !!currentProjectId,
    staleTime: 60_000,
  })

  const { language } = useLanguageStore()

  return {
    workspaceId: currentWorkspaceId ?? undefined,
    projectId: currentProjectId ?? undefined,
    ...(focus && focus.projectId===currentProjectId ? (focus.key.startsWith('f-')
      ? {attachmentId:focus.key.slice(2),attachmentName:focus.title}
      : {pageId:focus.key.slice(2),pageName:focus.title}) : {}),
    // The system Inbox stores a Russian name; resolve it like everywhere else.
    projectName: projectDisplayName(project, language) || undefined,
  }
}

// A frozen account keeps working for reading; only writes are refused. The
// banner is permanent, not a toast: the user needs it on screen when he wonders
// why nothing saves, which may be several clicks after the rejected write.
function FrozenBanner() {
  const frozen = useBillingStore((s) => s.frozen)
  const navigate = useNavigate()
  const { language } = useLanguageStore()
  if (!frozen) return null

  // The same wall greets a brand-new account and one that fell behind: in both
  // cases the month is unpaid. Say it in a way that fits either.
  const text = language === 'en'
    ? 'Writing is on hold: the current month of cloud hosting is unpaid. Your data is safe — reading, search and export still work. Top up your balance and it resumes at once.'
    : language === 'be'
    ? 'Запіс прыпынены: бягучы месяц воблака не аплачаны. Даныя на месцы — чытанне, пошук і экспарт працуюць. Папоўніце баланс.'
    : 'Запись приостановлена: текущий месяц облака не оплачен. Данные на месте — чтение, поиск и экспорт работают. Пополните баланс, и запись сразу вернётся.'

  return (
    <div className="flex items-center gap-3 px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/30 text-sm text-amber-200">
      <span className="flex-1">{text}</span>
      <button
        onClick={() => navigate('/billing')}
        className="text-xs font-medium px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 transition-colors flex-shrink-0"
      >
        {language === 'en' ? 'Top up' : language === 'be' ? 'Папоўніць' : 'Пополнить'}
      </button>
    </div>
  )
}

function AppShell() {
  const route=useLocation()
  const { sidebarOpen, setSidebarOpen } = useUIStore()
  const isMobile = useIsMobile()
  const cloud = useIsCloud()
  const solo = useIsSolo()
  const instanceLoaded = useInstanceStore(s => s.loaded)
  // The dedicated mobile app experience (bottom nav + full-screen chat) is our
  // cloud-only feature. Self-hosted on a phone keeps the regular drawer layout.
  const mobileApp = isMobile && cloud
  const [paletteOpen, setPaletteOpen] = useState(false)
  useEffect(() => {
    if (isMobile) setSidebarOpen(false)
  }, [isMobile, setSidebarOpen])

  const { currentWorkspaceId } = useWorkspaceStore()
  const inAssistant = route.pathname === '/assistant'
  const [assistantRequest,setAssistantRequest]=useState<{workspaceId:string;text:string;draft?:boolean}>()
  useEffect(()=>{
    if(!inAssistant || assistantRequest?.workspaceId!==currentWorkspaceId)setAssistantRequest(undefined)
    if(inAssistant)setAiOpen(false)
  },[inAssistant,currentWorkspaceId,assistantRequest])
  const navigate = useNavigate()
  const [aiBusy, setAiBusy] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const openProjectChat=useStudioStore(s=>s.openChat)
  useEffect(()=>{if(openProjectChat)setAiOpen(false)},[openProjectChat])
  const [aiSidebarWidth, setAiSidebarWidth] = useState(0)
  const [pomodoroOpen, setPomodoroOpen] = useState(false)
  const [aiInitialTemplate, setAiInitialTemplate] = useState<ProjectTemplate | undefined>()
  const [aiInitialPrompt, setAiInitialPrompt] = useState<string | undefined>()
  const [aiInitialInstructions, setAiInitialInstructions] = useState<string | undefined>()
  const [aiInitialTemplateName, setAiInitialTemplateName] = useState<string | undefined>()
  const [aiInitialGenTasks, setAiInitialGenTasks] = useState<boolean>(false)
  const [aiInitialGenNotes, setAiInitialGenNotes] = useState<boolean>(true)
  const aiContext = useAiContext()
  const frozen = useBillingStore(s => s.frozen)
  const [homeRequest, setHomeRequest] = useState<{ text: string; projectResume?: boolean; projectId?: string; projectName?: string; workspaceId?: string }>()
  function askInProject(text: string, project?: Project, projectResume = false) {
    if (aiBusy || frozen || (project && project.workspaceId !== aiContext.workspaceId)) return
    if(!project && currentWorkspaceId){
      setAssistantRequest({workspaceId:currentWorkspaceId,text})
      navigate('/assistant')
      return
    }
    if(project && !project.isSystem && !project.isModule){
      const token=Date.now().toString(36)
      useStudioStore.setState({pendingChat:{token,projectId:project.id,text,projectResume}})
      navigate('/projects/'+project.id+'?item=chat',{state:{chatToken:token}})
      return
    }
    setAiInitialTemplate(undefined)
    setAiInitialPrompt(undefined)
    setHomeRequest({ text, projectResume, projectId: project?.id, projectName: project?.name, workspaceId: aiContext.workspaceId })
    setAiOpen(true)
  }
  useEffect(() => {
    if (!aiOpen || (route.pathname.startsWith('/projects/') && homeRequest && homeRequest.projectId!==route.pathname.split('/')[2]) || homeRequest?.workspaceId !== aiContext.workspaceId) setHomeRequest(undefined)
  }, [aiOpen, aiContext.workspaceId, homeRequest, route.pathname])

  useRealtimeUpdates(currentWorkspaceId)
  useKeyboardShortcuts({ onOpenSearch: () => setPaletteOpen(true) })
  useTaskReminders()

  // Ctrl+Shift+A opens the assistant in the current scope.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        const chat=useStudioStore.getState().openChat
        if(chat)chat()
        else navigate(inAssistant ? '/' : '/assistant')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [navigate,inAssistant])

  // F1 — open help page
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault()
        navigate('/help')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [navigate])

  // ai:open event from slash command / templates page
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ template?: ProjectTemplate; prompt?: string; instructions?: string; templateName?: string; genTasks?: boolean; genNotes?: boolean }>).detail
      setHomeRequest(undefined)
      if(detail?.prompt && !detail.template && currentWorkspaceId && !route.pathname.startsWith('/projects/')){
        setAssistantRequest({workspaceId:currentWorkspaceId,text:detail.prompt,draft:true})
        navigate('/assistant')
        return
      }
      if (detail?.template) setAiInitialTemplate(detail.template)
      if (detail?.prompt) setAiInitialPrompt(detail.prompt)
      if (detail?.instructions !== undefined) setAiInitialInstructions(detail.instructions)
      if (detail?.templateName !== undefined) setAiInitialTemplateName(detail.templateName)
      setAiInitialGenTasks(detail?.genTasks ?? false)
      setAiInitialGenNotes(detail?.genNotes ?? true)
      setAiOpen(true)
    }
    document.addEventListener('ai:open', handler)
    return () => document.removeEventListener('ai:open', handler)
  }, [currentWorkspaceId,navigate,route.pathname])

  return (
    <div className="flex h-screen overflow-hidden">
      {sidebarOpen && <Sidebar onOpenSearch={() => setPaletteOpen(true)} />}

      <main className="sx-workspace flex-1 flex flex-col min-w-0 overflow-auto" style={{ background: 'var(--bg-app)', paddingBottom: mobileApp ? 'calc(58px + env(safe-area-inset-bottom))' : undefined }}>
        <FrozenBanner />
        <RouteErrorBoundary resetKey={location.pathname}>
        <Routes>
          <Route path="/assistant/jobs" element={currentWorkspaceId&&<JobCenter key={currentWorkspaceId} workspaceId={currentWorkspaceId}/>}/>
          <Route path="/assistant" element={currentWorkspaceId && (
            <div className="ps-body workspace-assistant flex flex-col min-h-0 flex-1">
              <AiSidebar conversation={new URLSearchParams(route.search).get('conversation')} key={currentWorkspaceId} embedded open context={{workspaceId:currentWorkspaceId}}
                homeRequest={assistantRequest?.workspaceId===currentWorkspaceId?assistantRequest:undefined}
                onClose={()=>navigate('/')}/>
            </div>
          )}/>
          <Route path="/" element={<DashboardPage onSearch={() => setPaletteOpen(true)} aiBusy={aiBusy} key={aiContext.workspaceId} onAsk={askInProject} />} />
          <Route path="/memory" element={<AgentMemoryPage />} />
          <Route path="/mail" element={<MailPage />} />
          <Route path="/calendar" element={<CalendarPage />} />

          {/* Project routes */}
          <Route path="/projects/:projectId" element={<ProjectPage onAsk={(text, project, resume=true) => askInProject(text, project, resume)} aiBusy={aiBusy} />} />
          <Route path="/projects/:projectId/pages" element={<ProjectSection item="pages"><ProjectPage onAsk={(text, project) => askInProject(text, project, true)} aiBusy={aiBusy} /></ProjectSection>} />
          <Route path="/projects/:projectId/tasks" element={<ProjectSection item="tasks"><TasksPage /></ProjectSection>} />
          <Route path="/projects/:projectId/graph" element={<ProjectMapRedirect/>} />
          <Route path="/projects/:projectId/calendar" element={<ProjectSection item="calendar"><CalendarPage /></ProjectSection>} />
          <Route path="/projects/:projectId/budget" element={<BudgetPage />} />
          <Route path="/projects/:projectId/notes" element={<ProjectSection item="notes"><NotesPage /></ProjectSection>} />
          <Route path="/projects/:projectId/sources" element={<ProjectSection item="sources"><ProjectSourcesPage /></ProjectSection>} />
          <Route path="/projects/:projectId/memory" element={<ProjectSection item="memory"><ProjectMemoryPage /></ProjectSection>} />
          <Route path="/projects/:projectId/overview" element={<ModuleOverviewPage />} />
          <Route path="/projects/:projectId/c/:collectionId" element={<CollectionPage />} />

          {/* Global routes */}
          <Route path="/modules" element={<ModulesPage />} />
          <Route path="/graph" element={<Navigate replace to="/canvas?view=3d" />} />
          <Route path="/notes" element={<NotesPage />} />

          {/* Page editor */}
          <Route path="/pages/:pageId" element={<PageEditorPage />} />

          {/* Canvas */}
          <Route path="/canvas" element={<CanvasPage />} />
          <Route path="/canvas/:canvasId" element={<CanvasPage />} />

          {/* Files */}
          <Route path="/files" element={<FileManager key={currentWorkspaceId} />} />

          {/* Browser */}
          <Route path="/browser" element={<BrowserPage />} />

          <Route path="/growth" element={<GrowthPage />} />
          <Route path="/habits" element={<Navigate to="/growth?tab=habits" replace />} />
          <Route path="/journal" element={<Navigate to="/growth?tab=journal" replace />} />
          <Route path="/okr" element={<Navigate to="/growth?tab=goals" replace />} />

          {/* Settings & Templates */}
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/billing" element={!instanceLoaded ? null : solo ? <Navigate to="/" replace /> : <BillingPage />} />
          <Route path="/help" element={<HelpPage />} />
          <Route path="/admin" element={!instanceLoaded ? null : solo ? <Navigate to="/" replace /> : <AdminPage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/draw" element={<DrawPage />} />
          <Route path="/draw/:drawId" element={<DrawPage />} />

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
        </RouteErrorBoundary>
      </main>

      <AiSidebar
        open={aiOpen}
        fullScreen={mobileApp}
        onClose={() => { setAiOpen(false); setAiInitialTemplate(undefined); setAiInitialPrompt(undefined); setAiInitialInstructions(undefined); setAiInitialTemplateName(undefined); setAiInitialGenTasks(false); setAiInitialGenNotes(true) }}
        onBusyChange={setAiBusy}
        homeRequest={homeRequest?.workspaceId === aiContext.workspaceId ? homeRequest : undefined}
        context={homeRequest && homeRequest.workspaceId === aiContext.workspaceId
          ? { ...(homeRequest.projectId===aiContext.projectId?aiContext:{}),workspaceId: homeRequest.workspaceId, projectId: homeRequest.projectId, projectName: homeRequest.projectName }
          : aiContext}
        initialTemplate={aiInitialTemplate}
        initialTemplateName={aiInitialTemplateName}
        initialPrompt={aiInitialPrompt}
        initialInstructions={aiInitialInstructions}
        initialGenTasks={aiInitialGenTasks}
        initialGenNotes={aiInitialGenNotes}
        onWidthChange={setAiSidebarWidth}
      />

      {/* Pomodoro timer */}
      {pomodoroOpen && <PomodoroTimer onClose={() => setPomodoroOpen(false)} />}

      {/* Keep the timer clear of the chat composer. */}
      <div className={cn('fixed bottom-6 z-50 flex items-center gap-2 transition-[right] duration-300', (mobileApp||inAssistant||route.pathname==='/files'||route.pathname.startsWith('/canvas')||(openProjectChat && new URLSearchParams(route.search).get('item')==='chat')) && 'hidden')} style={{ right: `${aiSidebarWidth + 24}px` }}>
        <button
          onClick={() => setPomodoroOpen((v) => !v)}
          title="Pomodoro Timer"
          className="flex items-center gap-1.5 px-3 py-2.5 text-white rounded-full shadow-xl transition-all hover:scale-105 bg-slate-700 hover:bg-slate-600"
        >
          <Timer size={16} />
        </button>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <QuickCapture />
      <KeyboardShortcutsOverlay />
      {!solo && <OnboardingModal />}

      {/* Phone bottom navigation (our cloud only) — chat / home / projects. The
          install nudge sits just above it; the chat covers both when open. */}
      {mobileApp && !aiOpen && !inAssistant && <MobileInstallBanner bottomOffset={58} />}
      {mobileApp && (
        <MobileNav
          chatOpen={aiOpen||inAssistant}
          onOpenChat={()=>navigate('/assistant')}
          onOpenProjects={() => setSidebarOpen(true)}
          onOpenSearch={() => setPaletteOpen(true)}
        />
      )}
    </div>
  )
}

export default function App() {
  const solo = useIsSolo()
  const instanceLoaded = useInstanceStore(s => s.loaded)
  const needsOwner = useInstanceStore(s => s.needsOwner)
  const { isAuthenticated } = useAuthStore()

  // Read the instance kind (cloud vs self-hosted) once at boot — gates the
  // mobile app shell and PWA install.
  useEffect(() => { useInstanceStore.getState().load() }, [])

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={
            isAuthenticated ? <Navigate to="/" replace /> : !instanceLoaded ? null : needsOwner ? <FirstOwner /> : <LoginPage />
          } />
          {/* Invitation links point here. Same screen, but it opens on the
              sign-up form — the visitor has no account yet by definition. */}
          <Route path="/register" element={
            isAuthenticated ? <Navigate to="/" replace /> : !instanceLoaded ? null : needsOwner ? <FirstOwner /> : <LoginPage />
          } />
          <Route path="/forgot-password" element={
            isAuthenticated ? <Navigate to="/" replace /> : <ForgotPasswordPage />
          } />
          <Route path="/reset-password" element={
            isAuthenticated ? <Navigate to="/" replace /> : <ResetPasswordPage />
          } />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          {/* Public shared pages — no auth */}
          <Route path="/p/:token" element={<PublicPagePage />} />
          {/* Public checkout — no auth (buyer needs only an email) */}
          <Route path="/buy" element={!instanceLoaded ? null : solo ? <Navigate to="/" replace /> : <BuyPage />} />
          <Route path="/*" element={
            <ProtectedRoute>
              <SetupGate><AppShell /></SetupGate>
            </ProtectedRoute>
          } />
        </Routes>
      </BrowserRouter>
      <Toaster />
      <OfflineIndicator />
    </QueryClientProvider>
  )
}

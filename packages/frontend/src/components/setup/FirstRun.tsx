import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, Check, Layers3, Loader2, Moon, Sun } from 'lucide-react'
import { authApi } from '@/api/auth'
import { api, workspaceApi, aiSettingsApi, type Workspace } from '@/api/client'
import { LanguageProviderConnect } from '@/components/settings/LanguageProviderConnect'
import { useT } from '@/i18n'
import { languages, languageRegistry } from '@/i18n/translations'
import { blocks, loadLayout } from '@/lib/homeLayout'
import { useAuthStore } from '@/stores/authStore'
import { useBillingStore } from '@/stores/billingStore'
import { useLanguageStore } from '@/stores/languageStore'
import { useInstanceStore } from '@/stores/instanceStore'
import { useThemeStore } from '@/stores/themeStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import './firstRun.css'

function Frame({ step, children, heading }: { step: number; children: ReactNode; heading?: string }) {
  const t = useT(), w = t.firstRun
  const steps = [w.welcome, w.account, w.space, w.ai, w.home, w.ready]
  const { language, setLanguage } = useLanguageStore()
  return <main className="first-run" lang={language}>
    <section className="setup-frame">
      <aside>
        <strong><Layers3 size={23}/> sinoutX <small>Community</small></strong>
        <div className="setup-art" aria-hidden="true"><i/><i/><i/><i/></div>
        <ol>{steps.map((text, i) => <li key={i} aria-current={i + 1 === step ? 'step' : undefined}>
          <span>{i + 1 < step ? <Check size={14}/> : i + 1}</span>{text}
        </li>)}</ol>
      </aside>
      <article key={step}>
        <header><b>{String(step).padStart(2, '0')} / 06</b>
          {step > 1 && <select aria-label={t.settings.general.language} value={language}
            onChange={e => setLanguage(languages.find(l => l === e.target.value) ?? language)}>
            {languages.map(l => <option key={l} value={l}>{languageRegistry[l].label}</option>)}
          </select>}
        </header>
        <h1>{heading ?? steps[step-1]}</h1>
        {children}
      </article>
    </section>
  </main>
}

function Next({ label, busy, click }: { label: string; busy?: boolean; click?: () => void }) {
  return <button className="setup-next" disabled={busy} type={click ? 'button' : 'submit'} onClick={click}>
    {label}{busy ? <Loader2 size={17} className="animate-spin"/> : <ArrowRight size={17}/>}
  </button>
}

export function FirstOwner() {
  const t = useT(), w = t.firstRun
  const { language, setLanguage } = useLanguageStore()
  const [step, setStep] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const login = () => useInstanceStore.setState({ needsOwner: false })
  if (sent) return <Frame step={2} heading={t.auth.emailSent}><p>{t.auth.emailSentDesc}</p>
    <Next label={t.auth.backToLogin} click={login}/></Frame>
  return <Frame step={step}>
    {step === 1 ? <>
      <p>{w.intro}</p>
      <div className="setup-languages">
        {languages.map(l => <button key={l} lang={l} aria-pressed={language === l} onClick={() => setLanguage(l)}>
          {languageRegistry[l].label}{language === l && <Check size={17}/>}
        </button>)}
      </div>
      <footer><Next label={w.next} click={() => setStep(2)}/></footer>
    </> : <>
      <p>{w.details}</p>
      <form onSubmit={async e => {
        e.preventDefault()
        if (busy) return
        const values = new FormData(e.currentTarget)
        const name = String(values.get('name')).trim()
        if (!name) return setError(w.verify)
        setBusy(true)
        setError('')
        try {
          const res = await authApi.register({ name, email: String(values.get('email')).trim(), password: String(values.get('password')) })
          if ('token' in res) {
            login()
            useAuthStore.getState().setAuth(res.token, res.user)
          } else setSent(true)
        } catch (err) {
          if (err instanceof Error && err.message === 'owner_exists') login()
          else setError(w.verify)
        } finally { setBusy(false) }
      }}>
        <label>{t.auth.name}<input name="name" autoComplete="name" required maxLength={100}/></label>
        <label>{t.auth.email}<input name="email" type="email" autoComplete="email" required/></label>
        <label>{t.auth.password}<input name="password" type="password" minLength={8} autoComplete="new-password" required/></label>
        {error && <p role="alert">{error}</p>}
        <footer><button type="button" disabled={busy} onClick={() => setStep(1)}>{w.back}</button>
          <Next label={t.auth.createAccountBtn} busy={busy}/></footer>
      </form>
    </>}
  </Frame>
}

export function SetupGate({ children }: { children: ReactNode }) {
  const { solo, loaded } = useInstanceStore()
  const id = useAuthStore(s => s.user?.id)
  const query = useQuery({ queryKey: ['session-user', id], queryFn: authApi.me, gcTime: 0, staleTime: Infinity, retry: false })
  const me = query.data
  useEffect(() => {
    if (!me || me.id !== useAuthStore.getState().user?.id) return
    useBillingStore.getState().setFrozen(!!me.frozenAt)
    useAuthStore.getState().patchUser({ createdAt: me.createdAt, frozenAt: me.frozenAt })
  }, [me])
  if (!loaded || (solo && query.isLoading)) return null
  if (solo && me?.role === 'OWNER' && me.setupStep && me.setupStep >= 3 && me.setupStep <= 6)
    return <PersonalSetup key={me.id} id={me.id} step={me.setupStep}/>
  return <>{children}</>
}

function PersonalSetup({ id, step }: { id: string; step: number }) {
  const t = useT(), w = t.firstRun
  const navigate = useNavigate()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [name, setName] = useState<string>()
  const workspace = useQuery({ queryKey: ['setup-workspace', id],
    queryFn: async () => {
      const { data } = await api.get<Workspace | null>('/workspaces/personal')
      if (!data?.id) throw new Error()
      return data
    }, retry: false })
  const ws = workspace.data
  const ai = useQuery({ queryKey: ['ai-settings', ws?.id], queryFn: () => aiSettingsApi.get(ws!.id),
    enabled: !!ws && step === 4, retry: false })
  const settings = ai.data?.settings
  const provider = settings?.provider ?? 'anthropic'
  const saved = !!settings?.providers?.[provider]?.model
  const next = async (target: number, rename = false) => {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      if (rename && ws && name?.trim() && name.trim() !== ws.name) {
        const updated = await workspaceApi.update(ws.id, { name: name.trim() })
        client.setQueryData(['setup-workspace', id], { ...ws, name: updated.name })
        await client.invalidateQueries({ queryKey: ['workspaces'] })
      }
      await api.patch('/auth/setup', { from: step, step: target })
      if (ws) useWorkspaceStore.getState().setCurrentWorkspace(ws.id)
      if (target === 0) navigate('/', { replace: true })
      client.setQueryData(['session-user', id], (old: Awaited<ReturnType<typeof authApi.me>> | undefined) =>
        old && { ...old, setupStep: target })
    } catch {
      setError(true)
      await client.invalidateQueries({ queryKey: ['session-user', id] })
    } finally { setBusy(false) }
  }
  const retry = workspace.isError ? workspace : step === 4 && ai.isError ? ai : null
  return <Frame step={step}>
    {step === 3 && <p>{w.personal}</p>}
    {step === 4 && <p>{w.connect}</p>}
    {step === 5 && <p>{w.customize}</p>}
    {step === 6 && <p>{w.finish}</p>}
    {retry ? <p role="alert">{w.error} <button onClick={() => void retry.refetch()}>{w.retry}</button></p> :
      !ws || (step === 4 && ai.isLoading) ? <Loader2 className="animate-spin"/> : <>
        {step === 3 && <label>{w.space}<input maxLength={100} value={name ?? ws.name ?? ''}
          onChange={e => setName(e.target.value)} /></label>}
        {step === 4 && <LanguageProviderConnect workspaceId={ws.id} provider={provider} serverSettings={settings}
          saveSlot={async patch => {
            const data = await aiSettingsApi.update(ws.id, patch)
            client.setQueryData(['ai-settings', ws.id], { ...ai.data, settings: data.settings })
            void client.invalidateQueries({ queryKey: ['ai-models'] })
          }}/>}
        {step === 4 && saved && <p role="status">{w.selected}</p>}
        {step === 5 && <HomeOptions storageKey={'sinoutx-home-' + id + '-' + ws.id}/>}
        {step === 6 && <div className="setup-done"><Check/>{ws.name}</div>}
      </>}
    {error && <p role="alert">{w.error}</p>}
    <footer>
      {step > 3 && <button disabled={busy} onClick={() => void next(step - 1)}>{w.back}</button>}
      {step === 3 && <button disabled={busy} onClick={() => void next(4)}>{w.skip}</button>}
      <Next label={step === 6 ? w.open : step === 4 && !saved ? w.skip : w.next}
        busy={busy || (step === 3 && (!ws || !(name ?? ws.name)?.trim()))}
        click={() => void next(step === 6 ? 0 : step + 1, step === 3)}/>
    </footer>
  </Frame>
}

function HomeOptions({ storageKey }: { storageKey: string }) {
  const t = useT(), w = t.firstRun
  const { theme, setTheme } = useThemeStore()
  const [layout, setLayout] = useState(() => loadLayout(storageKey))
  const [error, setError] = useState(false)
  const titles = { day: w.day, tasks: t.dashboard.recentTasks, pages: w.pages }
  return <>
    <div className="setup-themes">
      <button aria-pressed={theme === 'aurora-light'} onClick={() => setTheme('aurora-light')}><Sun size={18}/>{w.light}</button>
      <button aria-pressed={theme === 'aurora'} onClick={() => setTheme('aurora')}><Moon size={18}/>{w.dark}</button>
    </div>
    {blocks.map(block => <label key={block} className="setup-check">
      <input type="checkbox" checked={!layout.hidden.includes(block)} onChange={e => {
        const hidden = e.target.checked ? layout.hidden.filter(b => b !== block) : [...layout.hidden, block]
        const next = { ...layout, hidden }
        try { localStorage.setItem(storageKey, JSON.stringify(next)); setLayout(next); setError(false) }
        catch { setError(true) }
      }}/>{titles[block]}
    </label>)}
    {error && <p role="alert">{w.error}</p>}
  </>
}

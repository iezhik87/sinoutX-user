import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, Inbox, Mail, Plus, RefreshCw, Search, Unplug } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { MailTransfer } from './MailTransfer'
import { MailActions, AttachmentList, type Detail } from './MailActions'
import { api } from '@/api/client'
import { useT } from '@/i18n'
import { useAuthStore } from '@/stores/authStore'
import { useLanguageStore } from '@/stores/languageStore'

type Account = { id: string, address: string, provider: 'gmail' | 'imap', canSend: boolean }
type Presets = Record<'yandex' | 'mailru', { imap: string, smtp: string, port: number }>
type Message = { id: string, subject: string, from: string, to: string, time: number, unread: boolean }
const folders = ['INBOX', 'STARRED', 'SENT', 'DRAFT'] as const
type Folder = typeof folders[number]
const pending = 'sinout-mail-oauth'
const options = { retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false } as const
const post = async <T,>(route: string, data: object = {}, signal?: AbortSignal) =>
  (await api.post<T>('/mail/' + route, data, { signal })).data

export function MailPage() {
  const t = useT().mail
  const owner = useAuthStore(s => s.user?.id)
  const navigate = useNavigate()
  const [selected, select] = useState('')
  const [adding, setAdding] = useState(false)
  const handled = useRef(false)
  const accounts = useQuery({ ...options, queryKey: ['mail', owner, 'accounts'],
    queryFn: ({signal}) => post<{ accounts: Account[], configured: boolean, imapConfigured: boolean, presets: Presets }>('accounts', {}, signal) })
  const active = accounts.data?.accounts.find(a => a.id === selected) ?? accounts.data?.accounts[0]
  const start = useMutation({ mutationFn: async (send: boolean) => {
    const { url, state, proof } = await post<{url:string,state:string,proof:string}>('gmail/start', {send})
    sessionStorage.setItem(pending, JSON.stringify({ state, proof }))
    window.location.assign(url)
  } })
  const finish = useMutation({ mutationFn: async (params: URLSearchParams) => {
    const nonce = sessionStorage.getItem(pending)
    sessionStorage.removeItem(pending)
    const code = params.get('code')
    const state = params.get('state')
    if (!nonce || !code || !state) throw Error()
    const saved = JSON.parse(nonce)
    if (saved.state !== state) throw Error()
    return post<Account>('gmail/finish', { state, code, proof: saved.proof })
  }, onSuccess: async account => { await accounts.refetch(); select(account.id) } })
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (handled.current || (!params.has('code') && !params.has('error'))) return
    handled.current = true
    navigate('/mail', { replace: true })
    finish.mutate(params)
  }, [navigate, finish.mutate])
  const disconnect = useMutation({
    mutationFn: (account: string) => post('disconnect', { account }),
    onSuccess: async () => { await accounts.refetch(); select('') },
  })
  const busy = start.isPending || finish.isPending || disconnect.isPending
  const connect = <>
    {accounts.data?.imapConfigured && <button className="btn-primary inline-flex items-center gap-2" disabled={busy} onClick={() => setAdding(true)}>
      <Plus size={16}/>{t.add}
    </button>}
    {accounts.data?.configured && <button className="btn-primary inline-flex gap-2 items-center" disabled={busy} onClick={() => start.mutate(false)}>
    {t.connect}
    </button>}
  </>

  return <section className="flex flex-col flex-1 min-h-0 h-full overflow-auto" style={{color:'var(--text-primary)'}}>
    <header className="flex items-center gap-3 flex-wrap p-4 border-b" style={{borderColor:'var(--border-subtle)'}}>
      <Mail size={20} className="text-primary-400"/><h1 className="font-semibold mr-auto">{t.title}</h1>
      {active && <>
        <select aria-label={t.personal} value={active.id} disabled={busy} onChange={e => select(e.target.value)}
          className="max-w-full rounded-lg px-2 py-2 text-sm" style={{background:'var(--bg-elevated)'}}>
          {accounts.data?.accounts.map(a => <option key={a.id} value={a.id}>{a.address} · {a.provider === 'gmail' ? 'Gmail' : 'IMAP'}</option>)}
        </select>
        <button className="btn-ghost" disabled={busy} title={t.disconnect} aria-label={t.disconnect}
          onClick={() => { if (window.confirm(t.confirm)) disconnect.mutate(active.id) }}><Unplug size={16}/></button>
        {connect}
      </>}
    </header>
    {adding && accounts.data && <AddMailbox presets={accounts.data.presets} cancel={() => setAdding(false)}
      saved={async id => { setAdding(false); await accounts.refetch(); select(id) }}/>}
    {(start.isError || finish.isError) && <p role="alert" className="p-3 text-sm text-red-500">{t.connectError}</p>}
    {(accounts.isError || disconnect.isError) && <p role="alert" className="p-3 text-sm">{t.loadError}
      <button className="btn-ghost" onClick={() => accounts.refetch()}>{t.refresh}</button></p>}
    {(accounts.isPending || busy) ? <p role="status" className="m-auto p-5">{t.loading}</p> :
      active && (active.provider === 'imap' ? accounts.data?.imapConfigured : accounts.data?.configured) ? <Mailbox key={active.id} user={active} enable={() => start.mutate(true)}/> :
      accounts.data && <div className="m-auto text-center max-w-md p-6 space-y-4">
        <div className="mx-auto grid place-items-center rounded-2xl w-16 h-16 bg-primary-500/10 text-primary-400"><Inbox size={32}/></div>
        <h2 className="font-semibold text-xl">{t.personal}</h2>
        <p className="text-sm" style={{color:'var(--text-secondary)'}}>{t.privacy}</p>
        {accounts.data.configured || accounts.data.imapConfigured ? <div className="flex flex-wrap justify-center gap-2">{connect}</div> : <p className="text-sm">{t.setup}</p>}
      </div>}
  </section>
}

function AddMailbox({presets, cancel, saved}: {
  presets: Presets, cancel: () => void, saved: (id: string) => Promise<void>
}) {
  const t = useT().mail
  const dialog = useRef<HTMLDialogElement>(null)
  const [preset, setPreset] = useState<keyof Presets | 'custom'>('yandex')
  const [error, setError] = useState<'imapError'|'smtpError'|'invalid'|'failure'>()
  const [waiting, setWaiting] = useState(false)
  const custom = preset === 'custom'
  const servers = custom ? undefined : presets[preset]
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (waiting) return
    const form = new FormData(event.currentTarget)
    const address = String(form.get('address')).trim()
    setWaiting(true)
    setError(undefined)
    try {
      const account = await post<Account>('imap/connect', {
        preset, address, login: String(form.get('login')).trim() || address, password: form.get('password'),
        imap: servers?.imap ?? form.get('imap'), smtp: servers?.smtp ?? form.get('smtp'),
        port: servers?.port ?? Number(form.get('port')),
      })
      await saved(account.id)
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      setError(code === 'imap_failed' ? 'imapError' : code === 'smtp_failed' ? 'smtpError' :
        code === 'invalid_settings' ? 'invalid' : 'failure')
      setWaiting(false)
    }
  }
  const input = 'block w-full min-w-0 mt-1 rounded-lg px-3 py-2 bg-transparent border border-slate-400/40'
  const surface = { background: 'var(--bg-elevated)', color: 'var(--text-primary)' }
  return <dialog ref={dialog} className="w-[min(94vw,460px)] mx-auto my-auto rounded-2xl shadow-2xl backdrop:bg-black/50 p-5"
    style={surface} aria-labelledby="mail-connect-title" onCancel={e => { e.preventDefault(); if (!waiting) cancel() }}>
    <h2 id="mail-connect-title" className="text-lg font-semibold mb-4">{t.add}</h2>
    <form onSubmit={submit}>
      <fieldset disabled={waiting} className="text-sm space-y-3 min-w-0">
        <label className="block">{t.provider}
          <select className={input} style={surface} value={preset} onChange={e => {
            setPreset(e.target.value as typeof preset)
            setError(undefined)
          }}>
            {(['yandex','mailru','custom'] as const).map(k => <option key={k} value={k}>{t[k]}</option>)}
          </select>
        </label>
        <label className="block">{t.address}<input name="address" type="email" className={input} autoComplete="email" maxLength={254} required/></label>
        {servers ? <div className="text-xs opacity-75 leading-5">
          <div>IMAP · {servers.imap} · 993 TLS</div><div>SMTP · {servers.smtp} · 465 TLS</div>
        </div> : <>
          <label className="block">IMAP · 993 TLS<input className={input} name="imap" placeholder="imap.example.com" autoComplete="off" required/></label>
          <div className="flex gap-2 items-end">
            <label className="block min-w-0 flex-1">SMTP<input className={input} name="smtp" placeholder="smtp.example.com" autoComplete="off" required/></label>
            <select className={input + ' !w-auto'} name="port" aria-label="SMTP TLS" style={surface}>
              <option value="465">465 TLS</option><option value="587">587 STARTTLS</option>
            </select>
          </div>
        </>}
        <label className="block">{t.login}<input name="login" autoComplete="username" maxLength={254} className={input}/></label>
        <label key={preset} className="block">{t.password}
          <input name="password" type="password" autoComplete="off" maxLength={1024} className={input} required/>
        </label>
        <p className="text-xs leading-5 opacity-80">{custom ? t.servers : t.help}</p>
        {error && <p role="alert" className="text-sm text-red-500">{t[error]}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className="btn-ghost" type="button" onClick={cancel}>{t.cancel}</button>
          <button className="btn-primary" type="submit">{waiting ? t.checking : t.submit}</button>
        </div>
      </fieldset>
    </form>
  </dialog>
}

function Mailbox({user, enable}: {user: Account, enable: () => void}) {
  const account = user.id
  const t = useT().mail
  const lang = useLanguageStore(s => s.language)
  const [folder, setFolder] = useState<Folder>('INBOX')
  const [search, setSearch] = useState('')
  const [q, setQuery] = useState('')
  const [pages, setPages] = useState<string[]>([])
  const [message, open] = useState('')
  const page = pages.at(-1)
  const list = useQuery({ ...options, queryKey: ['mail', account, folder, q, page],
    queryFn: ({signal}) => post<{messages: Message[], next: string | null}>('list', { account, folder, q, page }, signal) })
  const detail = useQuery({ ...options, queryKey: ['mail', account, 'read', message], enabled: !!message,
    queryFn: ({signal}) => post<Detail>('read', {account, message}, signal) })
  const date = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' })
  const reset = (query: string) => { setPages([]); open(''); setQuery(query.trim()) }
  const row = detail.data
  const next = list.data?.next
  return <>
    <MailActions account={user} row={row} enable={enable} refresh={() => { void list.refetch() }}/>
    <div className="flex flex-1 min-h-[300px]">
    <div className={(message ? 'hidden md:flex' : 'flex') + ' flex-col w-full md:w-[42%] md:max-w-md border-r min-w-0'}
      style={{borderColor:'var(--border-subtle)'}}>
      <div className="flex flex-wrap gap-1 p-2">
        {folders.map(f => <button key={f} aria-pressed={folder === f} className={'rounded-lg p-2 text-xs ' + (folder === f ? 'bg-primary-500/15 text-primary-400 font-bold' : '')}
          onClick={() => { setFolder(f); setSearch(''); reset('') }}>{t[f]}</button>)}
      </div>
      <form className="flex items-center gap-2 px-3 pb-3" onSubmit={e => { e.preventDefault(); reset(search) }}>
        <input type="search" className="min-w-0 flex-1 bg-transparent text-sm px-2 py-2 border rounded-lg" style={{borderColor:'var(--border-subtle)'}}
          maxLength={300} value={search} aria-label={t.search} placeholder={t.search} onChange={e => { setSearch(e.target.value); if (!e.target.value) reset('') }}/>
        <button className="p-2" aria-label={t.search}><Search size={16}/></button>
        <button type="button" className="p-2" aria-label={t.refresh} onClick={() => { open(''); void list.refetch() }}>
          <RefreshCw size={16} className={list.isFetching ? 'animate-spin' : ''}/></button>
      </form>
      <div className="flex-1 overflow-y-auto">
        {list.isPending ? <p className="p-4">{t.loading}</p> : list.isError ? <p role="alert" className="p-4">{t.loadError}</p> :
          !list.data.messages.length ? <p className="p-4">{t.empty}</p> : list.data.messages.map(m =>
            <button key={m.id} aria-pressed={message === m.id} onClick={() => open(m.id)}
              className={'text-left w-full p-4 border-t text-sm hover:bg-primary-500/5 ' + (message === m.id ? 'bg-primary-500/10' : '')}
              style={{borderColor:'var(--border-subtle)'}}>
              <span className="block truncate text-xs opacity-75">{folder === 'SENT' || folder === 'DRAFT' ? m.to : m.from}</span>
              <span className={'block truncate my-1 ' + (m.unread ? 'font-bold' : '')}>{m.subject || t.subject}</span>
              <span className="text-xs opacity-60">{date(m.time)}</span>
            </button>)}
      </div>
      {(page || next) && <div className="flex justify-between p-2">
        <button className="btn-ghost" disabled={!page} onClick={() => { open(''); setPages(pages.slice(0,-1)) }}>{t.back}</button>
        <button className="btn-ghost" disabled={!next} onClick={() => { if (next) { open(''); setPages([...pages,next]) } }}>{t.next}</button>
      </div>}
    </div>
    <article className={(message ? 'flex' : 'hidden md:flex') + ' flex-1 min-w-0 flex-col overflow-auto p-5 md:p-8 break-words'}>
      {!message ? <p className="m-auto opacity-60">{t.select}</p> : <>
        <button className="flex items-center gap-2 mb-5 self-start text-sm" onClick={() => open('')}><ArrowLeft size={16}/>{t.back}</button>
        {detail.isError ? <p role="alert">{t.loadError}</p> : !row ? <p>{t.loading}</p> : <>
          <h2 className="text-xl font-semibold mb-4">{row.subject || t.subject}</h2>
          <p className="text-sm">{row.from}</p>
          <p className="text-xs opacity-75 mt-1">{t.to} · {row.to}</p>
          <time className="text-xs opacity-75 mt-1">{date(row.time)}</time>
          <MailTransfer key={row.id} account={account} row={row}/>
          <div className="mt-6 text-sm leading-6 whitespace-pre-wrap">{row.body || t.noText}</div>
          <AttachmentList account={account} row={row}/>
          {row.truncated && <p className="mt-4 text-sm">{t.truncated}</p>}
        </>}
      </>}
    </article>
  </div></>
}

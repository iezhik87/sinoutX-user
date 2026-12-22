import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarPlus, CheckSquare, FilePlus, FolderInput, Paperclip, Sparkles, X } from 'lucide-react'
import { calendarApi, pageApi, projectApi, taskApi, uploadApi, workspaceApi } from '@/api/client'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useLanguageStore } from '@/stores/languageStore'
import { useT } from '@/i18n'
import { projectDisplayName } from '@/lib/projectName'
import { browserTimeZone, localDateTime, savedDate } from '@/lib/planning'
import { attachmentFile, type Detail } from './MailActions'

const actions = { task: CheckSquare, event: CalendarPlus, page: FilePlus, file: Paperclip, agent: Sparkles }
type Action = keyof typeof actions
const input = 'block w-full min-w-0 mt-1 rounded-lg border border-slate-400/40 bg-transparent p-2 text-sm'
const surface = { background: 'var(--bg-elevated)', color: 'var(--text-primary)' }
const limits = { task: 20000, event: 2000, page: 200000, agent: 12000, file: 0 }
function doc(value: string) {
  return { type:'doc', content:value.split(/\r?\n/).map(text =>
    text ? { type:'paragraph', content:[{type:'text',text}] } : {type:'paragraph'}) }
}

export function MailTransfer({account,row}:{account:string,row:Detail}) {
  const workspace = useWorkspaceStore(s=>s.currentWorkspaceId)
  const mail = useT().mail
  const t = mail.transfer
  const language = useLanguageStore(s=>s.language)
  const qc = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const [active,setActive] = useState(false)
  const [action,setAction] = useState<Action>()
  const [target,setTarget] = useState('')
  const [title,setTitle] = useState('')
  const [text,setText] = useState('')
  const [file,setFile] = useState('')
  const [start,setStart] = useState('')
  const [end,setEnd] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [result,setResult] = useState<{url:string,name:string}>()
  const spaces = useQuery({queryKey:['workspaces'], queryFn:workspaceApi.list, enabled:active})
  const space = spaces.data?.find(w=>w.id===workspace)
  const projects = useQuery({queryKey:['projects',workspace], queryFn:()=>projectApi.listByWorkspace(workspace!),
    enabled:active && !!workspace && action!=='agent' && space?.memberRole!=='VIEWER'})
  const choices = space?.memberRole==='VIEWER' ? [] : (projects.data ?? []).filter(p =>
    p.workspaceId===workspace && p.status==='ACTIVE' && !p.isModule && !p.isSystem)
  const project = choices.find(p=>p.id===target)
  const selected = file ? row.attachments?.[Number(file)] : undefined
  const zone = browserTimeZone()
  const choose = (kind:Action) => {
    setAction(kind)
    setError('')
    setTarget('')
    setFile('')
    setStart('')
    setEnd('')
    setTitle((row.subject || mail.subject).slice(0,255))
    const source = [row.from,new Date(row.time).toLocaleString(language)].join(' · ')
    setText(kind==='agent'
      ? [t.draftPrompt,row.subject,row.body].filter(Boolean).join('\n\n')
      : kind==='page' ? source+'\n\n'+row.body : row.body)
  }
  function close() {
    dialog.current?.close()
    setActive(false)
    setAction(undefined)
    setText('')
    setError('')
  }
  async function submit(e:FormEvent) {
    e.preventDefault()
    if (busy || !workspace || !action || !space || workspace!==useWorkspaceStore.getState().currentWorkspaceId) return
    if (action!=='file' && text.length>limits[action]) return
    if (action==='agent') {
      if (!text.trim()) return
      close()
      document.dispatchEvent(new CustomEvent('ai:open',{detail:{prompt:text}}))
      return
    }
    if (!project || (action!=='file' && !title.trim())) return
    setBusy(true)
    setError('')
    try {
      const projectId = project.id
      const common = {projectId,title:title.trim()}
      let item: string
      if (action==='file') {
        if (!selected || selected.size>8*1024*1024) return
        const attachment = await attachmentFile(account,row.id,Number(file),selected.name)
        const uploaded = await uploadApi.upload(attachment,workspace,{projectId})
        item = 'f-'+uploaded.id
      } else if (action==='page') {
        const page = await pageApi.create({...common,content:doc(text)})
        item = 'p-'+page.id
      } else {
        const from = savedDate(start)
        const to = savedDate(end)
        if ((from && localDateTime(from)!==start) || (to && localDateTime(to)!==end) ||
          (action==='event' && (!from || (to && to<=from)))) {
          setError(t.invalidTime)
          return
        }
        if (action==='event') {
          await calendarApi.create({...common,description:text,startAt:from!,endAt:to ?? undefined,timeZone:zone})
          item = 'calendar'
        } else {
          const task = await taskApi.create({...common,description:text ? doc(text) : null,dueDate:from,timeZone:zone})
          item = 'tasks&taskId='+task.id
        }
      }
      const keys = action==='file' ? ['attachments','files'] : action==='page' ? ['pages','recent-pages'] :
        ['calendar-agenda','events','tasks','dashboard-tasks','dashboard-stats']
      for (const key of [...keys,'project','projects']) void qc.invalidateQueries({queryKey:[key]})
      setResult({url:'/projects/'+projectId+'?item='+item,name:project.name})
      close()
    } catch { setError(mail.failed) } finally { setBusy(false) }
  }
  if (!workspace) return null
  return <div className="mt-4 flex items-center flex-wrap gap-2 text-sm">
    <button className="btn-ghost inline-flex items-center gap-2" onClick={()=>{
      setResult(undefined)
      setActive(true)
      dialog.current?.showModal()
    }}><FolderInput size={16}/>{t.transfer}</button>
    {result && <span role="status">{t.created} · <Link className="underline" to={result.url}>{t.open} · {result.name}</Link></span>}
    <dialog ref={dialog} aria-labelledby="mail-transfer-title" style={surface}
      className="w-[min(94vw,560px)] m-auto rounded-2xl shadow-xl backdrop:bg-black/50 p-5"
      onCancel={e=>{e.preventDefault();if(!busy) close()}}>
      <header className="flex justify-between items-center mb-3 gap-3">
        <h2 id="mail-transfer-title" className="font-semibold text-base">{action?t[action]:t.transfer}</h2>
        <button disabled={busy} aria-label={mail.close} onClick={close}><X size={18}/></button>
      </header>
      {!action ? <div className="grid gap-1">
        <p className="truncate text-xs opacity-70 mb-2">{row.subject || mail.subject}</p>
        {(Object.keys(actions) as Action[]).map(kind=>{
          if (kind==='file' && !row.attachments?.length) return null
          const Icon = actions[kind]
          return <button key={kind} className="flex gap-3 items-center p-3 rounded-lg hover:bg-primary-500/10"
            onClick={()=>choose(kind)}><Icon size={17} className="text-primary-400"/>{t[kind]}</button>
        })}
      </div> : <form onSubmit={submit}>
        <fieldset disabled={busy} className="space-y-3 min-w-0 text-sm">
          <p className="text-xs opacity-75 break-words">{space?.name} · {action==='agent'?t.draftNote:t.visibility}</p>
          {action!=='agent' && <label className="block">{t.target}
            <select className={input} style={surface} value={target} onChange={e=>setTarget(e.target.value)} required>
              <option value="">{t.choose}</option>
              {choices.map(p=><option key={p.id} value={p.id}>{projectDisplayName(p,language)}</option>)}
            </select>
          </label>}
          {spaces.isError || (action!=='agent' && projects.isError) ? <p role="alert">{mail.failed}</p> :
            (!space || (action!=='agent' && !choices.length)) && <p className="text-xs">
              {spaces.isFetching || projects.isFetching ? mail.loading : t.missing}</p>}
          {action==='file' ? <>
            <label className="block">{t.result}
              <select className={input} style={surface} required value={file} onChange={e=>setFile(e.target.value)}>
                <option value="">{t.result}</option>
                {row.attachments?.map((f,i)=><option key={i} value={i} disabled={f.size>8*1024*1024}>{f.name} · {Math.ceil(f.size/1024)} KiB</option>)}
              </select>
            </label>
            {selected && <p className="break-all">{selected.name}</p>}
            {row.attachments?.some(f=>f.size>8*1024*1024) && <p>{mail.limit}</p>}
          </> : <>
            {action!=='agent' && <label className="block">{t.title}
              <input className={input} required value={title} maxLength={255} onChange={e=>setTitle(e.target.value)}/>
            </label>}
            {(action==='task'||action==='event') && <>
              <label className="block">{action==='task'?t.due:t.start} · {zone}
                <input type="datetime-local" className={input} required={action==='event'} value={start} onChange={e=>setStart(e.target.value)}/>
              </label>
              {action==='event' && <label className="block">{t.end}
                <input type="datetime-local" className={input} min={start} value={end} onChange={e=>setEnd(e.target.value)}/>
              </label>}
            </>}
            <label className="block">{t.preview}
              <textarea className={input+' min-h-32'} value={text} onChange={e=>setText(e.target.value)}/>
            </label>
            <p className="text-xs">{text.length} / {limits[action]} {text.length>limits[action] && t.tooLong} {row.truncated && mail.truncated}</p>
          </>}
          {error && <p role="alert">{error}</p>}
          <div className="flex justify-end gap-2 flex-wrap">
            <button className="btn-ghost" type="button" onClick={()=>{setAction(undefined);setError('')}}>{mail.back}</button>
            <button className="btn-primary" disabled={!space || (action!=='agent' && !project) ||
              (action==='file' ? !selected : text.length>limits[action] || (action==='agent' ? !text.trim() : !title.trim()))}>
              {busy?mail.saving:t[action]}
            </button>
          </div>
        </fieldset>
      </form>}
    </dialog>
  </div>
}

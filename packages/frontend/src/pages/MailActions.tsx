import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, Forward, Paperclip, Pencil, Reply, Send, X } from 'lucide-react'
import { api } from '@/api/client'
import { useT } from '@/i18n'
import { useLanguageStore } from '@/stores/languageStore'

export type Detail = {
  id:string, subject:string, from:string, to:string, time:number, body:string, truncated:boolean,
  messageId?:string, replyTo?:string, attachments?:{name:string,size:number}[]
}
type Content = { to:string, subject:string, text:string, inReplyTo?:string, files:{ name:string, data:string }[] }
type Ref = { subject?:string, to?:string, id:string, revision:number, locked:boolean, updatedAt:string }
const blank = ():Content => ({to:'', subject:'', text:'', files:[]})
const limit = 5 * 1024 * 1024
const refFor = (d:Ref) => ({draft:d.id, revision:d.revision})
const field = 'block w-full min-w-0 bg-transparent p-2 rounded-lg border border-slate-400/30 text-sm'
const post = async <T,>(path:string, data:object) => (await api.post<T>('/mail/'+path,data)).data

export async function attachmentFile(account:string, message:string, file:number, name:string) {
  const {data} = await post<{data:string}>('read',{account,message,file})
  const safeName = name.replace(/[/\\\x00-\x1f\u202a-\u202e]/g,'_').trim()
  const types:Record<string,string> = {
    pdf:'application/pdf', txt:'text/plain', csv:'text/csv',
    docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  }
  const ext = safeName.split('.').pop()?.toLowerCase() ?? ''
  return new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))],safeName || 'file',
    { type: Object.hasOwn(types,ext) ? types[ext] : 'application/octet-stream' })
}

export function AttachmentList({account,row}:{account:string,row:Detail}) {
  const t = useT().mail
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState(false)
  async function download(file:number,name:string) {
    setBusy(true)
    setError(false)
    try {
      const attachment = await attachmentFile(account,row.id,file,name)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(attachment.slice(0,attachment.size,'application/octet-stream'))
      link.download = attachment.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    } catch { setError(true) } finally { setBusy(false) }
  }
  if (!row.attachments?.length) return null
  return <div className="mt-4 space-y-2">
    {row.attachments.map((file,i) => <button key={i} disabled={busy || file.size>8*1024*1024}
      className="flex items-center gap-2 text-sm text-left break-all disabled:opacity-50" onClick={() => download(i,file.name)}>
      <Download size={15} className="shrink-0"/>{file.name} · {Math.ceil(file.size/1024)} KiB
    </button>)}
    {row.attachments.some(f=>f.size>8*1024*1024) && <p className="text-xs">{t.limit}</p>}
    {error && <p role="alert">{t.failed}</p>}
  </div>
}

function asFile(file:File):Promise<Content['files'][number]> {
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({name:file.name,data:String(reader.result).split(',')[1]})
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function MailActions({account,row,enable,refresh}:{
  account:{id:string,address:string,canSend:boolean}, row?:Detail, enable:()=>void, refresh:()=>void
}) {
  const t = useT().mail
  const lang = useLanguageStore(s=>s.language)
  const id = account.id
  const dialog = useRef<HTMLDialogElement>(null)
  const [mode,setMode] = useState<'compose'|'reply'|'forward'|'drafts'>('compose')
  const [mail,setMail] = useState<Content>(blank)
  const [current,setCurrent] = useState<Ref>()
  const [busy,setBusy] = useState(false)
  const [dirty,setDirty] = useState(false)
  const [notice,setNotice] = useState('')
  const [error,setError] = useState('')
  const drafts = useQuery({queryKey:['mail',id,'drafts'],enabled:mode==='drafts',retry:false,gcTime:0,
    queryFn:()=>post<Ref[]>('drafts',{account:id})})
  const locked = current?.locked
  useEffect(() => {
    const warn = (e:BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    if (dirty) window.addEventListener('beforeunload',warn)
    return () => window.removeEventListener('beforeunload',warn)
  },[dirty])
  function close(force=false) {
    if (!force && (busy || (dirty && !window.confirm(t.confirmClose)))) return
    dialog.current?.close()
    setDirty(false)
    setMode('compose')
    setMail(blank())
    setCurrent(undefined)
    setError('')
  }
  function start(action:typeof mode) {
    setMode(action)
    setNotice('')
    setError('')
    const initial = blank()
    if (row && (action==='reply'||action==='forward')) {
      const reply = action==='reply'
      initial.subject = ((reply?'Re: ':'Fwd: ')+row.subject).slice(0,500)
      initial.text = '\n\n— '+row.from+' · '+new Date(row.time).toLocaleString(lang)+' —\n'+row.body
      if (reply) {
        const sender = row.replyTo || row.from
        initial.to = (sender.match(/<([^<>]+)>/)?.[1] || sender).trim()
        if (/^<[^<>\s]+@[^<>\s]+>$/.test(row.messageId || '') && row.messageId!.length<=250) initial.inReplyTo = row.messageId
      }
    }
    setMail(initial)
    dialog.current?.showModal()
  }
  function change(delta:Partial<Content>) {
    setMail(old=>({...old,...delta}))
    setDirty(true)
    setError('')
  }
  async function edit(d:Ref,remove=false) {
    if (remove && !window.confirm(t.confirmDelete)) return
    setBusy(true)
    setError('')
    try {
      const input = {account:id,...refFor(d)}
      if (remove) {
        await post('draft/delete',input)
        await drafts.refetch()
      } else {
        const result = await post<{content:Content,locked:boolean}>('draft/open',input)
        setCurrent({...d,locked:result.locked})
        setMail(result.content)
        setMode('compose')
      }
    } catch { setError(t.changed); void drafts.refetch() } finally { setBusy(false) }
  }
  async function attach(files:File[]) {
    if (mail.files.length+files.length>10 || files.reduce((n,f)=>n+f.size,0)+mail.files.reduce((n,f)=>n+atob(f.data).length,0)>limit) {
      setError(t.limit)
      return
    }
    setBusy(true)
    try { change({files:[...mail.files,...await Promise.all(files.map(asFile))]}) }
    catch { setError(t.failed) } finally { setBusy(false) }
  }
  async function commit(send:boolean) {
    if (busy || locked) return
    const content = {...mail,to:mail.to.trim()}
    if (send) {
      if (!/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(content.to) || (!content.text.trim() && !content.files.length)) {
        setError(t.invalidRecipient)
        return
      }
      if (!window.confirm([t.confirmSend,account.address+' → '+content.to,content.subject || t.subject,
        ...content.files.map(f=>f.name)].join('\n'))) return
    }
    setBusy(true)
    setError('')
    let submitting = false
    try {
      const saved = await post<Ref>('draft/save',{account:id,item:current && refFor(current),content})
      setCurrent(saved)
      setDirty(false)
      if (send) {
        submitting = true
        await post('send',{account:id,...refFor(saved),confirm:true,confirmTo:content.to})
        setNotice(t.sent)
        refresh()
      } else setNotice(t.saved)
      close(true)
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      if (code==='draft_changed') setError(t.changed)
      else if (code==='draft_limit') setError(t.draftLimit)
      else if (code==='invalid_recipient') setError(t.invalidRecipient)
      else if (submitting && !['mail_unavailable','mail_readonly'].includes(code)) {
        setCurrent(c=>c && {...c,locked:true})
      } else setError(t.failed)
    } finally { setBusy(false) }
  }

  return <>
    <div className="flex flex-wrap gap-2 items-center px-3 py-2 text-sm">
      <button className="btn-primary inline-flex gap-2 items-center" onClick={()=>start('compose')}><Pencil size={14}/>{t.compose}</button>
      <button className="btn-ghost" onClick={()=>start('drafts')}>{t.drafts}</button>
      {row && <>
        <button className="btn-ghost inline-flex gap-1 items-center" onClick={()=>start('reply')}><Reply size={15}/>{t.reply}</button>
        <button className="btn-ghost inline-flex gap-1 items-center" onClick={()=>start('forward')}><Forward size={15}/>{t.forward}</button>
      </>}
      {!account.canSend && <button className="btn-ghost" onClick={enable}>{t.enable}</button>}
      <span role="status">{notice}</span>
    </div>
    <dialog ref={dialog} aria-labelledby="composer-title" onCancel={e=>{e.preventDefault();close()}}
      className="w-[min(94vw,680px)] m-auto rounded-2xl shadow-xl backdrop:bg-black/50 p-4 md:p-6"
      style={{background:'var(--bg-elevated)',color:'var(--text-primary)'}}>
      <header className="flex justify-between items-center gap-2 mb-3">
        <h2 id="composer-title" className="font-semibold">{t[mode]}</h2>
        <button disabled={busy} aria-label={t.close} onClick={()=>close()}><X size={20}/></button>
      </header>
      <p className="text-xs opacity-75 mb-3 break-all">{account.address}</p>
      {mode==='drafts' ? <>
        {drafts.isPending ? t.loading : drafts.isError ? t.failed : !drafts.data.length ? t.empty :
          drafts.data.map(d=><div key={d.id} className="flex gap-2 items-center justify-between my-3 text-sm">
            <button disabled={busy} className="min-w-0 text-left" onClick={()=>edit(d)}><span className="block truncate font-semibold">{d.subject || t.subject}</span><span className="block truncate">{d.to}</span>{new Date(d.updatedAt).toLocaleString(lang)}{d.locked?' ⚠':''}</button>
            <button disabled={busy} className="btn-ghost" onClick={()=>edit(d,true)}>{t.remove}</button>
          </div>)}
      </> : <>
        <fieldset disabled={busy || locked} className="space-y-3 min-w-0">
          <input className={field} aria-label={t.to} placeholder={t.to} value={mail.to} maxLength={500} onChange={e=>change({to:e.target.value})}/>
          <input className={field} aria-label={t.topic} placeholder={t.topic} value={mail.subject} maxLength={500} onChange={e=>change({subject:e.target.value})}/>
          <textarea className={field+' min-h-[24vh]'} aria-label={t.body} placeholder={t.body} maxLength={250000} value={mail.text} onChange={e=>change({text:e.target.value})}/>
          {mode==='forward' && <p className="text-xs">{t.filesNote}</p>}
          <label className="inline-flex gap-2 items-center cursor-pointer text-sm">
            <Paperclip size={15}/>{t.attach}
            <input type="file" multiple className="sr-only" onChange={e=>{void attach(Array.from(e.target.files??[]));e.target.value=''}}/>
          </label>
          <p className="text-xs opacity-70">{t.limit}</p>
          {mail.files.map((f,i)=><button className="block text-sm break-all" key={i} onClick={()=>change({files:mail.files.filter((_,j)=>j!==i)})}>
            {f.name} × {t.remove}
          </button>)}
          {!account.canSend && <p className="text-xs">{t.allow}</p>}
          <div className="flex gap-2 flex-wrap justify-end">
            <button className="btn-ghost" onClick={()=>commit(false)}>{t.save}</button>
            <button className="btn-primary inline-flex gap-2 items-center" disabled={!account.canSend} onClick={()=>commit(true)}><Send size={15}/>{t.send}</button>
          </div>
        </fieldset>
        {locked && <p role="alert" className="text-sm mt-3">{t.uncertain}</p>}
      </>}
      {busy && <p role="status">{t.saving}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-500">{error}</p>}
    </dialog>
  </>
}

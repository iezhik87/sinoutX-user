import {OfficeChanges} from '@/components/ai/OfficeChanges'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, History, Pencil, Sparkles, X, Maximize2, Minimize2, RotateCcw } from 'lucide-react'
import { api } from '@/api/client'
import { ViewerContent } from '@/components/sources/FileViewer'
import { useLanguageStore } from '@/stores/languageStore'
import type { ProjectFile } from '@/lib/projectTree'

type Editor = { destroyEditor: () => void }
type OfficeApi = { DocEditor: new (id:string, config:object) => Editor }
type Session = {base:string;settings:{document:{key:string}}}
type Versions = {key:string;versions:Array<{id:string;createdAt:string;size:number}>}
let sdk:Promise<OfficeApi>|undefined

function loadSdk(base:string) {
  if (!sdk) sdk=new Promise<OfficeApi>((resolve,reject)=>{
    const script=document.createElement('script')
    script.src=base+'/web-apps/apps/api/documents/api.js'
    script.onload=()=>{
      const office=(window as Window & {DocsAPI?:OfficeApi}).DocsAPI
      if (office) resolve(office)
      else reject(new Error('Missing ONLYOFFICE API'))
    }
    script.onerror=()=>reject(new Error('ONLYOFFICE unavailable'))
    document.head.appendChild(script)
  }).catch(err=>{sdk=undefined;throw err})
  return sdk
}

export function OfficeFile({file,writable}:{file:ProjectFile;writable:boolean}) {
  const lang=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>lang==='en'?en:lang==='be'?be:ru
  const [agent,setAgent]=useState(false)
  const [instruction,setInstruction]=useState('')
  const [busy,setBusy]=useState(false)
  const [editing,setEditing]=useState(writable)
  const [versions,setVersions]=useState(false)
  const [error,setError]=useState(false)
  const [pending,setPending]=useState('')
  const [ready,setReady]=useState(false)
  const panel=useRef<HTMLDivElement>(null)
  const [full,setFull]=useState(false)
  const [restoring,setRestoring]=useState(false)
  const [notice,setNotice]=useState('')
  useEffect(()=>{
    const sync=()=>setFull(document.fullscreenElement===panel.current)
    document.addEventListener('fullscreenchange',sync)
    return ()=>document.removeEventListener('fullscreenchange',sync)
  },[])
  const host=useRef<HTMLDivElement>(null)
  const dirty=useRef('')
  const qc=useQueryClient()
  const history=useQuery({queryKey:['office-history',file.id],
    queryFn:()=>api.get<Versions>('/office/history/'+file.id).then(r=>r.data),
    refetchInterval:pending?2500:false,staleTime:0,retry:false})
  useEffect(()=>{
    if (pending && history.data && history.data.key!==pending) {
      setPending('')
      void qc.invalidateQueries({queryKey:['attachments']})
    }
  },[pending,history.data,qc])

  useEffect(()=>{
    if (!pending) return
    const timer=setTimeout(()=>{setPending('');setError(true)},60000)
    return ()=>clearTimeout(timer)
  },[pending])
  useEffect(()=>{
    if (!editing || !host.current || !writable) return
    const container=host.current
    let alive=true
    let editor:Editor|undefined
    const mount=document.createElement('div')
    mount.id='office-'+file.id
    container.appendChild(mount)
    void api.post<Session>('/office/session/'+file.id,{lang}).then(async ({data})=>{
      if(!alive)return
      const office=await loadSdk(data.base)
      if(!alive)return
      editor=new office.DocEditor(mount.id,{...data.settings,events:{
        onDocumentReady:()=>{if(alive)setReady(true)},
        onDocumentStateChange:(event:{data:boolean})=>{if(alive && event.data)dirty.current=data.settings.document.key},
        onError:()=>{if(alive)setError(true)},
      }})
    }).catch(()=>{if(alive){setEditing(false);setError(true)}})
    return ()=>{alive=false;editor?.destroyEditor();container.replaceChildren()}
  },[editing,file.id,lang,writable])
  useEffect(()=>{if(!writable)setEditing(false)},[writable])

  async function restore(versionId:string) {
    if (!history.data || pending || restoring || !writable || editing) return
    if (!window.confirm(l('Восстановить эту версию? Текущий файл останется в истории.',
      'Restore this version? The current file will remain in history.',
      'Аднавіць гэтую версію? Цяперашні файл застанецца ў гісторыі.')))return
    setRestoring(true)
    setNotice('')
    try{
      await api.post('/office/restore/'+file.id,{versionId,key:history.data.key})
      setNotice(l('Версия восстановлена','Version restored','Версія адноўлена'))
      void qc.invalidateQueries({queryKey:['attachments']})
    }catch(e){
      const code=(e as {response?:{status:number}}).response?.status
      setNotice(code===409?l('Файл изменился. Проверьте историю.','File changed. Review history.','Файл змяніўся. Праверце гісторыю.')
        :code===413?l('Недостаточно места или файл слишком большой','Storage limit exceeded or file too large','Недастаткова месца або файл завялікі')
        :l('Не удалось восстановить версию','Restore failed','Не ўдалося аднавіць версію'))
    }finally{
      await history.refetch()
      setRestoring(false)
    }
  }

  async function download(version:string) {
    try {
      const {data}=await api.get<Blob>('/office/version/'+version,{responseType:'blob'})
      const link=document.createElement('a')
      link.href=URL.createObjectURL(data)
      link.download=file.filename
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    }catch{setError(true)}
  }
  return <div ref={panel} className="ps-office flex flex-1 flex-col min-h-0">
    <div className="flex gap-2 flex-wrap p-2 items-center">
      {writable && <button className="btn-ghost text-xs" disabled={restoring||!!pending||busy} onClick={()=>{
        setAgent(false)
        setNotice('')
        if(editing){
          if(dirty.current)setPending(dirty.current)
          else setTimeout(()=>void qc.invalidateQueries({queryKey:['office-history',file.id]}),12000)
        }
        dirty.current=''
        setVersions(false);setError(false);setReady(false);setEditing(!editing)
      }}>{editing?<X size={15}/>:<Pencil size={15}/>}
        {editing?l('Закрыть редактор','Close editor','Закрыць рэдактар'):l('Изменить','Edit','Змяніць')+' · ONLYOFFICE'}
      </button>}
      {writable&&/\.(docx|xlsx)$/i.test(file.filename)&&<button className="btn-ghost text-xs"
        disabled={busy||restoring||!!pending} onClick={()=>{
          if(editing){
            if(dirty.current)setPending(dirty.current)
            dirty.current=''
            setEditing(false);setReady(false)
          }
          setNotice('');setVersions(false);setAgent(!agent)
          void history.refetch()
        }}><Sparkles size={15}/>{agent?l('Закрыть правки','Close edits','Закрыць праўкі'):l('Правки с ИИ','AI edits','Праўкі з ШІ')}</button>}
      {!editing&&!agent&&<button className="btn-ghost text-xs" onClick={()=>{setVersions(!versions);void history.refetch()}}>
        <History size={15}/>{l('Версии','Versions','Версіі')} · {history.data?.versions.length??0}</button>}
      {notice&&<small role="status">{notice}</small>}
      {document.fullscreenEnabled&&<button className="btn-ghost text-xs ml-auto" onClick={()=>{
        const task=full?document.exitFullscreen():panel.current?.requestFullscreen()
        void task?.catch(()=>setNotice(l('Полный экран недоступен','Fullscreen unavailable','Поўны экран недаступны')))
      }}>{full?<Minimize2 size={15}/>:<Maximize2 size={15}/>}
        {full?l('Свернуть','Exit fullscreen','Згарнуць'):l('На весь экран','Fullscreen','На ўвесь экран')}</button>}
      {editing&&!ready&&!error&&<small>ONLYOFFICE…</small>}
      {pending&&!editing&&<small role="status">{l('Ждём версию от редактора','Waiting for the editor to save','Чакаем версію ад рэдактара')}</small>}
      {(error||history.isError)&&<small role="alert">{l('Ошибка подключения к документу','Document connection failed','Памылка злучэння з дакументам')}</small>}
    </div>
    {agent&&writable&&!editing&&!pending&&!error&&<OfficeChanges fileId={file.id}
      instruction={instruction} setInstruction={setInstruction} busy={busy} setBusy={setBusy}
      onSaved={message=>{setAgent(false);setInstruction('');setNotice(message)}}/>}
    {versions&&<div className="max-h-40 overflow-auto">
      {history.data?.versions.length===0&&<small className="p-2">{l('Пока нет предыдущих версий','No previous versions','Пакуль няма папярэдніх версій')}</small>}
      {history.data?.versions.map(v=><div key={v.id} className="flex flex-wrap items-center justify-between px-2"><button className="btn-ghost text-xs" onClick={()=>download(v.id)}>
        <Download size={13}/>{new Date(v.createdAt).toLocaleString(lang)} · {Math.ceil(v.size/1024)} KB</button>
        {writable&&<button disabled={restoring||!!pending||history.isFetching} className="btn-ghost text-xs" onClick={()=>restore(v.id)}>
          <RotateCcw size={14}/>{l('Восстановить','Restore','Аднавіць')}</button>}
      </div>)}
    </div>}
    {editing?<div key="editor" ref={host} className="flex-1 min-h-0"/>:<div key="preview" className="flex-1 min-h-0 overflow-auto">
      <ViewerContent key={history.data?.key??file.id} file={file}/>
    </div>}
  </div>
}

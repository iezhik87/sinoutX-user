import {useState,useRef,useEffect} from 'react'
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query'
import {ArchiveRestore,Files,FolderKanban,FileText,Trash2,Copy,Loader2} from 'lucide-react'
import {api,uploadApi} from '@/api/client'
import type {StoredFile} from '@/lib/fileIndex'
import {useLanguageStore} from '@/stores/languageStore'
import {useBillingStore} from '@/stores/billingStore'
import {Modal} from '@/components/common/Modal'
import {FileViewer} from '@/components/sources/FileViewer'
import {formatBytes} from './FilesPage'

type Entry={id:string;kind:'project'|'page'|'file';title:string;deletedAt:string;projectId?:string;projectName?:string}
type Usage={historyBytes:number;trashBytes:number;items:Entry[]}
type Props={workspace:string;files:StoredFile[];location:(id:string)=>string;close:()=>void;initial:'trash'|'scan'}
export function StoragePanel({workspace,files,location,close,initial}:Props){
  const lang=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>lang==='en'?en:lang==='be'?be:ru
  const qc=useQueryClient()
  const frozen=useBillingStore(s=>s.frozen)
  const root='/workspaces/'+workspace
  const [view,setView]=useState(initial)
  const [preview,setPreview]=useState<StoredFile>()
  const [groups,setGroups]=useState<string[][]>()
  const [progress,setProgress]=useState('')
  const [failed,setFailed]=useState(0)
  const abort=useRef<AbortController>()
  useEffect(()=>()=>abort.current?.abort(),[])
  const usage=useQuery({queryKey:['attachments','trash',workspace],queryFn:()=>api.get<Usage>(root+'/trash').then(r=>r.data)})
  const change=useMutation({
    mutationFn:async(item:Entry|StoredFile)=>{
      if('kind' in item){
        const path=item.kind==='page'?'/projects/'+item.projectId+'/deleted-pages/'+item.id:root+'/trash/'+item.kind+'/'+item.id
        await api.post(path+'/restore',{})
      }else await uploadApi.delete(item.id)
      setGroups(undefined)
    },
    onSuccess:()=>Promise.all(['attachments','projects','project','pages','recent-pages','calendar-agenda','tasks','dashboard-stats','notes','search'].map(k=>qc.invalidateQueries({queryKey:[k]})))
  })
  async function scan(){
    const counts=new Map<number,number>()
    for(const f of files)counts.set(f.size,(counts.get(f.size)??0)+1)
    const candidates=files.filter(f=>counts.get(f.size)!>1)
    const hashes=new Map<string,string[]>()
    const controller=new AbortController()
    abort.current=controller
    setGroups(undefined)
    setFailed(0)
    for(const [i,file] of candidates.entries()){
      if(controller.signal.aborted)break
      setProgress((i+1)+' / '+candidates.length)
      try{
        const {data}=await api.get<{sha256:string;size:number}>(root+'/file-digest/'+file.id,{signal:controller.signal})
        if(data.size!==file.size||!/^[a-f0-9]{64}$/.test(data.sha256))throw new Error()
        const ids=hashes.get(data.sha256)??[]
        ids.push(file.id)
        hashes.set(data.sha256,ids)
      }catch{if(!controller.signal.aborted)setFailed(n=>n+1)}
    }
    if(!controller.signal.aborted)setGroups([...hashes.values()].filter(ids=>ids.length>1))
    setProgress('')
  }
  const labels={file:l('Файл','File','Файл'),project:l('Проект','Project','Праект'),page:l('Страница','Page','Старонка')}
  const trash=l('Корзина','Trash','Кошык')
  const scanTitle=l('Дубли по содержимому','Identical files','Аднолькавыя файлы')
  const bars=[
    [l('Файлы','Files','Файлы'),files.reduce((n,f)=>n+f.size,0),'#8063e8'],
    [l('Версии','Versions','Версіі'),usage.data?.historyBytes??0,'#15a4a1'],
    [trash,usage.data?.trashBytes??0,'#ec825a'],
  ] as const
  const sum=bars.reduce((n,b)=>n+b[1],0)
  const locked=frozen||change.isPending
  const rows=new Map(files.map(f=>[f.id,f]))
  return <>
    <Modal open onClose={()=>{if(!preview)close()}} title={l('Хранилище','Storage','Сховішча')} className="max-w-2xl">
      <div className="space-y-4 text-sm">
        {usage.data&&<section>
          <strong className="text-2xl">{formatBytes(sum)}</strong>
          <div className="flex rounded-full overflow-hidden h-3 my-3 bg-slate-500/10">{bars.map(([name,value,color])=>
            <div key={name} style={{background:color,width:(sum?100*value/sum:0)+'%'}}/>)}</div>
          <div className="flex flex-wrap gap-3 text-xs">{bars.map(([name,value,color])=><span key={name}>
            <i className="inline-block w-2 h-2 rounded-full mr-1" style={{background:color}}/>{name} · {formatBytes(value)}</span>)}</div>
        </section>}
        <div className="flex flex-wrap gap-1">
          <button className={view==='trash'?'btn-primary':'btn-ghost'} onClick={()=>setView('trash')}><Trash2 size={15}/>{trash} · {usage.data?.items?.length??0}</button>
          <button className={view==='scan'?'btn-primary':'btn-ghost'} onClick={()=>setView('scan')}><Copy size={15}/>{scanTitle}</button>
        </div>
        {change.isError&&<p role="alert">{l('Не удалось изменить данные. Если проект удалён, сначала восстановите его.','Change failed. Restore the parent project first if deleted.','Калі праект выдалены, спачатку аднавіце яго.')}</p>}
        {view==='trash'?<>
          <p>{l('Восстановление доступно 30 дней. Публичные ссылки на страницы останутся выключены.','Restore within 30 days. Public page links stay disabled.','Аднавіць можна цягам 30 дзён. Публічныя спасылкі застануцца выключанымі.')}</p>
          {usage.isError?<button className="btn-ghost" onClick={()=>void usage.refetch()}>{l('Повторить загрузку','Retry','Паўтарыць')}</button>:usage.isLoading?'…':!usage.data?.items?.length?l('Корзина пуста','Trash is empty','Кошык пусты'):
            usage.data.items.map(item=>{
              const Icon={file:Files,project:FolderKanban,page:FileText}[item.kind]
              return <div className="flex gap-3 items-center" key={item.kind+item.id}>
                <Icon size={18} className="shrink-0"/>
                <div className="min-w-0 flex-1"><div className="truncate" title={item.title}>{item.title}</div>
                  <small>{item.projectName??labels[item.kind]} · {new Date(item.deletedAt).toLocaleString(lang)}</small></div>
                <button className="btn-ghost" disabled={locked} onClick={()=>change.mutate(item)}><ArchiveRestore size={15}/>{l('Восстановить','Restore','Аднавіць')}</button>
              </div>
            })}
        </>:<>
          <p>{l('Проверим SHA-256 файлов одинакового размера, даже если имена отличаются. Удаление вручную.','Compare SHA-256 for same-sized files, including renamed copies. Manual removal only.','Праверым SHA-256 файлаў аднаго памеру. Выдаленне ўручную.')}</p>
          {progress?<button className="btn-ghost" onClick={()=>abort.current?.abort()}><Loader2 className="animate-spin" size={16}/>{progress} · {l('Стоп','Stop','Спыніць')}</button>:
            <button className="btn-primary" disabled={change.isPending} onClick={()=>void scan()}>{l('Проверить содержимое','Check contents','Праверыць змесціва')}</button>}
          {!!failed&&<p role="alert">{l('Не проверено','Unchecked','Не праверана')} · {failed}</p>}
          {groups?.length===0&&!failed&&<p>{l('Совпадений нет','No matches','Супадзенняў няма')}</p>}
          {groups?.map(ids=>{
            const items=ids.map(id=>rows.get(id)).filter((f):f is StoredFile=>!!f)
            return items.length>1&&<section className="rounded-xl p-3 bg-slate-500/10" key={ids[0]}>
              <strong>{items.length} × {formatBytes(items[0].size)}</strong>
              {items.map(file=><div className="flex gap-2 items-center" key={file.id}>
                <button className="flex-1 truncate text-left py-2" onClick={()=>setPreview(file)}>{file.filename}<br/><small>{location(file.id)}</small></button>
                <button className="btn-ghost" disabled={locked} title={trash} onClick={()=>{
                  if(confirm(l('Переместить в корзину?','Move to trash?','Перамясціць у кошык?')+'\n'+location(file.id)+' / '+file.filename))change.mutate(file)
                }}><Trash2 size={16}/></button>
              </div>)}
            </section>
          })}
        </>}
      </div>
    </Modal>
    {preview&&<FileViewer file={preview} onClose={()=>setPreview(undefined)}/>}
  </>
}

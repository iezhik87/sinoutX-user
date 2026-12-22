import {useState} from 'react'
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query'
import {Download,Upload,RotateCcw} from 'lucide-react'
import {api} from '@/api/client'
import {Modal} from '@/components/common/Modal'
import type {StoredFile} from '@/lib/fileIndex'
import {formatBytes} from './FilesPage'
import {useLanguageStore} from '@/stores/languageStore'

type History={key:string;editable:boolean;versions:{id:string;createdAt:string;size:number}[]}
export function FileVersions({file,canEdit,close}:{file:StoredFile;canEdit:boolean;close:()=>void}){
  const lang=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>lang==='en'?en:lang==='be'?be:ru
  const root='/attachments/'+file.id+'/versions'
  const qc=useQueryClient()
  const [failed,setFailed]=useState(false)
  const history=useQuery({queryKey:['attachments','versions',file.id],queryFn:()=>api.get<History>(root).then(r=>r.data)})
  const change=useMutation({
    mutationFn:async(source:File|string)=>{
      const params={key:history.data!.key}
      if(typeof source==='string')await api.post(root,{}, {params:{...params,version:source}})
      else{
        const data=new FormData()
        data.append('file',source)
        await api.post(root,data,{params,headers:{'Content-Type':'multipart/form-data'}})
      }
    },
    onSettled:()=>Promise.all(['attachments','office-history','project'].map(k=>qc.invalidateQueries({queryKey:[k]})))
  })
  const writable=canEdit&&history.data?.editable
  async function download(id:string){
    setFailed(false)
    try{
      const {data}=await api.get<Blob>(root+'/'+id,{responseType:'blob'})
      const a=document.createElement('a')
      a.href=URL.createObjectURL(data)
      a.download=file.filename
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    }catch{setFailed(true)}
  }
  return <Modal open title={l('Версии','Versions','Версіі')} onClose={close}>
    <div className="space-y-3 text-sm">
      <strong className="block truncate">{file.filename} · {formatBytes(file.size)}</strong>
      {history.isLoading?'…':writable?<label className="btn-primary cursor-pointer">
        <Upload size={15}/>{l('Загрузить новую версию','Upload new version','Загрузіць новую версію')}
        <input type="file" hidden disabled={change.isPending||history.isFetching} onChange={e=>{
          const selected=e.target.files?.[0]
          e.target.value=''
          if(selected&&confirm(l('Заменить файл и сохранить текущую версию?','Replace and keep current version?','Замяніць і захаваць бягучую версію?')+'\n'+selected.name))change.mutate(selected)
        }}/>
      </label>:null}
      {writable&&<small className="block">{l('Выберите файл того же формата. Имя и ссылки сохранятся.','Choose the same format. Name and links stay unchanged.','Выберыце той жа фармат. Назва і спасылкі застануцца.')}</small>}
      {!writable&&file.projectId&&/\.(docx|xlsx|pptx)$/i.test(file.filename)&&<p>{l('Для редактирования откройте документ в проекте.','Open the document in its project to edit.','Для рэдагавання адкрыйце дакумент у праекце.')}</p>}
      {(history.isError||failed||change.isError)&&<p role="alert">{l('Операция не выполнена. Проверьте формат, доступное место и версию.','Operation failed. Check format, storage and version.','Праверце фармат, месца і версію.')}</p>}
      {history.data?.versions.length===0&&<p>{l('Нет предыдущих версий','No previous versions','Няма папярэдніх версій')}</p>}
      {history.data?.versions.map(v=><div className="flex items-center gap-2" key={v.id}>
        <button className="btn-ghost" onClick={()=>void download(v.id)}><Download size={15}/>{new Date(v.createdAt).toLocaleString(lang)} · {formatBytes(v.size)}</button>
        {writable&&<button className="btn-ghost" disabled={change.isPending||history.isFetching} onClick={()=>{
          if(confirm(l('Вернуть эту версию? Текущая останется в истории.','Restore this version? The current version stays in history.','Вярнуць версію? Бягучая застанецца ў гісторыі.')))change.mutate(v.id)
        }}><RotateCcw size={15}/>{l('Вернуть','Restore','Вярнуць')}</button>}
      </div>)}
    </div>
  </Modal>
}

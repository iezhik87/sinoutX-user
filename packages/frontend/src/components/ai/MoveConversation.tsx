import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { aiConversationApi, projectApi } from '@/api/client'
import { Modal } from '@/components/common/Modal'
import { useLanguageStore } from '@/stores/languageStore'

export function MoveConversation({ workspaceId, id, onClose }: {
  workspaceId:string; id:string; onClose:()=>void
}) {
  const language=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
  const navigate=useNavigate()
  const qc=useQueryClient()
  const [target,setTarget]=useState('')
  const [name,setName]=useState('')
  const [busy,setBusy]=useState(false)
  const [failed,setFailed]=useState(false)
  const {data=[],isError}=useQuery({
    queryKey:['projects',workspaceId,'chat-targets'],
    queryFn:()=>projectApi.listByWorkspace(workspaceId),
  })
  const projects=data.filter(p=>!p.isModule&&!p.isSystem&&p.status!=='ARCHIVED')
  const title=l('Перенести в проект','Move to project','Перанесці ў праект')
  async function move(){
    if(busy||(!target&&!name.trim()))return
    setBusy(true)
    setFailed(false)
    try{
      let projectId=target
      if(!projectId){
        const project=await projectApi.create({workspaceId,name:name.trim()})
        projectId=project.id
        setTarget(projectId)
        void qc.invalidateQueries({queryKey:['projects']})
      }
      await aiConversationApi.move(id,workspaceId,projectId)
      void qc.invalidateQueries({queryKey:['ai-conversations']})
      navigate('/projects/'+projectId+'?item=chat')
    }catch{
      setFailed(true)
      setBusy(false)
    }
  }
  return <Modal open title={title} onClose={()=>{if(!busy)onClose()}} className="max-w-md">
    <form className="space-y-4" onSubmit={e=>{e.preventDefault();void move()}}>
      <p className="text-sm text-slate-400">{l(
        'Вся переписка перейдёт в историю проекта и исчезнет из общего чата.',
        'The entire conversation will move from general history to the project.',
        'Уся перапіска пяройдзе з агульнай гісторыі ў праект.')}</p>
      <select className="input w-full" aria-label={title} disabled={busy} value={target} onChange={e=>setTarget(e.target.value)}>
        <option value="">{l('Новый проект','New project','Новы праект')}</option>
        {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {!target&&<input className="input w-full" placeholder={l('Название проекта','Project name','Назва праекта')}
        value={name} onChange={e=>setName(e.target.value)} disabled={busy} maxLength={100} required/>}
      {isError&&<p role="alert">{l('Не удалось загрузить проекты','Cannot load projects','Не ўдалося загрузіць праекты')}</p>}
      {failed&&<p role="alert">{l('Не удалось перенести чат. Проверьте историю.','Move failed. Check history.','Не ўдалося перанесці чат. Праверце гісторыю.')}</p>}
      <button type="submit" className="btn-primary" disabled={busy||(!target&&!name.trim())}>{target?title:l('Создать и перенести','Create and move','Стварыць і перанесці')}</button>
    </form>
  </Modal>
}

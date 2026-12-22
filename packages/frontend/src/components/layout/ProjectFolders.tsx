import {createPortal} from 'react-dom'
import {useState,type DragEvent,type ReactNode} from 'react'
import {ChevronDown,Ellipsis,Folder,FolderPlus,Pin,PinOff,X} from 'lucide-react'
import {projectTones,useProjectLayout} from '@/lib/projectLayout'
import {useLanguageStore} from '@/stores/languageStore'
import type {Project} from '@/api/client'
import {Modal} from '@/components/common/Modal'
import {useT} from '@/i18n'
import './projectFolders.css'

export function ProjectFolders({projects,render}:{projects:Project[];render:(p:Project)=>ReactNode}){
  const {layout,save,pinned,pin}=useProjectLayout()
  const lang=useLanguageStore(s=>s.language),t=useT()
  const l=(ru:string,en:string,be:string)=>lang==='en'?en:lang==='be'?be:ru
  const [dialog,setDialog]=useState<{project?:Project;folder?:string}>()
  const [value,setValue]=useState('')
  const [over,setOver]=useState('')
  const [drag,setDrag]=useState('')
  const {order,folders,items}=layout
  const rank=(id:string)=>order.includes(id)?order.indexOf(id):order.length
  const sorted=projects.slice().sort((a,b)=>rank(a.id)-rank(b.id))
  const group=(id:string)=>items[id]?.group||''
  function move(id:string,to:string,before?:string){
    if(!projects.some(p=>p.id===id)||id===before)return
    const ids=sorted.map(p=>p.id).filter(k=>k!==id)
    ids.splice(before?ids.indexOf(before):ids.length,0,id)
    save({items:{...items,[id]:{...items[id],group:to}},order:ids})
  }
  function drop(to:string,id?:string){
    const key=id||'folder:'+to
    return {'data-over':over===key,onDragOver:(e:DragEvent)=>{if(drag){e.preventDefault();setOver(key)}},
      onDrop:(e:DragEvent)=>{if(drag){e.preventDefault();move(drag,to,id);if(pinned.includes(drag))pin(drag);setOver('');setDrag('')}}}
  }
  const tools=l('Настроить','Organize','Наладзіць')
  function row(p:Project){
    return <div className="pf-row" key={p.id} {...(pinned.includes(p.id)?{}:drop(group(p.id),p.id))} draggable
      onDragStart={e=>{e.dataTransfer.setData('text/plain',p.name);setDrag(p.id)}}
      onDragEnd={()=>{setDrag('');setOver('')}}>
      {render(p)}
      <button className="pf-edit" aria-label={tools+' · '+p.name} onClick={()=>setDialog({project:p})}><Ellipsis size={15}/></button>
    </div>
  }
  const project=dialog?.project
  const add=l('Новая папка','New folder','Новая папка')
  const fav=pinned.flatMap(id=>projects.find(p=>p.id===id)??[])
  return <div className="pf-list">
    {!!fav.length&&<><div className="pf-label"><Pin size={12}/>{l('Закреплено','Pinned','Замацавана')}</div>{fav.map(row)}</>}
    {drag&&<div className="pf-label" {...drop('')}>{l('Без папки','No folder','Без папкі')}</div>}
    {folders.map(folder=><details key={folder} open className="pf-folder">
      <summary {...drop(folder)}><ChevronDown size={13}/><Folder size={15}/><span>{folder}</span>
        <button aria-label={tools+' · '+folder} onClick={e=>{e.preventDefault();setValue(folder);setDialog({folder})}}><Ellipsis size={15}/></button>
      </summary>
      {sorted.filter(p=>group(p.id)===folder&&!pinned.includes(p.id)).map(row)}
    </details>)}
    {sorted.filter(p=>!folders.includes(group(p.id))&&!pinned.includes(p.id)).map(row)}
    <button className="pf-label" onClick={()=>{setValue('');setDialog({})}}><FolderPlus size={14}/>{add}</button>
    {dialog&&createPortal(<Modal open onClose={()=>setDialog(undefined)} title={project?.name||dialog.folder||add} className="max-w-sm">
      {project?<div className="space-y-4">
        <button className="btn-ghost" onClick={()=>pin(project.id)}>{pinned.includes(project.id)?<><PinOff size={16}/>{l('Открепить','Unpin','Адмацаваць')}</>:<><Pin size={16}/>{l('Закрепить','Pin','Замацаваць')}</>}</button>
        <div className="flex gap-3">{projectTones.map(color=><button key={color} aria-label={color} className="w-7 h-7 rounded-full" style={{background:color,outline:items[project.id]?.color===color?'2px solid currentColor':'none',outlineOffset:2}}
          onClick={()=>save({items:{...items,[project.id]:{...items[project.id],color}}})}/>)}</div>
        <select className="input w-full" aria-label={t.sidebar.projects} value={group(project.id)} onChange={e=>{move(project.id,e.target.value);if(pinned.includes(project.id))pin(project.id);setDialog(undefined)}}>
          <option value="">{l('Без папки','No folder','Без папкі')}</option>{folders.map(f=><option key={f}>{f}</option>)}
        </select>
      </div>:<form className="space-y-3" onSubmit={e=>{
        e.preventDefault()
        const next=value.trim()
        if(!next||folders.includes(next))return
        save({folders:dialog.folder?folders.map(f=>f===dialog.folder?next:f):[...folders,next],
          items:Object.fromEntries(Object.entries(items).map(([id,p])=>[id,dialog.folder&&p.group===dialog.folder?{...p,group:next}:p]))})
        setDialog(undefined)
      }}>
        <input className="input w-full" autoFocus maxLength={60} value={value} onChange={e=>setValue(e.target.value)}/>
        <button className="btn-primary" disabled={!value.trim()||folders.includes(value.trim())}>{t.common.save}</button>
        {dialog.folder&&<button type="button" className="btn-ghost" onClick={()=>{
          save({folders:folders.filter(f=>f!==dialog.folder),items:Object.fromEntries(Object.entries(items).map(([id,p])=>[id,p.group===dialog.folder?{...p,group:''}:p]))})
          setDialog(undefined)
        }}><X size={15}/>{l('Убрать папку, оставить проекты','Remove folder, keep projects','Прыбраць папку, пакінуць праекты')}</button>}
      </form>}
    </Modal>,document.body)}
  </div>
}

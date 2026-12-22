import {SpaceModes,SpaceMap,type Mode} from './SpaceModes'
import {useState} from 'react'
import {useNavigate,useSearchParams} from 'react-router-dom'
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query'
import {Layers,Plus,Search,ChevronRight,FolderKanban,Star} from 'lucide-react'
import {canvasApi,projectApi,type CanvasMeta} from '@/api/client'
import {useAuthStore} from '@/stores/authStore'
import {useWorkspaceStore} from '@/stores/workspaceStore'
import {useLanguageStore} from '@/stores/languageStore'
import {useT} from '@/i18n'
import {Modal} from '@/components/common/Modal'
import {Header} from '@/components/layout/Header'
import './canvasPage.css'

export function useBoardLabel(){
  const lang=useLanguageStore(s=>s.language)
  return (ru:string,en:string,be:string)=>lang==='en'?en:lang==='be'?be:ru
}
function Preview({board}:{board:CanvasMeta}){
  const cards=board.preview??[]
  const minX=Math.min(...cards.map(p=>p.x)),minY=Math.min(...cards.map(p=>p.y))
  const w=Math.max(...cards.map(p=>p.x))-minX+210,h=Math.max(...cards.map(p=>p.y))-minY+130
  const scale=Math.min(238/w,100/h,.31)
  const colors:Record<string,string>={note:'#ffd98f',page:'#9cbcff',task:'#a6ebcc',file:'#efa8ce',event:'#ffba9e'}
  return <div className="bg-preview">{cards.length?<svg viewBox="0 0 270 130" aria-hidden>
    {cards.map((p,i)=><g key={i} transform={'translate('+((270-w*scale)/2+(p.x-minX)*scale)+' '+((130-h*scale)/2+(p.y-minY)*scale)+') scale('+scale+')'}>
      <rect width="194" height="116" rx="16" fill={colors[p.type]??'#ccb8ff'} stroke="#fff" strokeWidth="2"/>
      <path d="M22 35h100M22 57h142M22 79h65" stroke="#322952" opacity=".22" strokeWidth="9" strokeLinecap="round"/>
    </g>)}
  </svg>:<Layers size={38}/>}</div>
}

export function BoardGallery({projectId,start3d=false}:{projectId?:string;start3d?:boolean}){
  const ws=useWorkspaceStore(s=>s.currentWorkspaceId)
  const user=useAuthStore(s=>s.user?.id)
  const t=useT(),l=useBoardLabel(),qc=useQueryClient(),navigate=useNavigate()
  const stars='sx:boards:'+user+':'+ws
  const [pinned,setPinned]=useState<string[]>(()=>{try{return JSON.parse(localStorage.getItem(stars)??'[]')}catch{return []}})
  const [query,setQuery]=useState('')
  const [params,setParams]=useSearchParams()
  const mode:Mode=params.get('view')==='3d'||params.get('item')==='graph'||(start3d&&!params.has('view'))?'3d':'board'
  function setMode(next:Mode){
    const updated=new URLSearchParams(params)
    if(updated.get('item')==='graph')updated.set('item','ideas')
    if(next==='3d')updated.set('view','3d')
    else if(start3d)updated.set('view','board')
    else updated.delete('view')
    setParams(updated,{replace:true})
  }
  const requestedScope=params.get('scope')??'*'
  function setScope(value:string){
    const next=new URLSearchParams(params)
    if(value==='*')next.delete('scope')
    else next.set('scope',value)
    setParams(next,{replace:true})
  }
  const [edit,setEdit]=useState<{id?:string;name:string;projectId:string;updatedAt?:string}>()
  const list=useQuery({queryKey:['canvases',ws],queryFn:()=>canvasApi.list(ws!),enabled:!!ws})
  const {data:projects=[],isLoading:loadingProjects}=useQuery({queryKey:['projects',ws],queryFn:()=>projectApi.listByWorkspace(ws!),enabled:!!ws})
  const usable=projects.filter(p=>p.status==='ACTIVE'&&!p.isSystem&&!p.isModule)
  const scope=projectId??(requestedScope===''||usable.some(p=>p.id===requestedScope)?requestedScope:'*')
  const activeProject=scope&&scope!=='*'?scope:projectId
  const save=useMutation({
    mutationFn:()=>{
      const {name,projectId,id,updatedAt}=edit!
      return id?canvasApi.update(id,{name:name.trim(),projectId:projectId||null,expectedUpdatedAt:updatedAt}):
        canvasApi.create(ws!,name.trim(),{projectId:projectId||null})
    },
    onSuccess:data=>{
      setEdit(undefined)
      qc.setQueryData(['canvas',data.id],data)
      void qc.invalidateQueries({queryKey:['canvases',ws]})
      navigate('/canvas/'+data.id)
    },
    onError:()=>void list.refetch()
  })
  const boards=(list.data??[]).filter(c=>(scope==='*'||(c.projectId??'')===scope)&&c.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>Number(pinned.includes(b.id))-Number(pinned.includes(a.id))||b.updatedAt.localeCompare(a.updatedAt))
  const general=l('Без проекта','No project','Без праекта')
  const manage=l('Название и проект','Name and project','Назва і праект')
  const options=<><option value="">{general}</option>{usable.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</>
  return <div className="board-gallery">
    {!projectId&&<Header title={l("Пространство","Space","Прастора")}/>}
    <SpaceModes mode={mode} change={setMode} plural/>
    {!projectId&&mode!=='board'&&<select className="space-scope" aria-label={t.sidebar.projects} value={activeProject??'*'} onChange={e=>setScope(e.target.value)}>
      <option value="*">{t.sidebar.projects} · {t.files.all}</option>
      {usable.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select>}
    {mode==='3d'?
      loadingProjects||list.isLoading||!ws?<div role="status" className="m-auto">{t.common.loading}</div>:
      <SpaceMap key={activeProject} workspace={ws!} project={activeProject} boards={list.data??[]} projects={usable}/>:
    <div className="bg-main">
      <div className="bg-bar">
        <h1>{projectId?t.canvas.title:l('Мои доски','My boards','Мае дошкі')}</h1>
        <button className="btn-primary" onClick={()=>{save.reset();setEdit({name:'',projectId:scope==='*'?'':scope})}}><Plus size={16}/>{t.canvas.newBoard}</button>
      </div>
      <div className="bg-bar bg-filter">
        <label><Search size={16}/><input type="search" placeholder={t.sidebar.search} value={query} onChange={e=>setQuery(e.target.value)}/></label>
        {!projectId&&<select aria-label={t.sidebar.projects} value={scope} onChange={e=>setScope(e.target.value)}><option value="*">{t.sidebar.projects} · {t.files.all}</option>{options}</select>}
      </div>
      {list.isError?<button onClick={()=>void list.refetch()}>{t.common.error}</button>:list.isLoading?'…':!boards.length?<div className="bg-empty"><Layers size={40}/>{query?t.files.notFound:t.canvas.noBoards}</div>:
      <div className="bg-cards">{boards.map(board=>{
        const star=pinned.includes(board.id)
        return <article key={board.id}>
          <button className="bg-link" onClick={()=>navigate('/canvas/'+board.id)}>
            <Preview board={board}/>
            <strong>{board.name}</strong>
            <small>{l('Карточек','Cards','Картак')} · {board.count??0}　{new Date(board.updatedAt).toLocaleDateString()}</small>
          </button>
          <button className="bg-pin" title={l('Закрепить','Pin','Замацаваць')} aria-pressed={star} onClick={()=>{
            const next=star?pinned.filter(id=>id!==board.id):[board.id,...pinned]
            setPinned(next);localStorage.setItem(stars,JSON.stringify(next))
          }}><Star size={15} fill={star?'currentColor':'none'}/></button>
          <button className="bg-project" title={manage} onClick={()=>{save.reset();setEdit({...board,projectId:board.projectId??''})}}>
            <FolderKanban size={15}/><span>{projects.find(p=>p.id===board.projectId)?.name??general}</span><ChevronRight size={14}/>
          </button>
        </article>
      })}</div>}
    </div>}
    {edit&&<Modal open onClose={()=>setEdit(undefined)} title={edit.id?manage:t.canvas.newBoard} className="max-w-md">
      <form className="space-y-4" onSubmit={e=>{e.preventDefault();if(edit.name.trim()&&!save.isPending)save.mutate()}}>
        <input className="input w-full" autoFocus required maxLength={120} value={edit.name} placeholder={t.canvas.newBoard} onChange={e=>setEdit({...edit,name:e.target.value})}/>
        <select className="input w-full" aria-label={t.sidebar.projects} value={edit.projectId} onChange={e=>setEdit({...edit,projectId:e.target.value})}>{options}</select>
        {save.isError&&<p role="alert">{l('Обновите список и повторите попытку','Refresh the list and try again','Абнавіце спіс і паўтарыце')}</p>}
        <button className="btn-primary" disabled={!edit.name.trim()||save.isPending}>{t.common.save}</button>
      </form>
    </Modal>}
  </div>
}

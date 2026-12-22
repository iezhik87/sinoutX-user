import {useEffect,useState,type RefObject} from 'react'
import {Panel,useReactFlow,getNodesBounds,type Node,type NodeProps} from 'reactflow'
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query'
import {ArrowLeft,ArrowRight,CheckSquare,ChevronDown,ChevronRight,Download,ExternalLink,Group,LayoutGrid,Presentation,Sparkles,X} from 'lucide-react'
import {projectApi,taskApi,type Canvas} from '@/api/client'
import {AiSidebar} from '@/components/ai/AiSidebar'
import {useBoardLabel} from './BoardGallery'
import {Modal} from '@/components/common/Modal'
import {useT} from '@/i18n'
import type {BoardSession} from '@/lib/boardSession'
import {exportBoard} from '@/lib/boardExport'

export function FrameNode({data}:NodeProps){
  return <div className="idea-frame">
    <button className="nodrag" onClick={data.toggle}>{data.closed?<ChevronRight size={15}/>:<ChevronDown size={15}/>}{data.name} · {data.count}</button>
  </div>
}
export function frameNodes(nodes:Node[],closed:Set<string>,toggle:(name:string)=>void){
  const groups=new Map<string,Node[]>()
  for(const n of nodes){
    const name=n.data.frame
    if(!name||typeof name!=='string')continue
    const members=groups.get(name)??[]
    members.push(n);groups.set(name,members)
  }
  const frames:Node[]=Array.from(groups,([name,members])=>{
    const bounds=getNodesBounds(members.map(n=>({...n,width:n.width||Number(n.style?.width)||220,height:n.height||Number(n.style?.height)||138})))
    return {id:'frame:'+name,type:'frame',position:{x:bounds.x-22,y:bounds.y-52},zIndex:-1,
      data:{name,count:members.length,closed:closed.has(name),toggle:()=>toggle(name)},
      draggable:false,selectable:false,deletable:false,connectable:false,
      style:{width:Math.max(230,bounds.width+44),height:closed.has(name)?42:bounds.height+76}}
  })
  return [...frames,...nodes.map(n=>closed.has(n.data.frame)?{...n,hidden:true}:n)]
}

export function BoardAI({board,selected,close}:{board:Canvas;selected:string[];close:()=>void}){
  const [draft,setDraft]=useState<{text:string;draft:true}>()
  const l=useBoardLabel(),qc=useQueryClient()
  const choices=[
    l('Проанализируй идеи и предложи следующие шаги без изменений','Suggest next steps without changes','Прааналізуй ідэі без змен'),
    l('Сгруппируй связанные идеи','Group related ideas','Згрупуй звязаныя ідэі'),
    l('Соедини связанные карточки и подпиши связи','Connect related cards and label the connections','Злучы звязаныя карткі'),
    l('Предложи задачи, дождись подтверждения перед созданием','Suggest tasks and wait for confirmation','Прапануй задачы, пачакай пацвярджэння'),
    l('Подготовь документ по материалам доски','Draft a document from this board','Падрыхтуй дакумент па дошцы'),
  ]
  return <aside className="idea-ai ps-body">
    <div className="idea-prompts">{choices.map(text=><button key={text} onClick={()=>setDraft({
      text:text+'. '+l('Прочитай доску','Read board','Прачытай дошку')+' «'+board.name+'» (canvasId='+board.id+'). '+
        (selected.length?l('Работай только с карточками','Only use cards','Толькі карткі')+' '+selected.join(', '):''),draft:true
    })}>{text}</button>)}</div>
    <AiSidebar embedded open context={{canvasId:board.id,workspaceId:board.workspaceId,projectId:board.projectId??undefined}}
      homeRequest={draft} onClose={()=>{void qc.invalidateQueries({queryKey:['canvas',board.id]});close()}}/>
  </aside>
}

export function BoardActions({board,session,nodes,root,open,ai,present,setPresent}:{
  board:Canvas;session:BoardSession;nodes:Node[];root:RefObject<HTMLDivElement>;open:(n:Node)=>void;
  ai:()=>void;present:boolean;setPresent:(value:boolean)=>void
}){
  const {fitView,fitBounds,setViewport}=useReactFlow()
  const count=nodes.filter(n=>n.type!=='frame').length
  const [seen,setSeen]=useState(count)
  useEffect(()=>{
    const added=count>seen
    setSeen(count)
    if(!added)return
    const timer=setTimeout(()=>void fitView({padding:.24,duration:250}),120)
    return ()=>clearTimeout(timer)
  },[count,fitView])
  const t=useT(),l=useBoardLabel(),qc=useQueryClient()
  const [dialog,setDialog]=useState<'task'|'group'|'export'>()
  const [value,setValue]=useState('')
  const [project,setProject]=useState(board.projectId??'')
  const [slide,setSlide]=useState(0)
  const selected=nodes.filter(n=>n.selected&&!n.hidden)
  const one=selected.length===1?selected[0]:undefined
  const visible=nodes.filter(n=>n.type!=='frame'&&!n.hidden)
  const frames=nodes.filter(n=>n.type==='frame')
  const slides=[...frames,...visible.filter(n=>!n.data.frame)]
  const group=l('Сгруппировать','Group','Згрупаваць')
  const task=l('Создать задачу','Create task','Стварыць задачу')
  const groupIds=(items:Node[])=>new Set(items.map(n=>n.id))
  const {data:projects=[]}=useQuery({queryKey:['projects',board.workspaceId],enabled:dialog==='task',
    queryFn:()=>projectApi.listByWorkspace(board.workspaceId)})
  const create=useMutation({mutationFn:()=>taskApi.create({projectId:project,title:value.trim()}),onSuccess:item=>{
    const from=one
    const id='task-'+item.id
    session.add({id,type:'task',position:{x:(from?.position.x??0)+(from?.width??200)+90,y:from?.position.y??0},
      data:{entityId:item.id,title:item.title,status:item.status,priority:item.priority,projectId:item.projectId}})
    if(from)session.setEdges(edges=>[...edges,{id:'link-'+id,source:from.id,target:id,sourceHandle:'r',targetHandle:'l'}])
    void qc.invalidateQueries({queryKey:['tasks']})
    void qc.invalidateQueries({queryKey:['dashboard-stats']})
    setDialog(undefined)
  }})
  const download=useMutation({mutationFn:(pdf:boolean)=>exportBoard(root.current!,nodes.filter(n=>!n.hidden),board.name,pdf),
    onSuccess:()=>setDialog(undefined)})
  function layout(){
    const items=nodes.filter(n=>n.type!=='frame')
    if(!items.length)return
    const groups=new Map<string,Node[]>()
    for(const n of items){
      const key=n.data.frame||''
      const members=groups.get(key)??[]
      members.push(n);groups.set(key,members)
    }
    const positions=new Map<string,{x:number;y:number}>()
    let top=80
    for(const members of groups.values()){
      const cols=Math.ceil(Math.sqrt(members.length*1.35))
      const stepX=Math.max(230,...members.map(n=>n.width||Number(n.style?.width)||0))+55
      const stepY=Math.max(140,...members.map(n=>n.height||Number(n.style?.height)||0))+50
      members.forEach((n,i)=>positions.set(n.id,{x:64+i%cols*stepX,y:top+Math.floor(i/cols)*stepY}))
      top+=Math.ceil(members.length/cols)*stepY+92
    }
    // Measure the new grid directly. React Flow's absolute positions may still
    // describe the previous layout until the next measurement pass.
    const move=(n:Node)=>({...n,positionAbsolute:undefined,position:positions.get(n.id)!,selected:false})
    const placed=items.map(move)
    const bounds=getNodesBounds(placed.map(n=>({...n,width:n.width||Number(n.style?.width)||230,
      height:n.height||Number(n.style?.height)||150})))
    session.transform(groupIds(items),move)
    void fitBounds({x:bounds.x-24,y:bounds.y-54,width:bounds.width+48,height:bounds.height+80},{padding:.22})
  }
  useEffect(()=>{
    if(!present)return
    const next=(delta:number)=>setSlide(i=>Math.min(slides.length-1,Math.max(0,i+delta)))
    function key(e:KeyboardEvent){
      if(e.key==='ArrowRight')next(1)
      if(e.key==='ArrowLeft')next(-1)
      if(e.key==='Escape'){void setViewport(session.viewport);setPresent(false)}
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  },[present,slides.length,setPresent])
  const focus=slides[slide]
  useEffect(()=>{
    if(present&&focus){
      const timer=setTimeout(()=>void fitBounds({x:focus.position.x,y:focus.position.y,
        width:focus.width||Number(focus.style?.width)||230,height:focus.height||Number(focus.style?.height)||140},{padding:.25,duration:320}),100)
      return ()=>clearTimeout(timer)
    }
  },[present,slide,focus?.id,fitBounds])
  if(present)return <Panel position="bottom-center" className="idea-actions">
    <button disabled={!slide} onClick={()=>setSlide(slide-1)}><ArrowLeft/></button>
    {slide+1} / {slides.length}
    <button disabled={slide>=slides.length-1} onClick={()=>setSlide(slide+1)}><ArrowRight/></button>
    <button onClick={()=>{void setViewport(session.viewport);setPresent(false)}}><X/></button>
  </Panel>
  return <>
    <Panel position="top-right" className="idea-actions no-export">
      <button title={l('Разложить по сетке','Arrange in grid','Выраўнаваць')} disabled={!visible.length} onClick={layout}><LayoutGrid/></button>
      <button title={l('Презентация','Present','Прэзентацыя')} disabled={!slides.length} onClick={()=>{setSlide(0);setPresent(true)}}><Presentation/></button>
      <button title={t.fileViewer.download} disabled={!nodes.length} onClick={()=>{download.reset();setDialog('export')}}><Download/></button>
      <button className="idea-spark" title={l('Ассистент','Assistant','Асістэнт')} disabled={session.snapshot().status!=='saved'} onClick={ai}><Sparkles/> AI</button>
    </Panel>
    {!!selected.length&&<Panel position="bottom-center" className="idea-actions no-export">
      <span>{selected.length}</span>
      {one?.type==='note'&&!one.data.entityId&&['#fef08a','#bbf7d0','#bae6fd','#fecaca','#e9d5ff'].map(color=>
        <button key={color} aria-label={color} style={{background:color,border:'1px solid #9996',padding:9}} onClick={()=>session.edit(one.id,{color})}/>)}
      {one?.data.entityId&&one.type!=='note'&&!one.data.missing&&<button onClick={()=>open(one)}><ExternalLink/>{l('Открыть','Open','Адкрыць')}</button>}
      {one&&one.type!=='task'&&<button title={task} onClick={()=>{
        create.reset();setValue(String(one.data.title||one.data.preview||one.data.text||one.data.filename||'').slice(0,200))
        setProject(board.projectId??one.data.projectId??'');setDialog('task')
      }}><CheckSquare/>{task}</button>}
      {selected.length>1&&<button title={group} onClick={()=>{setValue('');setDialog('group')}}><Group/>{group}</button>}
      {selected.some(n=>n.data.frame)&&<button onClick={()=>session.transform(groupIds(selected),n=>({...n,data:{...n.data,frame:undefined}}))}>{l('Из группы','Ungroup','З групы')}</button>}
    </Panel>}
    {dialog&&<Modal open title={dialog==='group'?group:dialog==='task'?task:t.fileViewer.download} onClose={()=>setDialog(undefined)} className="max-w-md">
      {dialog==='export'?<div className="flex gap-3">
        {['PNG','PDF'].map(fmt=><button className="btn-primary" key={fmt} disabled={download.isPending} onClick={()=>download.mutate(fmt==='PDF')}>{fmt}</button>)}
        {download.isError&&t.common.error}
      </div>:<form className="space-y-3" onSubmit={e=>{
        e.preventDefault()
        if(!value.trim())return
        if(dialog==='task'){if(!create.isPending)create.mutate();return}
        session.transform(groupIds(selected),n=>({...n,selected:false,data:{...n.data,frame:value.trim()}}))
        setTimeout(()=>void fitView({padding:.24,duration:250}),80)
        setDialog(undefined)
      }}>
        <input className="input w-full" value={value} onChange={e=>setValue(e.target.value)} autoFocus maxLength={dialog==='task'?200:80} required/>
        {dialog==='task'&&<select required className="input w-full" value={project} onChange={e=>setProject(e.target.value)}>
          <option value="">{t.sidebar.projects}</option>
          {projects.filter(p=>p.status==='ACTIVE'&&!p.isModule).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}
        {create.isError&&t.common.error}
        <button className="btn-primary" disabled={create.isPending||!value.trim()}>{dialog==='task'?task:group}</button>
      </form>}
    </Modal>}
  </>
}

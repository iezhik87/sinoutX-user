import {useState} from 'react'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {useNavigate} from 'react-router-dom'
import {FileText,CalendarDays,CheckSquare,Flag,FolderKanban,Paperclip,StickyNote,X,Check} from 'lucide-react'
import {api,projectApi,calendarApi,taskApi,type Task,type CalendarEvent} from '@/api/client'
import type {Node} from 'reactflow'
import {TaskEditModal} from '@/components/tasks/TaskEditModal'
import {CalendarEntryModal} from './CalendarPage'
import {useBoardLabel} from './BoardGallery'
import {useT} from '@/i18n'

type Item={type:string;id:string;projectId?:string;preview?:string;title?:string;mimeType?:string}
export const loadItems=(id:string,filter:{ids?:string[];projectId?:string})=>
  api.post<Item[]>('/canvas/'+id+'/materials',filter).then(r=>r.data)

export function useBoardItems(id:string,nodes:Node[]){
  const refs=Array.from(new Set(nodes.map(n=>n.data.entityId).filter(Boolean))).sort()
  const query=useQuery({queryKey:['board-items',id,refs],queryFn:()=>loadItems(id,{ids:refs}),
    enabled:!!refs.length,refetchOnMount:'always',refetchInterval:15000,refetchOnWindowFocus:true})
  const items=new Map(query.data?.map(n=>[n.type+':'+n.id,n]))
  return nodes.map(n=>{
    const record=items.get(n.type+':'+n.data.entityId)
    if(!record)return n.data.entityId&&query.data?{...n,data:{...n.data,missing:true}}:n
    return {...n,data:{...n.data,...record,entityId:record.id}}
  })
}

export function MaterialPicker({workspaceId,boardId,projectId,used,add,close}:{
  workspaceId:string;boardId:string;projectId?:string|null;used:Set<string>;add:(node:Omit<Node,'id'|'position'>)=>void;close:()=>void
}){
  const {data=[]}=useQuery({queryKey:['projects',workspaceId],queryFn:()=>projectApi.listByWorkspace(workspaceId)})
  const projects=data.filter(p=>p.status==='ACTIVE')
  const [chosen,setChosen]=useState(projectId)
  const project=projects.find(p=>p.id===chosen)??projects[0]
  const [search,setSearch]=useState('')
  const [kind,setKind]=useState('')
  const l=useBoardLabel(),t=useT()
  const query=useQuery({queryKey:['board-items',boardId,project?.id],enabled:!!project,refetchOnMount:'always',
    queryFn:()=>loadItems(boardId,{projectId:project.id})})
  const types={
    page:[FileText,l('Документ','Document','Дакумент')],task:[CheckSquare,t.projectViews.tasks],
    file:[Paperclip,t.sidebar.files],note:[StickyNote,t.canvas.addNote],
    event:[CalendarDays,t.projectViews.calendar],decision:[Flag,l('Решения','Decisions','Рашэнні')],
    project:[FolderKanban,l('Проект','Project','Праект')],
  } as const
  const results=(query.data??[]).filter(r=>(!kind||r.type===kind)&&(r.title||r.preview||'').toLowerCase().includes(search.toLowerCase()))
  return <aside className="board-picker">
    <div><strong>{t.canvas.addContent}</strong><button onClick={close} title={t.common.close}><X size={15}/></button></div>
    <select className="input" value={project?.id??''} onChange={e=>setChosen(e.target.value)} aria-label={t.sidebar.projects}>
      {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    <input type="search" autoFocus className="input" value={search} placeholder={t.sidebar.search} onChange={e=>setSearch(e.target.value)}/>
    <div><button className="btn-ghost" aria-pressed={!kind} onClick={()=>setKind('')}>{t.files.all}</button>
      {Object.entries(types).map(([key,[Icon,label]])=><button key={key} title={label} aria-pressed={kind===key} onClick={()=>setKind(key)}><Icon size={15}/></button>)}
    </div>
    <section>
      {query.isError?t.common.error:query.isLoading?'…':!results.length?t.files.notFound:results.map(item=>{
        const [Icon,label]=types[item.type as keyof typeof types]
        return <button key={item.id} disabled={used.has(item.id)} onClick={()=>{
          const style=item.type==='note'?{width:205,height:160}:item.type==='page'?{width:254,height:194}:
            item.mimeType?.startsWith('image/')?{width:240,height:170}:undefined
          add({type:item.type,data:{...item,entityId:item.id,project:project.name},style})
        }}>
          <Icon size={16}/><span>{item.title||item.preview||label}</span>{used.has(item.id)&&<Check size={14}/>}
        </button>
      })}
    </section>
  </aside>
}

export function RecordEditor({node,close}:{node:Node;close:()=>void}){
  const t=useT(),qc=useQueryClient()
  const id=String(node.data.entityId)
  const query=useQuery<Task|CalendarEvent>({queryKey:['board-record',node.type,id],
    queryFn:async()=>node.type==='task'?await taskApi.getById(id):await calendarApi.getById(id),gcTime:0})
  function done(){
    void qc.invalidateQueries({queryKey:['board-items']})
    void qc.invalidateQueries({queryKey:['calendar-agenda']})
    close()
  }
  if(!query.data)return <button className="board-picker" onClick={close}>{query.isError?t.common.error:'…'} ×</button>
  if(node.type==='task')return <TaskEditModal task={query.data as Task} onClose={done} onDeleted={done}/>
  const event=query.data as CalendarEvent
  return <CalendarEntryModal event={event} start={event.startAt} projectId={event.projectId}
    projects={[{id:event.projectId,name:node.data.project||t.sidebar.projects}]} onClose={close} onSaved={done}/>
}

export function useOpenRecord(setRecord:(node:Node)=>void){
  const navigate=useNavigate()
  return (node:Node)=>{
    if(node.data.missing)return
    if(node.type==='task'||node.type==='event')setRecord(node)
    else if(node.data.projectId){
      const item=node.type==='decision'?'details':node.type==='project'?'home':(node.type==='file'?'f-':'p-')+node.data.entityId
      navigate('/projects/'+node.data.projectId+'?item='+item)
    }
  }
}

import { applyNodeChanges, applyEdgeChanges, type Node, type Edge, type NodeChange, type EdgeChange } from 'reactflow'
import { canvasApi, type Canvas, type CanvasNode, type CanvasEdge } from '@/api/client'
import type { QueryClient } from '@tanstack/react-query'

type Graph = { nodes: Node[]; edges: Edge[] }
type Status = 'saved'|'dirty'|'saving'|'error'|'conflict'

// Keep a pending write alive across route changes, including a quick A → B → A.
// Only mounted or unsaved sessions live here. Never reuse one for another account.
const sessions = new Map<string,BoardSession>()
export function boardSession(data:Canvas, user:string, qc:QueryClient) {
  const key=JSON.stringify([user,data.workspaceId,data.id])
  return sessions.get(key) ?? new BoardSession(data,key,qc)
}

function graph(data:Canvas):Graph {
  return {nodes:data.nodes as Node[],edges:data.edges as Edge[]}
}

export class BoardSession {
  private listeners=new Set<()=>void>()
  private past:Graph[]=[]
  private future:Graph[]=[]
  private timer?:ReturnType<typeof setTimeout>
  private saving=false
  private revision=0
  private version:string
  private committed:Graph
  private state:Graph & {name:string;status:Status;canUndo:boolean;canRedo:boolean}
  private removing=false
  readonly id:string
  viewport:Canvas['viewport']
  autoFit:boolean
  private viewKey:string

  constructor(data:Canvas,private key:string,private qc:QueryClient) {
    this.id=data.id
    this.version=data.updatedAt
    this.viewport=data.viewport??{x:0,y:0,zoom:1}
    this.viewKey='sx:canvas:view:'+key
    let local=false
    try{
      const vp=JSON.parse(localStorage.getItem(this.viewKey)??'null')
      if(vp&&[vp.x,vp.y,vp.zoom].every(Number.isFinite)&&vp.zoom>=.1&&vp.zoom<=4){
        this.viewport=vp
        local=true
      }
    }catch{ /* Browser storage unavailable. */ }
    this.autoFit=!local&&this.viewport.x===0&&this.viewport.y===0&&this.viewport.zoom===1
    this.committed=graph(data)
    this.state={...this.committed,name:data.name,status:'saved',canUndo:false,canRedo:false}
  }

  rememberView=(viewport:Canvas['viewport'])=>{
    this.autoFit=false
    this.viewport=viewport
    try{localStorage.setItem(this.viewKey,JSON.stringify(viewport))}catch{ /* Keep in memory. */ }
  }
  snapshot=()=>this.state
  subscribe=(listener:()=>void)=>{
    sessions.set(this.key,this)
    this.listeners.add(listener)
    return ()=>{
      this.listeners.delete(listener)
      if(!this.listeners.size){
        if(this.state.status==='dirty')void this.flush()
        this.release()
      }
    }
  }
  private release(){
    if(!this.listeners.size&&this.state.status==='saved'&&sessions.get(this.key)===this)
      sessions.delete(this.key)
  }
  private publish(change:Partial<typeof this.state>){
    if(change.status==='saved')window.removeEventListener('beforeunload',this.warnOnExit)
    this.state={...this.state,...change,canUndo:!!this.past.length,canRedo:!!this.future.length}
    this.listeners.forEach(fn=>fn())
  }
  accept(data:Canvas){
    if(this.id!==data.id||this.state.status!=='saved'||Date.parse(data.updatedAt)<=Date.parse(this.version))return
    this.version=data.updatedAt
    this.past=[]
    this.future=[]
    this.committed=graph(data)
    this.publish({...this.committed,name:data.name})
  }
  private warnOnExit=(event:BeforeUnloadEvent)=>{
    if(this.state.status==='dirty')void this.flush()
    event.preventDefault()
    event.returnValue=true
  }
  private queue(){
    window.addEventListener('beforeunload',this.warnOnExit)
    this.revision++
    clearTimeout(this.timer)
    if(this.state.status==='conflict')return
    this.publish({status:'dirty'})
    this.timer=setTimeout(()=>void this.flush(),650)
  }
  rename(name:string){
    if(name===this.state.name)return
    this.publish({name})
    this.queue()
  }
  private commit(next:Graph,remove=false){
    // React Flow emits node removal and attached edge removal separately.
    if(!remove||!this.removing){
      this.past.push(this.committed)
      if(this.past.length>50)this.past.shift()
    }
    this.removing=remove
    if(remove)queueMicrotask(()=>{this.removing=false})
    this.future=[]
    this.committed=next
    this.publish(next)
    this.queue()
  }
  changeNodes=(changes:NodeChange[])=>{
    const nodes=applyNodeChanges(changes,this.state.nodes)
    const removed=changes.some(c=>c.type==='remove')
    const finished=removed||changes.some(c=>c.type==='add'||c.type==='reset'||
      (c.type==='position'&&c.dragging!==true)||(c.type==='dimensions'&&c.resizing===false))
    if(!finished){this.publish({nodes});return}
    const ids=new Set(nodes.map(n=>n.id))
    const edges=removed?this.state.edges.filter(e=>ids.has(e.source)&&ids.has(e.target)):this.state.edges
    this.commit({nodes,edges},removed)
  }
  changeEdges=(changes:EdgeChange[])=>{
    const edges=applyEdgeChanges(changes,this.state.edges)
    if(changes.every(c=>c.type==='select'))this.publish({edges})
    else this.commit({nodes:this.state.nodes,edges},changes.some(c=>c.type==='remove'))
  }
  setEdges=(transform:(edges:Edge[])=>Edge[])=>{
    const edges=transform(this.state.edges)
    if(edges!==this.state.edges)this.commit({nodes:this.state.nodes,edges})
  }
  add(node:Node){this.commit({nodes:[...this.state.nodes,node],edges:this.state.edges})}
  edit=(id:string,patch:Record<string,unknown>)=>{
    const nodes=this.state.nodes.map(n=>n.id===id?{...n,data:{...n.data,...patch}}:n)
    this.commit({nodes,edges:this.state.edges})
  }
  transform(ids:Set<string>,operation:(n:Node,i:number)=>Node){
    let i=0
    const nodes=this.state.nodes.map(n=>ids.has(n.id)?operation(n,i++):n)
    this.commit({nodes,edges:this.state.edges})
  }
  travel=(redo=false)=>{
    const from=redo?this.future:this.past
    const next=from.pop()
    if(!next)return
    const to=redo?this.past:this.future
    to.push(this.committed)
    this.committed=next
    this.publish(next)
    this.queue()
  }
  payload(){
    const {nodes,edges}=this.committed
    return {
      name:this.state.name,viewport:this.viewport,
      nodes:nodes.map(({selected,dragging,positionAbsolute,resizing,...node})=>node) as CanvasNode[],
      edges:edges.map(({selected,...edge})=>edge) as CanvasEdge[],
    }
  }
  flush=async()=>{
    if(this.saving||this.state.status==='saved'||this.state.status==='conflict')return
    clearTimeout(this.timer)
    this.saving=true
    const revision=this.revision
    this.publish({status:'saving'})
    try{
      const saved=await canvasApi.update(this.id,{...this.payload(),expectedUpdatedAt:this.version})
      this.version=saved.updatedAt
      this.qc.setQueryData(['canvas',this.id],saved)
      void this.qc.invalidateQueries({queryKey:['canvases',saved.workspaceId]})
      this.publish({status:revision===this.revision?'saved':'dirty'})
    }catch(error){
      const status=(error as {response?:{status:number}}).response?.status
      this.publish({status:status===409?'conflict':'error'})
    }finally{
      this.saving=false
      if(this.state.status==='dirty')void this.flush()
      this.release()
    }
  }
  discard(){
    clearTimeout(this.timer)
    sessions.delete(this.key)
    this.publish({status:'saved'})
  }
}

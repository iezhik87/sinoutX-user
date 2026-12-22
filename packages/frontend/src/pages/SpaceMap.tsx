import {useAuthStore} from '@/stores/authStore'
import {layoutId,readSpaceView,saveSpaceView} from '../lib/spaceView'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {useNavigate} from 'react-router-dom'
import type {Node,Edge} from 'reactflow'
import {FileText,FileSpreadsheet,Image as ImageIcon,Focus,Minus,Plus,Search,Sparkles,X,ArrowUpRight} from 'lucide-react'
import {useT} from "@/i18n"
import {api,attachmentContentUrl,graphApi,type CanvasMeta} from '@/api/client'
import {useBoardLabel} from './BoardGallery'
import {useBoardItems,RecordEditor} from './BoardMaterials'
import {mountScene,type Dot,type Scene,type MapCard} from '../lib/spaceScene'

const isImage=(data?:Record<string,unknown>)=>
  /^image\/(png|jpeg|webp|gif|avif)$/.test(String(data?.mimeType))&&Number(data?.size)<=5000000

type PreviewRow = {kind:'row';cells:string[]}|{kind:'heading'|'text'|'todo'|'done'|'bullet';text:string}
function MaterialPreview({workspace,id,type,image,compact=false}:{workspace:string;id:string;type:string;image:boolean;compact?:boolean}){
  const t=useT()
  const [failed,setFailed]=useState(false)
  const preview=useQuery({
    queryKey:['map-preview',workspace,type,id],
    queryFn:({signal})=>api.get<{rows:PreviewRow[]}>('/graph/preview',{params:{workspaceId:workspace,id,type},signal}).then(r=>r.data.rows),
    enabled:!image && (type==='page'||type==='file'),retry:false,gcTime:60000,staleTime:compact?15000:0,
  })
  if(failed||preview.isError)return <small>{t.spaceMap.previewFailed}</small>
  if(image)return <img className="map-image" alt="" src={attachmentContentUrl(id)} onError={()=>setFailed(true)}/>
  if(preview.isFetching&&!preview.data)return <small role="status">{t.calendar.loading}</small>
  if(!preview.data?.length)return compact?<small>{t.spaceMap.previewFailed}</small>:null
  return <article className="map-preview">{preview.data.map((row,index)=>row.kind==='row'?
    <section key={index}>{row.cells.map((cell,k)=><span key={k}>{cell}</span>)}</section>:
    <p key={index} data-kind={row.kind}>{row.kind==='done'?'☑ ':row.kind==='todo'?'☐ ':row.kind==='bullet'?'• ':''}{row.text}</p>
  )}</article>
}

type Props={
  workspace:string;project?:string
  connect?:(a:string,b:string)=>void
  boards?:CanvasMeta[];projects?:{id:string;name:string}[]
  board?:{id:string;nodes:Node[];edges:Edge[]};reveal?:(id:string)=>void
}
const colors:Record<string,string>={page:'#689fff',folder:'#ffb668',project:'#ad87ff',task:'#40d7ac',event:'#ff8e6b',decision:'#ffda6d',file:'#f597cf',note:'#f4bc64',board:'#b394ff'}
export default function SpaceMap(props:Props){
  const user=useAuthStore(s=>s.user?.id)
  const key=JSON.stringify(['sx:map:v1',user,props.workspace,props.project,props.board?.id])
  return <MapContent key={key} {...props} storageKey={key}/>
}

function MapContent({workspace,project,projects=[],boards=[],board,reveal,connect,storageKey}:Props&{storageKey:string}){
  const [saved]=useState(()=>readSpaceView(storageKey))
  const pendingView=useRef(saved)
  const restored=useRef(false)
  const t=useT()
  const l=useBoardLabel(),navigate=useNavigate()
  const [details,setDetails]=useState<MapCard[]>([])
  const scale=useRef<HTMLButtonElement>(null)
  const ref=useRef<HTMLCanvasElement>(null),scene=useRef<Scene>()
  const [panel,showPanel]=useState(false)
  const [question,ask]=useState('')
  const [busy,setBusy]=useState(false)
  const [notice,notify]=useState('')
  const [subset,setSubset]=useState<string[]>()
  const [similar,suggest]=useState<[string,string][]>([])
  const request=useRef<AbortController>()
  useEffect(()=>()=>request.current?.abort(),[])
  function clear(){
    request.current?.abort()
    setBusy(false);setSubset(undefined);suggest([]);notify('')
  }
  const [selected,choose]=useState(saved?.selected??''),[query,setQuery]=useState(''),[focus,setFocus]=useState(saved?.focus??false)
  function select(id:string){pendingView.current=undefined;clear();choose(id)}
  const [hidden,setHidden]=useState<string[]>(saved?.hidden??[])
  const [record,setRecord]=useState<Node>()
  const graph=useQuery({queryKey:['graph',workspace,project],refetchOnMount:'always',queryFn:()=>graphApi.getGraph(workspace,project),enabled:!!workspace})
  const cards=useBoardItems(board?.id??'',board?.nodes??[])
  const dots:Dot[]=[],links:[string,string][]=[],ids=new Map<string,string>()
  const add=(id:string,title:string,type:string,group?:string)=>{
    dots.push({id,title:title.trim()||type,type,group,color:colors[type]??'#9e98ff'})
  }
  if(board){
    for(const n of cards){
      const d=n.data
      add(n.id,d.missing?l('Недоступно','Unavailable','Недаступна'):String(d.title||d.text||d.preview||d.filename||d.url||n.type),n.type??'note',d.frame)
      if(d.entityId&&!d.missing)ids.set(d.entityId,n.id)
    }
    for(const e of board.edges)links.push([e.source,e.target])
  }else{
    for(const p of projects)if(!project||project===p.id)add(p.id,p.name,'project',p.id)
    for(const b of boards)if(!project||project===b.projectId)add(b.id,b.name,'board',b.projectId??undefined)
    for(const n of graph.data?.nodes??[]){
      add(n.id,n.label||(n.type==='note'?t.calendar.note:''),n.type==='attachment'?'file':n.type,n.projectId)
      ids.set(n.id,n.id)
    }
    const roots=new Set(dots.filter(n=>n.type==='project').map(n=>n.id))
    for(const n of dots)if(n.group&&roots.has(n.group)&&n.group!==n.id)links.push([n.group,n.id])
  }
  for(const edge of graph.data?.edges??[]){
    const a=ids.get(edge.source),b=ids.get(edge.target)
    if(a&&b)links.push([a,b])
  }
  const filtered=dots.filter(n=>!hidden.includes(n.type))
  const allowed=new Set(filtered.map(n=>n.id))
  const neighbours=new Set(links.filter(([a,b])=>allowed.has(a)&&allowed.has(b)).flatMap(([a,b])=>a===selected?[b]:b===selected?[a]:[]))
  const current=filtered.find(n=>n.id===selected)
  const material=board?cards.find(c=>c.id===selected)?.data:graph.data?.nodes.find(node=>node.id===selected)?.data
  const entityId=board?material?.entityId:selected
  const related=filtered.filter(n=>neighbours.has(n.id)&&n.type!=='project')
  const candidates=focus&&current?filtered.filter(n=>n===current||neighbours.has(n.id)):filtered
  const visible=subset?candidates.filter(n=>subset.includes(n.id)):candidates
  async function assist(findSimilar=false){
    if(busy||!filtered.length||(findSimilar&&!current))return
    clear()
    const controller=new AbortController()
    request.current=controller
    setBusy(true)
    const pool=findSimilar&&current?[current,...filtered.filter(n=>n.id!==current.id&&!neighbours.has(n.id))]:filtered
    const inputs=pool.slice(0,160)
    const positions=new Map(inputs.map((n,index)=>[n.id,index]))
    const adjacent=inputs.map(()=>new Set<number>())
    for(const [source,target] of links){
      const a=positions.get(source),b=positions.get(target)
      if(a!==undefined&&b!==undefined){adjacent[a].add(b);adjacent[b].add(a)}
    }
    const items=inputs.map((n,index)=>({
      title:n.title.slice(0,180),type:n.type,related:question.trim()&&!findSimilar?[...adjacent[index]].slice(0,20):undefined,
      group:(board?n.group:projects.find(p=>p.id===n.group)?.name)?.slice(0,80),
      status:cards.find(c=>c.id===n.id)?.data.status??graph.data?.nodes.find(c=>c.id===n.id)?.data?.status,
    }))
    try{
      const res=await api.post<{indices:number[]}>('/graph/assist',{workspaceId:workspace,items,
        question:findSimilar?undefined:question.trim()},{signal:controller.signal,timeout:65000})
      if(controller.signal.aborted)return
      const found=res.data.indices.map(i=>inputs[i]?.id).filter(Boolean)
      if(!found.length){notify(l('Совпадений нет','No matches','Супадзенняў няма'));return}
      setFocus(false);setQuery('')
      if(findSimilar&&current){
        suggest(found.map(id=>[current.id,id]))
        setSubset([current.id,...found])
      }else{
        setSubset(found);choose(found[0])
      }
    }catch{
      if(!controller.signal.aborted)notify(l('Сервис ИИ недоступен. Проверьте настройки.','AI unavailable. Check settings.','Сэрвіс ІІ недаступны.'))
    }finally{if(!controller.signal.aborted)setBusy(false)}
  }
  const results=query.trim()?filtered.filter(n=>n.title.toLowerCase().includes(query.trim().toLowerCase())).slice(0,8):[]
  // A rename changes the label, not the geometry or the camera.
  const signature=JSON.stringify([visible.map(n=>[n.id,n.group,n.type,n.color]),links,similar])
  const titleSignature=JSON.stringify(visible.map(n=>n.title))
  useEffect(()=>{scene.current?.updateLabels(visible)},[titleSignature])
  const layout=layoutId(visible)
  const remember=useRef(()=>{})
  const ready=!!board||!!graph.data
  useEffect(()=>{
    if(ready&&selected&&!current){choose('');setFocus(false)}
  },[ready,selected,current?.id])
  useLayoutEffect(()=>{
    remember.current=()=>{
      const view=scene.current
      if(!view||!ready||subset||similar.length||!dots.length)return
      saveSpaceView(storageKey,{layout,selected:current?.id??'',focus:!!current&&focus,hidden,camera:view.snapshot()})
    }
  })
  useLayoutEffect(()=>{
    const persist=()=>remember.current()
    window.addEventListener('pagehide',persist)
    return ()=>{persist();window.removeEventListener('pagehide',persist)}
  },[])
  function fitAll(){
    pendingView.current=undefined
    select('');setFocus(false);setHidden([]);setQuery('')
    scene.current?.reset()
  }
  useEffect(()=>{
    setDetails([])
    const view=mountScene(ref.current!,visible,links,id=>{select(id);if(!id)setFocus(false)},similar.filter(([,b])=>!neighbours.has(b)),percent=>{
      if(scale.current && scale.current.textContent!==percent+'%')scale.current.textContent=percent+'%'
    },setDetails)
    scene.current=view
    const last=pendingView.current
    if(ready)pendingView.current=undefined
    if(ready&&last&&last.layout===layout&&last.selected===selected&&!subset&&!similar.length){
      view.restore(last.camera)
      restored.current=true
    }
    return ()=>{
      view.dispose()
      scene.current=undefined
    }
  },[signature,ready])
  useEffect(()=>{
    scene.current?.highlight(selected,!subset&&!restored.current)
    restored.current=false
  },[selected,signature,subset,focus,ready])
  function open(n:Dot){
    if(reveal)return reveal(n.id)
    if(n.type==='board')navigate('/canvas/'+n.id)
    else if(n.type==='project')navigate('/projects/'+n.id)
    else if(n.type==='file'&&n.group)navigate('/projects/'+n.group+'?item=f-'+n.id)
    else if(n.type==='task')setRecord({id:n.id,type:'task',position:{x:0,y:0},data:{entityId:n.id}})
    else if(n.type==='note')navigate((n.group?'/projects/'+n.group+'?item=notes&':'/notes?')+'noteId='+n.id)
    else navigate(n.group?'/projects/'+n.group+'?item=p-'+n.id:'/pages/'+n.id)
  }
  const labels:Record<string,string>={
    project:l('Проекты','Projects','Праекты'),board:l('Доски','Boards','Дошкі'),page:l('Страницы','Pages','Старонкі'),
    task:l('Задачи','Tasks','Задачы'),note:l('Заметки','Notes','Нататкі'),folder:l('Папки','Folders','Папкі'),
    event:l('События','Events','Падзеі'),decision:l('Решения','Decisions','Рашэнні'),file:l('Файлы','Files','Файлы'),
    link:l('Ссылки','Links','Спасылкі'),image:l('Изображения','Images','Выявы'),text:l('Текст','Text','Тэкст')
  }
  return <section className="space-scene" data-assist={panel}>
    <canvas ref={ref} aria-label="3D"/>
    {details.map(({id,...position})=>{
      const node=visible.find(n=>n.id===id)
      if(!node||id===selected)return null
      const data=board?cards.find(c=>c.id===id)?.data:graph.data?.nodes.find(n=>n.id===id)?.data
      const source=board?data?.entityId:id
      const image=node.type==='file'&&isImage(data)
      const sheet=node.type==='file'&&/\.(xlsx|csv|tsv)$/i.test(node.title)
      const Icon=image?ImageIcon:sheet?FileSpreadsheet:FileText
      const caption=node.type==='page'?t.canvas.nodeTypes.page:image?t.modelLabels.image:
        node.title.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase()||t.canvas.nodeTypes.file
      return <aside key={id} className="map-card" style={position} data-tone={image?'image':sheet?'sheet':node.type}
        aria-label={node.title}>
        <header><Icon size={14}/>{caption}</header>
        <strong>{node.title}</strong>
        {source&&!data?.missing&&(image&&Number(data?.size)>1000000?
          <small>{t.spaceMap.selectPreview}</small>:
          <MaterialPreview compact workspace={workspace} id={source} type={node.type} image={image}/>)}
      </aside>
    })}
    <div className="space-search">
      <button className="space-ai-toggle" aria-expanded={panel} onClick={()=>{showPanel(!panel);setQuery('')}}><Sparkles size={15}/> AI</button>
      {!panel&&<><label><Search size={16}/><input type="search" placeholder={l('Найти на карте','Find on map','Знайсці на карце')} value={query}
        onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{
          if(e.key==='Escape')setQuery('')
          if(e.key==='Enter'&&results[0]){setFocus(false);select(results[0].id);setQuery('')}
        }}/></label>
      {results.map(n=><button key={n.id} onClick={()=>{setFocus(false);select(n.id);setQuery('')}}><i style={{background:n.color}}/>{n.title}</button>)}
      {query.trim()&&!results.length&&<small>{l('Ничего не найдено','No matches','Нічога не знойдзена')}</small>}
      </>}
      {panel&&<form className="space-assist" onSubmit={e=>{e.preventDefault();if(question.trim())void assist()}}>
        <textarea maxLength={500} rows={3} value={question} onChange={e=>ask(e.target.value)}
          placeholder={l('Покажи открытые задачи по тренировкам','Show open training tasks','Пакажы адкрытыя задачы')}/>
        <small>{l('ИИ получит подписи, группы, связи и статусы. Первые объекты','AI receives labels, groups, links and statuses. First items','ІІ атрымае назвы, групы, сувязі і статусы. Першыя аб’екты')} · {Math.min(filtered.length,160)} / {filtered.length}</small>
        <button type="submit" disabled={busy||!question.trim()||!filtered.length}>{l('Показать на карте','Show on map','Паказаць на карце')}</button>
        {current&&<button type="button" disabled={busy} onClick={()=>void assist(true)}>{l('Найти похожие','Find similar','Знайсці падобныя')}</button>}
      </form>}
      {(busy||notice)&&<small role="status">{busy?'…':notice}</small>}
      {subset&&<button onClick={()=>{select('');setFocus(false)}}><X size={14}/>{l('Снять фильтр','Clear filter','Зняць фільтр')} · {subset.length}</button>}
      {similar.map(([a,b])=>{
        const exists=neighbours.has(b)
        return <div className="space-suggestion" key={b}>
          <button onClick={()=>{select(b);setFocus(false)}}>{filtered.find(n=>n.id===b)?.title}</button>
          {connect&&<button disabled={exists} onClick={()=>connect(a,b)}>{exists?'✓':l('Связать','Link','Злучыць')}</button>}
        </div>
      })}
    </div>
    {graph.isError?<button className="space-message" onClick={()=>void graph.refetch()}>{l('Связи недоступны. Повторить','Retry loading links','Паўтарыць загрузку сувязяў')}</button>:
      !dots.length&&<span className="space-message">{graph.isLoading?'…':l('Пока нет объектов','No items yet','Пакуль няма аб’ектаў')}</span>}
    {current&&<div className="space-info">
      <button aria-label={t.common.close} className="float-right" onClick={()=>{select('');setFocus(false)}}><X size={16}/></button>
      <strong><i style={{background:current.color}}/>{current.title}</strong>
      {entityId&&!material?.missing&&['page','file'].includes(current.type)&&
        <MaterialPreview key={entityId} id={entityId} workspace={workspace} type={current.type}
          image={current.type==='file'&&isImage(material)}/>}
      {!!related.length&&<nav className="map-related" aria-label={t.spaceMap.connections}>
        <small>{t.spaceMap.connections}</small>
        {related.map(n=><button key={n.id} onClick={()=>{select(n.id)}} title={n.title}>
          <i style={{background:n.color}}/>{n.title}</button>)}
      </nav>}
      <div><button aria-pressed={focus} onClick={()=>{clear();setFocus(!focus)}}><Focus size={16}/>{l('Связи','Links','Сувязі')} · {neighbours.size}</button>
        <button onClick={()=>open(current)}>{board?l('На доску','On board','На дошку'):l('Открыть','Open','Адкрыць')}<ArrowUpRight size={16}/></button></div>
    </div>}
    <div className="space-camera">
      <button aria-label={t.canvas.zoomOut} onClick={()=>scene.current?.zoom(1.3)}><Minus size={16}/></button>
      <button ref={scale} className="map-scale" title={l('Показать всё','Fit all','Паказаць усё')} onClick={fitAll}>100%</button>
      <button aria-label={t.canvas.zoomIn} onClick={()=>scene.current?.zoom(.75)}><Plus size={16}/></button>
    </div>
    <div className="space-layers">
      {Array.from(new Set(dots.map(n=>n.type)),type=><button key={type} aria-pressed={!hidden.includes(type)}
        onClick={()=>{
          select('');setFocus(false)
          setHidden(prev=>prev.includes(type)?prev.filter(t=>t!==type):[...prev,type])
        }}><i style={{background:colors[type]??'#9e98ff'}}/>{labels[type]??type} · {dots.filter(n=>n.type===type).length}</button>)}
    </div>
    <small className="space-hint">{l('Вращайте мышью · Колесо меняет масштаб','Drag to orbit · Scroll to zoom','Круціце мышшу · Кола змяняе маштаб')}</small>
    {record&&<RecordEditor node={record} close={()=>setRecord(undefined)}/>}
  </section>
}

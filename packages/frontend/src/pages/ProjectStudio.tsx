import { MaterialConnections } from './MaterialConnections'
import { useProjectLayout } from '@/lib/projectLayout'
import { BoardGallery } from './BoardGallery'
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate, useSearchParams, useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Menu, Search, ArrowUp, Sparkles, Star, PanelLeftClose, Ellipsis, Copy, FolderOpen, Brain, CalendarDays, CheckSquare, ChevronRight, Database, Download, File, FileImage,
  FilePlus2, FileSpreadsheet, FileText, Folder, FolderPlus, LayoutDashboard, PanelLeft, Presentation, Upload, X } from 'lucide-react'
import { useStudioStore } from '@/stores/studioStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { api, projectApi, attachmentContentUrl, collectionApi, pageApi, uploadApi, type Project } from '@/api/client'
import { AiSidebar } from '@/components/ai/AiSidebar'
import { OfficeFile } from './OfficeFile'
import { ViewerContent } from '@/components/sources/FileViewer'
import { useLanguageStore } from '@/stores/languageStore'
import { useAuthStore } from '@/stores/authStore'
import { useBillingStore } from '@/stores/billingStore'
import { useT } from '@/i18n'
import { pickLocalized } from '@/lib/localized'
import { ancestors, canMove, projectTree, type Material, type ProjectFile } from '@/lib/projectTree'
import { PageEditorPage } from './PageEditorPage'
import { NotesPage } from './NotesPage'
import { ProjectMemoryPage } from './ProjectMemoryPage'
import { FilesPage } from './FilesPage'
import { TasksPage } from './TasksPage'
import { CalendarEntryModal, CalendarPage } from './CalendarPage'
import { Modal } from '@/components/common/Modal'
import { CreateTaskModal } from '@/components/tasks/CreateTaskModal'
import { useUIStore } from '@/stores/uiStore'
import { ProjectBrief, type Snapshot } from './ProjectBrief'
import './projectStudio.css'

function readKeys(key:string) {
  try {
    const value=JSON.parse(localStorage.getItem(key)??'[]')
    return new Set<string>(Array.isArray(value)?value.filter(v=>typeof v==='string'):[])
  }catch{return new Set<string>()}
}

function glyph(item: Material) {
  if (item.folder) return <Folder className="ps-folder"/>
  if (!item.file) return <FileText className="ps-doc"/>
  const ext=item.title.split('.').pop()?.toLowerCase() ?? ''
  if (['xlsx','xls','ods','csv'].includes(ext)) return <FileSpreadsheet className="ps-sheet"/>
  if (['pptx','ppt','odp'].includes(ext)) return <Presentation className="ps-slide"/>
  if (item.file.mimeType.startsWith('image/')) return <FileImage className="ps-folder"/>
  if (['doc','docx','odt','txt','md'].includes(ext)) return <FileText className="ps-doc"/>
  return <File/>
}

type PreviewNode={text?:string;type?:string;content?:PreviewNode[]}
function previewText(node:PreviewNode):string{
  if(node.type==='hardBreak')return '\n'
  return node.text??(node.content??[]).map(previewText).join(node.type==='paragraph'||node.type==='heading'?'':node.type==='tableRow'?'\t':'\n')
}
function PagePreview({id,empty}:{id:string;empty:string}){
  const t=useT()
  const page=useQuery({queryKey:['page',id],queryFn:()=>pageApi.getById(id)})
  return <article className="p-5 whitespace-pre-wrap break-words leading-relaxed">{page.isError?t.common.error:!page.data?'…':previewText((page.data.content||{}) as PreviewNode)||empty}</article>
}

export function ProjectStudio({ project, aiBusy, onAsk, actions, pageList }: {pageList:ReactNode; project:Project; aiBusy:boolean; actions:ReactNode; onAsk?:(text:string,resume?:boolean)=>void}) {
  const t=useT()
  const language=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
  const user=useAuthStore(s=>s.user?.id)
  const frozen=useBillingStore(s=>s.frozen)
  const id=project.id
  const {cover}=useProjectLayout()
  const [side,setSide]=useState('')
  const primary=useRef<HTMLDivElement>(null)
  const root='/projects/'+id
  const qc=useQueryClient()
  const [params,setParams]=useSearchParams()
  const active=params.get('item')==='graph'?'ideas':params.get('item') || 'home'
  const [query,setQuery]=useState('')
  const [searching,setSearching]=useState(false)
  const [prompt,setPrompt]=useState('')
  const [request,setRequest]=useState<{text:string;projectResume?:boolean;draft?:boolean}>()
  const [chatBusy,setChatBusy]=useState(false)
  const recentKey='sinoutx:focus:'+user+':'+id
  const [opened,setOpened]=useState<string[]>(()=>{
    try{
      const keys=JSON.parse(sessionStorage.getItem(recentKey)??'[]')
      return Array.isArray(keys)?keys.filter(k=>typeof k==='string'&&/^[pf]-[A-Za-z0-9_-]{1,80}$/.test(k)).slice(0,6):[]
    }catch{return []}
  })
  useEffect(()=>{
    try{sessionStorage.setItem(recentKey,JSON.stringify(opened))}catch{/* storage unavailable */}
  },[opened,recentKey])
  const [attached,setAttached]=useState<string>()
  const lastView=useRef('home')
  const chatAvailable=!!onAsk&&!frozen
  const chatLabel=l('Чат проекта','Project chat','Чат праекта')
  const conversation=params.get('conversation')
  const targetConversation=useRef<string|null>(null)
  if(conversation)targetConversation.current=conversation
  const [chatMounted,setChatMounted]=useState(active==='chat')
  const [dialog,setDialog]=useState('')
  const [name,setName]=useState('')
  const [creating,setCreating]=useState(false)
  const createRef=useRef<HTMLDivElement>(null)
  const {sidebarOpen,toggleSidebar}=useUIStore()
  const createLabel=l('Создать','Create','Стварыць')
  const manageLabel=l('Управление проектом','Project settings','Кіраванне праектам')
  const about=l('О проекте','Project details','Пра праект')
  useEffect(()=>{
    if(!creating)return
    const outside=(e:PointerEvent)=>{if(!createRef.current?.contains(e.target as Node))setCreating(false)}
    const esc=(e:KeyboardEvent)=>{if(e.key==='Escape')setCreating(false)}
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',esc)
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',esc)}
  },[creating])
  const navigate=useNavigate()
  const workspace=useWorkspaceStore(s=>s.currentWorkspaceId)
  const projects=useQuery({queryKey:['projects',workspace],queryFn:()=>projectApi.listByWorkspace(workspace!),enabled:!!workspace,staleTime:30000})
  const shared=useQuery({queryKey:['projects-shared'],queryFn:projectApi.listShared,staleTime:30000})
  const options=[...new Map([project,...(Array.isArray(projects.data)?projects.data:[]),...(Array.isArray(shared.data)?shared.data:[])]
    .filter(v=>v.id===id||(!v.isSystem&&!v.isModule&&v.status==='ACTIVE')).map(v=>[v.id,v])).values()]
  const pref='sx-tree:'+user+':'+id
  const [expandedKeys,setExpandedKeys]=useState(()=>readKeys(pref+':expanded'))
  const [pins,setPins]=useState(()=>readKeys(pref+':pins'))
  const [hidden,setHidden]=useState(false)
  const widthKey='sx-tree-width:'+user
  const clamp=(v:number)=>Math.max(214,Math.min(400,v))
  const [width,setWidth]=useState(()=>{try{return clamp(Number(localStorage.getItem(widthKey))||260)}catch{return 260}})
  useEffect(()=>{try{localStorage.setItem(widthKey,String(width))}catch{}},[width,widthKey])
  useEffect(()=>{try{
    localStorage.setItem(pref+':expanded',JSON.stringify([...expandedKeys]))
    localStorage.setItem(pref+':pins',JSON.stringify([...pins]))
  }catch{}},[expandedKeys,pins,pref])
  function pin(key:string) {
    setPins(old=>{const next=new Set(old);if(next.has(key))next.delete(key);else next.add(key);return next})
  }
  const pinLabel=(key:string)=>pins.has(key)?l('Открепить','Unpin','Адмацаваць'):l('Закрепить','Pin','Замацаваць')
  const [drawer,setDrawer]=useState(false)
  const [drag,setDrag]=useState('')
  const upload=useRef<HTMLInputElement>(null)
  const storeKey='sx-project-tabs:'+user+':'+id
  const [tabs,setTabs]=useState<string[]>(()=>{
    try {
      const v=JSON.parse(localStorage.getItem(storeKey)??sessionStorage.getItem(storeKey)??'[]')
      return Array.isArray(v)?v.filter(k=>typeof k==='string'&&/^[fp]-/.test(k)).slice(-12):[]
    } catch {return []}
  })
  const tabStrip=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    tabStrip.current?.querySelector('[data-active=true]')?.scrollIntoView({inline:'nearest',block:'nearest'})
  },[tabs,active])
  const [menu,setMenu]=useState<{key:string;x:number;y:number}|null>(null)
  const menuRef=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(!menu)return
    const closeMenu=()=>setMenu(null)
    const away=(e:Event)=>{if(!menuRef.current?.contains(e.target as Node))closeMenu()}
    const esc=(e:KeyboardEvent)=>{if(e.key==='Escape')closeMenu()}
    menuRef.current?.querySelector('button')?.focus()
    document.addEventListener('keydown',esc)
    document.addEventListener('pointerdown',away)
    document.addEventListener('focusin',away)
    window.addEventListener('resize',closeMenu)
    return ()=>{
      document.removeEventListener('keydown',esc)
      document.removeEventListener('pointerdown',away)
      document.removeEventListener('focusin',away)
      window.removeEventListener('resize',closeMenu)
    }
  },[menu])
  const office=useQuery({queryKey:['office-enabled'],queryFn:()=>api.get<{enabled:boolean}>('/office/status').then(r=>r.data.enabled),retry:false,staleTime:60000})
  const pages=useQuery({queryKey:['pages','tree',id],queryFn:()=>pageApi.getTree(id)})
  const files=useQuery({queryKey:['attachments','project-index',id],queryFn:()=>api.get<ProjectFile[]>(root+'/files').then(r=>r.data),retry:false})
  const collections=useQuery({queryKey:['collections',id],queryFn:()=>collectionApi.listByProject(id),retry:false})
  const brief=useQuery({queryKey:['project',id,'brief'],queryFn:()=>api.get<Snapshot>(root+'/brief').then(r=>r.data),retry:false})
  const writable=brief.data?.writable && !frozen && project.status==='ACTIVE'
  const {roots,index}=useMemo(()=>projectTree(pages.data??[],files.data??[]),[pages.data,files.data])
  const officeFiles=useMemo(()=>office.data&&writable?(files.data??[])
    .filter(file=>/\.(docx|xlsx)$/i.test(file.filename))
    .map(file=>({id:file.id,name:file.filename,
      path:[project.name,...ancestors(index,index.get('f-'+file.id)).map(node=>node.title)].join(' / ')})):[],
    [office.data,writable,files.data,index,project.name])
  const current=index.get(active)
  const focused=current&&!current.folder?current.key:undefined
  useEffect(()=>{
    if(focused)setOpened(keys=>keys[0]===focused?keys:[focused,...keys.filter(k=>k!==focused)].slice(0,6))
  },[focused])
  const recentKeys=opened.filter(key=>key!==attached&&index.has(key)&&!index.get(key)?.folder).slice(0,5)
  useEffect(()=>{
    if(!current||current.folder)return
    const {setFocus}=useStudioStore.getState()
    setFocus({projectId:id,key:current.key,title:current.title})
    return ()=>setFocus()
  },[id,current])
  const parents=ancestors(index,current)
  const folder=current?.folder?current:parents.slice().reverse().find(p=>p.folder)
  const activity=useQuery({
    queryKey:['project',id,'changes'],enabled:active==='details',
    queryFn:()=>api.get<{item:string;title:string;kind:string;time:string;english?:string;version?:number;taskId?:string}[]>(root+'/changes').then(r=>r.data),
  })
  const eventNames:Record<string,string>={
    page:l('Версия страницы','Page version','Версія старонкі'),
    ai:l('ИИ · готово','AI · done','ШІ · гатова'),aiError:l('ИИ · ошибка','AI · failed','ШІ · памылка'),
    office:l('Версия файла','File version','Версія файла'),status_changed:l('Статус','Status','Статус'),priority_changed:l('Приоритет','Priority','Прыярытэт'),
    title_changed:l('Название','Title','Назва'),assignee_changed:l('Исполнитель','Assignee','Выканаўца'),
    due_date_changed:l('Срок','Due date','Тэрмін'),
  }
  const recyclePath=root+'/deleted-pages'
  const deleted=useQuery({
    queryKey:['deleted-pages',id],enabled:!!writable&&active==='details',
    queryFn:()=>api.get<{id:string;title:string;deletedAt:string}[]>(recyclePath).then(r=>r.data),
  })
  const restore=useMutation({
    mutationFn:(key:string)=>api.post(recyclePath+'/'+key+'/restore',{}),
    onSuccess:async()=>{
      await Promise.all(['deleted-pages','pages','attachments','recent-pages','project'].map(k=>qc.invalidateQueries({queryKey:[k]})))
    }
  })
  const views=[
    {key:'home',title:t.project.overview,icon:LayoutDashboard},
    ...(chatAvailable?[{key:'chat',title:chatLabel,icon:Sparkles}]:[]),
    {key:'notes',title:t.projectViews.notes,icon:FilePlus2},
    {key:'memory',title:t.projectViews.memory,icon:Brain},
    {key:'pages',title:t.projectViews.pages,icon:FileText},
    {key:'sources',title:t.projectViews.sources,icon:Folder},
    {key:'details',title:about,icon:FileText},
    {key:'ideas',title:l('Пространство','Space','Прастора'),icon:Presentation},
    {key:'tasks',title:t.projectViews.tasks,icon:CheckSquare},
    {key:'calendar',title:t.projectViews.calendar,icon:CalendarDays},
  ]
  const extraViews=views.filter(v=>!['home','chat','tasks','calendar','memory'].includes(v.key))
  const moreRef=useRef<HTMLDetailsElement>(null)
  useEffect(()=>{
    if(moreRef.current && extraViews.some(v=>v.key===active))moreRef.current.open=true
  },[active])
  const exists=!!current || views.some(v=>v.key===active)
  useEffect(()=>{
    if (current && !current.folder) setTabs(old=>old.includes(active)?old:[...old,active].slice(-12))
  },[active,current])
  useEffect(()=>{try{localStorage.setItem(storeKey,JSON.stringify(tabs))}catch{/* session storage disabled */}},[tabs,storeKey])
  function open(key:string) {
    setParams(key==='home'?{}:{item:key})
    setDrawer(false)
    setQuery('');setSearching(false);setCreating(false)
    const node=index.get(key)
    const path=ancestors(index,node)
    setExpandedKeys(old=>{const next=new Set(old);for(const p of path)next.add(p.key);if(node?.folder)next.add(key);return next})
  }
  useEffect(()=>{
    if(active==='chat')setChatMounted(true)
    else lastView.current=active
  },[active])
  const material=!!current&&!current.folder
  const [selection,setSelection]=useState('')
  useEffect(()=>{
    setSelection('')
    if(!material||!chatAvailable)return
    function capture(){
      const range=window.getSelection()
      setSelection(range&&primary.current?.contains(range.anchorNode)&&primary.current?.contains(range.focusNode)?range.toString().trim():'')
    }
    document.addEventListener('selectionchange',capture)
    return ()=>document.removeEventListener('selectionchange',capture)
  },[material,active,chatAvailable])
  const second=material&&active!==side?index.get(side):undefined
  const docked=material&&side==='chat'&&chatAvailable
  useEffect(()=>{
    if(docked){setChatMounted(true);setAttached(active)}
  },[active,docked])
  function askDraft(text:string){
    setAttached(active)
    setSide('chat')
    setRequest({text,draft:true})
  }
  const attachedItem=attached?index.get(attached):undefined
  function showChat(text?:string,projectResume=false){
    if(!chatAvailable)return
    if(active!=='chat')setAttached(current&&!current.folder?current.key:undefined)
    if(text)setRequest({text,projectResume})
    open('chat')
  }
  // Only consume a dashboard submission once. Reloading the URL cannot resend it.
  const chatToken=useLocation().state?.chatToken
  useEffect(()=>{
    const pending=useStudioStore.getState().pendingChat
    if(!chatAvailable||active!=='chat'||!pending||pending.projectId!==id||pending.token!==chatToken)return
    useStudioStore.setState({pendingChat:undefined})
    setRequest({text:pending.text,projectResume:pending.projectResume})
  },[chatAvailable,active,id,chatToken])
  const chatAction=useRef(()=>{})
  chatAction.current=()=>active==='chat'?open(lastView.current):showChat()
  useEffect(()=>{
    if(!chatAvailable)return
    useStudioStore.setState({openChat:()=>chatAction.current()})
    return ()=>useStudioStore.setState({openChat:undefined})
  },[chatAvailable])
  function close(key:string) {
    const rest=tabs.filter(k=>k!==key && index.has(k)&&!index.get(k)?.folder)
    setTabs(rest)
    if(active===key)open(rest.at(-1)??'home')
  }
  const changes=useMutation({
    mutationFn:async (perform:()=>Promise<string>)=>perform(),
    onSuccess:async key=>{
      await Promise.all([['pages','tree',id],['attachments'],['project',id]].map(queryKey=>qc.invalidateQueries({queryKey})))
      open(key)
    }
  })
  function submitName() {
    const title=name.trim()
    if(!title||changes.isPending)return
    const pageId=folder?.key.slice(2)
    const kind=dialog
    changes.mutate(async()=>{
      if(kind==='PAGE'||kind==='FOLDER')return 'p-'+(await pageApi.create({projectId:id,type:kind,title,parentPageId:pageId})).id
      const r=await api.post<{id:string}>('/office/create',{projectId:id,pageId,ext:kind,name:title})
      return 'f-'+r.data.id
    },{onSuccess:()=>setDialog('')})
  }
  function move(key:string,target:Material|null) {
    if(!writable||changes.isPending||!canMove(index,key,target))return
    const parent=target?.key.slice(2)??null
    changes.mutate(async()=>{
      if(key.startsWith('f-')) await uploadApi.update(key.slice(2),{pageId:parent})
      else await pageApi.update(key.slice(2),{parentPageId:parent})
      return key
    })
  }
  function drop(target:Material|null) {
    return {
      onDragOver:(e:DragEvent)=>{if(canMove(index,drag,target)) e.preventDefault()},
      onDrop:(e:DragEvent)=>{e.preventDefault();move(drag,target);setDrag('')}
    }
  }
  function node(item:Material):ReactNode {
    const expandable=!!item.children.length && !query
    const expanded=expandedKeys.has(item.key)
    return <div key={item.key}>
      <div className="ps-row" data-active={active===item.key} draggable={!!writable&&!changes.isPending}
        onContextMenu={e=>{if(item.file){e.preventDefault();setMenu({key:item.key,x:e.clientX,y:e.clientY})}}}
        onDragStart={e=>{e.dataTransfer.setData('text/plain',item.key);setDrag(item.key)}} onDragEnd={()=>setDrag('')}
        {...(item.folder?drop(item):{})}>
        {expandable?<button aria-label={item.title} aria-expanded={expanded} onClick={()=>setExpandedKeys(old=>{
          const next=new Set(old);if(expanded)next.delete(item.key);else next.add(item.key);return next
        })}><ChevronRight style={{transform:expanded?'rotate(90deg)':undefined}}/></button>:<span style={{width:18}}/>}
        <button className="ps-entry" onClick={()=>open(item.key)} title={item.title}>{glyph(item)}<span>{item.title||t.pages.untitled}</span></button>
        {item.file&&<button className="ps-more" aria-label={l('Действия','Actions','Дзеянні')+' · '+item.title}
          onClick={e=>{const r=e.currentTarget.getBoundingClientRect();setMenu({key:item.key,x:r.left,y:r.bottom})}}><Ellipsis/></button>}
      </div>
      {expanded&&expandable&&<div className="ps-branch">{item.children.map(node)}</div>}
    </div>
  }
  const all=[...index.values()]
  const favorites=[...pins].map(k=>index.get(k)).filter((item):item is Material=>!!item)
  const recent=all.filter(i=>!i.folder).sort((a,b)=>{
    const left=opened.indexOf(a.key),right=opened.indexOf(b.key)
    return (left<0?Infinity:left)-(right<0?Infinity:right)||(b.date??'').localeCompare(a.date??'')
  }).slice(0,4)
  const results=query?all.filter(i=>i.title.toLowerCase().includes(query.toLowerCase())):roots
  const cards=(items:Material[])=><div className="ps-cards">{items.map(i=><button key={i.key} onClick={()=>open(i.key)}>
    {glyph(i)}<span><strong>{i.title||t.pages.untitled}</strong><small>{i.folder?i.children.length+' '+t.project.entries:i.file?i.file.filename.split('.').pop()?.toUpperCase():l('Заметка','Note','Нататка')}{i.date?' · '+new Date(i.date).toLocaleDateString(language):''}</small></span>
  </button>)}</div>
  const treeLabel=l('Материалы','Materials','Матэрыялы')
  const uploadLabel=l('Загрузить файл','Upload file','Загрузіць файл')
  const choices=[
    ['FOLDER',l('Папка','Folder','Папка'),FolderPlus],
    ['PAGE',l('Заметка','Note','Нататка'),FilePlus2],
    ['docx',l('Документ','Document','Дакумент'),FileText],
    ['xlsx',l('Таблица','Spreadsheet','Табліца'),FileSpreadsheet],
    ['pptx',l('Презентация','Presentation','Прэзентацыя'),Presentation],
    ['task',l('Задача','Task','Задача'),CheckSquare],
    ['event',l('Событие','Event','Падзея'),CalendarDays],
    ['upload',uploadLabel,Upload],
  ] as const
  const named=choices.find(([key])=>key===dialog&&['FOLDER','PAGE','docx','xlsx','pptx'].includes(key))
  const docs=tabs.filter(k=>index.has(k)&&!index.get(k)?.folder)
  const selected=menu&&index.get(menu.key)
  return <div className="ps-frame">
    {dialog==='connections'&&material&&<MaterialConnections key={active} canSuggest={!!writable} root={root} item={active} close={()=>setDialog('')}
      ask={chatAvailable?askDraft:undefined} l={l}/>}
    <Modal open={dialog==='manage'} title={manageLabel} onClose={()=>setDialog('')} className="max-w-sm">
      <div className="ps-actions">
        <button className="btn-ghost" onClick={()=>{setDialog('');open('memory')}}><Brain size={15}/>{t.projectViews.memory}</button>
        {actions}
      </div>
    </Modal>
    {named&&<Modal open title={named[1]} onClose={()=>setDialog('')} className="max-w-sm">
      <form className="flex flex-col gap-4" onSubmit={e=>{e.preventDefault();submitName()}}>
        <input autoFocus className="ps-search" placeholder={l('Название','Name','Назва')} value={name} maxLength={200} onChange={e=>setName(e.target.value)}/>
        {folder&&<small>{folder.title}</small>}
        {changes.isError&&<p role="alert">{t.common.error}</p>}
        <button className="btn-primary" type="submit" disabled={!name.trim()||changes.isPending}>{createLabel}</button>
      </form>
    </Modal>}
    {dialog==='task'&&<CreateTaskModal open projectId={id} onClose={()=>{setDialog('');void brief.refetch()}}/>}
    {dialog==='event'&&<CalendarEntryModal projectId={id} projects={[project]} start={new Date().toISOString()}
      onClose={()=>setDialog('')} onSaved={()=>{setDialog('');void qc.invalidateQueries({queryKey:['calendar-agenda']})}}/>}
    {menu&&selected?.file&&createPortal(<div className="ps-context" ref={menuRef} role="group" aria-label={selected.title}
      style={{left:Math.max(8,Math.min(menu.x,window.innerWidth-248)),top:Math.max(8,Math.min(menu.y,window.innerHeight-260))}}>
      <strong>{selected.title}</strong>
      <button onClick={()=>{open(selected.key);setMenu(null)}}><FolderOpen/>{l('Открыть','Open','Адкрыць')}</button>
      <a href={attachmentContentUrl(selected.file.id)} download={selected.title} onClick={()=>setMenu(null)}><Download/>{t.common.download}</a>
      <button onClick={()=>{pin(selected.key);setMenu(null)}}><Star/>{pinLabel(selected.key)}</button>
      <button onClick={async()=>{
        const link=new URL(window.location.href)
        link.search=new URLSearchParams({item:selected.key}).toString()
        try{await navigator.clipboard.writeText(link.href)}catch{window.prompt(l('Ссылка','Link','Спасылка'),link.href)}
        setMenu(null)
      }}><Copy/>{l('Копировать ссылку','Copy link','Капіяваць спасылку')}</button>
      {writable&&<select aria-label={l('Переместить','Move','Перамясціць')} value="" disabled={changes.isPending}
        onChange={e=>{move(selected.key,index.get(e.target.value)??null);setMenu(null)}}>
        <option disabled value="">{l('Переместить…','Move to…','Перамясціць…')}</option>
        {selected.parent&&<option value="root">{project.name}</option>}
        {all.filter(n=>n.folder&&canMove(index,selected.key,n)).map(n=><option key={n.key} value={n.key}>{[...ancestors(index,n),n].map(a=>a.title).join(' / ')}</option>)}
      </select>}
    </div>,document.body)}
    <div className="ps-stage" data-drawer={drawer} data-folded={hidden} style={{'--tree-width':width+'px'} as React.CSSProperties}>
      <div className="ps-resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={treeLabel}
        aria-valuenow={width} aria-valuemin={214} aria-valuemax={400}
        onDoubleClick={()=>setWidth(260)}
        onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setWidth(clamp(width+(e.key==='ArrowRight'?12:-12)))}}}
        onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId)}}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(clamp(Math.round(e.clientX-e.currentTarget.parentElement!.getBoundingClientRect().left)))}}
      />
      <div className="ps-tabs">
        <button className="ps-fold" title={treeLabel} aria-label={treeLabel} aria-expanded={!hidden} onClick={()=>setHidden(!hidden)}>
          {hidden?<PanelLeft/>:<PanelLeftClose/>}
        </button>
        <button className="ps-menu" aria-label={treeLabel} aria-expanded={drawer} onClick={()=>setDrawer(!drawer)}><PanelLeft/></button>
        {!sidebarOpen&&<button className="ps-global" aria-label={t.sidebar.projects} onClick={toggleSidebar}><Menu/></button>}
        <button className="ps-mobile-title" aria-expanded={drawer} onClick={()=>setDrawer(!drawer)}>{project.name}</button>
        <div className="ps-tabstrip" ref={tabStrip}>
          {chatAvailable&&<button className="ps-chat-tab" data-active={active==='chat'} aria-label={chatLabel}
            title={chatLabel} onClick={()=>showChat()}><Sparkles/><span>{chatLabel}</span>{chatBusy&&<i/>}</button>}
          {!chatAvailable&&!docs.length&&<strong className="ps-section-title">{['home','notes','memory','sources','tasks','calendar'].includes(active)?l('Рабочее пространство','Workspace','Працоўная прастора'):current?.title??views.find(v=>v.key===active)?.title}</strong>}
          {docs.map(k=>{
            const item=index.get(k)!
            return <div key={k} className="ps-tab" data-active={active===k}>
              <button onClick={()=>open(k)} title={item.title}>{glyph(item)}<span>{item.title}</span></button>
              <button aria-label={t.common.close+' '+item.title} onClick={()=>close(k)}><X/></button>
            </div>
          })}
        </div>
        <button className="ps-manage" aria-label={manageLabel} title={manageLabel} onClick={()=>setDialog('manage')}><Ellipsis/></button>
      </div>
      <nav aria-label={treeLabel}>
        {!sidebarOpen&&<button className="ps-mobile-global" onClick={()=>{setDrawer(false);toggleSidebar()}}><Menu/>{l('Главное меню','Main menu','Галоўнае меню')}</button>}
        <select className="ps-project" value={id} aria-label={t.sidebar.projects} onChange={e=>navigate('/projects/'+e.target.value)}>
          {options.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        {writable&&<div ref={createRef} className="ps-create">
          <button className="ps-add" aria-expanded={creating} onClick={()=>setCreating(!creating)}><Plus/>{createLabel}</button>
          {creating&&<div className="ps-choices">
            {choices.filter(([kind])=>office.data||!['docx','xlsx','pptx'].includes(kind)).map(([kind,label,Icon])=>
              <button key={kind} disabled={changes.isPending} onClick={()=>{
                setCreating(false);setName('');changes.reset()
                if(kind==='upload')upload.current?.click()
                else setDialog(kind)
              }}><Icon/>{label}</button>)}
          </div>}
          <input hidden type="file" ref={upload} onChange={e=>{
            const file=e.target.files?.[0];e.target.value=''
            if(file)changes.mutate(async()=> 'f-'+(await uploadApi.upload(file,project.workspaceId,{projectId:id,pageId:folder?.key.slice(2)})).id)
          }}/>
        </div>}
        {views.filter(v=>['home','tasks','calendar'].includes(v.key)).map(v=><button key={v.key} data-active={active===v.key} onClick={()=>open(v.key)}><v.icon/>{v.title}</button>)}
        {!!favorites.length&&!query&&<>
          <div className="ps-heading">{l('Избранное','Favorites','Абранае')}</div>
          {favorites.map(item=><div key={item.key} className="ps-row" data-active={item.key===active}>
            <button className="ps-entry" title={item.title} onClick={()=>open(item.key)}>{glyph(item)}<span>{item.title}</span></button>
            <button className="ps-pin" title={pinLabel(item.key)} aria-label={pinLabel(item.key)} onClick={()=>pin(item.key)}><Star fill="currentColor"/></button>
          </div>)}
        </>}
        <div className="ps-heading" {...drop(null)}>{treeLabel}
          <button aria-label={t.common.search} aria-expanded={searching} onClick={()=>{setSearching(!searching);setQuery('')}}>{searching?<X/>:<Search/>}</button>
        </div>
        {searching&&<input className="ps-search" type="search" autoFocus value={query} placeholder={t.common.search} aria-label={t.common.search}
          onKeyDown={e=>{if(e.key==='Escape'){setSearching(false);setQuery('')}}} onChange={e=>setQuery(e.target.value)}/>}
        {drag&&<div className="ps-heading" {...drop(null)}>{l('В корень проекта','Project root','У корань праекта')}</div>}
        {results.map(node)}
        {pages.isLoading||files.isLoading?'…':!results.length&&<small>{query?l('Нет совпадений','No matches','Няма супадзенняў'):t.project.noPages}</small>}
        {(files.isError||pages.isError)&&<button onClick={()=>{void files.refetch();void pages.refetch()}}>{t.common.error} · {l('Повторить','Retry','Паўтарыць')}</button>}
        {collections.data?.map(c=><Link key={c.id} to={root+'/c/'+c.id}><Database/>{pickLocalized(c.name,language)}</Link>)}
        <details ref={moreRef} className="ps-more-views">
          <summary>{l('Ещё','More','Яшчэ')}</summary>
          {extraViews.map(v=><button key={v.key} data-active={active===v.key} aria-current={active===v.key?'page':undefined} onClick={()=>open(v.key)}><v.icon/>{v.title}</button>)}
        </details>
      </nav>
      <div className="ps-body" data-split={docked||!!second}>
        {chatAvailable&&(chatMounted||active==='chat'||docked)&&<AiSidebar conversation={targetConversation.current} allowSavePage={!!writable} embedded open={active==='chat'||docked}
          context={{workspaceId:project.workspaceId,projectId:id,projectName:project.name,
            recentMaterials:recentKeys,officeSuggestions:active==='chat'&&!!officeFiles.length,
            ...(attachedItem?.file?{attachmentId:attachedItem.file.id,attachmentName:attachedItem.title}
              :attachedItem?{pageId:attachedItem.key.slice(2),pageName:attachedItem.title}:{})}}
          sourceIndex={index} onOpenSource={key=>{setAttached(key);setSide('chat');open(key)}}
          officeFiles={active==='chat'?officeFiles:undefined}
          onOpenOffice={fileId=>{setSide('');setAttached('f-'+fileId);open('f-'+fileId)}}
          recentTitles={recentKeys.map(key=>index.get(key)!.title)}
          onClearRecent={()=>setOpened(keys=>keys.filter(k=>k===attached))}
          homeRequest={request} onBusyChange={setChatBusy} onDetach={()=>{
            setOpened(keys=>keys.filter(k=>k!==attached))
            setAttached(undefined)
          }}
          onClose={()=>docked?setSide(''):open(lastView.current)}/>}
        <div ref={primary} className="ps-primary">
        {changes.isError&&<button role="alert" onClick={()=>changes.reset()}>{l('Не удалось изменить проект','Project update failed','Не ўдалося змяніць праект')} <X/></button>}
        {current&&<div className="ps-path">
          <button onClick={()=>open('home')}>{treeLabel}</button>
          {parents.map(p=><button key={p.key} onClick={()=>open(p.key)}><ChevronRight/>{p.title}</button>)}
          <strong>{current.title}</strong>
          {material&&project.status==='ACTIVE'&&<button onClick={()=>setDialog('connections')}>{l('Связи','Links','Сувязі')}</button>}
          <button title={pinLabel(active)} aria-label={pinLabel(active)} aria-pressed={pins.has(active)} className="ps-pin" onClick={()=>pin(active)}>
            <Star fill={pins.has(active)?'currentColor':'none'}/>
          </button>
          {writable&&<select disabled={changes.isPending} value="" aria-label={l('Переместить','Move','Перамясціць')} onChange={e=>move(active,index.get(e.target.value)??null)}>
            <option disabled value="">{l('Переместить…','Move to…','Перамясціць…')}</option>
            {current.parent&&<option value="root">{project.name}</option>}
            {all.filter(n=>n.folder&&canMove(index,active,n)).map(n=><option key={n.key} value={n.key}>{[...ancestors(index,n),n].map(a=>a.title).join(' / ')}</option>)}
          </select>}
          {selection&&<button onMouseDown={e=>e.preventDefault()} onClick={()=>askDraft(l('Объясни выделенный фрагмент','Explain this selection','Растлумач вылучаны фрагмент')+'\n'+selection)}>
            <Sparkles/>{l('Спросить о выделении','Ask about selection','Спытаць пра вылучанае')}
          </button>}
          {material&&<select aria-label={l('Открыть рядом','Open alongside','Адкрыць побач')} value={docked?'chat':second?.key||''} onChange={e=>setSide(e.target.value)}>
            <option value="">{docked||second?l('Закрыть панель','Close panel','Закрыць панэль'):l('Открыть рядом…','Open alongside…','Адкрыць побач…')}</option>
            {chatAvailable&&<option value="chat">{chatLabel}</option>}
            {all.filter(n=>!n.folder&&n.key!==active).map(n=><option key={n.key} value={n.key}>{[...ancestors(index,n),n].map(a=>a.title).join(' / ')}</option>)}
          </select>}
          {current.file&&<a href={attachmentContentUrl(current.file.id)} download={current.title} aria-label={t.common.download}><Download/></a>}
        </div>}
        {active==='home'&&<div className="ps-overview ps-home">
          <h1 className="ps-cover" style={cover(project)}>{project.name}</h1>
          {onAsk&&!frozen&&<form className="ps-ask" onSubmit={e=>{
            e.preventDefault()
            if(prompt.trim()&&!aiBusy&&!chatBusy){showChat(prompt.trim());setPrompt('')}
          }}>
            <label htmlFor="ps-question"><Sparkles size={18}/>{l('Спросить о проекте','Ask about this project','Спытаць пра праект')}</label>
            <textarea id="ps-question" rows={2} value={prompt} onChange={e=>setPrompt(e.target.value)}
              placeholder={l('Что нужно найти или сделать?','What would you like to find or do?','Што знайсці або зрабіць?')}
              onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/>
            <button disabled={!prompt.trim()||aiBusy||chatBusy} aria-label={l('Отправить','Send','Адправіць')}><ArrowUp size={19}/></button>
          </form>}
          {recent.length>0&&<><h3>{l('Продолжить работу','Continue working','Працягнуць працу')}</h3>{cards(recent)}</>}
          {brief.data&&<section className="ps-upcoming">
            <button onClick={()=>open('tasks')}>{l('Открытые задачи','Open tasks','Адкрытыя задачы')} · {brief.data.openCount}<ChevronRight size={15}/></button>
            {brief.data.tasks.slice(0,4).map(task=><Link key={task.id} to={root+'?item=tasks&taskId='+task.id}>
              <CheckSquare size={15}/><span>{task.title}</span>
              {task.dueDate&&<small>{new Date(task.dueDate).toLocaleDateString(language,{day:'numeric',month:'short'})}</small>}
            </Link>)}
            {!brief.data.openCount&&writable&&<button className="ps-new-task" onClick={()=>setDialog('task')}><Plus size={15}/>{l('Добавить задачу','Add task','Дадаць задачу')}</button>}
          </section>}
          <details className="ps-about"><summary>{about}</summary>
            {project.description&&<p>{project.description}</p>}
            <ProjectBrief compact project={project} aiBusy={aiBusy||chatBusy} onAsk={chatAvailable?text=>showChat(text,true):undefined}/>
          </details>
        </div>}
        {active==='details'&&<div className="ps-overview">
          {project.description&&<p>{project.description}</p>}
          <ProjectBrief compact project={project} aiBusy={aiBusy||chatBusy} onAsk={chatAvailable?text=>showChat(text,true):undefined}/>
          <details className="ps-about">
            <summary>{l('Последние изменения','Recent changes','Апошнія змены')}</summary>
            {activity.isError?t.common.error:activity.isLoading?'…':!activity.data?.length?l('Пока нет записей','No changes yet','Пакуль няма запісаў'):
              activity.data.map((ev,i)=><Link key={i} className="flex items-center gap-3 py-2 text-sm" to={root+'?item='+ev.item+(ev.taskId?'&taskId='+ev.taskId:'')}>
                <small>{eventNames[ev.kind]||t.projectViews.tasks} {ev.version}</small>
                <span className="truncate" title={language==='en'?ev.english??ev.title:ev.title}>{language==='en'?ev.english??ev.title:ev.title}</span>
                <small className="ml-auto">{new Date(ev.time).toLocaleString(language,{dateStyle:'short',timeStyle:'short'})}</small>
              </Link>)}
          </details>
          {writable&&<section className="mt-6">
            <h3 className="font-semibold">{l('Корзина страниц · 30 дней','Deleted pages · 30 days','Кошык старонак · 30 дзён')}</h3>
            <p className="text-sm my-2">{l('Папки восстанавливаются с содержимым. Публичные ссылки останутся отключены.','Folders include their contents. Public links stay disabled.','Папкі аднаўляюцца са змесцівам. Публічныя спасылкі застануцца выключанымі.')}</p>
            {(restore.isError||deleted.isError)&&<p role="alert">{t.common.error}</p>}
            {deleted.isLoading?'…':deleted.data?.length===0?l('Корзина пуста','Trash is empty','Кошык пусты'):deleted.data?.map(row=>
              <div className="flex gap-3 items-center py-2" key={row.id}>
                <span className="truncate">{row.title}</span>
                <small className="ml-auto">{new Date(row.deletedAt).toLocaleDateString(language)}</small>
                <button className="btn-ghost" disabled={restore.isPending} onClick={()=>restore.mutate(row.id)}>{l('Восстановить','Restore','Аднавіць')}</button>
              </div>)}
          </section>}
        </div>}
        {current?.folder&&<div className="ps-overview">{cards(current.children)}{!current.children.length&&<p>{t.pages.folderEmpty}</p>}</div>}
        {current?.file&&(office.data && /\.(docx|xlsx|pptx)$/i.test(current.title)
          ? brief.isLoading ? null : <OfficeFile key={active} file={current.file} writable={!!writable}/>
          : <div className="flex-1 min-h-0 overflow-auto"><ViewerContent key={active} file={current.file}/></div>)}
        {current&&!current.folder&&!current.file&&<div className="flex-1 min-h-0"><PageEditorPage key={active} embeddedId={active.slice(2)}/></div>}
        {active==='notes'&&<NotesPage/>}
        {active==='memory'&&<ProjectMemoryPage/>}
        {active==='pages'&&<div className="ps-overview">{pageList}</div>}
        {active==='sources'&&<FilesPage projectId={id}/>}
        {active==='tasks'&&<TasksPage/>}
        {active==='calendar'&&<CalendarPage/>}
        {active==='ideas'&&<BoardGallery key={id} projectId={id}/>}
        {!exists&&<div className="ps-overview">{pages.isLoading||files.isLoading?'…':t.pages.notFound}</div>}
        </div>
        {second&&current&&<aside className="ps-secondary">
          <div className="ps-path">
            <strong>{second.title}</strong>
            {chatAvailable&&<button onClick={()=>askDraft(l(
              'Прочитай и сравни оба материала. Укажи различия и противоречия со ссылками на фрагменты. Если материал недоступен, сообщи об этом. Ничего не изменяй.',
              'Read both sources and compare them with quotes. Report missing sources. Make no changes.',
              'Прачытай і параўнай матэрыялы з цытатамі. Паведамі пра недаступныя крыніцы. Нічога не змяняй.'
            )+'\n'+[current,second].map(n=>n.file?'read_attachment '+n.file.id:'get_page '+n.key.slice(2)).join('\n'))}><Sparkles/>{l('Сравнить','Compare','Параўнаць')}</button>}
            <button aria-label={l('Закрыть панель','Close panel','Закрыць панэль')} onClick={()=>setSide('')}><X/></button>
          </div>
          <div className="flex-1 overflow-auto">{second.file?<ViewerContent key={second.key} file={second.file}/>:<PagePreview id={second.key.slice(2)} empty={l('Нет текста для просмотра','No text to preview','Няма тэксту для прагляду')}/>}</div>
        </aside>}
      </div>
    </div>
  </div>
}

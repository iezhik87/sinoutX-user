import {FileVersions} from './FileVersions'
import {StoragePanel} from './StoragePanel'
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate,useSearchParams } from 'react-router-dom'
import {
  ArrowUp, ArrowUpDown, Check, ChevronDown, ChevronRight, Clock, Columns2, Copy, Download,
  Ellipsis, FileText, Folder, FolderKanban, FolderPlus, FolderTree, FolderInput, Files, Inbox,
  History, LayoutGrid, List, Loader2, Pencil, Search, Star, Trash2, Upload, X, ExternalLink, Eye,
} from 'lucide-react'
import { api, attachmentContentUrl, pageApi, uploadApi } from '@/api/client'
import { Header } from '@/components/layout/Header'
import { Modal } from '@/components/common/Modal'
import { FileViewer } from '@/components/sources/FileViewer'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useLanguageStore } from '@/stores/languageStore'
import { useBillingStore } from '@/stores/billingStore'
import { useT } from '@/i18n'
import { buildIndex, destination, isDestination, type Entry, type FileIndex, type StoredFile } from '@/lib/fileIndex'
import { FileTypeIcon, formatBytes } from './FilesPage'
import './fileManager.css'

type Pane={dir:string;search:string;sort:'name'|'date'|'size'|'ext';asc:boolean}
type Mode='list'|'tiles'|'split'
type Dialog={kind:'folder'|'rename'|'copy'|'move';items:Entry[]}
const pane=(dir:string):Pane=>({dir,search:'',sort:'date',asc:false})
const empty:FileIndex={projects:[],pages:[],files:[]}
const dragType='application/x-sinout-files'
const ext=(name:string)=>name.match(/\.[^.]+$/)?.[0]??''

export function FileManager(){
  const workspace=useWorkspaceStore(s=>s.currentWorkspaceId)
  const language=useLanguageStore(s=>s.language)
  const frozen=useBillingStore(s=>s.frozen)
  const l=(ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
  const t=useT()
  const qc=useQueryClient()
  const navigate=useNavigate()
  const input=useRef<HTMLInputElement>(null)
  const [mode,setMode]=useState<Mode>(()=>{
    const value=localStorage.getItem('sx-file-view')
    return value==='tiles'||value==='split'?value:'list'
  })
  const [panes,setPanes]=useState([pane('all'),pane('loose')])
  const [active,setActive]=useState(0)
  const [expanded,setExpanded]=useState(new Set<string>())
  const [drawer,setDrawer]=useState(false)
  const [selected,setSelected]=useState<string[]>([])
  const [preview,setPreview]=useState<StoredFile>()
  const [versions,setVersions]=useState<StoredFile>()
  const [storage,setStorage]=useState<'trash'|'scan'>()
  useEffect(()=>{setVersions(undefined);setStorage(undefined)},[workspace])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [over,setOver]=useState('')
  const [menu,setMenu]=useState<{item:Entry;x:number;y:number}>()
  const [dialog,setDialog]=useState<Dialog>()
  const [value,setValue]=useState('')
  const [parent,setParent]=useState('')
  const {data=empty,isLoading,isError,refetch}=useQuery({
    queryKey:['attachments','file-index',workspace],
    queryFn:()=>api.get<FileIndex>('/workspaces/'+workspace+'/file-index').then(r=>r.data),
    enabled:!!workspace,
  })
  const [params,setParams]=useSearchParams()
  useEffect(()=>{
    const id=params.get('file')
    if(!id||isLoading||isError)return
    const file=data.files.find(f=>f.id===id)
    if(file)setPreview(file)
    else setError(t.files.notFound)
    const next=new URLSearchParams(params)
    next.delete('file')
    setParams(next,{replace:true})
  },[params,setParams,data,isLoading,isError,t.files.notFound])
  const {nodes,children,path,targets}=useMemo(()=>buildIndex(data,t.files.unattached),[data,t.files.unattached])
  const {bytes,possible}=useMemo(()=>{
    const groups=new Map<string,string[]>()
    let bytes=0
    for(const file of data.files){
      bytes+=file.size
      const key=file.filename.normalize().toLowerCase()+'|'+file.size
      if(!groups.has(key))groups.set(key,[])
      groups.get(key)!.push(file.id)
    }
    return {bytes,possible:new Set([...groups.values()].filter(ids=>ids.length>1).flat())}
  },[data.files])
  const shortcuts=[
    ...(possible.size?[{id:'duplicates',title:l('Возможные дубли','Possible duplicates','Магчымыя дублікаты')+' · '+possible.size,Icon:Copy}]:[]),
    {id:'all',title:t.files.all,Icon:Files},
    {id:'recent',title:l('Недавние','Recent','Нядаўнія'),Icon:Clock},
    {id:'star',title:l('Избранное','Favorites','Абранае'),Icon:Star},
    {id:'loose',title:t.files.unattached+(isLoading||isError?'':' · '+(children.get('loose')?.length??0)),Icon:Inbox},
  ]
  const labels={
    copy:l('Копировать','Copy','Капіяваць'),move:l('Переместить','Move','Перамясціць'),
    rename:l('Переименовать','Rename','Перайменаваць'),folder:l('Новая папка','New folder','Новая папка'),
    remove:l('Удалить','Delete','Выдаліць'),open:l('Открыть в проекте','Open in project','Адкрыць у праекце'),
    tree:l('Папки','Folders','Папкі'),size:l('Размер','Size','Памер'),
  }
  const modes=[{id:'list',label:l('Список','List','Спіс'),Icon:List},
    {id:'tiles',label:l('Плитки','Tiles','Пліткі'),Icon:LayoutGrid},
    {id:'split',label:l('Две панели','Two panes','Дзве панэлі'),Icon:Columns2}] as const
  const current=nodes.get(panes[active].dir)
  const picked=selected.flatMap(id=>nodes.get(id)??[])
  const other=nodes.get(panes[1-active].dir)
  const title=(id:string)=>shortcuts.find(d=>d.id===id)?.title??nodes.get(id)?.title??t.files.all
  const full=(id:string)=>path(id).map(n=>n.title).join(' / ')||title(id)
  useEffect(()=>{
    if(!menu)return
    const close=()=>setMenu(undefined)
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape')close()}
    window.addEventListener('click',close)
    window.addEventListener('keydown',key)
    window.addEventListener('resize',close)
    return ()=>{window.removeEventListener('click',close);window.removeEventListener('keydown',key);window.removeEventListener('resize',close)}
  },[menu])
  function change(i:number,patch:Partial<Pane>){
    if(active!==i||patch.dir!==undefined||patch.search!==undefined)setSelected([])
    setActive(i)
    setPanes(old=>old.map((p,j)=>j===i?{...p,...patch}:p))
  }
  function go(i:number,dir:string){
    change(i,{dir,search:''})
    setExpanded(prev=>new Set([...prev,...path(dir).map(e=>e.id)]))
    setDrawer(false)
  }
  function setView(next:Mode){
    if(next!=='split'&&active===1){setPanes([panes[1],panes[0]]);setActive(0)}
    setMode(next)
    localStorage.setItem('sx-file-view',next)
  }
  async function run(work:()=>Promise<void>){
    if(busy||frozen)return
    setBusy(true)
    setError('')
    setDialog(undefined)
    try{
      await work()
      setSelected([])
    }catch{
      setSelected([])
      setError(l('Не все изменения выполнены. Проверьте список перед повтором.','Some changes failed. Review the list before retrying.','Не ўсе змены выкананы. Праверце спіс.'))
    }finally{
      await Promise.all(['attachments','pages','project','dashboard-stats'].map(k=>qc.invalidateQueries({queryKey:[k]})))
      setBusy(false)
    }
  }
  function upload(files:File[],dir:string){
    if(!files.length||!workspace)return
    const target=nodes.get(dir)
    if(dir!=='all'&&!isDestination(target))return
    void run(async()=>{
      for(const file of files)await uploadApi.upload(file,workspace,{projectId:target?.projectId??undefined,
        pageId:target?.kind==='folder'?target.id:undefined})
    })
  }
  function valid(items:Entry[],target:Entry,copy:boolean){
    return items.length>0&&isDestination(target)&&items.every(n=>{
      if(n.file)return copy||(n.writable&&n.parent!==target.id)
      return !copy&&n.writable&&n.projectId===target.projectId&&n.parent!==target.id&&!path(target.id).some(a=>a.id===n.id)
    })
  }
  function transfer(items:Entry[],target:Entry,copy=false){
    if(!valid(items,target,copy))return
    const dest=destination(target)
    void run(async()=>{
      for(const n of items){
        if(copy)await api.post('/attachments/'+n.id+'/copy',dest)
        else if(n.file)await uploadApi.update(n.id,dest)
        else await pageApi.update(n.id,{parentPageId:dest.pageId})
      }
    })
  }
  function ask(kind:Dialog['kind'],items:Entry[]){
    const first=items[0]
    if(kind==='rename'){
      const suffix=first.file?ext(first.title):''
      setValue(first.title.slice(0,first.title.length-suffix.length))
    }else if(kind==='folder'){
      setParent(isDestination(current)&&current.projectId?current.id:'')
      setValue('')
    }
    else setValue(mode==='split'&&other&&valid(items,other,kind==='copy')?other.id:'')
    setDialog({kind,items})
  }
  function submit(){
    if(!dialog||!value.trim())return
    const {items,kind}=dialog
    if(kind==='copy'||kind==='move'){
      const target=nodes.get(value)
      if(target)transfer(items,target,kind==='copy')
      return
    }
    void run(async()=>{
      if(kind==='folder'){
        const target=nodes.get(parent)
        if(!isDestination(target)||!target.projectId)return
        await pageApi.create({type:'FOLDER',title:value.trim(),projectId:target.projectId,parentPageId:destination(target).pageId})
        go(active,target.id)
      }else if(kind==='rename'){
        const item=items[0]
        if(item.file)await uploadApi.update(item.id,{filename:value.trim()+ext(item.title)})
        else await pageApi.update(item.id,{title:value.trim()})
      }
    })
  }
  function remove(items:Entry[]){
    if(confirm(t.files.deleteSelectedConfirm.replace('{count}',String(items.length))+'\n'+items.slice(0,5).map(i=>i.title).join('\n')))
      void run(async()=>{for(const n of items)await uploadApi.delete(n.id)})
  }
  function project(n:Entry){
    navigate('/projects/'+n.projectId+'?item='+(n.file?'f-':'p-')+n.id)
  }
  function open(n:Entry,i:number){
    if(n.file)setPreview(n.file)
    else if(n.kind==='page'&&!children.has(n.id))project(n)
    else go(i,n.id)
  }
  function drag(e:DragEvent,item:Entry,i:number){
    const ids=i===active&&selected.includes(item.id)?selected:[item.id]
    e.dataTransfer.setData(dragType,JSON.stringify(ids))
    e.dataTransfer.effectAllowed='move'
    setActive(i);setSelected(ids)
  }
  function drops(id:string){
    const target=nodes.get(id)
    if(frozen||busy||(!isDestination(target)&&id!=='all'))return {}
    return {
      onDragOver:(e:DragEvent)=>{
        if(!e.dataTransfer.types.includes('Files')&&!e.dataTransfer.types.includes(dragType))return
        e.preventDefault();e.stopPropagation();setOver(id)
      },
      onDrop:(e:DragEvent)=>{
        e.preventDefault();e.stopPropagation();setOver('')
        const raw=e.dataTransfer.getData(dragType)
        if(!raw)return upload(Array.from(e.dataTransfer.files),id)
        if(!target)return
        try{
          const ids:unknown=JSON.parse(raw)
          if(!Array.isArray(ids))return
          const items=ids.flatMap(k=>nodes.get(k)??[])
          if(valid(items,target,false))transfer(items,target)
          else setError(l('Выберите другую папку. Папки перемещаются в пределах проекта.','Choose another folder. Folders can only move within one project.','Выберыце іншую папку ў тым жа праекце.'))
        }catch{return}
      },
    }
  }
  function tree(n:Entry,level=0):React.ReactNode{
    const nested=(children.get(n.id)??[]).filter(a=>a.kind==='folder'||a.kind==='page'&&children.has(a.id))
    const shown=expanded.has(n.id)
    const Icon=n.kind==='project'?FolderKanban:n.kind==='page'?FileText:Folder
    return <div key={n.id}>
      <div className="fm-tree-row" style={{paddingLeft:Math.min(level,8)*13}} data-current={current?.id===n.id} data-over={over===n.id} {...drops(n.id)}>
        {nested.length?<button aria-label={n.title} aria-expanded={shown} onClick={()=>setExpanded(prev=>{
          const next=new Set(prev);if(shown)next.delete(n.id);else next.add(n.id);return next
        })}>{shown?<ChevronDown/>:<ChevronRight/>}</button>:<i/>}
        <button title={full(n.id)} onClick={()=>go(active,n.id)}><Icon/><span>{n.title}</span></button>
      </div>
      {shown&&nested.map(child=>tree(child,level+1))}
    </div>
  }
  function panel(p:Pane,i:number){
    const dir=nodes.get(p.dir)
    const query=p.search.trim().toLowerCase()
    const list=p.dir==='all'&&query?Array.from(nodes.values()).filter(n=>n.kind!=='project'&&n.kind!=='loose'):dir?query?Array.from(nodes.values()).filter(n=>n.id!==dir.id&&path(n.parent).some(a=>a.id===dir.id))
      :children.get(dir.id)??[]:data.files.filter(f=>p.dir==='duplicates'?possible.has(f.id):p.dir!=='star'||f.isImportant)
        .slice(0,p.dir==='recent'?30:undefined).map(f=>nodes.get(f.id)!)
    const rows=list.filter(n=>!query||(n.title+' '+(n.file?.description??'')).toLowerCase().includes(query))
    rows.sort((a,b)=>{
      if((a.kind==='folder')!==(b.kind==='folder'))return a.kind==='folder'?-1:1
      const result=p.sort==='date'?a.date.localeCompare(b.date):p.sort==='size'?(a.file?.size??0)-(b.file?.size??0)
        :p.sort==='ext'?ext(a.title).localeCompare(ext(b.title)):a.title.localeCompare(b.title,language,{numeric:true})
      return result*(p.asc?1:-1)
    })
    const all=rows.filter(n=>n.file).map(n=>n.id)
    const checked=new Set(i===active?selected:[])
    const allChecked=all.length>0&&all.every(id=>checked.has(id))
    const tiles=mode==='tiles'
    function context(n:Entry,x:number,y:number){
      if(active!==i||!selected.includes(n.id))setSelected(n.file?[n.id]:[])
      setActive(i)
      setMenu({item:n,x:Math.max(4,Math.min(x,window.innerWidth-228)),y:Math.max(4,Math.min(y,window.innerHeight-340))})
    }
    return <section className="fm-panel" data-focus={active===i} data-over={over===p.dir} key={i}
      onPointerDown={()=>{if(active!==i){setActive(i);setSelected([])}}} {...drops(p.dir)}>
      <div className="fm-crumb">
        <button title={l('На уровень выше','Up','На ўзровень вышэй')} disabled={p.dir==='all'} onClick={()=>go(i,dir?.parent??'all')}><ArrowUp/></button>
        <select aria-label={labels.tree+' '+(i+1)} value={p.dir} onChange={e=>go(i,e.target.value)}>
          {shortcuts.map(n=><option key={n.id} value={n.id}>{n.title}</option>)}
          {Array.from(nodes.values()).filter(n=>n.kind==='project'||n.kind==='folder'||n.kind==='page'&&children.has(n.id))
            .map(n=><option key={n.id} value={n.id}>{full(n.id)}</option>)}
        </select>
        {dir?.projectId&&dir.kind!=='project'&&<button title={labels.open} onClick={()=>project(dir)}><ExternalLink/></button>}
      </div>
      {p.dir==='duplicates'&&<small className="px-3 py-1">{l('Совпадают имя и размер. Сверьте содержимое перед удалением.','Same name and size. Check contents before deleting.','Супадаюць назва і памер. Праверце змесціва перад выдаленнем.')}</small>}
      <div className="fm-filter">
        <label><Search/><input type="search" placeholder={t.sidebar.search} value={p.search} onChange={e=>change(i,{search:e.target.value})}/></label>
        <select value={p.sort} aria-label={l('Сортировка','Sort','Сартаванне')} onChange={e=>change(i,{sort:e.target.value as Pane['sort']})}>
          <option value="name">{t.files.sortName}</option><option value="date">{t.files.sortDate}</option>
          <option value="size">{labels.size}</option><option value="ext">{t.files.sortExt}</option>
        </select>
        <button aria-label={l('Изменить порядок','Reverse order','Змяніць парадак')} onClick={()=>change(i,{asc:!p.asc})}><ArrowUpDown/></button>
      </div>
      <div className={'fm-entries '+(tiles?'fm-grid':'')} key={p.dir}>
        {rows.map(n=>{
          const file=n.file
          const where=!dir||query?full(n.parent):''
          return <div key={n.id} className="fm-entry" data-picked={checked.has(n.id)} data-over={over===n.id}
            draggable={!busy&&!frozen&&n.writable} onDragStart={e=>drag(e,n,i)} {...drops(n.id)}
            onContextMenu={e=>{e.preventDefault();context(n,e.clientX,e.clientY)}}>
            {file?<input type="checkbox" aria-label={n.title} checked={checked.has(n.id)}
              onChange={()=>{setActive(i);setSelected(checked.has(n.id)?[...checked].filter(id=>id!==n.id):[...checked,n.id])}}/>:<i/>}
            <button className="fm-open" title={n.title} onClick={()=>open(n,i)}>
              <div className="fm-icon">{file?tiles&&/^image\/(png|webp|jpeg|gif|avif)$/i.test(file.mimeType)?
                <img alt="" loading="lazy" src={attachmentContentUrl(n.id)}/>:<FileTypeIcon mime={file.mimeType} filename={n.title}/>
                :n.kind==='folder'?<Folder className="fm-folder"/>:<FileText/>}</div>
              <span><b>{file?.isImportant&&<Star className="fm-star"/>}{n.title}</b>
                <small>{where|| (file?(tiles?formatBytes(file.size):ext(file.filename).slice(1).toUpperCase()):n.kind==='folder'?l('Папка','Folder','Папка'):l('Документ','Document','Дакумент'))}</small></span>
            </button>
            {!tiles&&<><span className="fm-size">{file?formatBytes(file.size):''}</span>
              <time>{new Date(n.date).toLocaleDateString(language)}</time></>}
            <button className="fm-more" aria-label={t.sidebar.files+' · '+n.title} onClick={e=>{
              e.stopPropagation()
              const rect=e.currentTarget.getBoundingClientRect();context(n,rect.right-214,rect.bottom)
            }}><Ellipsis/></button>
          </div>
        })}
        {!rows.length&&<div className="fm-empty"><Folder/><p>{query?t.files.notFound:l('Здесь пока пусто','Nothing here yet','Тут пакуль пуста')}</p></div>}
      </div>
      <footer>
        <label><input type="checkbox" disabled={!all.length} checked={allChecked} onChange={()=>{setActive(i);setSelected(allChecked?[]:all)}}/>{t.files.selectAll}</label>
        <span>{rows.length} · {formatBytes(rows.reduce((sum,n)=>sum+(n.file?.size??0),0))}</span>
      </footer>
    </section>
  }
  const menuItems=menu?.item.file&&picked.length?picked:menu?[menu.item]:[]
  const canUpload=panes[active].dir==='all'||isDestination(current)
  const canChange=!busy&&!frozen
  return <div className="fm" onDragEnd={()=>setOver('')} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setOver('')}}
    onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();setOver('')}}>
    <Header title={t.sidebar.files} actions={<div className="fm-modes">
      {modes.map(({id,label,Icon})=><button key={id} aria-pressed={mode===id} title={label} aria-label={label} onClick={()=>setView(id)}><Icon/></button>)}
    </div>}/>
    <div className="fm-tools">
      <button className="fm-drawer" title={labels.tree} onClick={()=>setDrawer(!drawer)}><FolderTree/></button>
      {busy&&<Loader2 className="animate-spin"/>}
      {picked.length?<><button onClick={()=>setSelected([])}><X/>{picked.length}</button>
        <button disabled={!canChange} onClick={()=>ask('copy',picked)}><Copy/>{labels.copy}</button>
        <button disabled={!canChange||picked.some(n=>!n.writable)} onClick={()=>ask('move',picked)}><FolderInput/>{labels.move}</button>
        <button className="fm-danger" disabled={!canChange} title={labels.remove} onClick={()=>remove(picked)}><Trash2/></button>
      </>:<>
        <button className="fm-primary" disabled={!canChange||!canUpload} onClick={()=>input.current?.click()}><Upload/>{t.settings.files.upload}</button>
        <button disabled={!canChange||!targets.some(n=>n.projectId)} onClick={()=>ask('folder',[])}><FolderPlus/>{labels.folder}</button>
        {canUpload&&<small>{l('Загрузить в','Upload to','Загрузіць у')} → {panes[active].dir==='all'?t.files.unattached:full(panes[active].dir)}</small>}
      </>}
      <input ref={input} hidden multiple type="file" onChange={e=>{upload(Array.from(e.target.files??[]),panes[active].dir);e.target.value=''}}/>
    </div>
    {error&&<div role="alert">{error}<button onClick={()=>setError('')}><X/></button></div>}
    {isLoading?<Loader2 className="animate-spin m-auto"/>:isError?<button className="m-auto" onClick={()=>void refetch()}>{t.common.error} · {l('Повторить','Retry','Паўтарыць')}</button>:
      <div className="fm-layout" data-split={mode==='split'}>
        {drawer&&<button className="fm-shade" onClick={()=>setDrawer(false)} aria-label={t.common.close}/>}
        <nav data-open={drawer}>
          <button onClick={()=>{setDrawer(false);setStorage('trash')}}><Trash2/><span>{l('Корзина','Trash','Кошык')}</span></button>
          <button onClick={()=>{setDrawer(false);setStorage('scan')}}><Copy/><span>{l('Найти дубли','Find duplicates','Знайсці дублікаты')}</span></button>
          <small className="block p-2">{t.sidebar.files} · {data.files.length} · {formatBytes(bytes)}</small>
          {shortcuts.map(({id,title,Icon})=><button key={id} data-current={panes[active].dir===id} data-over={over===id}
            onClick={()=>go(active,id)} {...drops(id)}><Icon/><span>{title}</span></button>)}
          {data.projects.filter(p=>p.isSystem&&children.has(p.id)).map(p=>tree(nodes.get(p.id)!))}
          <h3>{t.sidebar.projects}</h3>
          {data.projects.filter(p=>!p.isSystem).map(p=>tree(nodes.get(p.id)!))}
        </nav>
        {panel(panes[0],0)}
        {mode==='split'&&panel(panes[1],1)}
      </div>}
    {versions&&<FileVersions file={data.files.find(f=>f.id===versions.id)??versions} canEdit={canChange&&!!nodes.get(versions.id)?.writable} close={()=>setVersions(undefined)}/>}
    {storage&&workspace&&<StoragePanel key={workspace} workspace={workspace} files={data.files} initial={storage}
      location={id=>full(nodes.get(id)?.parent??'loose')} close={()=>setStorage(undefined)}/>}
    {preview&&<FileViewer file={preview} onClose={()=>setPreview(undefined)}/>}
    {menu&&<div className="fm-menu" role="group" style={{left:menu.x,top:menu.y}}>
      {menuItems.length===1&&<>
        {menu.item.file&&<button onClick={()=>setPreview(menu.item.file)}><Eye/>{l('Просмотр','Preview','Прагляд')}</button>}
        {menu.item.file&&menu.item.parent!==panes[active].dir&&<button onClick={()=>go(active,menu.item.parent)}><Folder/>{l('Показать в папке','Show in folder','Паказаць у папцы')}</button>}
        {menu.item.projectId&&<button onClick={()=>project(menu.item)}><ExternalLink/>{labels.open}</button>}
        {menu.item.file&&<>
          <button onClick={()=>setVersions(menu.item.file)}><History/>{l('Версии','Versions','Версіі')}</button>
          <a download={menu.item.title} href={attachmentContentUrl(menu.item.id)}><Download/>{t.fileViewer.download}</a>
          <button disabled={!canChange} onClick={()=>run(async()=>{await uploadApi.update(menu.item.id,{isImportant:!menu.item.file?.isImportant})})}>
            <Star/>{menu.item.file.isImportant?l('Убрать из избранного','Unfavorite','Выдаліць з абранага'):l('В избранное','Favorite','У абранае')}</button>
        </>}
        <button disabled={!canChange||!menu.item.writable} onClick={()=>ask('rename',menuItems)}><Pencil/>{labels.rename}</button>
      </>}
      {menu.item.file&&<button disabled={!canChange} onClick={()=>ask('copy',menuItems)}><Copy/>{labels.copy}</button>}
      <button disabled={!canChange||menuItems.some(n=>!n.writable)} onClick={()=>ask('move',menuItems)}><FolderInput/>{labels.move}</button>
      {menu.item.file&&<button disabled={!canChange} className="fm-danger" onClick={()=>remove(menuItems)}><Trash2/>{labels.remove}</button>}
    </div>}
    {dialog&&<Modal open onClose={()=>setDialog(undefined)} title={labels[dialog.kind]} className="max-w-md">
      <form className="space-y-4" onSubmit={e=>{e.preventDefault();submit()}}>
        <p className="text-sm truncate">{dialog.items.length>1?t.files.selected+' '+dialog.items.length:dialog.items[0]?.title}</p>
        {dialog.kind==='folder'&&<select className="input w-full" required aria-label={labels.tree} value={parent} onChange={e=>setParent(e.target.value)}>
          <option value="">{l('Выберите проект','Choose a project','Выберыце праект')}</option>
          {targets.filter(n=>n.projectId).map(n=><option key={n.id} value={n.id}>{full(n.id)}</option>)}
        </select>}
        {dialog.kind==='copy'||dialog.kind==='move'?
          <select className="input w-full" required autoFocus aria-label={labels.tree} value={value} onChange={e=>setValue(e.target.value)}>
            <option value="">{l('Выберите папку','Choose a folder','Выберыце папку')}</option>
            {targets.filter(n=>valid(dialog.items,n,dialog.kind==='copy')).map(n=><option key={n.id} value={n.id}>{full(n.id)}</option>)}
          </select>:
          <input className="input w-full" autoFocus required maxLength={200} value={value} onChange={e=>setValue(e.target.value)}/>}
        <button type="submit" className="btn-primary" disabled={!value.trim()||busy}><Check size={16}/>{labels[dialog.kind]}</button>
      </form>
    </Modal>}
  </div>
}

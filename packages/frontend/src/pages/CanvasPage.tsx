import {SpaceModes,SpaceMap,type Mode} from './SpaceModes'
import { BoardZoom } from './BoardZoom'
import React, { useSyncExternalStore, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { BoardGallery, useBoardLabel } from './BoardGallery'
import { RecordEditor, useBoardItems, MaterialPicker, useOpenRecord } from './BoardMaterials'
import { BoardActions, frameNodes, FrameNode, BoardAI } from './BoardActions'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import ReactFlow, {
  Background,
  MiniMap,
  addEdge,
  ReactFlowProvider,
  Handle,
  Position,
  type Connection,
  type NodeTypes,
  type Node as RFNode,
  type Edge as RFEdge,
  type NodeProps,
  type OnNodesChange,
  type OnEdgesChange,
  BackgroundVariant,
  ConnectionMode,
} from 'reactflow'
import { NodeResizer } from '@reactflow/node-resizer'
import '@reactflow/node-resizer/dist/style.css'
import 'reactflow/dist/style.css'
import {
  Plus, Trash2, Loader2, Pencil, Check, X, FileText, CheckSquare,
  FileSpreadsheet, Link2, Type, StickyNote, Layers, ChevronDown,
  FolderKanban, Undo2, Redo2, CalendarDays, Flag, LayoutGrid,
} from 'lucide-react'
import {
  canvasApi, attachmentContentUrl,
  type Canvas, type CanvasMeta, type CanvasViewport,
  type Attachment,
} from '@/api/client'
import { FileViewer } from '@/components/sources/FileViewer'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useCanvasStore } from '@/stores/canvasStore'
import { boardSession, type BoardSession } from '@/lib/boardSession'
import { useAuthStore } from '@/stores/authStore'
import { useLanguageStore } from '@/stores/languageStore'
import './canvasPage.css'
import { Header } from '@/components/layout/Header'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'

const CanvasSaveCtx = React.createContext<{
  edit: BoardSession['edit']
} | null>(null)

const CanvasFileCtx = React.createContext<{
  openFile: (data: Record<string, unknown>) => void
} | null>(null)

const EDGE_COLORS = ['#6366f1', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#94a3b8']

const HANDLE_STYLE: React.CSSProperties = {
  width: 8, height: 8,
  background: '#6366f1',
  border: '2px solid var(--bg-surface)',
  borderRadius: '50%',
}

function NodeHandles() {
  return (
    <>
      <Handle type="source" position={Position.Top}    style={HANDLE_STYLE} id="t" />
      <Handle type="source" position={Position.Bottom} style={HANDLE_STYLE} id="b" />
      <Handle type="source" position={Position.Left}   style={HANDLE_STYLE} id="l" />
      <Handle type="source" position={Position.Right}  style={HANDLE_STYLE} id="r" />
    </>
  )
}

// ── NoteNode ──────────────────────────────────────────────────────────────────
function NoteNode({ data, selected, id }: NodeProps<Record<string, unknown>>) {
  const navigate = useNavigate()
  const ctx = useContext(CanvasSaveCtx)
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const color = (data.color as string) ?? '#fef08a'
  const hasEntity = !!data.entityId

  function startEdit() {
    if (hasEntity) { navigate('/notes?noteId='+encodeURIComponent(String(data.entityId))); return }
    setEditText((data.preview as string) ?? '')
    setEditing(true)
  }
  function commitEdit() {
    setEditing(false)
    if(editText!==(data.preview??''))ctx?.edit(id,{preview:editText})
  }

  return (
    <div onDoubleClick={startEdit} title={hasEntity ? t.canvas.doubleClickHint : t.canvas.notePlaceholder}
      style={{ width: '100%', height: '100%', minWidth: 120, minHeight: 100, background: color, borderRadius: 14, boxShadow: selected ? '4px 4px 16px rgba(0,0,0,0.45), 0 0 0 2px #818cf8' : '4px 4px 12px rgba(0,0,0,0.25)', padding: '28px 12px 16px', position: 'relative', fontFamily: "'Segoe UI', sans-serif", cursor: 'pointer', boxSizing: 'border-box' }}>
      <NodeResizer minWidth={120} minHeight={100} color="#818cf8" isVisible={selected} />
      <NodeHandles />
      {editing ? (
        <textarea autoFocus value={editText} onChange={(e) => setEditText(e.target.value)}
          onBlur={commitEdit} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false) }}
          onClick={(e) => e.stopPropagation()}
          style={{ width: '100%', minHeight: 60, background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontSize: 11, color: 'rgba(0,0,0,0.7)', lineHeight: 1.5, fontFamily: 'inherit' }} />
      ) : (
        <>
          {!!data.preview
            ? <p style={{ fontSize: 14, color: '#31273e', lineHeight: 1.5, wordBreak: 'break-word', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical' } as React.CSSProperties}>{data.preview as string}</p>
            : <p style={{ fontSize: 11, color: 'rgba(0,0,0,0.35)', fontStyle: 'italic' }}>{t.canvas.notePlaceholder}</p>
          }
        </>
      )}
    </div>
  )
}

// ── PageNode ──────────────────────────────────────────────────────────────────
type MiniBlock={kind:'row';cells:string[]}|{kind:'heading'|'text'|'bullet'|'todo'|'done';text:string}
function PageNode({ data, selected }: NodeProps<Record<string, unknown>>) {
  const l=useBoardLabel()
  const blocks=Array.isArray(data.thumbnail)?data.thumbnail as MiniBlock[]:[]
  const key=String(data.entityId||data.title)
  const variant=Array.from(key).reduce((v,c)=>(v*31+c.charCodeAt(0))%5,0)
  const label=String(data.project||l('Документ','Document','Дакумент'))
  return <div className="board-paper" data-tone={variant}>
    <NodeResizer minWidth={160} minHeight={100} color="#818cf8" isVisible={selected}/>
    <NodeHandles/>
    <div className="paper-content" data-empty={!blocks.length}>
      <div className="paper-cover">
        <svg aria-hidden="true" viewBox="0 0 185 90" preserveAspectRatio="none">
          <path d="M0 90Q34 74 64 56T125 62T185 38V90Z" fill="#fff" opacity=".34"/>
          <path d="M0 90Q50 56 84 72T144 68T185 52V90Z" fill="#261354" opacity=".25"/>
          <path d="M30 90Q85 53 126 74T185 69" stroke="white" fill="none" opacity=".65"/>
        </svg>
        <span>{typeof data.icon==='string'&&data.icon.length<=8&&data.icon?data.icon:<FileText size={14}/>}{label}</span>
        {!blocks.length&&<strong>{String(data.title||'—')}</strong>}
      </div>
      {!!blocks.length&&<div className="paper-body">
        <strong>{String(data.title||'—')}</strong>
        {blocks.map((item,i)=>item?.kind==='row'&&Array.isArray(item.cells)?
          <div key={i} className="paper-row">{item.cells.map((cell,k)=><span key={k}>{String(cell)}</span>)}</div>:
          item&&'text' in item&&<p key={i} data-kind={item.kind}>{String(item.text)}</p>)}
      </div>}
    </div>
  </div>
}

// ── TaskNode ──────────────────────────────────────────────────────────────────
const STATUS_COLORS: Record<string, string> = { TODO: '#64748b', IN_PROGRESS: '#3b82f6', DONE: '#22c55e', CANCELLED: '#ef4444' }
const PRIORITY_COLORS: Record<string, string> = { LOW: '#22c55e', MEDIUM: '#f59e0b', HIGH: '#ef4444', URGENT: '#dc2626' }

function TaskNode({ data, selected }: NodeProps<Record<string, unknown>>) {
  const l=useBoardLabel()
  const t = useT()
  const status = (data.status as string) ?? 'TODO'
  const priority = (data.priority as string) ?? 'MEDIUM'
  const priorities:Record<string,string>={URGENT:l('Срочно','Urgent','Тэрмінова'),HIGH:l('Высокий','High','Высокі'),MEDIUM:l('Средний','Medium','Сярэдні'),LOW:l('Низкий','Low','Нізкі')}
  const STATUS_LABELS: Record<string, string> = { REVIEW:l('Проверка','Review','Праверка'), TODO: t.canvas.statusTodo, IN_PROGRESS: t.canvas.statusInProgress, DONE: t.canvas.statusDone, CANCELLED: t.canvas.statusCancelled }
  return (
    <div
      className="board-task" style={{ width: 220, border: `1px solid ${selected ? '#818cf8' : 'var(--border-default)'}`, borderLeft: `3px solid ${STATUS_COLORS[status] ?? '#64748b'}`, borderRadius: 8, padding: '10px 12px', boxShadow: selected ? '0 0 0 1px #818cf8, 0 8px 24px rgba(0,0,0,0.12)' : 'var(--card-shadow)', cursor: 'pointer', position: 'relative' }}>
      <NodeHandles />
      {!!data.project && <p style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 4, fontWeight: 500 }}>{data.project as string}</p>}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
        <CheckSquare size={13} style={{ color: STATUS_COLORS[status] ?? '#64748b', marginTop: 1, flexShrink: 0 }} />
        <p style={{ fontSize: 13, fontWeight: 500, color: status === 'DONE' ? 'var(--text-muted)' : 'var(--text-primary)', textDecoration: status === 'DONE' ? 'line-through' : 'none', lineHeight: 1.3, wordBreak: 'break-word', flex: 1 }}>
          {data.title as string}
        </p>
      </div>
      {typeof data.dueDate==='string'&&<small>{new Date(data.dueDate).toLocaleDateString()}</small>}
      <div style={{ display: 'flex', gap: 5, marginTop: 8 }}>
        <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: `${STATUS_COLORS[status]}22`, color: STATUS_COLORS[status] ?? '#64748b', fontWeight: 600 }}>{STATUS_LABELS[status] ?? status}</span>
        <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: `${PRIORITY_COLORS[priority]}22`, color: PRIORITY_COLORS[priority] ?? '#f59e0b', fontWeight: 600 }}>{priorities[priority]??priority}</span>
      </div>
    </div>
  )
}

// ── FileNode ──────────────────────────────────────────────────────────────────
function FileNode({ data, selected }: NodeProps<Record<string, unknown>>) {
  const ext=String(data.filename??'').split('.').pop()?.toUpperCase()??''
  const sheet=['XLSX','CSV','ODS','XLS'].includes(ext)
  const fileCtx = useContext(CanvasFileCtx)
  const isImage = !!(data.mimeType && (data.mimeType as string).startsWith('image/'))
  // Internal files (saved attachments) resolve through the backend proxy with a
  // fresh token; only genuinely external images fall back to the bare data.url.
  const imgSrc = data.entityId ? attachmentContentUrl(data.entityId as string) : (data.url as string | undefined)
  return (
    <div
      onDoubleClick={() => fileCtx?.openFile(data)}
      style={{ background: 'var(--bg-surface)', border: `1px solid ${selected ? '#818cf8' : 'var(--border-default)'}`, borderRadius: 8, boxShadow: selected ? '0 0 0 2px #818cf8, 0 8px 24px rgba(0,0,0,0.12)' : 'var(--card-shadow)', minWidth: 150, minHeight: 80, width: '100%', height: '100%', position: 'relative', cursor: 'pointer' }}>
      <NodeHandles />
      {isImage && <NodeResizer minWidth={80} minHeight={60} color="#818cf8" isVisible={selected} />}
      {isImage && imgSrc ? (
        <img src={imgSrc} alt={data.filename as string} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', minHeight: 80, borderRadius: 7 }} />
      ) : (
        <>
          <div className="board-format" data-format={sheet?'sheet':ext==='PDF'?'pdf':['PPT','PPTX'].includes(ext)?'slides':'document'}>
            {sheet?<FileSpreadsheet size={26}/>:<FileText size={26}/>}
            <b>{ext.slice(0,6)}</b>
          </div>
          <div style={{ padding: '8px 10px' }}>
            <p style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)', wordBreak: 'break-all', lineHeight: 1.3 }}>{data.filename as string}</p>
            {!!data.size && <p style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>{Math.round((data.size as number) / 1024)} KB</p>}
          </div>
        </>
      )}
    </div>
  )
}

// ── LinkNode ──────────────────────────────────────────────────────────────────
function LinkNode({ data, selected }: NodeProps<Record<string, unknown>>) {
  return (
    <div onDoubleClick={() => typeof data.url==='string' && /^https?:\/\//i.test(data.url) && window.open(data.url, '_blank','noopener,noreferrer')}
      style={{ width: 220, background: 'var(--bg-surface)', border: `1px solid ${selected ? '#818cf8' : 'var(--border-default)'}`, borderRadius: 10, padding: '10px 12px', boxShadow: selected ? '0 0 0 2px #818cf8, 0 8px 24px rgba(0,0,0,0.12)' : 'var(--card-shadow)', cursor: 'pointer', position: 'relative' }}>
      <NodeHandles />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
        <Link2 size={12} style={{ color: '#38bdf8', flexShrink: 0 }} />
        <p style={{ fontSize: 11, color: '#38bdf8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{data.url as string}</p>
      </div>
      {!!data.title && <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.3 }}>{data.title as string}</p>}
      {!!data.description && <p style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.4 }}>{data.description as string}</p>}
    </div>
  )
}

// ── TextNode ──────────────────────────────────────────────────────────────────
function TextNode({ data, selected, id }: NodeProps<Record<string, unknown>>) {
  const ctx = useContext(CanvasSaveCtx)
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState('')

  function commitEdit() {
    setEditing(false)
    if(editText!==(data.text??''))ctx?.edit(id,{text:editText})
  }

  return (
    <div style={{ maxWidth: 280, padding: '4px 2px', cursor: 'text', borderBottom: selected ? '1px solid #818cf8' : '1px solid transparent', position: 'relative' }}
      onDoubleClick={() => { setEditText((data.text as string) ?? ''); setEditing(true) }}>
      <NodeHandles />
      {editing ? (
        <textarea autoFocus value={editText} onChange={(e) => setEditText(e.target.value)}
          onBlur={commitEdit} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false) }}
          onClick={(e) => e.stopPropagation()}
          style={{ background: 'transparent', border: 'none', outline: 'none', resize: 'none', width: 280, minHeight: 40, fontSize: (data.fontSize as number) ?? 16, fontWeight: (data.bold as boolean) ? 700 : 400, color: (data.color as string) ?? 'var(--text-primary)', lineHeight: 1.5 }} />
      ) : (
        <p style={{ fontSize: (data.fontSize as number) ?? 16, fontWeight: (data.bold as boolean) ? 700 : 400, color: (data.color as string) ?? 'var(--text-primary)', lineHeight: 1.5, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>
          {(data.text as string) || t.canvas.editPlaceholder}
        </p>
      )}
    </div>
  )
}

function ReferenceNode({data,selected,type}: NodeProps){
  const l=useBoardLabel()
  const Icon=type==='project'?FolderKanban:type==='event'?CalendarDays:Flag
  return <div className="board-reference" data-kind={type} data-active={selected}>
    <NodeHandles/>
    <small><Icon size={13}/>{type==='unavailable'?'—':type==='project'?l('Проект','Project','Праект'):type==='event'?l('Событие','Event','Падзея'):l('Решение','Decision','Рашэнне')}</small>
    <strong>{data.title}</strong>
    <p>{type==='project'?l('Открытых задач','Open tasks','Адкрытых задач')+' · '+data.openTasks:type==='event'?new Date(data.startAt).toLocaleString():data.reason}</p>
  </div>
}
const NODE_TYPES: NodeTypes = { frame:FrameNode,unavailable:ReferenceNode,event:ReferenceNode,project:ReferenceNode,decision:ReferenceNode, note: NoteNode, page: PageNode, task: TaskNode, file: FileNode, link: LinkNode, text: TextNode }

// ── AddLinkPanel ──────────────────────────────────────────────────────────────
function AddLinkPanel({ onAdd, onClose }: { onAdd: (url: string, title: string) => void; onClose: () => void }) {
  const t = useT()
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')

  function submit() {
    const trimmed = url.trim()
    if (!trimmed) return
    onAdd(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`, title.trim())
    onClose()
  }

  return (
    <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30, background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 10, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8, boxShadow: '0 4px 24px rgba(0,0,0,0.15)', minWidth: 320 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Link2 size={13} style={{ color: '#38bdf8' }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>{t.canvas.addLink}</span>
        <button onClick={onClose} style={{ color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', padding: 2 }}><X size={12} /></button>
      </div>
      <input autoFocus type="url" value={url} onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') onClose() }}
        placeholder={t.canvas.linkUrlPlaceholder}
        style={{ background: 'var(--input-bg)', border: '1px solid var(--input-border)', borderRadius: 6, padding: '6px 10px', fontSize: 12, color: 'var(--input-text)', outline: 'none', width: '100%' }} />
      <input type="text" value={title} onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') onClose() }}
        placeholder={t.canvas.linkTitlePlaceholder}
        style={{ background: 'var(--input-bg)', border: '1px solid var(--input-border)', borderRadius: 6, padding: '6px 10px', fontSize: 12, color: 'var(--input-text)', outline: 'none', width: '100%' }} />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <button onClick={onClose} style={{ padding: '4px 10px', borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-default)', color: 'var(--text-secondary)', fontSize: 12, cursor: 'pointer' }}>{/* cancel */}<X size={11} /></button>
        <button onClick={submit} style={{ padding: '4px 12px', borderRadius: 6, background: '#6366f1', border: 'none', color: '#fff', fontSize: 12, cursor: 'pointer', fontWeight: 600 }}>{t.canvas.addLinkBtn}</button>
      </div>
    </div>
  )
}

// ── EdgeColorPanel ─────────────────────────────────────────────────────────────
function EdgeColorPanel({ edgeId, label, onLabel, currentColor, onColorChange, onClose }: {
  label:string;onLabel:(name:string)=>void
  edgeId: string; currentColor: string
  onColorChange: (id: string, color: string) => void; onClose: () => void
}) {
  const t=useT(),l=useBoardLabel()
  return (
    <div className="idea-edge">
      <input key={edgeId} defaultValue={label} className="input" maxLength={120} placeholder={l('Подпись связи','Connection label','Подпіс сувязі')}
        onBlur={e=>{if(e.target.value!==label)onLabel(e.target.value)}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{t.canvas.edgeColorLabel}:</span>
      <div style={{ display: 'flex', gap: 5 }}>
        {EDGE_COLORS.map((c) => (
          <button key={c} onClick={() => onColorChange(edgeId, c)}
            style={{ width: 18, height: 18, borderRadius: '50%', background: c, border: currentColor === c ? '2px solid var(--text-primary)' : '2px solid transparent', cursor: 'pointer' }} />
        ))}
      </div>
      <button onClick={onClose} style={{ color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', padding: 2 }}><X size={12} /></button>
    </div>
  )
}

// ── CanvasInner ────────────────────────────────────────────────────────────────
function CanvasInner({ nodes, onNodesChange, edges, setEdges, onEdgesChange, onConnect, session, board, present, setPresent, pickerOpen, workspaceId, onAddNode, onClosePicker, addLinkOpen, onCloseLinkPanel, onViewportChange }: {
  nodes: RFNode[]
  onNodesChange: OnNodesChange; edges: RFEdge[]; setEdges: BoardSession['setEdges']
  onEdgesChange: OnEdgesChange; onConnect: (params: Connection) => void
  session: BoardSession;board:Canvas;present:boolean;setPresent:(value:boolean)=>void
  pickerOpen: boolean; workspaceId: string
  onAddNode: (node: Omit<RFNode, 'id' | 'position'>) => void; onClosePicker: () => void
  addLinkOpen: boolean; onCloseLinkPanel: () => void
  onViewportChange: (vp: CanvasViewport) => void
}) {
  const l=useBoardLabel()
  const [record,setRecord]=useState<RFNode>()
  const [ai,setAi]=useState(false)
  const [closed,setClosed]=useState(new Set<string>())
  const openRecord=useOpenRecord(setRecord)
  const live=useBoardItems(board.id,nodes)
  const rendered=frameNodes(live.map(n=>n.data.missing?{...n,type:'unavailable',
    data:{...n.data,title:l('Источник недоступен','Source unavailable','Крыніца недаступная'),reason:''}}:n),closed,name=>setClosed(prev=>{
    const next=new Set(prev)
    if(next.has(name))next.delete(name)
    else next.add(name)
    return next
  }))
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [viewingFile, setViewingFile] = useState<Attachment | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const ctxValue = useMemo(() => ({ edit: session.edit }), [session])
  const fileCtxValue = useMemo(() => ({
    openFile: (data: Record<string, unknown>) => {
      if (!data.url && !data.entityId) return
      setViewingFile({
        id: (data.entityId as string) ?? '',
        filename: (data.filename as string) ?? '',
        mimeType: (data.mimeType as string) ?? '',
        size: (data.size as number) ?? 0,
        url: data.url as string,
        workspaceId: '', projectId: null, description: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      } as unknown as Attachment)
    },
  }), [])

  const existingEntityIds = new Set(nodes.map((n) => n.data?.entityId as string).filter(Boolean))
  const selectedEdge = edges.find((e) => e.id === selectedEdgeId)

  function handleEdgeClick(_: React.MouseEvent, edge: RFEdge) { setSelectedEdgeId(edge.id) }

  function changeEdgeColor(id: string, color: string) {
    setEdges(eds=>eds.map(e=>e.id===id?{...e,style:{...e.style,stroke:color}}:e))
  }

  function handleAddLink(url: string, title: string) {
    onAddNode({ type: 'link', data: { url, title: title || url } })
  }

  return (
    <CanvasSaveCtx.Provider value={ctxValue}>
    <CanvasFileCtx.Provider value={fileCtxValue}>
      {viewingFile && <FileViewer file={viewingFile} onClose={() => setViewingFile(null)} />}
      <div ref={containerRef} style={{ width: '100%', height: '100%', position: 'relative' }}>
        <ReactFlow
          nodes={rendered} edges={edges}
          nodesDraggable={!present} nodesConnectable={!present} elementsSelectable={!present}
          multiSelectionKeyCode={['Control','Meta','Shift']}
          onNodeDoubleClick={(_,node)=>{if(!present&&['event','project','task','page','decision'].includes(node.type??''))openRecord(node)}}
          onNodesChange={changes=>{
            const edits=changes.filter(c=>!('id' in c&&c.id.startsWith('frame:')))
            if(edits.length&&!present)onNodesChange(edits)
          }} onEdgesChange={changes=>{if(!present)onEdgesChange(changes)}}
          onConnect={onConnect} onEdgeClick={handleEdgeClick}
          onPaneClick={() => setSelectedEdgeId(null)}
          onMoveEnd={(_, vp) => onViewportChange(vp)}
          nodeTypes={NODE_TYPES}
          defaultViewport={session.viewport} fitView={nodes.length>0 && session.autoFit} fitViewOptions={{padding:.24}} minZoom={0.1} maxZoom={4}
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={present?null:'Delete'} proOptions={{ hideAttribution: true }}
          style={{ background: 'var(--bg-app)' }}
          defaultEdgeOptions={{ style: { stroke: '#6366f1', strokeWidth: 2 }, animated: false }}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--border-default)" />
          {!present&&<BoardZoom remember={session.rememberView}/>}
          <MiniMap
            pannable
            zoomable
            style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-default)', bottom: 84, right: 16 }}
            maskColor="rgba(128,128,128,0.12)"
            nodeColor={(node) => {
              if (node.type === 'note') return '#fbbf24'
              if (node.type === 'task') return '#3b82f6'
              if (node.type === 'page') return '#6366f1'
              if (node.type === 'link') return '#38bdf8'
              return '#94a3b8'
            }}
          />
          <BoardActions board={board} session={session} nodes={rendered} root={containerRef} open={openRecord}
            present={present} setPresent={setPresent} ai={()=>setAi(true)}/>
        </ReactFlow>

        {record&&<RecordEditor node={record} close={()=>setRecord(undefined)}/>}
        {ai&&<BoardAI board={board} selected={live.filter(n=>n.selected).map(n=>n.id)} close={()=>setAi(false)}/>}
        {addLinkOpen && <AddLinkPanel onAdd={handleAddLink} onClose={onCloseLinkPanel} />}
        {selectedEdgeId && selectedEdge && !addLinkOpen && (
          <EdgeColorPanel edgeId={selectedEdgeId} label={String(selectedEdge.label??'')}
            onLabel={label=>setEdges(eds=>eds.map(e=>e.id===selectedEdgeId?{...e,label}:e))} currentColor={(selectedEdge.style?.stroke as string) ?? '#6366f1'} onColorChange={changeEdgeColor} onClose={() => setSelectedEdgeId(null)} />
        )}
        {pickerOpen && (
          <MaterialPicker boardId={board.id} projectId={board.projectId} add={onAddNode} used={existingEntityIds} workspaceId={workspaceId} close={onClosePicker}/>
        )}
      </div>
    </CanvasFileCtx.Provider>
    </CanvasSaveCtx.Provider>
  )
}

// ── CanvasPage ────────────────────────────────────────────────────────────────
export function CanvasPage() {
  const {canvasId}=useParams()
  const workspace=useWorkspaceStore(s=>s.currentWorkspaceId)
  const user=useAuthStore(s=>s.user?.id)
  const navigate=useNavigate()
  const t=useT()
  const qc=useQueryClient()
  const list=useQuery({queryKey:['canvases',workspace],queryFn:()=>canvasApi.list(workspace!),enabled:!!workspace})
  const boards=list.data??[]
  const pending=useCanvasStore(s=>s.pending)
  const id=canvasId
  const board=useQuery({queryKey:['canvas',id],queryFn:()=>canvasApi.getById(id!),enabled:!!id&&!!workspace})
  const autoCreate=useRef(false)
  const create=useMutation({
    mutationFn:()=>canvasApi.create(workspace!,t.canvas.newBoard),
    onSuccess:data=>{
      qc.setQueryData(['canvas',data.id],data)
      void qc.invalidateQueries({queryKey:['canvases',workspace]})
      navigate('/canvas/'+data.id,{replace:true})
    }
  })
  useEffect(()=>{
    if(!pending||canvasId||!workspace||!list.isSuccess||autoCreate.current)return
    const target=pending.canvasId??boards.find(c=>!c.projectId)?.id
    if(target)navigate('/canvas/'+target,{replace:true})
    else {autoCreate.current=true;create.mutate()}
  },[pending,canvasId,workspace,list.isSuccess,autoCreate])
  if(!canvasId&&!pending)return <BoardGallery key={workspace}/>
  if(board.data&&board.data.workspaceId===workspace&&user)
    return <Editor key={user+':'+board.data.id} canvasData={board.data} canvasList={boards} user={user}/>
  const failed=board.isError||list.isError||create.isError||!!(board.data&&workspace&&board.data.workspaceId!==workspace)
  return <div className="flex flex-col h-full">
    <Header title={t.canvas.title}/>
    <div className="m-auto text-center">
      {failed?<div role="alert">{t.common.error} <button className="btn-ghost" onClick={()=>{create.reset();void list.refetch();if(canvasId)navigate('/canvas',{replace:true})}}>{t.canvas.title}</button></div>
        : !workspace||list.isLoading||id?<Loader2 className="animate-spin"/>:<>
          <Layers size={44} className="mx-auto mb-4 text-primary-400"/>
          <p className="mb-4">{t.canvas.noBoards}</p>
          <button disabled={create.isPending} className="btn-primary" onClick={()=>create.mutate()}>{t.canvas.createFirst}</button>
        </>}
    </div>
  </div>
}

function Editor({canvasData,canvasList,user}:{canvasData:Canvas;canvasList:CanvasMeta[];user:string}){
  const navigate=useNavigate()
  const qc=useQueryClient()
  const t=useT()
  const language=useLanguageStore(s=>s.language)
  const l=(ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
  const {id:activeCanvasId,workspaceId:currentWorkspaceId}=canvasData
  const [mode,setMode]=useState<Mode>("board")
  const [present,setPresent]=useState(false)
  const [session]=useState(()=>boardSession(canvasData,user,qc))
  const {nodes,edges,name,status,canUndo,canRedo}=useSyncExternalStore(session.subscribe,session.snapshot)
  useEffect(()=>session.accept(canvasData),[session,canvasData])
  const {pending,setPending}=useCanvasStore()
  const [editingName, setEditingName] = useState(false)
  const cancelRename=useRef(false)
  const [nameValue, setNameValue] = useState('')
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [addLinkOpen, setAddLinkOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const nodeCounter = useRef(0)

  useEffect(() => {
    if (!dropdownOpen) return
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as globalThis.Node)) setDropdownOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [dropdownOpen])

  useEffect(()=>{
    if(!pending||pending!==useCanvasStore.getState().pending)return
    if(pending.canvasId&&pending.canvasId!==activeCanvasId)return
    setPending(null)
    const entityId=(pending.node.data as {entityId?:string})?.entityId
    if(entityId&&session.snapshot().nodes.some(n=>n.data.entityId===entityId))return
    addNodeToCanvas(pending.node as Omit<RFNode,'id'|'position'>)
  },[pending,session])

  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if(mode!=='board'||!(e.ctrlKey||e.metaKey)||e.altKey||e.defaultPrevented)return
      if((e.target as Element)?.closest?.('input, textarea, select, [contenteditable=true]'))return
      if(e.code==='KeyZ'||e.code==='KeyY'){
        e.preventDefault()
        session.travel(e.shiftKey||e.code==='KeyY')
      }
    }
    window.addEventListener('keydown',keys)
    return ()=>window.removeEventListener('keydown',keys)
  },[session,mode])

  const canvasContainerRef = useRef<HTMLDivElement>(null)

  function addNodeToCanvas(nodeTemplate: Omit<RFNode, 'id' | 'position'>) {
    if (!activeCanvasId) return
    const id = `node-${Date.now()}-${++nodeCounter.current}`
    const vp = session.viewport
    const rect = canvasContainerRef.current?.getBoundingClientRect()
    const cw = rect ? rect.width : 800
    const ch = rect ? rect.height : 600
    const startX=(-vp.x+cw/2)/vp.zoom-100
    const startY=(-vp.y+ch/2)/vp.zoom-65
    let x=startX,y=startY
    const occupied=session.snapshot().nodes
    const width=Number(nodeTemplate.style?.width)||230
    const height=Number(nodeTemplate.style?.height)||150
    const free=()=>!occupied.some(n=>x<n.position.x+(n.width||230)+28&&x+width+28>n.position.x&&
      y<n.position.y+(n.height||155)+28&&y+height+28>n.position.y)
    for(let i=0;i<500&&!free();i++){
      const ring=Math.ceil((Math.sqrt(i+2)-1)/2)
      const offset=i+1-(2*ring-1)**2
      const side=Math.floor(offset/(2*ring))
      const step=offset%(2*ring)-ring
      x=startX+[ring,-step,-ring,step][side]*(width+54)
      y=startY+[step,ring,-step,-ring][side]*(height+66)
    }
    const newNode: RFNode = { id, type: nodeTemplate.type, position: { x, y }, data: nodeTemplate.data, ...(nodeTemplate.style ? { style: nodeTemplate.style } : {}) }
    session.add(newNode)
  }

  const createCanvas = useMutation({
    mutationFn: () => canvasApi.create(currentWorkspaceId!,t.canvas.newBoard,{projectId:canvasData.projectId}),
    onSuccess: (canvas) => {
      qc.setQueryData(['canvas',canvas.id],canvas)
      qc.invalidateQueries({ queryKey: ['canvases', currentWorkspaceId] })
      navigate(`/canvas/${canvas.id}`, { replace: true }); setDropdownOpen(false)
    },
  })

  const deleteCanvas=useMutation({
    mutationFn:(id:string)=>canvasApi.delete(id),
    onSuccess:()=>{
      session.discard()
      const rest=canvasList.filter(c=>c.id!==activeCanvasId)
      qc.setQueryData(['canvases',currentWorkspaceId],rest)
      navigate(rest.length?'/canvas/'+rest[0].id:'/canvas',{replace:true})
      void qc.invalidateQueries({queryKey:['canvases',currentWorkspaceId]})
    }
  })
  const copy=useMutation({
    mutationFn:()=>canvasApi.create(currentWorkspaceId,name+' (2)',{...session.payload(),projectId:canvasData.projectId}),
    onSuccess:data=>{
      session.discard()
      qc.setQueryData(['canvas',data.id],data)
      void qc.invalidateQueries({queryKey:['canvases',currentWorkspaceId]})
      void qc.invalidateQueries({queryKey:['canvas',activeCanvasId]})
      navigate('/canvas/'+data.id,{replace:true})
    }
  })
  function commitRename(){
    if(!cancelRename.current&&nameValue.trim())session.rename(nameValue.trim())
    setEditingName(false)
  }
  const onConnect=(params:Connection)=>session.setEdges(eds=>addEdge({...params,animated:false,style:{stroke:'#6366f1',strokeWidth:2}},eds))

  const titleEl = editingName ? (
    <div className="flex items-center gap-1.5">
      <input autoFocus value={nameValue} onChange={(e) => setNameValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') {cancelRename.current=true;setEditingName(false)} }}
        onBlur={commitRename}
        className="bg-surface-800 border border-primary-500 rounded px-2 py-0.5 text-base font-semibold text-slate-100 focus:outline-none w-48" />
      <button onClick={commitRename} className="p-1 text-primary-400"><Check size={14} /></button>
      <button onMouseDown={e=>e.preventDefault()} onClick={() => setEditingName(false)} className="p-1 text-slate-500"><X size={14} /></button>
    </div>
  ) : (
    <div className="flex items-center gap-2">
      <button className="btn-ghost p-1" title={t.canvas.title} onClick={()=>navigate('/canvas')}><LayoutGrid size={16}/></button>
      <div className="relative" ref={dropdownRef}>
        <button onClick={() => setDropdownOpen((v) => !v)} className="flex items-center gap-1.5 text-base font-semibold btn-ghost">
          <Layers size={14} className="text-primary-400" />
          <span>{name}</span>
          {canvasList.length > 1 && (
            <span style={{ fontSize: 10, fontWeight: 700, background: 'var(--bg-elevated)', border: '1px solid var(--border-default)', color: 'var(--text-muted)', borderRadius: 10, padding: '0 5px', lineHeight: '16px', minWidth: 18, textAlign: 'center' }}>
              {canvasList.length}
            </span>
          )}
          <ChevronDown size={12} className="text-slate-500" />
        </button>
        {dropdownOpen && (
          <div className="absolute left-0 top-full mt-1 z-30 rounded-xl shadow-2xl py-1 min-w-[200px] border" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}>
            {canvasList.map((c) => (
              <button key={c.id} onClick={() => { navigate(`/canvas/${c.id}`, { replace: true }); setDropdownOpen(false) }}
                className={cn('w-full text-left px-3 py-2 text-sm hover:bg-black/5 transition-colors flex items-center gap-2', c.id === activeCanvasId && 'text-primary-400 bg-primary-500/10')}>
                <Layers size={12} /><span className="truncate flex-1">{c.name}</span>
              </button>
            ))}
            <div className="border-t my-1" style={{ borderColor: 'var(--border-subtle)' }} />
            <button onClick={() => createCanvas.mutate()} disabled={createCanvas.isPending}
              className="w-full text-left px-3 py-2 text-sm text-primary-400 hover:bg-black/5 transition-colors flex items-center gap-2">
              {createCanvas.isPending ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
              {t.canvas.newBoard}
            </button>
          </div>
        )}
      </div>
      {canvasData.projectId&&<button title={t.sidebar.projects} className="btn-ghost p-1" onClick={()=>navigate('/projects/'+canvasData.projectId+'?item=ideas')}><FolderKanban size={14}/></button>}
      {canvasData && (
        <button onClick={() => { cancelRename.current=false;setNameValue(name); setEditingName(true) }} className="p-1 text-slate-500 hover:text-slate-300" title={t.canvas.renameBoard}>
          <Pencil size={11} />
        </button>
      )}
    </div>
  )

  const undo=l('Отменить','Undo','Адмяніць')
  const redo=l('Повторить','Redo','Паўтарыць')
  const failed=status==='error'||status==='conflict'
  const savingLabel=status==='saved'?l('Сохранено','Saved','Захавана'):failed?l('Не сохранено','Unsaved','Не захавана'):t.canvas.saving
  return (
    <div className="canvas-editor flex flex-col h-full" data-present={present}>
      <Header
        title={titleEl}
        actions={mode!=="board"?null:
          <div className="board-tools flex items-center gap-2">
            <button className="btn-ghost" aria-label={undo} title={undo+' (Ctrl+Z)'} disabled={!canUndo} onClick={()=>session.travel()}><Undo2 size={15}/></button>
            <button className="btn-ghost" aria-label={redo} title={redo+' (Ctrl+Shift+Z)'} disabled={!canRedo} onClick={()=>session.travel(true)}><Redo2 size={15}/></button>
            <button title={t.canvas.addContent} aria-label={t.canvas.addContent} onClick={() => { setPickerOpen((v) => !v); setAddLinkOpen(false) }} className={cn('btn-ghost text-xs', pickerOpen && 'text-primary-400 bg-primary-500/10')}>
              <FolderKanban size={13} /> <span>{t.canvas.addContent}</span>
            </button>
            <button title={t.canvas.addNote} aria-label={t.canvas.addNote} onClick={() => activeCanvasId && addNodeToCanvas({ type: 'note', data: { preview: '', color: ['#fef08a', '#bbf7d0', '#bae6fd', '#fecaca', '#e9d5ff'][Math.floor(Math.random() * 5)] }, style: { width: 180, height: 150 } })} className="btn-ghost text-xs">
              <StickyNote size={13} /> <span>{t.canvas.addNote}</span>
            </button>
            <button title={t.canvas.addText} aria-label={t.canvas.addText} onClick={() => activeCanvasId && addNodeToCanvas({ type: 'text', data: { text: '' } })} className="btn-ghost text-xs">
              <Type size={13} /> <span>{t.canvas.addText}</span>
            </button>
            <button title={t.canvas.addLink} aria-label={t.canvas.addLink} onClick={() => { setAddLinkOpen((v) => !v); setPickerOpen(false) }} className={cn('btn-ghost text-xs', addLinkOpen && 'text-primary-400 bg-primary-500/10')}>
              <Link2 size={13} /> <span>{t.canvas.addLink}</span>
            </button>
            {activeCanvasId && (
              <button onClick={() => { if (confirm(t.canvas.deleteConfirm)) deleteCanvas.mutate(activeCanvasId) }} title={l('Удалить доску','Delete board','Выдаліць дошку')} disabled={deleteCanvas.isPending||status!=='saved'}
                className="btn-ghost text-xs text-red-500 hover:text-red-400 hover:bg-red-950/30">
                {deleteCanvas.isPending ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              </button>
            )}
            <span className="board-status" role="status" aria-label={savingLabel} title={savingLabel}>
              {status==='saved'?<Check size={14}/>:failed?<X size={14}/>:<Loader2 className="animate-spin" size={14}/>}
            </span>
          </div>
        }
      />
      {(deleteCanvas.isError||createCanvas.isError)&&<div role="alert" className="board-warning">{t.common.error}</div>}
      {failed&&<div role="alert" className="board-warning">
        {status==='conflict'?l('Доска изменилась в другом окне. Ваши правки не записаны.','Board changed elsewhere. Your edits are unsaved.','Дошка змянілася ў іншым акне. Змены не захаваны.'):l('Изменения не сохранены','Unsaved changes','Змены не захаваны')}
        {status==='error'&&<button className="btn-ghost" onClick={()=>void session.flush()}>{redo}</button>}
        <button className="btn-primary" disabled={copy.isPending} onClick={()=>copy.mutate()}>{l('Сохранить копию','Save a copy','Захаваць копію')}</button>
        {copy.isError&&t.common.error}
      </div>}
      {!present&&<SpaceModes mode={mode} change={setMode}/>}
      {mode!=='board'?<SpaceMap workspace={currentWorkspaceId} project={canvasData.projectId??undefined}
        board={{id:activeCanvasId,nodes,edges}}
        connect={(source,target)=>onConnect({source,target,sourceHandle:null,targetHandle:null})} reveal={id=>{
          const n=nodes.find(n=>n.id===id)
          if(!n)return
          const bounds=document.querySelector('.space-scene')?.getBoundingClientRect()
          if(bounds)session.rememberView({x:bounds.width/2-n.position.x-(n.width??200)/2,y:bounds.height/2-n.position.y-(n.height??120)/2,zoom:1})
          session.changeNodes(nodes.map(item=>({type:'select',id:item.id,selected:item.id===id})))
          setMode('board')
        }}/>:<div ref={canvasContainerRef} className="flex-1 relative overflow-hidden">
          <ReactFlowProvider>
            <CanvasInner
              nodes={nodes} onNodesChange={session.changeNodes}
              edges={edges} setEdges={session.setEdges} onEdgesChange={session.changeEdges}
              onConnect={onConnect} session={session} board={canvasData} present={present} setPresent={setPresent}
              pickerOpen={pickerOpen} workspaceId={currentWorkspaceId!}
              onAddNode={addNodeToCanvas} onClosePicker={() => setPickerOpen(false)}
              addLinkOpen={addLinkOpen} onCloseLinkPanel={() => setAddLinkOpen(false)}
              onViewportChange={(vp) => { if(!present)session.rememberView(vp) }}
            />
          </ReactFlowProvider>
      </div>}
    </div>
  )
}

import {useEffect,useState} from 'react'
import {Panel,useReactFlow,useStore,useStoreApi,type Viewport} from 'reactflow'
import {Minus,Plus,Scan,ChevronDown,Focus} from 'lucide-react'
import {useBoardLabel} from './BoardGallery'

export function BoardZoom({remember}:{remember:(view:Viewport)=>void}){
  // Programmatic zoom and fit can bypass the pointer move-end event.
  const store=useStoreApi()
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined
    const save=()=>{
      timer=undefined
      const [x,y,zoom]=store.getState().transform
      remember({x,y,zoom})
    }
    const unsubscribe=store.subscribe((state,previous)=>{
      if(state.transform===previous.transform)return
      clearTimeout(timer)
      timer=setTimeout(save,50)
    })
    return ()=>{
      unsubscribe()
      if(timer!==undefined){clearTimeout(timer);save()}
    }
  },[store,remember])
  const {zoomTo,fitView,getNodes}=useReactFlow()
  const zoom=useStore(s=>s.transform[2])
  const [menu,setMenu]=useState(false)
  const l=useBoardLabel()
  const set=(scale:number)=>{
    setMenu(false)
    void zoomTo(Math.max(.1,Math.min(4,scale)),{duration:180})
  }
  function fit(selected=false){
    setMenu(false)
    const nodes=getNodes().filter(n=>n.selected&&!n.hidden)
    void fitView({nodes:selected&&nodes.length?nodes:undefined,padding:.22,duration:260})
  }
  useEffect(()=>{
    function onKey(e:KeyboardEvent){
      if(e.key==='Escape')setMenu(false)
      if(e.ctrlKey||e.metaKey||e.altKey||e.defaultPrevented||
         (e.target as Element)?.closest?.('input,textarea,select,[contenteditable=true]'))return
      if(['-','+','=','0','1','2'].includes(e.key)){
        e.preventDefault()
        if(e.key==='1'||e.key==='2')fit(e.key==='2')
        else set(e.key==='0'?1:e.key==='-'?zoom/1.25:zoom*1.25)
      }
    }
    window.addEventListener('keydown',onKey)
    return ()=>window.removeEventListener('keydown',onKey)
  })
  return <Panel position="bottom-left" className="idea-zoom no-export" onBlur={e=>{
    if(!e.currentTarget.contains(e.relatedTarget as Node|null))setMenu(false)
  }}>
    {menu&&<div className="zoom-list">
      {[.1,.25,.5,.75,1,1.5,2,3,4].map(n=><button key={n} aria-pressed={Math.round(zoom*100)===n*100} onClick={()=>set(n)}>{n*100}%</button>)}
      <button onClick={()=>fit(true)}><Focus size={14}/>{l('Выделение','Selection','Вылучэнне')} · 2</button>
    </div>}
    <button title={l('Уменьшить','Zoom out','Паменшыць')} disabled={zoom<=.1} onClick={()=>set(zoom/1.25)}><Minus/></button>
    <button className="zoom-value" aria-expanded={menu} title={l('Масштаб','Zoom','Маштаб')} onClick={()=>setMenu(!menu)}>{Math.round(zoom*100)}% <ChevronDown/></button>
    <button title={l('Увеличить','Zoom in','Павялічыць')} disabled={zoom>=4} onClick={()=>set(zoom*1.25)}><Plus/></button>
    <button title="100% · 0" onClick={()=>set(1)}>1:1</button>
    <button title={l('Показать всё','Fit all','Паказаць усё')+' · 1'} onClick={()=>fit()}><Scan/></button>
  </Panel>
}

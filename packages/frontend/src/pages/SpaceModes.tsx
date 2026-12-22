import {lazy,Suspense} from 'react'
import {Box,PanelsTopLeft} from 'lucide-react'
import {useLanguageStore} from '@/stores/languageStore'
import type {ComponentProps} from 'react'
import './space.css'

export type Mode='board'|'3d'
const MapView=lazy(()=>import('./SpaceMap'))
export function SpaceMap(props:ComponentProps<typeof MapView>){
  return <Suspense fallback={<div role="status" className="m-auto">…</div>}><MapView {...props}/></Suspense>
}
export function SpaceModes({mode,change,plural=false}:{mode:Mode;change:(m:Mode)=>void;plural?:boolean}){
  const lang=useLanguageStore(s=>s.language)
  const title=lang==='en'?'Board':lang==='be'?'Дошка':'Доска'
  const labels={board:plural?(lang==='en'?'Boards':lang==='be'?'Дошкі':'Доски'):title,'3d':'3D'}
  return <div className="space-modes">
    {(['board','3d'] as const).map(id=>{
      const Icon={board:PanelsTopLeft,'3d':Box}[id]
      return <button key={id} aria-pressed={mode===id} onClick={()=>change(id)}><Icon size={15}/>{labels[id]}</button>
    })}
  </div>
}

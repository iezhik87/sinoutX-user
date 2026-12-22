import {useSyncExternalStore} from 'react'
import {useAuthStore} from '@/stores/authStore'
import {useWorkspaceStore} from '@/stores/workspaceStore'
import type {Project} from '@/api/client'

const tones=['#7354d8','#117e87','#cd6342','#345fc2','#ae458d','#397957']
export const projectTones=tones
type Pref={group?:string;color?:string}
type Layout={folders:string[];order:string[];items:Record<string,Pref>}
const change='sx-layout'
function subscribe(refresh:()=>void){
  window.addEventListener(change,refresh)
  window.addEventListener('storage',refresh)
  return ()=>{window.removeEventListener(change,refresh);window.removeEventListener('storage',refresh)}
}
export function notifyLayout(){window.dispatchEvent(new Event(change))}
export function useProjectLayout(){
  const user=useAuthStore(s=>s.user?.id),ws=useWorkspaceStore(s=>s.currentWorkspaceId)
  const home='sinoutx-home-'+user+'-'+ws,key='sx-organization:'+user+':'+ws
  const read=(id:string)=>{try{return localStorage.getItem(id)||'{}'}catch{return '{}'}}
  const parse=(raw:string)=>{try{return JSON.parse(raw)||{}}catch{return {}}}
  const prefs=parse(useSyncExternalStore(subscribe,()=>read(key)))
  const dashboard=parse(useSyncExternalStore(subscribe,()=>read(home)))
  const layout:Layout={items:prefs.items??{},order:Array.isArray(prefs.order)?prefs.order:[],folders:Array.isArray(prefs.folders)?prefs.folders:[]}
  const pinned:string[]=Array.isArray(dashboard.pinned)?dashboard.pinned:[]
  function save(patch:Partial<Layout>){localStorage.setItem(key,JSON.stringify({...layout,...patch}));notifyLayout()}
  function pin(id:string){
    localStorage.setItem(home,JSON.stringify({...dashboard,pinned:pinned.includes(id)?pinned.filter(k=>k!==id):[id,...pinned]}))
    notifyLayout()
  }
  function tone(p:Project){
    const raw=layout.items[p.id]?.color||p.color||''
    return /^#[\da-f]{6}$/i.test(raw)?raw:tones[Array.from(p.id).reduce((a,b)=>(a*31+b.charCodeAt(0))%tones.length,0)]
  }
  function cover(p:Project){
    const color=tone(p)
    return {background:'radial-gradient(ellipse at right bottom,#ffc195aa,transparent 65%),linear-gradient(116deg,#15163866,transparent),'+color}
  }
  return {layout,save,pin,pinned,tone,cover}
}

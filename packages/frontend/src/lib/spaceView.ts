import type {CameraView, Dot} from './spaceScene'

export type SpaceView={
  selected:string
  hidden:string[]
  focus:boolean
  layout:number
  camera:CameraView
}

// Position depends on node order, project membership and project hubs, but not
// on titles or edge changes. Do not persist the node list or any preview data.
export function layoutId(nodes:Dot[]){
  let hash=2166136261
  for(const node of nodes){
    const key=node.id+':'+(node.group??'')+':'+node.type+';'
    for(let i=0;i<key.length;i++)hash=Math.imul(hash^key.charCodeAt(i),16777619)
  }
  return hash
}

function vector(value:unknown):value is number[]{
  return Array.isArray(value)&&value.length===3&&value.every(v=>Number.isFinite(v)&&Math.abs(v)<100)
}

export function readSpaceView(key:string):SpaceView|undefined{
  try{
    const view=JSON.parse(sessionStorage.getItem(key)??'null')
    if(!view||typeof view.selected!=='string'||typeof view.focus!=='boolean'||!Number.isInteger(view.layout))return
    if(!Array.isArray(view.hidden)||!view.hidden.every((t:unknown)=>typeof t==='string'))return
    const {position,target}=view.camera
    if(vector(position)&&vector(target)&&position.some((v,i)=>v!==target[i]))return view
  }catch{ /* Storage can be unavailable in private browsing. */ }
}

export function saveSpaceView(key:string,view:SpaceView){
  try{sessionStorage.setItem(key,JSON.stringify(view))}catch{ /* Keep the map usable without storage. */ }
}

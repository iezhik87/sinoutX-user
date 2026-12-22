import type { Attachment } from '@/api/client'

export type StoredFile = Omit<Attachment,'metadata'|'url'|'storagePath'>
export type FileIndex = {
  projects: {id:string;name:string;status:string;isSystem:boolean;isModule:boolean}[]
  pages: {id:string;projectId:string;parentPageId:string|null;type:string;title:string;updatedAt:string}[]
  files: StoredFile[]
}
export type Entry = {
  id:string; title:string; parent:string; projectId:string|null; date:string
  kind:'project'|'folder'|'page'|'file'|'loose'; file?:StoredFile; writable:boolean
}

export function buildIndex(data:FileIndex, looseTitle:string) {
  const nodes=new Map<string,Entry>()
  const children=new Map<string,Entry[]>()
  nodes.set('loose',{id:'loose',title:looseTitle,parent:'all',projectId:null,kind:'loose',date:'',writable:true})
  for(const p of data.projects){
    nodes.set(p.id,{id:p.id,title:p.name,parent:'all',projectId:p.id,kind:'project',date:'',writable:p.status==='ACTIVE'})
  }
  for(const p of data.pages){
    const project=nodes.get(p.projectId)
    if(!project||p.type==='TEMPLATE')continue
    nodes.set(p.id,{id:p.id,title:p.title,parent:p.parentPageId||p.projectId,projectId:p.projectId,
      kind:p.type==='FOLDER'?'folder':'page',date:p.updatedAt,writable:project.writable})
  }
  for(const file of data.files){
    const project=nodes.get(file.projectId||'loose')
    nodes.set(file.id,{id:file.id,title:file.filename,parent:file.pageId||project?.id||'loose',
      projectId:file.projectId??null,kind:'file',date:file.createdAt,file,writable:!!project?.writable})
  }
  function path(id:string){
    const list:Entry[]=[]
    const seen=new Set<string>()
    let node=nodes.get(id)
    while(node&&!seen.has(node.id)){
      list.unshift(node)
      seen.add(node.id)
      node=nodes.get(node.parent)
    }
    return list
  }
  for(const item of nodes.values()){
    if(item.parent!=='all'){
      const parent=nodes.get(item.parent)
      if(!parent||parent.projectId!==item.projectId||path(item.parent).some(n=>n.id===item.id))
        item.parent=item.projectId&&nodes.has(item.projectId)?item.projectId:'loose'
    }
    const siblings=children.get(item.parent)??[]
    siblings.push(item)
    children.set(item.parent,siblings)
  }
  const targets=Array.from(nodes.values()).filter(isDestination)
  return {nodes,children,path,targets}
}

export function isDestination(entry?:Entry):entry is Entry {
  return !!entry&&entry.writable&&['project','folder','loose'].includes(entry.kind)
}
export function destination(entry:Entry){
  return {projectId:entry.projectId,pageId:entry.kind==='folder'?entry.id:null}
}

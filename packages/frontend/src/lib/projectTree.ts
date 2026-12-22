import type { PageTreeNode, Attachment } from '@/api/client'

export type ProjectFile = Pick<Attachment, 'id'|'filename'|'mimeType'|'size'|'createdAt'> & { pageId?: string | null }
export type Material = {
  key: string; title: string; parent: string | null; folder: boolean; file?: ProjectFile
  children: Material[]; date?: string
}

export function projectTree(pages: PageTreeNode[], files: ProjectFile[]) {
  const index = new Map<string, Material>()
  const roots: Material[] = []
  function visit(nodes: PageTreeNode[], parent: Material | null) {
    for (const p of nodes) {
      if (p.isMemory || index.has('p-' + p.id)) continue
      const item: Material = {key:'p-'+p.id,title:p.title,parent:parent?.key ?? null,
        folder:p.type==='FOLDER',children:[],date:p.updatedAt}
      index.set(item.key,item)
      const list = parent?.children ?? roots
      list.push(item)
      visit(p.children,item)
    }
  }
  visit(pages,null)
  // File index is authoritative: a linked attachment also occurs in /pages/tree.
  for (const file of files) {
    const key = 'f-'+file.id
    if (index.has(key)) continue
    const parent = file.pageId ? index.get('p-'+file.pageId) : undefined
    const item:Material = {key,title:file.filename,parent:parent?.key ?? null,folder:false,
      children:[],file,date:file.createdAt}
    index.set(key,item)
    const list = parent?.children ?? roots
    list.push(item)
  }
  return {index,roots}
}

export function ancestors(index:Map<string,Material>,node?:Material) {
  const result: Material[] = []
  while (node?.parent) {
    node = index.get(node.parent)
    if (node) result.unshift(node)
  }
  return result
}

export function canMove(index:Map<string,Material>,key:string,target:Material|null) {
  const item = index.get(key)
  if (!item || item.parent === (target?.key ?? null)) return false
  return !target || (target.folder && target.key !== key && !ancestors(index,target).some(a=>a.key===key))
}

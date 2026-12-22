import assert from 'node:assert/strict'
import { ancestors, canMove, projectTree } from '../packages/frontend/src/lib/projectTree'
import type { PageTreeNode } from '../packages/frontend/src/api/client'

const page = (id:string,children:PageTreeNode[]=[]):PageTreeNode => ({
  id, title:id, children, attachments:[], position:0, icon:null, type:'FOLDER',
})
const file = {id:'report',filename:'report.xlsx',pageId:'child',mimeType:'application/octet-stream',size:100,createdAt:'2026-01-01'}
const {roots,index} = projectTree([page('root',[page('child')]),{...page('memory'),isMemory:true}],
  [file,file,{...file,id:'other',pageId:'gone'}])
assert.equal(index.size,4)
assert.deepEqual(roots.map(n=>n.key),['p-root','f-other'])
assert.deepEqual(ancestors(index,index.get('f-report')).map(n=>n.key),['p-root','p-child'])
assert.equal(canMove(index,'p-root',index.get('p-child')!),false)
assert.equal(canMove(index,'f-report',index.get('p-child')!),false)
assert.equal(canMove(index,'f-report',null),true)
assert.equal(canMove(index,'p-child',index.get('f-other')!),false)
console.log('PASS nested folders, deduplication, missing parents, memory and moves')

import {materialProject,workspaceMaterial} from '../../lib/material-scope.js'
import type { PrismaClient } from '@prisma/client'

// A picker requests the contents of one project. A board refresh requests only
// its linked records. Neither mode accepts a workspace from the client.
export async function materials(db: PrismaClient, workspaceId: string, ids: string[], projectId?: string) {
  const filter = projectId ? {projectId} : {id:{in:ids}}
  const project = materialProject(workspaceId)
  const [pages,tasks,notes,files,events,decisions,projects]=await db.$transaction([
    db.page.findMany({where:{...filter,project,isMemory:false,isDeleted:false,type:'PAGE'},
      select:{id:true,title:true,projectId:true,icon:true,content:!projectId}}),
    db.task.findMany({where:{...filter,project,isDeleted:false,...(projectId?{status:{in:['TODO','IN_PROGRESS','REVIEW']}}:{})},
      select:{id:true,title:true,projectId:true,status:true,priority:true,dueDate:true,isRecurring:true}}),
    db.note.findMany({where:{...filter,...workspaceMaterial(workspaceId)},select:{id:true,projectId:true,content:true,color:true}}),
    db.attachment.findMany({where:{...filter,...workspaceMaterial(workspaceId)},select:{id:true,projectId:true,filename:true,mimeType:true,size:true}}),
    db.calendarEvent.findMany({where:{...filter,project},select:{id:true,projectId:true,title:true,startAt:true,allDay:true},orderBy:{startAt:'desc'}}),
    db.projectDecision.findMany({where:{...filter,project,archivedAt:null},select:{id:true,projectId:true,text:true,reason:true}}),
    db.project.findMany({where:{...project,id:projectId??{in:ids}},select:{name:true,id:true,
      _count:{select:{tasks:{where:{isDeleted:false,status:{in:['TODO','IN_PROGRESS','REVIEW']}}}}}}}),
  ])
  return [
    ...pages.map(({content,...n})=>({...n,type:'page',thumbnail:projectId?undefined:pageThumbnail(content)})),
    ...tasks.map(n=>({...n,type:'task'})),
    ...notes.map(({content,...n})=>({...n,type:'note',preview:excerpt(content)})),
    ...files.map(n=>({...n,type:'file',title:n.filename})),
    ...events.map(n=>({...n,type:'event'})),
    ...decisions.map(({text,...n})=>({...n,type:'decision',title:text})),
    ...projects.map(n=>({id:n.id,projectId:n.id,title:n.name,type:'project',openTasks:n._count.tasks})),
  ]
}

function excerpt(value:unknown):string {
  if(typeof value==='string')return value.slice(0,400)
  if(!value||typeof value!=='object')return ''
  const node=value as {text?:string;content?:unknown[]}
  if(typeof node.text==='string')return node.text.slice(0,400)
  return Array.isArray(node.content)?node.content.map(excerpt).join(' ').slice(0,400):''
}

// Read a bounded TipTap excerpt only for cards on the board. Never forward
// HTML, attributes, embedded URLs or the complete document to the browser.
type Block = {type?:string;content?:Block[];text?:string;attrs?:{checked?:boolean}}
type Row = {kind:'text'|'heading'|'bullet'|'todo'|'done';text:string}|{kind:'row';cells:string[]}
export function pageThumbnail(content:unknown):Row[]{
  const rows:Row[]=[]
  let budget=300
  function text(block:Block,depth=0):string{
    if(!block||depth>10||--budget<0)return ''
    if(typeof block.text==='string')return block.text.slice(0,160)
    if(block.type==='hardBreak')return ' '
    if(!Array.isArray(block.content))return ''
    return block.content.slice(0,24).map(child=>text(child,depth+1)).join('').slice(0,160)
  }
  function visit(block:Block,depth=0){
    if(!block||depth>10||rows.length>=6||--budget<0)return
    const type=block.type
    if(type==='tableRow'&&Array.isArray(block.content)){
      const cells=block.content.slice(0,4).map(cell=>text(cell).trim().slice(0,36))
      if(cells.some(Boolean))rows.push({kind:'row',cells})
    }else if(type&&['heading','paragraph','listItem','taskItem','codeBlock','text'].includes(type)){
      const value=text(block).trim()
      if(value)rows.push({kind:type==='heading'?'heading':type==='listItem'?'bullet':
        type==='taskItem'?(block.attrs?.checked?'done':'todo'):'text',text:value})
    }else if(Array.isArray(block.content)){
      for(const child of block.content){
        if(rows.length>=6||budget<=0)break
        visit(child,depth+1)
      }
    }
  }
  if(typeof content==='string')return content.trim()?[{kind:'text',text:content.slice(0,160)}]:[]
  visit(content as Block)
  return rows
}

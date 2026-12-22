import type {PrismaClient} from '@prisma/client'
import {getProjectAccess} from '../../lib/requireAccess.js'
import type {ChatContext} from './ai.service.js'

const writes=new Set(['create_page','create_folder','create_note','bulk_create_notes','create_task','create_tasks_batch','update_task','create_event','update_event','update_page','edit_file','save_file','export_records','create_workbook','create_presentation','create_link','create_links_batch','fetch_and_save_source','save_sources_batch','create_record','update_record','delete_record','delete_item','restore_item','create_page_from_template','create_registry','delete_registry','create_canvas','add_canvas_node','organize_canvas'])
const files=new Set(['suggest_office_edit','list_sources','read_attachment','send_attachment','edit_file','export_records','create_workbook'])
const projectDefaults=new Set(['export_project','list_pages','list_tasks','list_sources','create_page','create_folder','create_note','bulk_create_notes','create_task','create_tasks_batch','create_event','save_file','create_presentation','create_workbook','fetch_and_save_source','save_sources_batch','create_registry','search_workspace','deep_research','create_page_from_template'])

// Resolve model-supplied references before executing tools, including references
// nested in batch operations. The project lock is assigned by the chat route.
export async function allowMaterial(db:PrismaClient,name:string,input:Record<string,unknown>,ctx:ChatContext){
  const workspaceId=ctx.lockWorkspaceId??ctx.workspaceId
  const projectId=ctx.scopeProjectId
  if(!workspaceId||!ctx.userId||ctx.authWorkspaceScope?.length&&!ctx.authWorkspaceScope.includes(workspaceId))return false
  const visible={workspaceId,trashedAt:null,OR:[{moduleId:null},{moduleId:{not:'memory'}}]}
  if(projectId){
    if(['create_project','create_project_from_template','create_registry'].includes(name))return false
    if(input.projectId!=null&&input.projectId!==projectId)return false
    if(projectDefaults.has(name))input.projectId=projectId
    if(!ctx.customTools?.some(t=>t.id===name))input.workspaceId=workspaceId
    if(!await db.project.findFirst({where:{...visible,id:projectId},select:{id:true}}))return false
    const level=await getProjectAccess(db,projectId,ctx.userId)
    if(level==='none'||level==='read'&&(writes.has(name)||files.has(name)))return false
  }else{
    const member=await db.workspaceMember.findUnique({where:{workspaceId_userId:{workspaceId,userId:ctx.userId}},select:{role:true}})
    if(!member||member.role==='VIEWER'&&(writes.has(name)||files.has(name)))return false
    if(input.projectId!=null&&(typeof input.projectId!=='string'||!await db.project.findFirst({
      where:{...visible,id:input.projectId},select:{id:true}
    })))return false
  }
  const project={...visible,id:projectId}
  async function matches(type:unknown,id:unknown){
    if(typeof id!=='string'||!id)return false
    const select={id:true}
    switch(type){
      case 'page':return !!await db.page.findFirst({where:{id,project,isDeleted:false,isMemory:false},select})
      case 'attachment':return !!await db.attachment.findFirst({where:{id,workspaceId,projectId,OR:[{projectId:null},{project}]},select})
      case 'task':return !!await db.task.findFirst({where:{id,project,isDeleted:false},select})
      case 'event':return !!await db.calendarEvent.findFirst({where:{id,project},select})
      case 'note':return !!await db.note.findFirst({where:{id,workspaceId,projectId},select})
      case 'collection':return !!await db.collection.findFirst({where:{id,project},select})
      case 'record':return !!await db.collectionRecord.findFirst({where:{id,collection:{project}},select})
      default:return false
    }
  }
  for(const [field,type] of Object.entries({pageId:'page',parentPageId:'page',attachmentId:'attachment',taskId:'task',eventId:'event',collectionId:'collection',recordId:'record'})){
    if(input[field]!=null&&!await matches(type,input[field]))return false
  }
  const links=name==='create_link'?[input]:name==='create_links_batch'?input.links:[]
  if(!Array.isArray(links)||links.length>100)return false
  for(const link of links)if(!link||!await matches(link.sourceType,link.sourceId)||!await matches(link.targetType,link.targetId))return false
  const target=input.linkTo as {type:string;id:string}|undefined
  if(target&&!await matches(target.type,target.id))return false
  return true
}

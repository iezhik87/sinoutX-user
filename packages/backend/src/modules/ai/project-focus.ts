import { matchTerms, terms, tokens } from '../../lib/memoryRanking.js'
import { materialConnections } from '../project/material-connections.js'
import type {PrismaClient} from '@prisma/client'
import type {ChatContext} from './ai.service.js'
import {officeEnabled} from '../upload/office.routes.js'

// Browser recency is a hint only. Resolve labels and permissions from the
// active project, never trust client-provided titles or foreign identifiers.
export async function projectFocus(db:PrismaClient,ctx:ChatContext,keys:string[],office:boolean){
  const {userId,workspaceId,scopeProjectId:projectId}=ctx
  if(!userId||!workspaceId||!projectId)return
  const project=await db.project.findFirst({where:{id:projectId,workspaceId,trashedAt:null,status:'ACTIVE',
    OR:[{moduleId:null},{moduleId:{not:'memory'}}]},select:{id:true}})
  const member=await db.workspaceMember.findUnique({where:{workspaceId_userId:{workspaceId,userId}},select:{role:true}})
  if(!project||!member||member.role==='VIEWER'){
    delete ctx.attachmentId
    delete ctx.pageId
    delete ctx.pageName
    return
  }
  if(office&&officeEnabled())ctx.officeSuggestion={}
  const active=ctx.attachmentId?'f-'+ctx.attachmentId:ctx.pageId?'p-'+ctx.pageId:undefined
  const ordered=[...new Set([...(active?[active]:[]),...keys])].slice(0,6)
  const ids=(prefix:string)=>ordered.filter(k=>k.startsWith(prefix)).map(k=>k.slice(2))
  const [pages,files]=await Promise.all([
    db.page.findMany({where:{projectId,id:{in:ids('p-')},type:'PAGE',isDeleted:false,isMemory:false},select:{id:true,title:true}}),
    db.attachment.findMany({where:{workspaceId,projectId,id:{in:ids('f-')},
      OR:[{pageId:null},{page:{projectId,isDeleted:false,isMemory:false}}]},select:{id:true,filename:true}}),
  ])
  ctx.pageName=pages.find(p=>p.id===ctx.pageId)?.title
  if(!ctx.pageName)delete ctx.pageId
  if(!files.some(f=>f.id===ctx.attachmentId))delete ctx.attachmentId
  ctx.focusItems=[]
  for(const key of ordered){
    const id=key.slice(2)
    const title=key.startsWith('p-')?pages.find(p=>p.id===id)?.title:files.find(f=>f.id===id)?.filename
    if(title)ctx.focusItems.push({id,title:title.slice(0,160),active:key===active,type:key.startsWith('p-')?'page':'file'})
  }
}

// Use only the active item resolved by projectFocus. Browser recents and
// similarity suggestions alone must never attach another document's tasks.
export async function activeMaterialContext(db: PrismaClient, ctx: ChatContext, question: string) {
  const { scopeProjectId, workspaceId, userId } = ctx
  const active = ctx.focusItems?.find(item => item.active)
  if (!active || !scopeProjectId || ctx.projectId !== scopeProjectId || !workspaceId || !userId ||
      ctx.writingPreview || ctx.projectResume || ctx.projectTemplate) return ''
  const links = await materialConnections(db, scopeProjectId, workspaceId, userId, active.type, active.id)
  if (!links || (!links.items.length && !links.partial)) return ''

  const keys = terms(question.slice(0,4000))
  const ranked = links.items.map(item => {
    const words = tokens([item.title, item.reason, item.via].join(' ').slice(0,1500))
    const relevance = matchTerms(keys, words).reduce<number>((sum,n) => sum+n,0)
    const priority = item.relation === 'dependent' ? 3 : item.relation === 'requires' ? 2 : item.via ? 0 : 1
    return { item, score: relevance * 4 + priority }
  }).sort((a,b) => b.score-a.score)

  // Reserve a place for each category before filling the remaining budget.
  const first = new Map<string,typeof ranked[number]>()
  for (const row of ranked) if (!first.has(row.item.type)) first.set(row.item.type,row)
  const items: typeof links.items = []
  const encode = () => JSON.stringify({ subjectId: active.id, partial: links.partial || items.length < ranked.length, items })
  for (const {item} of new Set([...first.values(),...ranked])) {
    if (items.length === 8) break
    items.push({ ...item, title:item.title.slice(0,140), reason:item.reason?.slice(0,140), via:item.via?.slice(0,90) })
    if (encode().length > 2400) items.pop()
  }
  return encode()
}

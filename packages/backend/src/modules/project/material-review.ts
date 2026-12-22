import type { FastifyInstance } from 'fastify'
import type { Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { denyIfNoProjectAccess } from '../../lib/requireAccess.js'
import { versionOf } from '../ai/material-run.js'
import { projectParamsSchema } from './project.schema.js'

type Source = { key:string; title:string; stamp:string; body:string|null }
type Value = { label:string; number:string; unit:string }
const limit=24
const chars=16000
const keyOf=(type:string,id:string)=>(type==='page'?'p-':'f-')+id
const scope=z.object({type:z.enum(['page','file']),itemId:z.string().cuid()})
const selection=scope.extend({
  items:z.array(z.object({linkId:z.string().cuid(),token:z.string().length(24)})).min(1).max(limit),
  undo:z.string().uuid().optional(),
})
const baseline=z.object({pair:z.string(),batch:z.string(),author:z.string(),previous:z.string().nullable(),restored:z.boolean().optional()})

export function pairVersion(a:Omit<Source,'body'>,b:Omit<Source,'body'>){
  return versionOf(JSON.stringify([a,b].sort((x,y)=>x.key.localeCompare(y.key)).map(s=>[s.key,s.stamp,s.title])))
}

// Compare only unambiguous, explicitly labelled decimal values in the same unit.
// No conversions, date inference, or decisions based on a bare number.
function numbers(body:string){
  const values=new Map<string,Value|null>()
  const pattern=/^([\p{L}][\p{L}\d _()-]{1,70})\s*[:=]\s*([+-]?\d{1,14}(?:[.,]\d{1,6})?)\s*([\p{L}%]{0,12})$/u
  for(const part of body.split(/[\r\n;]+/)){
    const match=pattern.exec(part.trim())
    if(!match)continue
    const [,label,number,unit]=match
    const key=label.trim().replace(/\s+/g,' ').toLowerCase()+'|'+unit
    values.set(key,values.has(key)?null:{label:label.trim(),number,unit})
  }
  return values
}
function decimal(value:string){
  return value.replace(',','.').replace(/^\+/,'').replace(/^(-?)0+(?=\d)/,'$1')
    .replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'').replace(/^-0$/,'0')
}
function compare(left:Map<string,Value|null>,right:string){
  let compared=0
  const differences=[]
  for(const [key,b] of numbers(right)){
    const a=left.get(key)
    if(a&&b)compared++
    if(a&&b&&decimal(a.number)!==decimal(b.number))differences.push({...a,other:b.number})
  }
  return {differences,compared}
}

async function inspect(tx:Prisma.TransactionClient,projectId:string,subject:z.infer<typeof scope>){
  const project=await tx.project.findFirst({where:{id:projectId,status:'ACTIVE',trashedAt:null,
    OR:[{moduleId:null},{moduleId:{not:'memory'}}]},select:{workspaceId:true}})
  if(!project)return null
  const {workspaceId}=project
  const kinds=['page','attachment','file']
  const types=subject.type==='page'?['page']:['attachment','file']
  const links=await tx.link.findMany({where:{workspaceId,OR:[
    {sourceType:{in:types},sourceId:subject.itemId,targetType:{in:kinds}},
    {targetType:{in:types},targetId:subject.itemId,sourceType:{in:kinds}},
  ]},orderBy:[{createdAt:'desc'},{id:'asc'}],take:limit+1})
  const ids=[subject.itemId,...links.flatMap(l=>[l.sourceId,l.targetId])]
  const rows=await tx.$queryRaw<Source[]>`
    SELECT 'p-'||p.id AS key,p.title,to_char(p.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stamp,
      left(CASE WHEN jsonb_typeof(p.content->'content')='array' THEN
        (SELECT string_agg(sx_page_text(block),chr(10) ORDER BY pos)
         FROM jsonb_array_elements(p.content->'content') WITH ORDINALITY AS b(block,pos))
        ELSE sx_page_text(p.content) END,${chars+1}::int) AS body
    FROM pages p WHERE p.id=ANY(${ids}::text[]) AND p.project_id=${projectId}
      AND NOT p.is_deleted AND NOT p.is_memory AND p.type='PAGE'
    UNION ALL
    SELECT 'f-'||a.id,a.filename,a.storage_path,left(s.body,${chars+1}::int)
    FROM attachments a LEFT JOIN file_search_text s ON a.id=s.attachment_id
      AND a.storage_path=s.storage_path AND s.state='ok'
    WHERE a.id=ANY(${ids}::text[]) AND a.workspace_id=${workspaceId} AND a.project_id=${projectId}
      AND (a.page_id IS NULL OR EXISTS (SELECT 1 FROM pages p WHERE p.id=a.page_id
        AND p.project_id=${projectId} AND NOT p.is_deleted AND NOT p.is_memory))`
  const sources=new Map(rows.map(r=>[r.key,r]))
  const current=sources.get(keyOf(subject.type,subject.itemId))
  if(!current)return null
  const left=numbers((current.body??'').slice(0,chars))
  const items=[]
  let unavailable=0
  for(const link of links.slice(0,limit)){
    const first=keyOf(link.sourceType,link.sourceId)
    const second=keyOf(link.targetType,link.targetId)
    if(first===second)continue
    const other=sources.get(first===current.key?second:first)
    if(!other){unavailable++;continue}
    const metadata=link.metadata
    if(!metadata||typeof metadata!=='object'||Array.isArray(metadata)){unavailable++;continue}
    const review=baseline.safeParse(metadata.materialReview).data
    const ordered=[current,other].sort((a,b)=>a.key.localeCompare(b.key))
    const pair=pairVersion(current,other)
    const token=versionOf(JSON.stringify([link.id,pair,metadata.materialReview,ordered.map(s=>s.body)]))
    const comparable=!!current.body?.trim()&&!!other.body?.trim()
    const {differences,compared}=comparable?compare(left,other.body!.slice(0,chars)):{differences:[],compared:0}
    const status=!review?'unchecked':review.pair===pair?'reviewed':'changed'
    const result={linkId:link.id,token,key:other.key,title:other.title,status,comparable,compared,
      partial:(current.body?.length??0)>chars||(other.body?.length??0)>chars||differences.length>5,
      differences:differences.slice(0,5)}
    items.push({result,metadata,review,pair})
  }
  return {items,unavailable,partial:links.length>limit}
}

export function materialReviewRoutes(app:FastifyInstance,db:PrismaClient){
  const path='/projects/:id/connections/review'
  app.get(path,async(req,reply)=>{
    const {id}=projectParamsSchema.parse(req.params)
    if(await denyIfNoProjectAccess(db,id,req.authUser!.id,reply,{write:true}))return
    const subject=scope.parse(req.query)
    const review=await db.$transaction(tx=>inspect(tx,id,subject),{isolationLevel:'RepeatableRead'})
    if(!review)return reply.code(404).send({error:'Unavailable'})
    return {...review,items:review.items.map(i=>i.result)}
  })
  app.post(path,async(req,reply)=>{
    const {id}=projectParamsSchema.parse(req.params)
    const author=req.authUser!.id
    if(await denyIfNoProjectAccess(db,id,author,reply,{write:true}))return
    const body=selection.parse(req.body)
    const batch=randomUUID()
    const ok=await db.$transaction(async tx=>{
      const snapshot=await inspect(tx,id,body)
      if(!snapshot||new Set(body.items.map(i=>i.linkId)).size!==body.items.length)return false
      const selected=snapshot.items.filter(i=>body.items.some(k=>k.linkId===i.result.linkId&&k.token===i.result.token))
      if(selected.length!==body.items.length)return false
      if(body.undo&&selected.some(i=>!i.review||i.review.batch!==body.undo||i.review.author!==author||i.review.restored))return false
      if(!body.undo&&selected.some(i=>i.result.status==='reviewed'))return false
      for(const {result,metadata,review,pair} of selected){
        const next:Prisma.JsonObject={...metadata}
        if(!body.undo)next.materialReview={pair,batch,author,previous:review?.pair??null}
        else if(review?.previous)next.materialReview={pair:review.previous,batch,author,previous:null,restored:true}
        else delete next.materialReview
        await tx.link.update({where:{id:result.linkId},data:{metadata:next as Prisma.InputJsonObject}})
      }
      return true
    },{isolationLevel:'Serializable'}).catch(err=>{if(err.code==='P2034'||err.code==='P2025')return false;throw err})
    return ok?{batch}:reply.code(409).send({error:'Refresh the review'})
  })
}

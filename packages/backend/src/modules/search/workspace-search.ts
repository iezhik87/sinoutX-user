import {Prisma,PrismaClient} from '@prisma/client'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import {denyIfNotMember} from '../../lib/requireAccess.js'
import {embed,cosine} from '../../lib/embeddings.js'
import {formats,maxSize} from './file-index.js'

const request=z.object({
  workspaceId:z.string().cuid(),q:z.string().trim().min(2).max(200),
  types:z.enum(['page','task','note','file','chat']).optional(),
  limit:z.number().int().min(1).max(40).default(20),semantic:z.boolean().default(false)
})
type Row={id:string;type:string;title:string;body:string;projectId:string|null;status:string|null;updatedAt:Date;score:number}
const sql=Prisma.sql

// Only visible rich text, never JSON attributes, private editor state or tool payloads.
// Self-hosted clusters can use the C locale, where lower() only handles ASCII.
function fold(text:Prisma.Sql){
  return sql`translate(lower(${text}),'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯІЎ','абвгдеёжзийклмнопрстуфхцчшщъыьэюяіў')`
}
function plain(value:Prisma.Sql){
  return sql`CASE WHEN jsonb_typeof(${value})='string' THEN ${value} #>> '{}'
    ELSE (SELECT string_agg(t #>> '{}',' ') FROM jsonb_path_query(${value},'strict $.** ? (exists(@.text)).text') t WHERE jsonb_typeof(t)='string') END`
}
function excerpt(text:string,q:string){
  const flat=text.replace(/\s+/g,' ').trim()
  const lower=flat.toLowerCase()
  const candidates=[q,...q.split(/\s+/)].map(word=>({word,pos:lower.indexOf(word)}))
  const hit=candidates.find(v=>v.pos>=0)
  if(!hit)return flat.slice(0,480)
  const {word,pos}=hit
  const start=Math.max(0,pos-110),end=pos+word.length
  return (start?'…':'')+flat.slice(start,pos)+'=='+flat.slice(pos,end)+'=='+flat.slice(end,end+300)+(end+300<flat.length?'…':'')
}

export function workspaceSearchRoutes(app:FastifyInstance,db:PrismaClient){
  app.post('/search/workspace',async(req,reply)=>{
    const {workspaceId:w,q,types,limit,semantic}=request.parse(req.body)
    if(await denyIfNotMember(db,w,req.authUser!.id,reply,{allowViewer:true}))return
    const membership=await db.workspaceMember.findUnique({where:{workspaceId_userId:{workspaceId:w,userId:req.authUser!.id}},select:{role:true}})
    if(!membership)return reply.status(403).send({error:'Forbidden'})
    const full=membership.role!=='VIEWER'
    if(!full&&(semantic||types==='file'||types==='chat'))return reply.status(403).send({error:'Forbidden'})
    const active=sql`p.workspace_id=${w} AND p.trashed_at IS NULL AND p.module_id IS DISTINCT FROM 'memory'`
    const parts:Prisma.Sql[]=[]
    if(!types||types==='page')parts.push(sql`
      SELECT a.id,'page'::text AS kind,a.title,${plain(sql`a.content`)} AS body,a.project_id,NULL::text AS status,a.updated_at
      FROM pages a JOIN projects p ON p.id=a.project_id WHERE ${active} AND NOT a.is_deleted AND NOT a.is_memory AND a.type='PAGE'`)
    if(!types||types==='task')parts.push(sql`
      SELECT a.id,'task'::text AS kind,a.title,${plain(sql`a.description`)} AS body,a.project_id,a.status::text AS status,a.updated_at
      FROM tasks a JOIN projects p ON p.id=a.project_id WHERE ${active} AND NOT a.is_deleted`)
    if(!types||types==='note')parts.push(sql`
      SELECT a.id,'note'::text AS kind,''::text AS title,${plain(sql`a.content`)} AS body,a.project_id,NULL::text AS status,a.updated_at
      FROM notes a LEFT JOIN projects p ON p.id=a.project_id
      WHERE a.workspace_id=${w} AND (a.project_id IS NULL OR (${active}))`)
    if(full&&(!types||types==='file'))parts.push(sql`
      SELECT a.id,'file'::text AS kind,a.filename AS title,concat_ws(' ',a.description,s.body) AS body,a.project_id,NULL::text AS status,a.created_at AS updated_at
      FROM attachments a LEFT JOIN projects p ON p.id=a.project_id
      LEFT JOIN file_search_text s ON s.attachment_id=a.id AND s.storage_path=a.storage_path
      WHERE a.workspace_id=${w} AND (a.project_id IS NULL OR (${active}))`)
    if(full&&(!types||types==='chat'))parts.push(sql`
      SELECT c.id,'chat'::text AS kind,c.title,m.content AS body,c.project_id,NULL::text AS status,m.created_at AS updated_at
      FROM ai_conversations c JOIN ai_messages m ON m.conversation_id=c.id LEFT JOIN projects p ON p.id=c.project_id
      WHERE c.workspace_id=${w} AND m.role IN ('assistant','user') AND (c.project_id IS NULL OR (${active} AND NOT p.is_module AND NOT p.is_system))`)
    const term=q.toLowerCase()
    const words=[...new Set(term.split(/\s+/))].slice(0,12)
    const contains=Prisma.join(words.map(word=>sql`strpos(haystack,${word})>0`),' AND ')
    // Each category contributes candidates; one long chat cannot crowd out other conversations.
    const queries=parts.map(part=>sql`(
      WITH src AS (${part}), ranked AS (
        SELECT *,CASE WHEN ${fold(sql`title`)}=${term} THEN 100 WHEN strpos(${fold(sql`title`)},${term})>0 THEN 80
          WHEN strpos(haystack,${term})>0 THEN 60 WHEN ${contains} THEN 45 ELSE 0 END AS score
        FROM (SELECT *,${fold(sql`concat_ws(' ',title,body)`)} AS haystack FROM src) x
      ), best AS (
        SELECT DISTINCT ON (id) id,kind,title,body,project_id,status,updated_at,score FROM ranked
        WHERE score>0 OR ${semantic} ORDER BY id,score DESC,updated_at DESC
      )
      SELECT id,kind AS type,title,substring(coalesce(body,'') FROM greatest(1,strpos(${fold(sql`body`)},${term})-120) FOR 850) AS body,
        project_id AS "projectId",status,updated_at AS "updatedAt",score
      FROM best ORDER BY score DESC,updated_at DESC LIMIT ${limit}
    )`)
    const rows=await db.$queryRaw<Row[]>(sql`${Prisma.join(queries,' UNION ALL ')}`)
    const sort=(a:Row,b:Row)=>b.score-a.score||b.updatedAt.getTime()-a.updatedAt.getTime()
    rows.sort(sort)
    let compared=0
    if(semantic){
      const {getEmbeddingsConfig}=await import('../ai/ai.service.js')
      const candidates=rows.slice(0,24)
      const config=candidates.length?await getEmbeddingsConfig(w,db):null
      const vectors=config?await embed([q,...candidates.map(r=>(r.title+' '+r.body).slice(0,450))],config):null
      if(vectors?.[0]?.length){
        compared=candidates.length
        candidates.forEach((row,i)=>{
          const similarity=cosine(vectors[0],vectors[i+1])
          if(similarity>0.35)row.score+=Math.round(55*similarity)
        })
        rows.sort(sort)
      }
    }
    const hits=rows.filter(r=>r.score>0)
    const results=hits.slice(0,limit).map(({body,score,...r})=>({...r,workspaceId:w,
      title:r.title||body.trim().slice(0,80)||'…',snippet:excerpt(body,term)}))
    const [index]=full&&(!types||types==='file')?await db.$queryRaw<{pending:number;unreadable:number}[]>`
      SELECT count(*) FILTER(WHERE s.attachment_id IS NULL AND a.size<=${maxSize})::int AS pending,
        count(*) FILTER(WHERE a.size>${maxSize} OR s.state IN ('empty','error'))::int AS unreadable
      FROM attachments a LEFT JOIN file_search_text s ON s.attachment_id=a.id AND s.storage_path=a.storage_path
      WHERE a.workspace_id=${w} AND a.filename ~* ${formats}`:[]
    return reply.header('Cache-Control','private, no-store').send({results,query:q,totalHits:hits.length,compared,index})
  })
}

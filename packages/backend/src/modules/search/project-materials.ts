import {Prisma,type PrismaClient} from '@prisma/client'
import {getProjectAccess} from '../../lib/requireAccess.js'
import {versionOf} from '../ai/material-run.js'

type Anchor={start:number;end:number;page?:number;sheetName?:string;row?:number}
type Hit={id:string;type:'page'|'file';title:string;body:string;locations:Anchor[]|null;path:string|null;
  updated:Date;score:number;parent:string|null;state:string}

const fold=(s:string)=>s.toLowerCase().replace(/ё/g,'е')
function passage(hit:Hit,terms:string[]){
  const body=fold(hit.body)
  // Terms have already been reduced to letters and digits. Match token
  // boundaries so that a search for row value 25 never points at 125.
  const pattern=(t:string)=>t+(t.length<3?'(?![a-zа-яіў0-9])':'')
  const find=(words:string[])=>body.search(new RegExp('(?<![a-zа-яіў0-9])'+words.map(pattern).join('[^a-zа-яіў0-9]+'),'u'))
  const positions=terms.map(t=>find([t])).filter(i=>i>=0)
  const phrase=find(terms)
  let at=Math.max(0,phrase)
  if(phrase<0&&positions.length){
    // Prefer an excerpt covering multiple words, even when they are out of order.
    let best=-1
    for(const pos of positions){
      const sample=body.slice(Math.max(0,pos-100),pos+300)
      const score=terms.filter(t=>sample.includes(t)).length
      if(score>best){best=score;at=pos}
    }
  }
  const loc=positions.length&&Array.isArray(hit.locations)?hit.locations.find(x=>x.start<=at&&at<x.end):undefined
  const start=Math.max(loc?.start??0,at-130)
  const end=Math.min(loc?.end??hit.body.length,start+460)
  return {snippet:hit.body.slice(start,end).trim(),page:loc?.page,sheetName:loc?.sheetName,row:loc?.row}
}

// The project lock is checked before invoking this helper. Recheck access here
// because a member with read-only project access cannot read attachments.
export async function searchProjectMaterials(db:PrismaClient,workspaceId:string,projectId:string,userId:string,
  query:string,types:string[],limit:number){
  const terms=[...new Set(fold(query.slice(0,256)).match(/[a-zа-яіў0-9]+/g)??[])].filter(t=>t.length<=64).slice(0,12)
  if(!terms.length)return []
  const access=await getProjectAccess(db,projectId,userId)
  if(access==='none')return []
  const files=access==='write'&&types.includes('file')
  const pages=types.includes('page')
  const sql=Prisma.sql
  const ts=sql`to_tsquery('pg_catalog.simple'::regconfig,${terms.map(t=>t.length>=3?t+':*':t).join(' | ')})`
  const phrase=sql`to_tsquery('pg_catalog.simple'::regconfig,${terms.map(t=>t.length>=3?t+':*':t).join(' <-> ')})`
  const parts:Prisma.Sql[]=[]
  if(pages)parts.push(sql`
    SELECT a.id,'page' AS type,a.title,left(sx_page_text(a.content),250000) AS body,NULL::jsonb AS locations,
      NULL::text AS path,a.updated_at AS updated,a.parent_page_id AS parent,'ok' AS state,
      ts_rank(sx_words(a.title||' '||sx_page_text(a.content)),${ts})+2*ts_rank(sx_words(a.title),${ts}) AS score
    FROM pages a WHERE a.project_id=${projectId} AND NOT a.is_deleted AND NOT a.is_memory AND a.type='PAGE'
      AND sx_words(a.title||' '||sx_page_text(a.content)) @@ ${ts}`)
  if(files)parts.push(sql`
    SELECT a.id,'file' AS type,a.filename AS title,coalesce(s.body,a.description,'') AS body,s.locations,
      a.storage_path AS path,coalesce(s.indexed_at,a.created_at) AS updated,a.page_id AS parent,
      coalesce(s.state,'not_indexed') AS state,
      coalesce(ts_rank(sx_words(s.body),${ts}),0)+2*ts_rank(sx_words(a.filename||' '||coalesce(a.description,'')),${ts}) AS score
    FROM attachments a LEFT JOIN file_search_text s
      ON s.attachment_id=a.id AND s.storage_path=a.storage_path AND s.state='ok'
    WHERE a.workspace_id=${workspaceId} AND a.project_id=${projectId}
      AND (a.page_id IS NULL OR EXISTS(SELECT 1 FROM pages p WHERE p.id=a.page_id AND p.project_id=a.project_id AND NOT p.is_deleted AND NOT p.is_memory))
      AND (sx_words(a.filename||' '||coalesce(a.description,'')) @@ ${ts}
        OR a.id IN (SELECT attachment_id FROM file_search_text WHERE state='ok' AND sx_words(body) @@ ${ts})
          AND sx_words(s.body) @@ ${ts})`)
  if(!parts.length)return []
  const hits=await db.$queryRaw<Hit[]>`
    SELECT * FROM (${Prisma.join(parts,' UNION ALL ')}) ranked
    WHERE EXISTS(SELECT 1 FROM projects WHERE id=${projectId} AND workspace_id=${workspaceId}
      AND trashed_at IS NULL AND status='ACTIVE' AND module_id IS DISTINCT FROM 'memory')
    ORDER BY (sx_words(title||' '||body) @@ ${phrase}) DESC,score DESC,updated DESC,id LIMIT ${limit}`
  if(!hits.length)return []
  const ids=hits.map(h=>h.id)
  const edges=await db.link.findMany({where:{workspaceId,OR:[{sourceId:{in:ids}},{targetId:{in:ids}}]},
    select:{sourceType:true,sourceId:true,targetType:true,targetId:true},take:150})
  const neighbors=hits.map(h=>{
    const refs:{type:string;id:string}[]=h.parent?[{type:'page',id:h.parent}]:[]
    const match=(type:string)=>type===h.type||h.type==='file'&&type==='attachment'
    for(const e of edges){
      if(e.sourceId===h.id&&match(e.sourceType))refs.push({type:e.targetType,id:e.targetId})
      if(e.targetId===h.id&&match(e.targetType))refs.push({type:e.sourceType,id:e.sourceId})
    }
    return refs
  })
  const relatedIds=neighbors.flat().map(x=>x.id)
  const relatedPages=await db.page.findMany({where:{id:{in:relatedIds},projectId,isDeleted:false,isMemory:false},
    select:{id:true,title:true}})
  const relatedFiles=access==='write'?await db.attachment.findMany({where:{workspaceId,projectId,
    OR:[{id:{in:relatedIds}},{pageId:{in:ids}}],AND:[{OR:[{pageId:null},{page:{projectId,isDeleted:false,isMemory:false}}]}]},
    select:{id:true,filename:true,pageId:true},take:100}):[]
  return hits.map((h,i)=>{
    const refs=neighbors[i]
    const related=[
      ...relatedPages.filter(p=>refs.some(r=>r.type==='page'&&r.id===p.id)).map(p=>({type:'page',id:p.id,title:p.title.slice(0,120)})),
      ...relatedFiles.filter(f=>f.pageId===h.id||refs.some(r=>['file','attachment'].includes(r.type)&&r.id===f.id))
        .map(f=>({type:'file',id:f.id,title:f.filename.slice(0,120)})),
    ].slice(0,4)
    return {id:h.id,type:h.type,title:h.title.slice(0,180),projectId,...passage(h,terms),related,
      ...(h.type==='file'?{attachmentId:h.id,fileVersion:versionOf(h.id+h.path),indexState:h.state}:{pageId:h.id,updatedAt:h.updated})}
  })
}

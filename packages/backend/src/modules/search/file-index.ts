import type {PrismaClient} from '@prisma/client'
import {Worker} from 'node:worker_threads'
import {readStoredFile} from '../../lib/storage.js'

let running=false
export const formats='[.](pdf|docx|xlsx|txt|md|csv|tsv)$'
export const maxSize=12*1024*1024
type ParsedFile={locations:unknown[];body:string;preview:{name:string;rows:string[][]}|null}
function parse(bytes:Buffer,ext:string){
  return new Promise<ParsedFile|null>((resolve)=>{
    const worker=new Worker(require.resolve('./parse-worker.js'),{
      workerData:{bytes,ext},resourceLimits:{maxOldGenerationSizeMb:160},env:{}
    })
    const finish=(text:ParsedFile|null)=>{
      clearTimeout(timeout)
      resolve(text)
      void worker.terminate()
    }
    const timeout=setTimeout(()=>finish(null),15000)
    worker.once('message',finish)
    worker.once('error',()=>finish(null))
    worker.once('exit',()=>{clearTimeout(timeout);resolve(null)})
  })
}

// One bounded batch per backend process. Never serve a previous version's text.
export async function indexFileBatch(db:PrismaClient){
  if(running)return
  running=true
  try{
    const files=await db.$queryRaw<{id:string;filename:string;storage_path:string;size:number;backfill:boolean}[]>`
      SELECT a.id,a.filename,a.storage_path,a.size,
        (s.storage_path=a.storage_path AND s.state='ok') AS backfill FROM attachments a
      LEFT JOIN file_search_text s ON s.attachment_id=a.id
      WHERE a.filename ~* ${formats} AND a.size<=${maxSize}
        AND (s.storage_path IS DISTINCT FROM a.storage_path OR
             (s.state='ok' AND a.filename ~* '[.]xlsx$' AND s.sheet_preview IS NULL) OR
             (s.state='ok' AND a.filename ~* '[.](xlsx|pdf)$' AND s.locations IS NULL) OR
             ((s.state='error' OR s.locations='{"retry":true}'::jsonb OR s.sheet_preview='{"retry":true}'::jsonb) AND s.indexed_at < (now() AT TIME ZONE 'UTC')-interval '1 day'))
      ORDER BY s.indexed_at NULLS FIRST,a.created_at DESC LIMIT 10`
    for(const file of files){
      let parsed:ParsedFile|null=null
      try{
        const chunks:Buffer[]=[]
        let n=0
        const stream=await readStoredFile(file.storage_path)
        const timer=setTimeout(()=>stream.destroy(new Error('Read timeout')),15000)
        try{
          for await(const chunk of stream){
            n+=chunk.length
            if(n>file.size)throw Error()
            chunks.push(Buffer.from(chunk))
          }
        }finally{clearTimeout(timer)}
        if(n===file.size)parsed=await parse(Buffer.concat(chunks),file.filename.split('.').pop()!.toLowerCase())
      }catch{/* Retry transient errors on a later pass. */}
      const body=parsed?.body??null
      // [] records an indexed workbook without visible cells and avoids a retry loop.
      const sheet=parsed && /[.]xlsx$/i.test(file.filename)?JSON.stringify(parsed.preview??[]):null
      const locations=JSON.stringify(parsed?.locations??{retry:true})
      // A failed backfill cannot erase valid text or a previous preview.
      if(file.backfill){
        await db.$executeRaw`
          UPDATE file_search_text SET locations=${locations}::jsonb,
            body=coalesce(${body}::text,body),
            sheet_preview=CASE WHEN filename ~* '[.]xlsx$' THEN
              coalesce(${sheet}::jsonb,sheet_preview,'{"retry":true}'::jsonb) ELSE sheet_preview END,
            indexed_at=now() AT TIME ZONE 'UTC'
          FROM attachments a WHERE attachment_id=${file.id} AND a.id=attachment_id
            AND file_search_text.storage_path=${file.storage_path} AND a.storage_path=file_search_text.storage_path
            AND state='ok' AND (locations IS NULL OR locations='{"retry":true}'::jsonb OR
              (filename ~* '[.]xlsx$' AND (sheet_preview IS NULL OR sheet_preview='{"retry":true}'::jsonb)))`
        continue
      }
      const state=body===null?'error':body?'ok':'empty'
      await db.$executeRaw`
        INSERT INTO file_search_text(attachment_id,storage_path,body,state,sheet_preview,locations)
        SELECT id,storage_path,${body??''},${state},${sheet}::jsonb,${locations}::jsonb FROM attachments WHERE id=${file.id} AND storage_path=${file.storage_path}
        ON CONFLICT(attachment_id) DO UPDATE SET storage_path=excluded.storage_path,
          body=excluded.body,locations=excluded.locations,sheet_preview=excluded.sheet_preview,state=excluded.state,indexed_at=now() AT TIME ZONE 'UTC'`
    }
  }finally{running=false}
}

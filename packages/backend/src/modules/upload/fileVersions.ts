import {fileChanged} from '../../lib/redis.js'
import type {FastifyInstance} from 'fastify'
import type {PrismaClient,Attachment} from '@prisma/client'
import {createHash,randomUUID} from 'node:crypto'
import {extname} from 'node:path'
import {denyIfNotMember} from '../../lib/requireAccess.js'
import {canUploadFile} from '../../lib/plans.js'
import {readStoredFile,uploadFile,deleteFile,isOfficeKey,isCodeImportStoragePath} from '../../lib/storage.js'

const limit=100*1024*1024
const current=(file:Attachment)=>createHash('sha256').update(file.storagePath).digest('hex')
const editable=(file:Attachment)=>!isOfficeKey(file.storagePath)&&!isCodeImportStoragePath(file.storagePath)
  &&!(/\.(docx|xlsx|pptx)$/i.test(file.filename)&&file.projectId)
function fail(statusCode:number,message:string):never{throw Object.assign(new Error(message),{statusCode})}

export function fileVersions(app:FastifyInstance,db:PrismaClient){
  type Params={id:string}
  const root='/attachments/:id/versions'
  app.get<{Params:Params}>(root,async(req,reply)=>{
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    if(await denyIfNotMember(db,file.workspaceId,req.authUser!.id,reply))return
    const versions=await db.officeRevision.findMany({where:{attachmentId:file.id},orderBy:{createdAt:'desc'},
      select:{id:true,createdAt:true,size:true}})
    return {key:current(file),editable:editable(file),versions}
  })
  app.get<{Params:Params&{version:string}}>(root+'/:version',async(req,reply)=>{
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    if(await denyIfNotMember(db,file.workspaceId,req.authUser!.id,reply))return
    const version=await db.officeRevision.findFirstOrThrow({where:{id:req.params.version,attachmentId:file.id}})
    return reply.header('Content-Disposition','attachment').header('Cache-Control','no-store')
      .header('X-Content-Type-Options','nosniff').type('application/octet-stream').send(await readStoredFile(version.storagePath))
  })
  app.post<{Params:Params;Querystring:{key:string;version?:string}}>(root,async(req,reply)=>{
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    const {workspaceId,projectId,id}=file
    if(await denyIfNotMember(db,workspaceId,req.authUser!.id,reply))return
    if(!editable(file)||projectId&&!await db.project.findFirst({where:{id:projectId,workspaceId,status:'ACTIVE',trashedAt:null}}))return fail(403,'Read only')
    if(current(file)!==req.query.key)return fail(409,'File changed')
    const suffix=extname(file.filename).toLowerCase()
    let bytes:Buffer
    if(req.query.version){
      const prev=await db.officeRevision.findFirstOrThrow({where:{id:req.query.version,attachmentId:id}})
      if(prev.size>limit)return fail(413,'Version too large')
      const parts:Buffer[]=[]
      let size=0
      for await(const data of await readStoredFile(prev.storagePath)){
        size+=data.length
        if(size>prev.size)return fail(422,'Invalid version')
        parts.push(Buffer.from(data))
      }
      if(size!==prev.size)return fail(422,'Truncated version')
      bytes=Buffer.concat(parts)
    }else{
      const data=await req.file({limits:{fileSize:limit}})
      if(!data||data.mimetype!==file.mimeType||extname(data.filename).toLowerCase()!==suffix)return fail(415,'File type must match')
      bytes=await data.toBuffer()
      if(data.file.truncated)return fail(413,'File too large')
    }
    if(!(await canUploadFile(db,workspaceId,bytes.length)).ok)return fail(403,'Storage limit')
    const storagePath=workspaceId+'/'+randomUUID()+(/^\.[a-z0-9]{1,15}$/.test(suffix)?suffix:'.bin')
    await uploadFile(storagePath,bytes,file.mimeType,bytes.length)
    try{
      await db.$transaction(async tx=>{
        const changed=await tx.attachment.updateMany({where:{id,workspaceId,projectId,storagePath:file.storagePath},
          data:{storagePath,size:bytes.length,thumbnailPath:null,metadata:{}}})
        if(!changed.count)return fail(409,'File changed')
        await tx.officeRevision.create({data:{attachmentId:id,documentKey:'upload:'+randomUUID(),storagePath:file.storagePath,size:file.size}})
      })
    }catch(err){
      await deleteFile(storagePath).catch(()=>{})
      throw err
    }
    fileChanged(workspaceId,id)
    if(file.thumbnailPath&&file.thumbnailPath!==file.storagePath)await deleteFile(file.thumbnailPath).catch(()=>{})
    return reply.status(204).send()
  })
}

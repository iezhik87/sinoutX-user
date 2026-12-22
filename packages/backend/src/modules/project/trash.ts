import type { FastifyInstance } from 'fastify'
import type { Prisma, PrismaClient, Attachment, OfficeRevision, DeletedFile } from '@prisma/client'
import { createHash } from 'node:crypto'
import { denyIfNotMember } from '../../lib/requireAccess.js'
import { readStoredFile,deleteFile } from '../../lib/storage.js'
import { ProjectService } from './project.service.js'

const cutoff=()=>new Date(Date.now()-30*86400000)
const transaction={isolationLevel:'Serializable' as const,timeout:30000}
type Tx=Prisma.TransactionClient
type Saved=Attachment & {revisions:OfficeRevision[]}
function missing():never{throw Object.assign(new Error('Trash item unavailable'),{statusCode:404})}
function conflict():never{throw Object.assign(new Error('Restore the project first'),{statusCode:409})}

// Move metadata atomically. Original objects stay in storage and count towards quota.
function snapshot(file:Saved,bundleId:string|null,deletedAt:Date){
  const {id,filename,size,workspaceId}=file
  return {id,filename,size,workspaceId,bundleId,deletedAt,bytes:BigInt(file.revisions.reduce((n,v)=>n+v.size,size)),
    snapshot:JSON.parse(JSON.stringify(file)) as Prisma.InputJsonValue}
}
export async function trashFile(tx:Tx,workspaceId:string,id:string){
  const file=await tx.attachment.delete({where:{workspaceId,id},include:{revisions:true}})
  await tx.deletedFile.create({data:snapshot(file,null,new Date())})
}

export async function moveProjectToTrash(db:PrismaClient,workspaceId:string,id:string,keepFiles:boolean){
  await db.$transaction(async tx=>{
    const project=await tx.project.findFirst({where:{workspaceId,id,trashedAt:null,isModule:false,isSystem:false}})
    if(!project||project.moduleId==='memory')return missing()
    const trashedAt=new Date()
    await tx.project.update({where:{id,trashedAt:null},data:{status:'ARCHIVED',previousStatus:project.status,trashedAt}})
    await tx.page.updateMany({where:{projectId:id,isPublic:true},data:{isPublic:false,publicToken:null}})
    const where={workspaceId,projectId:id}
    if(keepFiles){
      await tx.attachment.updateMany({where,data:{projectId:null,pageId:null}})
    }else{
      const files=await tx.attachment.findMany({where,include:{revisions:true}})
      if(files.length){
        await tx.deletedFile.createMany({data:files.map(f=>snapshot(f,id,trashedAt))})
        await tx.attachment.deleteMany({where})
      }
    }
  },transaction)
}

async function recoverFile(tx:Tx,entry:DeletedFile){
  const file=entry.snapshot as unknown as Saved
  const {workspaceId,id}=entry
  let {projectId,pageId}=file
  if(projectId){
    const project=await tx.project.findFirst({where:{id:projectId,workspaceId}})
    if(project?.trashedAt)return conflict()
    if(!project)projectId=null
  }
  if(!projectId || (pageId&&!await tx.page.findFirst({where:{id:pageId,projectId,isDeleted:false}})))pageId=null
  const {filename,size,mimeType,storagePath,thumbnailPath,description,isImportant,createdAt}=file
  await tx.attachment.create({data:{workspaceId,id,projectId,pageId,filename,size,mimeType,storagePath,thumbnailPath,
    description,isImportant,createdAt,metadata:(file.metadata??{}) as Prisma.InputJsonValue}})
  if(file.revisions.length)await tx.officeRevision.createMany({data:file.revisions.map(v=>({...v,attachmentId:id}))})
  await tx.deletedFile.delete({where:{id,workspaceId}})
}

async function restore(db:PrismaClient,workspaceId:string,kind:string,id:string){
  await db.$transaction(async tx=>{
    if(kind==='file'){
      const entry=await tx.deletedFile.findFirst({where:{id,workspaceId,bundleId:null,deletedAt:{gte:cutoff()}}})
      if(!entry)return missing()
      return recoverFile(tx,entry)
    }
    if(kind!=='project')return missing()
    const project=await tx.project.findFirst({where:{id,workspaceId,status:'ARCHIVED',trashedAt:{gte:cutoff()}}})
    if(!project)return missing()
    await tx.project.update({where:{id,trashedAt:project.trashedAt},data:{status:project.previousStatus??'ACTIVE',previousStatus:null,trashedAt:null}})
    const files=await tx.deletedFile.findMany({where:{workspaceId,bundleId:id}})
    for(const file of files)await recoverFile(tx,file)
  },transaction)
}

export async function expireTrash(db:PrismaClient){
  const before=cutoff()
  const projects=await db.project.findMany({where:{trashedAt:{lt:before},status:'ARCHIVED',isSystem:false,isModule:false},take:20,select:{id:true,trashedAt:true}})
  for(const p of projects)if(p.trashedAt){
    try{await new ProjectService(db).delete(p.id,false,p.trashedAt)}
    catch{console.warn('[trash] skipping project',p.id)}
  }
  const expired=await db.deletedFile.findMany({where:{deletedAt:{lt:before}},take:100})
  for(const entry of expired){
    if(entry.bundleId&&await db.project.findUnique({where:{id:entry.bundleId}}))continue
    const f=entry.snapshot as unknown as Saved
    // Expired entries are never restorable. Retry incomplete storage cleanup on the next run.
    try{
      for(const path of new Set([f.storagePath,f.thumbnailPath,...f.revisions.map(r=>r.storagePath)]))if(path)await deleteFile(path)
    }catch{console.warn('[trash] retry file',entry.id);continue}
    await db.deletedFile.deleteMany({where:{id:entry.id,deletedAt:entry.deletedAt}})
  }
}
export function trashRoutes(app:FastifyInstance,db:PrismaClient){
  type Scope={workspaceId:string}
  app.get<{Params:Scope}>('/workspaces/:workspaceId/trash',async(req,reply)=>{
    const {workspaceId}=req.params
    if(await denyIfNotMember(db,workspaceId,req.authUser!.id,reply))return
    const gte=cutoff()
    const [projects,files,pages,history,trash]=await db.$transaction([
      db.project.findMany({where:{workspaceId,trashedAt:{gte}},select:{id:true,name:true,trashedAt:true}}),
      db.deletedFile.findMany({where:{workspaceId,bundleId:null,deletedAt:{gte}},select:{id:true,filename:true,deletedAt:true,size:true}}),
      db.page.findMany({where:{project:{workspaceId,trashedAt:null,isModule:false,isSystem:false},isDeleted:true,isMemory:false,
        deletionRoot:{equals:db.page.fields.id},deletedAt:{gte}},select:{id:true,title:true,projectId:true,deletedAt:true,project:{select:{name:true}}}}),
      db.officeRevision.aggregate({where:{attachment:{workspaceId}},_sum:{size:true}}),
      db.deletedFile.aggregate({where:{workspaceId},_sum:{bytes:true}}),
    ])
    return {historyBytes:history._sum.size??0,trashBytes:Number(trash._sum.bytes??0),items:[
      ...projects.map(p=>({id:p.id,title:p.name,kind:'project',deletedAt:p.trashedAt})),
      ...files.map(f=>({id:f.id,title:f.filename,kind:'file',deletedAt:f.deletedAt,size:f.size})),
      ...pages.map(p=>({id:p.id,projectId:p.projectId,projectName:p.project.name,title:p.title,kind:'page',deletedAt:p.deletedAt})),
    ].sort((a,b)=>Number(b.deletedAt)-Number(a.deletedAt))}
  })
  app.post<{Params:Scope&{kind:string;id:string}}>('/workspaces/:workspaceId/trash/:kind/:id/restore',async(req,reply)=>{
    const {workspaceId,kind,id}=req.params
    if(await denyIfNotMember(db,workspaceId,req.authUser!.id,reply))return
    await restore(db,workspaceId,kind,id)
    return reply.status(204).send()
  })
  app.get<{Params:Scope&{id:string}}>('/workspaces/:workspaceId/file-digest/:id',async(req,reply)=>{
    const {workspaceId,id}=req.params
    if(await denyIfNotMember(db,workspaceId,req.authUser!.id,reply))return
    const file=await db.attachment.findFirst({where:{workspaceId,id}})
    if(!file)return missing()
    const hash=createHash('sha256')
    let bytes=0
    for await(const chunk of await readStoredFile(file.storagePath)){
      bytes+=chunk.length
      if(bytes>file.size)throw new Error('Invalid file length')
      hash.update(chunk)
    }
    if(bytes!==file.size)throw new Error('Incomplete file')
    return reply.header('Cache-Control','no-store').send({sha256:hash.digest('hex'),size:bytes})
  })
}

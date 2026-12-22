import {fileChanged} from '../../lib/redis.js'
import {officeContent,edits} from './office-edit.js'
import type { FastifyInstance } from 'fastify'
import type { Attachment, PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'
import { createSigner, createVerifier } from 'fast-jwt'
import { z } from 'zod'
import AdmZip from 'adm-zip'
import { config } from '../../config/index.js'
import { canUploadFile } from '../../lib/plans.js'
import { denyIfNotMember, denyIfNoProjectAccess } from '../../lib/requireAccess.js'
import { deleteFile, putOfficeFile, readStoredFile } from '../../lib/storage.js'

const formats = {
  docx: ['word','wordprocessingml.document','word/document.xml'],
  xlsx: ['cell','spreadsheetml.sheet','xl/workbook.xml'],
  pptx: ['slide','presentationml.presentation','ppt/presentation.xml'],
}
const format = z.enum(['docx','xlsx','pptx'])
type Ext = z.infer<typeof format>
const extension = (file:Attachment) => format.safeParse(file.filename.split('.').pop()?.toLowerCase()).data
const mime = (ext:Ext) => 'application/vnd.openxmlformats-officedocument.' + formats[ext][1]
const keyOf = (file:Attachment) => createHash('sha256').update([file.workspaceId,file.projectId,file.id,file.storagePath].join(':')).digest('hex')
const fail = (statusCode:number, message:string):never => { throw Object.assign(new Error(message),{statusCode}) }

async function blank(ext:Ext) {
  if (ext==='docx') {
    const {Document,Packer,Paragraph}=await import('docx')
    return Packer.toBuffer(new Document({sections:[{children:[new Paragraph('')]}]}))
  }
  if (ext==='xlsx') {
    const {Workbook}=await import('exceljs')
    const book=new Workbook()
    book.addWorksheet('Sheet 1')
    return Buffer.from(await book.xlsx.writeBuffer())
  }
  const {default:Slides}=await import('pptxgenjs')
  const slides=new Slides()
  slides.addSlide()
  return Buffer.from(await slides.write({outputType:'nodebuffer'}) as Buffer)
}

async function download(url:URL,ext:Ext) {
  const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)})
  if (!res.ok || !res.body) return fail(502,'Office download failed')
  const parts:Buffer[]=[]
  let size=0
  const reader=res.body.getReader()
  while(true){
    const {done,value:chunk}=await reader.read()
    if(done)break
    size+=chunk.byteLength
    if(size>100*1024*1024){await reader.cancel();return fail(413,'Document too large')}
    parts.push(Buffer.from(chunk))
  }
  const bytes=Buffer.concat(parts)
  if (!new AdmZip(bytes).getEntry(formats[ext][2])) return fail(422,'Invalid document')
  return bytes
}

export function officeEnabled(){
  const {ONLYOFFICE_URL,ONLYOFFICE_CALLBACK_BASE,ONLYOFFICE_JWT_SECRET:secret}=process.env
  return !!(ONLYOFFICE_URL&&ONLYOFFICE_CALLBACK_BASE&&secret&&secret.length>=32&&secret!==config.JWT_SECRET)
}

export async function officeRoutes(app:FastifyInstance,db:PrismaClient) {
  const base=process.env.ONLYOFFICE_URL?.replace(/\/+$/,'')
  const callback=process.env.ONLYOFFICE_CALLBACK_BASE?.replace(/\/+$/,'')
  const secret=process.env.ONLYOFFICE_JWT_SECRET
  const enabled=officeEnabled()
  app.get('/office/status',async()=>({enabled}))
  if (!enabled || !base || !callback || !secret) return
  const internal=new URL(process.env.ONLYOFFICE_INTERNAL_URL || base)
  const sign=createSigner({key:secret,algorithm:'HS256',expiresIn:'15m'})
  const verify=createVerifier({key:secret,algorithms:['HS256']})
  // Separate key space: office tickets can never be used as SinoutX login tokens.
  const ticketKey=createHash('sha256').update('office-v1:'+config.JWT_SECRET).digest('hex')
  const issue=createSigner({key:ticketKey,algorithm:'HS256',expiresIn:'24h'})
  const check=createVerifier({key:ticketKey,algorithms:['HS256']})
  const readTicket=(ticket:string,id:string,purpose:string)=>{
    try {
      const claims=check(ticket)
      if(claims.id===id && claims.purpose===purpose)return claims as {key:string;user:string;project:string}
    } catch { /* invalid signature or expired */ }
    return fail(403,'Invalid office ticket')
  }
  async function allowed(file:Attachment,userId:string,project:string) {
    if(!project || file.projectId!==project) return false
    if(!await db.project.findFirst({where:{id:project,workspaceId:file.workspaceId,status:'ACTIVE',trashedAt:null},select:{id:true}}))return false
    const member=await db.workspaceMember.findUnique({where:{workspaceId_userId:{workspaceId:file.workspaceId,userId}},
      select:{role:true,user:{select:{frozenAt:true}}}})
    return !!member && member.role!=='VIEWER' && !member.user.frozenAt
  }

  app.post('/office/create',async(req,reply)=>{
    const data=z.object({projectId:z.string().cuid(),pageId:z.string().optional(),name:z.string().trim().min(1).max(200),ext:format}).parse(req.body)
    if(await denyIfNoProjectAccess(db,data.projectId,req.authUser!.id,reply,{write:true}))return
    const project=await db.project.findUniqueOrThrow({where:{id:data.projectId,status:'ACTIVE'}})
    if(await denyIfNotMember(db,project.workspaceId,req.authUser!.id,reply))return
    if(data.pageId&&!await db.page.findFirst({where:{id:data.pageId,projectId:project.id,type:'FOLDER',isDeleted:false,isMemory:false}}))
      return fail(400,'Invalid folder')
    const bytes=await blank(data.ext)
    if(!(await canUploadFile(db,project.workspaceId,bytes.length)).ok)return fail(413,'Storage quota exceeded')
    const name=data.name.replace(/\.(docx|xlsx|pptx)$/i,'')+'.'+data.ext
    const storagePath=await putOfficeFile(bytes,data.ext,mime(data.ext))
    try {
      const created=await db.attachment.create({data:{projectId:project.id,workspaceId:project.workspaceId,pageId:data.pageId,
        filename:name,mimeType:mime(data.ext),size:bytes.length,storagePath},select:{id:true}})
      fileChanged(project.workspaceId,created.id)
      return created
    } catch(e){await deleteFile(storagePath).catch(()=>{});throw e}
  })

  app.post<{Params:{id:string}}>('/office/session/:id',async(req,reply)=>{
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    if(!file.projectId || !extension(file))return fail(400,'Unsupported file')
    const user=req.authUser!
    if(await denyIfNotMember(db,file.workspaceId,user.id,reply))return
    if(await denyIfNoProjectAccess(db,file.projectId,user.id,reply,{write:true}))return
    if(!await allowed(file,user.id,file.projectId))return fail(403,'Read only')
    const ext=extension(file)!
    const key=keyOf(file)
    const address=(purpose:string)=>callback+'/api/v1/office/'+purpose+'/'+file.id+'?ticket='+issue({
      id:file.id,project:file.projectId,user:user.id,key,purpose})
    const settings={
      documentType:formats[ext][0],width:'100%',height:'100%',
      document:{fileType:ext,key,title:file.filename,url:address('source'),permissions:{edit:true}},
      editorConfig:{mode:'edit',callbackUrl:address('save'),lang:z.enum(['ru','be','en']).catch('ru').parse((req.body as {lang?:string})?.lang),
        user:{id:user.id,name:user.name},customization:{autosave:true,forcesave:false}},
    }
    reply.header('Cache-Control','no-store')
    return {base,settings:{...settings,token:sign(settings)}}
  })

  app.get<{Params:{id:string}}>('/office/history/:id',async(req,reply)=>{
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    if(!file.projectId)return fail(404,'Project not found')
    if(await denyIfNotMember(db,file.workspaceId,req.authUser!.id,reply,{allowViewer:true}))return
    if(await denyIfNoProjectAccess(db,file.projectId,req.authUser!.id,reply))return
    const versions=await db.officeRevision.findMany({where:{attachmentId:file.id},orderBy:{createdAt:'desc'},
      take:50,select:{id:true,size:true,createdAt:true}})
    return {key:keyOf(file),versions}
  })
  app.get<{Params:{id:string}}>('/office/version/:id',async(req,reply)=>{
    const version=await db.officeRevision.findUniqueOrThrow({where:{id:req.params.id},include:{attachment:true}})
    const file=version.attachment
    if(!file.projectId)return fail(404,'Project not found')
    if(await denyIfNotMember(db,file.workspaceId,req.authUser!.id,reply,{allowViewer:true}))return
    if(await denyIfNoProjectAccess(db,file.projectId,req.authUser!.id,reply))return
    reply.header('Cache-Control','no-store').header('Content-Disposition','attachment').type('application/octet-stream')
    return reply.send(await readStoredFile(version.storagePath))
  })

  // Always copy into a fresh object. Reusing an old path would revive its signed tickets.
  app.post<{Params:{id:string}}>('/office/restore/:id',async(req,reply)=>{
    const {key,versionId}=z.object({key:z.string().length(64),versionId:z.string().cuid()}).parse(req.body)
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    const user=req.authUser!.id
    const ext=extension(file)
    if(!file.projectId || !ext)return fail(400,'Unsupported file')
    if(await denyIfNoProjectAccess(db,file.projectId,user,reply,{write:true}))return
    if(!await allowed(file,user,file.projectId))return fail(403,'Read only')
    if(keyOf(file)!==key)return fail(409,'Stale office version')
    const version=await db.officeRevision.findFirst({where:{id:versionId,attachmentId:file.id}})
    if(!version)return fail(404,'Missing version')
    if(version.size>100*1024*1024 || !(await canUploadFile(db,file.workspaceId,version.size)).ok)
      return fail(413,'Storage quota exceeded')
    const chunks:Buffer[]=[]
    let size=0
    for await(const chunk of await readStoredFile(version.storagePath)){
      size+=chunk.length
      if(size>version.size)return fail(422,'Invalid version size')
      chunks.push(Buffer.from(chunk))
    }
    const bytes=Buffer.concat(chunks)
    if(size!==version.size || !new AdmZip(bytes).getEntry(formats[ext][2]))return fail(422,'Invalid document')
    return replace(file,ext,bytes,'restore')
  })

  async function replace(file:Attachment,ext:Ext,bytes:Buffer,kind:'restore'|'agent'){
    const key=keyOf(file),size=bytes.length
    const storagePath=await putOfficeFile(bytes,ext,mime(ext))
    try {
      await db.$transaction(async tx=>{
        const result=await tx.attachment.updateMany({where:{id:file.id,projectId:file.projectId,storagePath:file.storagePath,filename:file.filename,project:{status:'ACTIVE',trashedAt:null,workspaceId:file.workspaceId}},
          data:{storagePath,size,mimeType:mime(ext),thumbnailPath:null}})
        if(!result.count)return fail(409,'Stale office version')
        await tx.officeRevision.create({data:{attachmentId:file.id,documentKey:kind+':'+key,storagePath:file.storagePath,size:file.size}})
      })
    } catch(e){
      await deleteFile(storagePath).catch(()=>{})
      throw e
    }
    fileChanged(file.workspaceId,file.id)
    return {key:keyOf({...file,storagePath})}
  }

  const proposalToken=createSigner({key:ticketKey,algorithm:'HS256',expiresIn:'10m'})
  const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const preview=z.object({key:z.string().length(64),instruction:z.string().trim().min(1).max(2000)}).strict()
  const apply=z.object({key:z.string().length(64),token:z.string().max(2048),changes:edits.min(1),
    selected:z.array(z.number().int().min(0).max(599)).min(1).max(30).optional()}).strict()
  app.post<{Params:{id:string}}>('/office/agent/:id',async(req,reply)=>{
    const body=z.union([preview,apply]).safeParse(req.body)
    if(!body.success)return fail(400,'Invalid edit')
    const user=req.authUser!.id
    if(req.authVia!=='jwt')return fail(403,'Sign in required')
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    const ext=extension(file)
    if(!file.projectId||(ext!=='docx'&&ext!=='xlsx'))return fail(400,'Unsupported file')
    if(await denyIfNotMember(db,file.workspaceId,user,reply))return
    if(!await allowed(file,user,file.projectId))return fail(403,'Read only')
    const key=keyOf(file)
    if(key!==body.data.key)return fail(409,'Stale office version')
    reply.header('Cache-Control','no-store')
    const identity={user,id:file.id,key,ext}
    if('changes' in body.data){
      const {changes,token}=body.data
      try{
        const claims=check(token)
        if(claims.purpose!=='office-edit'||claims.digest!==hash({...identity,changes}))return fail(409,'Preview expired')
      }catch{return fail(409,'Preview expired')}
      const content=await officeContent(file,ext)
      // Always authenticate the complete preview before narrowing the signed set.
      const selection=body.data.selected
      const chosen=selection?changes.filter(change=>selection.includes(change.id)):changes
      if(selection&&chosen.length!==selection.length)return fail(400,'Invalid selection')
      const bytes=content.apply(chosen)
      if(!await allowed(file,user,file.projectId))return fail(403,'Read only')
      if(!(await canUploadFile(db,file.workspaceId,bytes.length)).ok)return fail(413,'Storage quota exceeded')
      return replace(file,ext,bytes,'agent')
    }
    const {items,partial,validate}=await officeContent(file,ext)
    if(!items.length)return {changes:[],partial}
    const {streamChat}=await import('../ai/ai.service.js')
    const source=JSON.stringify({instruction:body.data.instruction,items})
    let answer=''
    try{
      for await(const chunk of streamChat([{role:'user',content:source}],
        {userId:user,workspaceId:file.workspaceId,lockWorkspaceId:file.workspaceId,automatedRun:true},db,false,'office')){
        answer+=chunk
        if(answer.length>96000)throw Error('Response too large')
      }
    }catch{return fail(502,'Preview unavailable')}
    let ops:z.infer<typeof edits>
    try{ops=edits.parse(JSON.parse(answer.trim().replace(/^[\x60]{3}(?:json)?\s*|\s*[\x60]{3}$/gi,'')))}
    catch{return fail(502,'Invalid model response')}
    const changes=validate(ops)
    const digest=hash({...identity,changes:changes.map(({id,after})=>({id,after}))})
    return {changes,partial,token:proposalToken({purpose:'office-edit',digest})}

  })

  type Ticket={Params:{id:string};Querystring:{ticket:string}}
  app.get<Ticket>('/office/source/:id',async(req,reply)=>{
    const ticket=readTicket(req.query.ticket,req.params.id,'source')
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    if(keyOf(file)!==ticket.key || !await allowed(file,ticket.user,ticket.project))return fail(403,'Access expired')
    reply.header('Cache-Control','no-store').type(mime(extension(file)!))
    return reply.send(await readStoredFile(file.storagePath))
  })

  app.post<Ticket>('/office/save/:id',async(req,reply)=>{
    const ticket=readTicket(req.query.ticket,req.params.id,'save')
    let payload
    try { payload=verify(req.headers.authorization?.replace(/^Bearer /i,'')??'').payload }
    catch { return reply.code(403).send({error:1}) }
    if(!payload || payload.key!==ticket.key)return reply.code(403).send({error:1})
    if(payload.status!==2)return {error:[1,4,6].includes(payload.status)?0:1}
    if(await db.officeRevision.findUnique({where:{documentKey:ticket.key}}))return {error:0}
    const file=await db.attachment.findUniqueOrThrow({where:{id:req.params.id}})
    const ext=extension(file)
    if(!ext || !await allowed(file,ticket.user,ticket.project))return {error:1}
    // A session open during a restore may finish later. Keep that edit as a separate version.
    const restored={attachmentId:file.id,documentKey:{in:['restore:'+ticket.key,'agent:'+ticket.key]}}
    if(keyOf(file)!==ticket.key && !await db.officeRevision.findFirst({where:restored}))return {error:1}
    const output=new URL(payload.url)
    if(![internal.origin,new URL(base).origin].includes(output.origin) || !output.pathname.startsWith('/cache/files/'))return {error:1}
    const address=new URL(internal.origin)
    address.pathname=output.pathname
    address.search=output.search
    const bytes=await download(address,ext)
    if(!(await canUploadFile(db,file.workspaceId,bytes.length)).ok)return {error:1}
    const storagePath=await putOfficeFile(bytes,ext,mime(ext))
    try {
      const updated=await db.$transaction(async tx=>{
        const result=keyOf(file)!==ticket.key ? {count:0} : await tx.attachment.updateMany({where:{id:file.id,projectId:file.projectId,storagePath:file.storagePath},
          data:{storagePath,size:bytes.length,mimeType:mime(ext)}})
        if(!result.count){
          if(!await tx.officeRevision.findFirst({where:restored}))return fail(409,'Stale office version')
          await tx.officeRevision.create({data:{attachmentId:file.id,documentKey:ticket.key,storagePath,size:bytes.length}})
          return
        }
        await tx.officeRevision.create({data:{attachmentId:file.id,documentKey:ticket.key,storagePath:file.storagePath,size:file.size}})
        return true
      })
      if(updated)fileChanged(file.workspaceId,file.id)
      return {error:0}
    } catch(e){
      await deleteFile(storagePath).catch(()=>{})
      if(await db.officeRevision.findUnique({where:{documentKey:ticket.key}}))return {error:0}
      throw e
    }
  })
}

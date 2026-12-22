import {fileChanged} from '../../lib/redis.js'
import {materialProject,workspaceMaterial} from '../../lib/material-scope.js'
import {fileVersions} from './fileVersions.js'
import { trashFile } from '../project/trash.js'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import { randomUUID } from 'crypto'
import { bucketFor, isOfficeKey, uploadFile, deleteFile, getPublicUrl, getPresignedUrl, minio, BUCKET, isCodeImportStoragePath, readStoredFile } from '../../lib/storage.js'
import { canUploadFile } from '../../lib/plans.js'
import { denyIfNoProjectAccess, denyIfNotMember, getProjectWorkspaceId } from '../../lib/requireAccess.js'
import { isSafeWebhookUrl } from '../../lib/webhook.js'
import { maybeWarnStorage } from '../../lib/storageAlert.js'
import { toStorableImage } from '../../lib/images.js'
import { isActiveMime } from '../../lib/mime.js'

const MAX_FILE_SIZE = 100 * 1024 * 1024 // 100 MB
const attachmentContentPath = (id: string) => `/api/v1/attachments/${id}/content`
const attachmentUrl = (attachment: { id: string; storagePath: string }) =>
  isCodeImportStoragePath(attachment.storagePath) || isOfficeKey(attachment.storagePath) ? attachmentContentPath(attachment.id) : getPublicUrl(attachment.storagePath)

export async function uploadRoutes(app: FastifyInstance, prisma: PrismaClient) {
  fileVersions(app,prisma)
  // POST /upload — upload a file, returns Attachment
  app.post('/upload', async (req, reply) => {
    const data = await req.file({ limits: { fileSize: MAX_FILE_SIZE } })
    if (!data) return reply.status(400).send({ error: 'No file provided' })

    const qs = req.query as Record<string, string>
    const workspaceId = qs.workspaceId
    const projectId = qs.projectId || null
    const description = qs.description || null
    const isImportant = qs.isImportant === 'true'

    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId required' })

    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return

    const pageId = qs.pageId || null
    if (projectId && (await getProjectWorkspaceId(prisma, projectId)) !== workspaceId)
      return reply.status(400).send({ error: 'Invalid project' })
    if (projectId && await denyIfNoProjectAccess(prisma, projectId, req.authUser!.id, reply, { write: true })) return
    if (pageId && (!projectId || !await prisma.page.findFirst({
      where: { id: pageId, projectId, type: 'FOLDER', isDeleted: false, isMemory: false }, select: { id: true }
    }))) return reply.status(400).send({ error: 'Invalid folder' })
    const chunks: Buffer[] = []
    for await (const chunk of data.file) chunks.push(chunk)
    const raw = Buffer.concat(chunks)

    // Downscale BEFORE the quota check: charging the user for bytes we are not
    // going to keep would reject uploads that comfortably fit.
    const small = await toStorableImage(raw, data.mimetype, data.filename)
    const buffer = small?.buffer ?? raw
    const mimeType = small?.mime ?? data.mimetype
    const filename = small?.filename ?? data.filename

    const storageCheck = await canUploadFile(prisma, workspaceId, buffer.byteLength)
    if (!storageCheck.ok) {
      return reply.status(403).send({ error: 'plan_limit', resource: 'storage', limitMb: storageCheck.limitMb, usedMb: storageCheck.usedMb, graceMb: storageCheck.graceMb })
    }

    const ext = filename.split('.').pop() ?? 'bin'
    const key = `${workspaceId}/${randomUUID()}.${ext}`

    await uploadFile(key, buffer, mimeType, buffer.byteLength)

    const attachment = await prisma.attachment.create({
      data: {
        workspaceId,
        projectId, pageId,
        filename,
        description,
        mimeType,
        size: buffer.byteLength,
        storagePath: key,
        isImportant,
        metadata: {},
      },
    })

    // Warn while he can still act, not when the next upload bounces.
    const al = String(req.headers['x-lang'] ?? '').toLowerCase()
    const lang = al === 'en' ? 'en' : al === 'be' ? 'be' : 'ru'
    void maybeWarnStorage(prisma, workspaceId, storageCheck.usedMb + Math.round(buffer.byteLength / 1024 / 1024), storageCheck.limitMb, lang)

    fileChanged(attachment.workspaceId,attachment.id)
    return reply.status(201).send({
      ...attachment,
      url: getPublicUrl(key),
    })
  })

  // POST /attachments/from-url — download a remote image and save it as a
  // project source (attachment). Used by the editor's "Save to sources" action
  // for found/web images. SSRF-guarded; images only.
  app.post('/attachments/from-url', async (req, reply) => {
    const { url, workspaceId, projectId, description } = (req.body ?? {}) as {
      url?: string; workspaceId?: string; projectId?: string; description?: string
    }
    if (!url || !workspaceId) return reply.status(400).send({ error: 'url and workspaceId required' })
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return

    let buffer: Buffer
    let mimeType: string

    // Strip a same-origin host so in-app URLs become relative paths.
    const rel = url.replace(/^https?:\/\/[^/]+/, '')
    const aiMatch = rel.match(/^(?:\/api\/v1)?\/ai\/image\/([^/?#]+)$/)

    if (aiMatch) {
      // Our own AI-generated image — pull straight from object storage instead
      // of an HTTP round-trip (the path isn't a public URL).
      const key = `ai-images/${aiMatch[1]}`
      try {
        const stat = await minio.statObject(BUCKET, key)
        mimeType = (stat.metaData?.['content-type'] as string | undefined) ?? 'image/jpeg'
        const stream = await minio.getObject(BUCKET, key)
        const chunks: Buffer[] = []
        for await (const chunk of stream) chunks.push(chunk as Buffer)
        buffer = Buffer.concat(chunks)
      } catch (err) {
        req.log.warn({ err, key }, 'from-url: AI image not found in storage')
        return reply.status(404).send({ error: 'Image not found in storage' })
      }
    } else if (/^https?:\/\//i.test(url)) {
      if (!isSafeWebhookUrl(url)) return reply.status(400).send({ error: 'URL must be a public http(s) URL' })
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
        if (!res.ok) return reply.status(502).send({ error: `Fetch failed: ${res.status}` })
        mimeType = (res.headers.get('content-type') ?? '').split(';')[0].trim() || 'application/octet-stream'
        if (!mimeType.startsWith('image/')) return reply.status(400).send({ error: 'URL is not an image' })
        buffer = Buffer.from(await res.arrayBuffer())
      } catch (err) {
        req.log.warn({ err, url }, 'from-url: download failed')
        return reply.status(502).send({ error: 'Could not download the image' })
      }
    } else {
      return reply.status(400).send({ error: 'Unsupported image URL' })
    }
    if (buffer.byteLength === 0) return reply.status(502).send({ error: 'Empty image' })
    if (buffer.byteLength > MAX_FILE_SIZE) return reply.status(413).send({ error: 'Image too large' })

    const small = await toStorableImage(buffer, mimeType, `web.${mimeType.split('/')[1] ?? 'jpg'}`)
    if (small) { buffer = small.buffer; mimeType = small.mime }

    const storageCheck = await canUploadFile(prisma, workspaceId, buffer.byteLength)
    if (!storageCheck.ok) {
      return reply.status(403).send({ error: 'plan_limit', resource: 'storage', limitMb: storageCheck.limitMb, usedMb: storageCheck.usedMb, graceMb: storageCheck.graceMb })
    }

    const ext = mimeType.split('/')[1]?.split('+')[0] ?? 'jpg'
    const key = `${workspaceId}/${randomUUID()}.${ext}`
    await uploadFile(key, buffer, mimeType, buffer.byteLength)

    const attachment = await prisma.attachment.create({
      data: {
        workspaceId,
        ...(projectId ? { projectId } : {}),
        filename: `web-${randomUUID().slice(0, 8)}.${ext}`,
        description: description?.slice(0, 200) ?? null,
        mimeType,
        size: buffer.byteLength,
        storagePath: key,
        isImportant: false,
        metadata: { source: 'web', sourceUrl: url },
      },
    })

    fileChanged(attachment.workspaceId,attachment.id)
    return reply.status(201).send({
      ...attachment,
      url: `/api/v1/attachments/${attachment.id}/content`,
    })
  })

  // Thin index for the project tree. The general attachments list is capped at 200.
  app.get<{Params:{projectId:string}}>('/projects/:projectId/files', async (req,reply) => {
    const {projectId} = req.params
    if (await denyIfNoProjectAccess(prisma,projectId,req.authUser!.id,reply)) return
    const workspaceId = await getProjectWorkspaceId(prisma,projectId)
    if (!workspaceId) return reply.status(404).send({error:'Not found'})
    if (await denyIfNotMember(prisma,workspaceId,req.authUser!.id,reply,{allowViewer:true})) return
    return prisma.attachment.findMany({
      where:{workspaceId,projectId,project:materialProject(workspaceId)}, orderBy:{createdAt:'desc'},
      select:{id:true,filename:true,mimeType:true,size:true,createdAt:true,pageId:true}
    })
  })

  // Lightweight workspace explorer. No document bodies, storage credentials or attachment metadata.
  app.get<{Params:{workspaceId:string}}>('/workspaces/:workspaceId/file-index', async (req,reply)=>{
    const {workspaceId}=req.params
    if(await denyIfNotMember(prisma,workspaceId,req.authUser!.id,reply))return
    const [projects,pages,files]=await prisma.$transaction([
      prisma.project.findMany({where:materialProject(workspaceId),orderBy:{name:'asc'},
        select:{id:true,name:true,status:true,isSystem:true,isModule:true}}),
      prisma.page.findMany({where:{project:materialProject(workspaceId),isDeleted:false,isMemory:false},orderBy:{position:'asc'},
        select:{id:true,projectId:true,parentPageId:true,type:true,title:true,updatedAt:true}}),
      prisma.attachment.findMany({where:workspaceMaterial(workspaceId),orderBy:{createdAt:'desc'},
        select:{id:true,workspaceId:true,projectId:true,pageId:true,filename:true,size:true,mimeType:true,
          createdAt:true,isImportant:true,description:true}}),
    ])
    return {projects,pages,files}
  })

  app.post<{Params:{id:string}}>('/attachments/:id/copy',async(req,reply)=>{
    const {projectId,pageId}=z.object({projectId:z.string().cuid().nullable(),pageId:z.string().cuid().nullable()}).parse(req.body)
    const source=await prisma.attachment.findUnique({where:{id:req.params.id}})
    if(!source)return reply.code(404).send({error:'Not found'})
    const {workspaceId,storagePath,filename,size,mimeType,description}=source
    if(await denyIfNotMember(prisma,workspaceId,req.authUser!.id,reply))return
    if(projectId){
      if(!await prisma.project.findFirst({where:{id:projectId,workspaceId,status:'ACTIVE'},select:{id:true}}))
        return reply.code(400).send({error:'Invalid project'})
      if(await denyIfNoProjectAccess(prisma,projectId,req.authUser!.id,reply,{write:true}))return
    }
    if(pageId&&(!projectId||!await prisma.page.findFirst({where:{
      id:pageId,projectId,type:'FOLDER',isDeleted:false,isMemory:false},select:{id:true}})))
      return reply.code(400).send({error:'Invalid folder'})
    if(!(await canUploadFile(prisma,workspaceId,size)).ok)return reply.code(403).send({error:'plan_limit'})
    // Keep private imports and office documents in their original private bucket.
    const bucket=bucketFor(storagePath)
    const prefix=isOfficeKey(storagePath)||isCodeImportStoragePath(storagePath)
      ? storagePath.slice(0,storagePath.indexOf('/')+1) : workspaceId+'/'
    const key=prefix+randomUUID()+(storagePath.match(/\.[a-z0-9]{1,15}$/i)?.[0]??'')
    const suffix=filename.match(/\.[^.]+$/)?.[0]??''
    const stem=filename.slice(0,filename.length-suffix.length)
    const existing=await prisma.attachment.findMany({
      where:{workspaceId,projectId,pageId,filename:{startsWith:stem}},select:{filename:true},
    })
    const taken=new Set(existing.map(item=>item.filename))
    let name=filename
    for(let i=2;taken.has(name);i++)name=stem+' ('+i+')'+suffix
    await minio.copyObject(bucket,key,'/'+bucket+'/'+storagePath)
    try{
      const copied=await prisma.attachment.create({data:{workspaceId,projectId,pageId,filename:name,
        storagePath:key,size,mimeType,description},select:{id:true}})
      fileChanged(workspaceId,copied.id)
      return copied
    }catch(error){
      await deleteFile(key).catch(()=>{})
      throw error
    }
  })

  // GET /attachments?workspaceId=xxx&projectId=xxx
  app.get('/attachments', async (req, reply) => {
    const { workspaceId, projectId } = req.query as { workspaceId?: string; projectId?: string }
    if (!workspaceId && !projectId) return reply.status(400).send({ error: 'workspaceId or projectId required' })

    if (workspaceId) {
      if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    } else if (projectId) {
      const wsId = await getProjectWorkspaceId(prisma, projectId)
      if (wsId && await denyIfNotMember(prisma, wsId, req.authUser!.id, reply)) return
    }

    const where = { ...(projectId && { projectId }), ...(workspaceId && { workspaceId }) }

    const attachments = await prisma.attachment.findMany({
      where,
      orderBy: [{ isImportant: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    })

    return reply.send(attachments.map(a => ({ ...a, url: attachmentUrl(a) })))
  })

  // PATCH /attachments/:id — update description / isImportant / projectId
  app.patch('/attachments/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const existing = await prisma.attachment.findUnique({ where: { id }, select: { workspaceId: true, projectId: true, filename:true } })
    if (!existing) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, existing.workspaceId, req.authUser!.id, reply)) return

    const body = z.object({
      filename:z.string().trim().min(1).max(255).optional(),description:z.string().nullable().optional(),
      isImportant:z.boolean().optional(),projectId:z.string().nullable().optional(),pageId:z.string().nullable().optional(),
    }).parse(req.body)
    if(body.filename!==undefined){
      const ext=(name:string)=>name.match(/\.[^.]+$/)?.[0].toLowerCase()
      if(/[\\/\x00-\x1f]/.test(body.filename)||/^\.{1,2}$/.test(body.filename)||ext(body.filename)!==ext(existing.filename))
        return reply.code(400).send({error:'Invalid filename or extension'})
    }
    const target = 'projectId' in body ? body.projectId : existing.projectId
    if (target && await getProjectWorkspaceId(prisma, target) !== existing.workspaceId)
      return reply.status(400).send({error: 'Invalid project'})
    if ('pageId' in body || 'projectId' in body) {
      for (const project of new Set([target, existing.projectId])) {
        if (project && await denyIfNoProjectAccess(prisma, project, req.authUser!.id, reply, { write: true })) return
      }
      if (body.pageId && (!target || !await prisma.page.findFirst({
        where: { id: body.pageId, projectId: target, type: 'FOLDER', isDeleted: false, isMemory: false }, select: { id:true }
      }))) return reply.status(400).send({error:'Invalid folder'})
    }
    const attachment = await prisma.attachment.update({
      where: { id },
      data: {
        ...(body.filename !== undefined && { filename:body.filename }),
        ...(body.description !== undefined && { description: body.description }),
        ...(body.isImportant !== undefined && { isImportant: body.isImportant }),
        ...('projectId' in body && { projectId: body.projectId ?? null }),
        ...(('pageId' in body || target !== existing.projectId) && { pageId: body.pageId ?? null }),
      },
    })
    fileChanged(attachment.workspaceId,attachment.id)
    return reply.send({ ...attachment, url: attachmentUrl(attachment) })
  })

  // GET /attachments/:id/content — stream file through backend (proxy, fixes CORS)
  app.get('/attachments/:id/content', async (req, reply) => {
    const { id } = req.params as { id: string }
    const attachment = await prisma.attachment.findUnique({ where: { id } })
    if (!attachment) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, attachment.workspaceId, req.authUser!.id, reply)) return

    const stream = await readStoredFile(attachment.storagePath)

    const mime = attachment.mimeType || ''
    // HTML/SVG/XML served inline from the API's own origin would run as the app.
    const isViewable = !isActiveMime(mime) && (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/') || mime.startsWith('text/') || mime === 'application/pdf')
    const disposition = isViewable ? 'inline' : 'attachment'
    reply.header('Content-Type', mime || 'application/octet-stream')
    reply.header('X-Content-Type-Options', 'nosniff')
    if (!isViewable) reply.header('Content-Security-Policy', 'sandbox')
    reply.header('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`)
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(stream)
  })

  // GET /attachments/:id/download — presigned URL
  app.get('/attachments/:id/download', async (req, reply) => {
    const { id } = req.params as { id: string }
    const attachment = await prisma.attachment.findUnique({ where: { id } })
    if (!attachment) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, attachment.workspaceId, req.authUser!.id, reply)) return

    const url = isCodeImportStoragePath(attachment.storagePath) || isOfficeKey(attachment.storagePath) ? attachmentContentPath(id) : await getPresignedUrl(attachment.storagePath)
    return reply.send({ url })
  })

  // DELETE /attachments/:id
  app.delete('/attachments/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const attachment = await prisma.attachment.findUnique({ where: { id } })
    if (!attachment) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, attachment.workspaceId, req.authUser!.id, reply)) return

    await prisma.$transaction(tx=>trashFile(tx,attachment.workspaceId,id),{isolationLevel:'Serializable'})
    fileChanged(attachment.workspaceId,id)
    return reply.status(204).send()
  })
}

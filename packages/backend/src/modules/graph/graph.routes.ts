import {materialProject} from '../../lib/material-scope.js'
import { pageThumbnail } from '../canvas/materials.js'
import { FastifyInstance } from 'fastify'
import { PrismaClient } from '@prisma/client'
import { GraphService } from './graph.service.js'
import { z } from 'zod'
import { denyIfNotMember } from '../../lib/requireAccess.js'

const linkTypeEnum = z.enum(['REFERENCE', 'EMBED', 'DEPENDS_ON', 'BLOCKS', 'RELATED'])

export async function graphRoutes(fastify: FastifyInstance, prisma: PrismaClient) {
  const service = new GraphService(prisma)

  // The client supplies only the visible labels. No URLs, tools or database
  // identifiers from the model are accepted as actions.
  fastify.post('/graph/assist', {bodyLimit:180000}, async (req,reply)=>{
    const {workspaceId,items,question}=z.object({
      workspaceId:z.string().cuid(),question:z.string().trim().min(1).max(500).optional(),
      items:z.array(z.object({title:z.string().max(180),type:z.string().max(24),
        group:z.string().max(80).optional(),related:z.array(z.number().int().min(0).max(159)).max(20).optional(),status:z.string().max(30).optional()})).min(1).max(160),
    }).parse(req.body)
    const userId=req.authUser!.id
    if(await denyIfNotMember(prisma,workspaceId,userId,reply))return
    const {streamChat,getEmbeddingsConfig}=await import('../ai/ai.service.js')
    if(question){
      let text=''
      try{
        const prompt=JSON.stringify({question,items:items.map((item,index)=>({index,...item}))})
        for await(const chunk of streamChat([{role:'user',content:prompt}],{workspaceId,userId},prisma,false,true))text+=chunk
        const indices=z.array(z.number().int().min(0).max(items.length-1)).max(40)
          .parse(JSON.parse(text.trim().replace(/^```(?:json)?/i,'').replace(/```$/,'')))
        return {indices:[...new Set(indices)]}
      }catch{return reply.code(502).send({error:'Map selection unavailable'})}
    }
    const config=await getEmbeddingsConfig(workspaceId,prisma)
    if(!config)return reply.code(503).send({error:'Embeddings unavailable'})
    const {embed,cosine}=await import('../../lib/embeddings.js')
    const vectors:number[][]=[]
    for(let start=0;start<items.length;start+=32){
      const batch=await embed(items.slice(start,start+32).map(n=>n.title),config)
      if(!batch||batch.some(v=>!Array.isArray(v)||!v.length||!v.every(Number.isFinite)||v.length!==(vectors[0]??batch[0]).length))
        return reply.code(503).send({error:'Embeddings unavailable'})
      vectors.push(...batch)
    }
    const matches=vectors.slice(1).map((v,i)=>({index:i+1,score:cosine(vectors[0],v)}))
      .filter(m=>m.score>=.52).sort((a,b)=>b.score-a.score).slice(0,5)
    return {indices:matches.map(m=>m.index)}
  })

  // GET /graph?workspaceId=...&projectId=...
  fastify.get('/graph', async (req, reply) => {
    const query = z
      .object({
        workspaceId: z.string().cuid(),
        projectId: z.string().cuid().optional(),
        depth: z.coerce.number().int().min(1).max(5).default(2),
      })
      .parse(req.query)

    if (await denyIfNotMember(prisma, query.workspaceId, req.authUser!.id, reply, { allowViewer: true })) return
    const member = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: query.workspaceId, userId: req.authUser!.id } },
      select: { role: true },
    })
    return reply.send(await service.getGraph({ ...query, includeFiles: !!member && member.role !== 'VIEWER' }))
  })

  // Fetch only the selected excerpt. Never include whole documents in graph responses.
  fastify.get('/graph/preview', async (req, reply) => {
    const { workspaceId, id, type } = z.object({
      workspaceId: z.string().cuid(), id: z.string().cuid(), type: z.enum(['page', 'file']),
    }).parse(req.query)
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply, { allowViewer: type === 'page' })) return
    if (type === 'page') {
      const page = await prisma.page.findFirst({
        where: { id, isDeleted: false, isMemory: false, type: 'PAGE',
          project: materialProject(workspaceId) },
        select: { content: true },
      })
      return page ? { rows: pageThumbnail(page.content) } : reply.code(404).send()
    }
    const [file] = await prisma.$queryRaw<{ body: string; sheet: {name:string;rows:string[][]}|null }[]>`
      SELECT left(s.body, 1000) AS body, s.sheet_preview AS sheet FROM attachments a JOIN projects p ON p.id = a.project_id
      JOIN file_search_text s ON s.attachment_id = a.id AND s.storage_path = a.storage_path
      WHERE a.id = ${id} AND a.workspace_id = ${workspaceId} AND p.workspace_id = ${workspaceId}
        AND p.trashed_at IS NULL AND p.module_id IS DISTINCT FROM 'memory' AND s.state = 'ok'`
    if(file?.sheet?.rows?.length) {
      return {rows:[
        {kind:'heading',text:file.sheet.name},
        ...file.sheet.rows.map(cells=>({kind:'row',cells})),
      ]}
    }
    return { rows: file?.body.split(/\r?\n/).filter(Boolean).slice(0, 6)
      .map(text => ({ kind: 'text', text: text.slice(0, 160) })) ?? [] }
  })

  // GET /graph/node/:type/:id — связи конкретной ноды
  fastify.get<{ Params: { type: string; id: string } }>(
    '/graph/node/:type/:id',
    async (req, reply) => {
      const { type, id } = z
        .object({ type: z.string(), id: z.string().cuid() })
        .parse(req.params)
      return reply.send(await service.getNodeLinks(type, id))
    },
  )

  // POST /links — создать связь (workspaceId опционален — определяется из sourceId)
  fastify.post('/links', async (req, reply) => {
    const data = z
      .object({
        workspaceId: z.string().cuid().optional(),
        sourceType: z.string(),
        sourceId: z.string().cuid(),
        targetType: z.string(),
        targetId: z.string().cuid(),
        linkType: linkTypeEnum,
        metadata: z.record(z.unknown()).optional(),
      })
      .parse(req.body)

    let workspaceId: string | null | undefined = data.workspaceId
    if (!workspaceId) {
      workspaceId = await service.resolveWorkspaceId(data.sourceType, data.sourceId)
    }
    if (!workspaceId) {
      return reply.status(400).send({ error: 'Cannot resolve workspaceId from source entity' })
    }

    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    return reply.status(201).send(await service.createLink({ ...data, workspaceId }))
  })

  // DELETE /links/:id
  fastify.delete<{ Params: { id: string } }>('/links/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().cuid() }).parse(req.params)
    const link = await prisma.link.findUnique({ where: { id }, select: { workspaceId: true } })
    if (!link) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, link.workspaceId, req.authUser!.id, reply)) return
    await service.deleteLink(id)
    return reply.status(204).send()
  })
}

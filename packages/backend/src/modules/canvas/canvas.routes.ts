import { materials } from './materials.js'
import type { FastifyInstance } from 'fastify'
import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { denyIfNotMember } from '../../lib/requireAccess.js'

const NodeSchema = z.object({
  id: z.string(),
  type: z.string(),
  position: z.object({ x: z.number(), y: z.number() }),
  data: z.record(z.unknown()),
  width: z.number().optional(),
  height: z.number().optional(),
  selected: z.boolean().optional(),
}).passthrough()

const EdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  type: z.string().optional(),
  animated: z.boolean().optional(),
  label: z.string().optional(),
  style: z.record(z.unknown()).optional(),
}).passthrough()

const ViewportSchema = z.object({
  x: z.number(),
  y: z.number(),
  zoom: z.number(),
})

export async function canvasRoutes(app: FastifyInstance, prisma: PrismaClient) {
  // List canvases for workspace
  const available={OR:[{projectId:null},{project:{trashedAt:null}}]}
  app.get('/canvas', async (req, reply) => {
    const workspaceId = (req.query as Record<string, string>).workspaceId
    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId required' })
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply, { allowViewer: true })) return

    const canvases = await prisma.canvas.findMany({
      where: { workspaceId,...available },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, name: true, updatedAt: true, projectId:true, nodes:true },
    })
    return reply.send(canvases.map(({nodes,...item})=>{
      const cards=Array.isArray(nodes)?nodes:[]
      const preview=cards.slice(0,40).flatMap(n=>{
        const card=z.object({type:z.string(),position:z.object({x:z.number(),y:z.number()})}).safeParse(n)
        return card.success?[{type:card.data.type,...card.data.position}]:[]
      })
      return {...item,count:cards.length,preview}
    }))
  })

  // Get single canvas
  app.get('/canvas/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const canvas = await prisma.canvas.findUnique({ where: { id,...available } })
    if (!canvas) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, canvas.workspaceId, req.authUser!.id, reply, { allowViewer: true })) return
    return reply.send(canvas)
  })

  app.post<{Params:{id:string}}>('/canvas/:id/materials',async(req,reply)=>{
    const board=await prisma.canvas.findUnique({where:{id:req.params.id,...available},select:{workspaceId:true}})
    if(!board)return reply.code(404).send({error:'Not found'})
    if(await denyIfNotMember(prisma,board.workspaceId,req.authUser!.id,reply,{allowViewer:true}))return
    const {projectId,ids}=z.object({projectId:z.string().min(1).optional(),ids:z.array(z.string()).max(5000).default([])}).parse(req.body)
    return materials(prisma,board.workspaceId,ids,projectId)
  })

  // Create canvas
  app.post('/canvas', async (req, reply) => {
    const body = req.body as { workspaceId: string; name?: string }
    if (!body.workspaceId) return reply.status(400).send({ error: 'workspaceId required' })
    if (await denyIfNotMember(prisma, body.workspaceId, req.authUser!.id, reply)) return

    const {projectId}=z.object({projectId:z.string().min(1).nullish()}).parse(body)
    if(projectId&&!await prisma.project.findFirst({where:{id:projectId,workspaceId:body.workspaceId,status:'ACTIVE'}}))
      return reply.code(400).send({error:'Invalid project'})
    const snapshot = z.object({
      nodes: z.array(NodeSchema).optional(), edges: z.array(EdgeSchema).optional(),
      viewport: ViewportSchema.optional(),
    }).parse(body)
    const canvas = await prisma.canvas.create({
      data: {
        ...snapshot as Pick<Prisma.CanvasCreateManyInput, 'nodes'|'edges'|'viewport'>,
        projectId,workspaceId: body.workspaceId,
        name: body.name ?? 'Моя доска',
      },
    })
    return reply.status(201).send(canvas)
  })

  // Update canvas (nodes, edges, viewport, name)
  app.patch('/canvas/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const canvas = await prisma.canvas.findUnique({ where: { id,...available } })
    if (!canvas) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, canvas.workspaceId, req.authUser!.id, reply)) return

    const body = req.body as {
      name?: string
      projectId?: string|null
      expectedUpdatedAt?: string
      nodes?: unknown[]
      edges?: unknown[]
      viewport?: { x: number; y: number; zoom: number }
    }

    const updateData: Record<string, unknown> = {}
    if(body.projectId!==undefined){
      const projectId=z.string().min(1).nullable().parse(body.projectId)
      if(projectId&&!await prisma.project.findFirst({where:{id:projectId,workspaceId:canvas.workspaceId,status:'ACTIVE'}}))
        return reply.code(400).send({error:'Invalid project'})
      updateData.projectId=projectId
    }
    if (body.name !== undefined) updateData.name = body.name
    if (body.nodes !== undefined) {
      updateData.nodes = z.array(NodeSchema.passthrough()).parse(body.nodes)
    }
    if (body.edges !== undefined) {
      updateData.edges = z.array(EdgeSchema.passthrough()).parse(body.edges)
    }
    if (body.viewport !== undefined) {
      updateData.viewport = ViewportSchema.parse(body.viewport)
    }

    // The version check and write must be a single database operation.
    const expected = z.string().datetime().optional().parse(body.expectedUpdatedAt)
    if (expected) {
      const updatedAt = new Date(expected)
      const saved = await prisma.$transaction(async tx => {
        const result = await tx.canvas.updateMany({
          where: { id, updatedAt },
          data: { ...updateData, updatedAt: new Date(Math.max(Date.now(), updatedAt.getTime()+1)) },
        })
        return result.count ? tx.canvas.findUnique({where:{id}}) : null
      })
      if (!saved) return reply.code(409).send({ error: 'canvas_changed' })
      return reply.send(saved)
    }
    return reply.send(await prisma.canvas.update({ where: { id }, data: updateData }))
  })

  // Delete canvas
  app.delete('/canvas/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const canvas = await prisma.canvas.findUnique({ where: { id,...available } })
    if (!canvas) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNotMember(prisma, canvas.workspaceId, req.authUser!.id, reply)) return
    await prisma.canvas.delete({ where: { id } })
    return reply.status(204).send()
  })
}

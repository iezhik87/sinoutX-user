import { FastifyInstance } from 'fastify'
import { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { validRule } from './task-rules.js'
import { randomUUID } from 'node:crypto'
import { denyIfNotMember, getProjectWorkspaceId } from '../../lib/requireAccess.js'

const TRIGGERS = ['status_changed_to', 'priority_changed_to', 'task_created', 'task_assigned','file_added','file_updated','page_updated'] as const
const ACTIONS  = ['set_status', 'set_priority', 'set_due_today', 'add_tag', 'send_notification','request_review'] as const

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(200),
  enabled: z.boolean().optional(),
  trigger: z.enum(TRIGGERS),
  triggerValue: z.string().max(100).optional().nullable(),
  action: z.enum(ACTIONS),
  actionValue: z.string().max(100).optional().nullable(),
})

export async function automationRoutes(app: FastifyInstance, prisma: PrismaClient) {
  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/automations',
    async (req, reply) => {
      const { projectId } = z.object({ projectId: z.string().cuid() }).parse(req.params)
      const wsId = await getProjectWorkspaceId(prisma, projectId)
      if (!wsId) return reply.status(404).send({error:'Project unavailable'})
      if (await denyIfNotMember(prisma, wsId, req.authUser!.id, reply)) return
      return prisma.automationRule.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } })
    },
  )

  app.get('/projects/:projectId/automations/history',async(req,reply)=>{
    const {projectId}=z.object({projectId:z.string().cuid()}).parse(req.params)
    const workspaceId=await getProjectWorkspaceId(prisma,projectId)
    if(!workspaceId)return reply.code(404).send({error:'Project unavailable'})
    if(await denyIfNotMember(prisma,workspaceId,req.authUser!.id,reply))return
    return prisma.taskActivity.findMany({where:{task:{projectId,isDeleted:false},
      action:{in:['automation_applied','automation_skipped','automation_limit']}},
      select:{id:true,action:true,newValue:true,createdAt:true,task:{select:{id:true,title:true}}},
      orderBy:[{createdAt:'desc'},{id:'desc'}],take:30})
  })

  app.get('/projects/:projectId/automations/reviews', async (req,reply)=>{
    const {projectId}=z.object({projectId:z.string().cuid()}).parse(req.params)
    const workspaceId=await getProjectWorkspaceId(prisma,projectId)
    if(!workspaceId)return reply.code(404).send({error:'Project unavailable'})
    if(await denyIfNotMember(prisma,workspaceId,req.authUser!.id,reply))return
    return prisma.automationReview.findMany({
      where:{rule:{projectId,enabled:true,project:{status:'ACTIVE',trashedAt:null}},
        OR:[{page:{projectId,isDeleted:false,isMemory:false,type:'PAGE'}},{attachment:{workspaceId,projectId}}]},
      select:{id:true,createdAt:true,reviewedAt:true,rule:{select:{name:true,trigger:true}},
        page:{select:{id:true,title:true}},attachment:{select:{id:true,filename:true}}},
      orderBy:[{reviewedAt:{sort:'desc',nulls:'first'}},{createdAt:'desc'},{id:'asc'}],take:50,
    })
  })

  app.post('/projects/:projectId/automations/reviews/:id/confirm',async(req,reply)=>{
    const {projectId,id}=z.object({projectId:z.string().cuid(),id:z.string().uuid()}).parse(req.params)
    const workspaceId=await getProjectWorkspaceId(prisma,projectId)
    if(!workspaceId)return reply.code(404).send({error:'Project unavailable'})
    if(await denyIfNotMember(prisma,workspaceId,req.authUser!.id,reply))return
    // A later save rotates the ID. Never confirm a replacement by material ID.
    const result=await prisma.automationReview.updateMany({
      where:{id,reviewedAt:null,rule:{projectId,enabled:true,project:{status:'ACTIVE',trashedAt:null}},
        OR:[{page:{projectId,isDeleted:false,isMemory:false,type:'PAGE'}},{attachment:{workspaceId,projectId}}]},
      data:{reviewedAt:new Date()},
    })
    if(!result.count)return reply.code(409).send({error:'Review no longer pending'})
    return {ok:true}
  })

  app.post<{ Params: { projectId: string } }>(
    '/projects/:projectId/automations',
    async (req, reply) => {
      const { projectId } = z.object({ projectId: z.string().cuid() }).parse(req.params)
      const wsId = await getProjectWorkspaceId(prisma, projectId)
      if (!wsId) return reply.status(404).send({ error: 'Project not found' })
      if (await denyIfNotMember(prisma, wsId, req.authUser!.id, reply)) return
      const data = ruleSchema.parse(req.body)
      if(!validRule(data))return reply.code(400).send({error:'Invalid trigger or action value'})
      const rule = await prisma.automationRule.create({
        data: { id: randomUUID(), projectId, ...data, triggerValue: data.triggerValue ?? null, actionValue: data.actionValue ?? null },
      })
      return reply.status(201).send(rule)
    },
  )

  app.patch<{ Params: { id: string } }>('/automations/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params)
    const rule = await prisma.automationRule.findUnique({ where: { id } })
    if (!rule) return reply.status(404).send({ error: 'Not found' })
    const wsId = await getProjectWorkspaceId(prisma, rule.projectId)
    if (!wsId) return reply.status(404).send({error:'Project unavailable'})
    if (await denyIfNotMember(prisma, wsId, req.authUser!.id, reply)) return
    const data = ruleSchema.partial().parse(req.body)
    if(data.enabled!==false&&!validRule({...rule,...data}))return reply.code(400).send({error:'Invalid trigger or action value'})
    return prisma.automationRule.update({ where: { id }, data })
  })

  app.delete<{ Params: { id: string } }>('/automations/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const rule = await prisma.automationRule.findUnique({ where: { id }, select: { projectId: true } })
    if (!rule) return reply.status(404).send({ error: 'Not found' })
    const wsId = await getProjectWorkspaceId(prisma, rule.projectId)
    if (!wsId) return reply.status(404).send({error:'Project unavailable'})
    if (await denyIfNotMember(prisma, wsId, req.authUser!.id, reply)) return
    await prisma.automationRule.delete({ where: { id } })
    return reply.status(204).send()
  })
}

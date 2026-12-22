import { FastifyInstance } from 'fastify'
import { PrismaClient } from '@prisma/client'
import { CalendarService } from './calendar.service.js'
import {
  createEventSchema,
  updateEventSchema,
  listEventsQuerySchema,
  eventParamsSchema,
  agendaQuerySchema,
} from './calendar.schema.js'
import { z } from 'zod'
import { denyIfNotMember, denyIfNoProjectAccess } from '../../lib/requireAccess.js'
import { publish } from '../../lib/redis.js'
import { changeException } from '../../lib/planning-recurring.js'
import { getAgenda } from './agenda.service.js'

export async function calendarRoutes(fastify: FastifyInstance, prisma: PrismaClient) {
  fastify.post('/calendar/exception',async(req,reply)=>{
    const {entityType,entityId,projectId,occurrenceAt,skip}=z.object({
      entityType:z.enum(['task','event']), entityId:z.string().cuid(), projectId:z.string().cuid(),
      occurrenceAt:z.string().datetime(),skip:z.boolean(),
    }).parse(req.body)
    if(await denyIfNoProjectAccess(prisma,projectId,req.authUser!.id,reply,{write:true}))return
    const result=await changeException(prisma,entityType,entityId,projectId,new Date(occurrenceAt),skip)
    if(!result)
      return reply.code(409).send({error:'Occurrence unavailable or exception limit reached'})
    if(result.changed){
      const project=await prisma.project.findUnique({where:{id:projectId},select:{workspaceId:true}})
      if(project){
        const {workspaceId}=project
        void publish(entityType==='task'
          ?{type:'task.updated',workspaceId,projectId,taskId:entityId}
          :{type:'event.updated',workspaceId,projectId,eventId:entityId}).catch(()=>{})
      }
    }
    return {ok:true}
  })

  const service = new CalendarService(prisma)

  fastify.get('/calendar/agenda', async (req, reply) => {
    const query = agendaQuerySchema.parse(req.query)
    if (query.workspaceId && await denyIfNotMember(prisma, query.workspaceId, req.authUser!.id, reply, { allowViewer: true })) return
    if (query.projectId && await denyIfNoProjectAccess(prisma, query.projectId, req.authUser!.id, reply)) return
    return reply.send(await getAgenda(prisma, query))
  })

  // GET /events?projectId=&workspaceId=&from=&to=
  fastify.get('/events', async (req, reply) => {
    const query = listEventsQuerySchema.parse(req.query)
    if (!query.workspaceId && !query.projectId) return reply.status(400).send({ error: 'Workspace or project required' })
    if (query.workspaceId) {
      if (await denyIfNotMember(prisma, query.workspaceId, req.authUser!.id, reply, { allowViewer: true })) return
    }
    if (query.projectId) {
      if (await denyIfNoProjectAccess(prisma, query.projectId, req.authUser!.id, reply)) return
    }
    return reply.send(await service.list(query))
  })

  // GET /events/upcoming?workspaceId=
  fastify.get('/events/upcoming', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string().cuid() }).parse(req.query)
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply, { allowViewer: true })) return
    return reply.send(await service.getUpcoming(workspaceId))
  })

  // GET /events/:id
  fastify.get<{ Params: { id: string } }>('/events/:id', async (req, reply) => {
    const { id } = eventParamsSchema.parse(req.params)
    const event = await service.getById(id)
    if (!event) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Event not found' })
    if (await denyIfNoProjectAccess(prisma, event.projectId, req.authUser!.id, reply)) return
    return reply.send(event)
  })

  // POST /events
  fastify.post('/events', async (req, reply) => {
    const data = createEventSchema.parse(req.body)
    if (await denyIfNoProjectAccess(prisma, data.projectId, req.authUser!.id, reply, { write: true })) return
    return reply.status(201).send(await service.create(data))
  })

  // PATCH /events/:id
  fastify.patch<{ Params: { id: string } }>('/events/:id', async (req, reply) => {
    const { id } = eventParamsSchema.parse(req.params)
    const event = await prisma.calendarEvent.findUnique({ where: { id }, select: { projectId: true } })
    if (!event) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNoProjectAccess(prisma, event.projectId, req.authUser!.id, reply, { write: true })) return
    return reply.send(await service.update(id, updateEventSchema.parse(req.body)))
  })

  // DELETE /events/:id
  fastify.delete<{ Params: { id: string } }>('/events/:id', async (req, reply) => {
    const { id } = eventParamsSchema.parse(req.params)
    const event = await prisma.calendarEvent.findUnique({ where: { id }, select: { projectId: true } })
    if (!event) return reply.status(404).send({ error: 'Not found' })
    if (await denyIfNoProjectAccess(prisma, event.projectId, req.authUser!.id, reply, { write: true })) return
    await service.delete(id)
    return reply.status(204).send()
  })
}

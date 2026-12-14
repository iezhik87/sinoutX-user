import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { createAuthMiddleware } from '../../middleware/authenticate.js'
import { fetchSearchHistory, type SearchHistoryList, type SearchHistoryDetail } from '../../lib/searchHistory.js'

const filters = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(512).optional(),
  from: z.string().datetime().transform(value => new Date(value).toISOString()).optional(), to: z.string().datetime().transform(value => new Date(value).toISOString()).optional(),
  userId: z.string().max(100).optional(), workspaceId: z.string().max(100).optional(),
  channel: z.enum(['chat', 'telegram', 'viber', 'robot', 'code', 'diagnostic', 'system']).optional(),
  status: z.enum(['running', 'ok', 'partial', 'empty', 'unavailable', 'error', 'interrupted']).optional(),
  provider: z.enum(['serper', 'brave', 'google_cse', 'tavily', 'searxng', 'duckduckgo', 'browser']).optional(),
  q: z.string().trim().max(500).optional(),
})

export async function searchHistoryRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const authenticate = createAuthMiddleware(prisma)
  const admin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.authVia !== 'jwt' || !['OWNER', 'ADMIN'].includes(req.authUser?.role ?? '')) return reply.status(403).send({ error: 'Admin session required' })
  }
  app.get('/admin/search/history', { preHandler: [authenticate, admin] }, async (req, reply) => {
    const parsed = filters.safeParse(req.query)
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid history filter' })
    try {
      const data = await fetchSearchHistory<SearchHistoryList>('/history', parsed.data)
      if (!Array.isArray(data.requests) || data.requests.length > 100 || !Array.isArray(data.actors)) throw new Error('Invalid history response')
      const ids = [...new Set([...data.requests.map(row => row.userId), ...data.actors.map(actor => actor.userId)].filter((id): id is string => typeof id === 'string' && !!id))].slice(0, 300)
      const wsIds = [...new Set(data.requests.map(row => row.workspaceId).filter((id): id is string => typeof id === 'string' && !!id))]
      const [users, workspaces] = await Promise.all([
        ids.length ? prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [],
        wsIds.length ? prisma.workspace.findMany({ where: { id: { in: wsIds } }, select: { id: true, name: true } }) : [],
      ])
      return reply.send({ ...data, users, workspaces })
    } catch { return reply.status(503).send({ error: 'История SinoutX Search недоступна. Проверьте сервис поиска.' }) }
  })
  app.get('/admin/search/history/:id', { preHandler: [authenticate, admin] }, async (req, reply) => {
    const parsed = z.object({ id: z.string().uuid() }).safeParse(req.params)
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid request ID' })
    try { return reply.send(await fetchSearchHistory<SearchHistoryDetail>(`/history/${parsed.data.id}`)) }
    catch (error) {
      return reply.status((error as { statusCode?: number }).statusCode === 404 ? 404 : 503).send({ error: 'История SinoutX Search недоступна или запрос не найден.' })
    }
  })
}

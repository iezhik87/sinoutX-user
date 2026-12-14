import { z } from 'zod'

// Regular pages use Prisma CUIDs. Code imports use the request UUID for idempotent retries.
export const pageIdSchema = z.union([z.string().cuid(), z.string().uuid()])

export const createPageSchema = z.object({
  projectId: z.string().cuid(),
  parentPageId: pageIdSchema.nullable().optional(),
  title: z.string().min(1).max(255).default('Без названия'),
  icon: z.string().max(50).optional(),
  content: z.record(z.unknown()).optional(),
  type: z.enum(['PAGE', 'FOLDER', 'TEMPLATE']).default('PAGE'),
})

export const updatePageSchema = z.object({
  expectedUpdatedAt: z.string().datetime().optional(),
  title: z.string().min(1).max(255).optional(),
  icon: z.string().max(50).nullable().optional(),
  coverImage: z.string().url().nullable().optional(),
  content: z.record(z.unknown()).optional(),
  parentPageId: pageIdSchema.nullable().optional(),
  position: z.number().int().min(0).optional(),
})

export const pageParamsSchema = z.object({
  id: pageIdSchema,
})

export type CreatePageInput = z.infer<typeof createPageSchema>
export type UpdatePageInput = z.infer<typeof updatePageSchema>

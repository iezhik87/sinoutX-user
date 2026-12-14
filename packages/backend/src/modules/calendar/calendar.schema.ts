import { z } from 'zod'
import { RECURRENCE_RULES, validTimeZone } from '../../lib/planning.js'

export const createEventSchema = z.object({
  projectId: z.string().cuid(),
  title: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  startAt: z.string().datetime(),
  endAt: z.string().datetime().nullable().optional(),
  timeZone: z.string().max(100).refine(validTimeZone, 'Invalid time zone').optional(),
  allDay: z.boolean().default(false),
  isRecurring: z.boolean().default(false),
  recurrenceRule: z.enum(RECURRENCE_RULES).nullable().optional(),
  reminderAt: z.array(z.string().datetime()).default([]),
  linkedDocuments: z.array(z.object({ type: z.string(), id: z.string() })).default([]),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  location: z.string().max(500).optional(),
})

export const updateEventSchema = createEventSchema.partial().omit({ projectId: true }).extend({
  moveDays: z.number().int().min(-370).max(370).optional(),
  moveMilliseconds: z.number().int().min(-86400000).max(86400000).optional(),
})

export const listEventsQuerySchema = z.object({
  projectId: z.string().cuid().optional(),
  workspaceId: z.string().cuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
})

export const agendaQuerySchema = listEventsQuerySchema.extend({
  from: z.string().datetime(), to: z.string().datetime(),
  includeClosed: z.enum(['true', 'false']).transform(value => value === 'true').default('false'),
  timeZone: z.string().max(100).refine(validTimeZone).default('UTC'),
}).refine(value => !!(value.workspaceId || value.projectId), 'Workspace or project required')
  .refine(value => { const length = Date.parse(value.to) - Date.parse(value.from); return length > 0 && length <= 370 * 86400000 }, 'Select a range of 1–370 days')

export const eventParamsSchema = z.object({ id: z.string().cuid() })

export type CreateEventInput = z.infer<typeof createEventSchema>
export type UpdateEventInput = z.infer<typeof updateEventSchema>
export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>

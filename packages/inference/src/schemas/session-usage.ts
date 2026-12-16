import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'
import { sessionLimitsSchema } from '@/schemas/session'

const countSchema = z.number().int().nonnegative()

export const sessionRequestUsageSchema = z.object({
  requestId: z.string(),
  kind: z.string().describe('The kind of work, such as `completion` or `loadModel`.'),
  modelId: z.string().optional(),
  state: z
    .enum(['queued', 'active'])
    .describe(
      '`queued` while the request waits for a model or for one of its session’s active places; `active` from admission until its native work has stopped.'
    ),
  since: z.number().describe('Unix time in milliseconds when the request entered its state.')
})

export const sessionModelUsageSchema = z.object({
  modelId: z.string(),
  leases: countSchema.describe(
    'Sessions, the owner included, that hold a lease on the model. The model stays loaded until the last lease is released.'
  )
})

export const sessionUsageSchema = z.object({
  sessionId: z.string().describe('The session id; `owner` for the runtime owner.'),
  name: z.string().optional(),
  openedAt: z.number().optional().describe('Unix time in milliseconds. Absent for the owner.'),
  limits: sessionLimitsSchema.optional(),
  closing: z
    .literal(true)
    .optional()
    .describe(
      'Present while the session is closing: its requests are being cancelled and its leases released. The session leaves the report once that has finished.'
    ),
  activeRequests: countSchema,
  queuedRequests: countSchema,
  requests: z.array(sessionRequestUsageSchema),
  models: z
    .array(sessionModelUsageSchema)
    .describe('Models the session holds a lease on, from loading them.')
})

export const getSessionUsageRequestSchema = z
  .strictObject({
    type: z.literal('getSessionUsage')
  })
  .extend(sessionScopedRequestSchema.shape)

export const getSessionUsageResponseSchema = z.object({
  type: z.literal('getSessionUsage'),
  sessions: z.array(sessionUsageSchema),
  sharedResources: z
    .string()
    .describe(
      'What the report cannot attribute to a session. Memory and compute of a loaded model are shared by every session that holds a lease on it, so the runtime does not divide them by session.'
    )
})

export type SessionRequestUsage = z.infer<typeof sessionRequestUsageSchema>
export type SessionModelUsage = z.infer<typeof sessionModelUsageSchema>
export type SessionUsage = z.infer<typeof sessionUsageSchema>
export type GetSessionUsageRequest = z.infer<typeof getSessionUsageRequestSchema>
export type GetSessionUsageResponse = z.infer<typeof getSessionUsageResponseSchema>

import { z } from 'zod'
import { sessionIdSchema } from '@/schemas/request-base'
import { sessionGrantSchema } from '@/schemas/session-grants'

/**
 * Limits the owner sets on a session's requests. The runtime counts every
 * request the session starts, from the moment it is admitted until its native
 * work has stopped. Requests the runtime starts on the session's behalf inside
 * one of its requests count under that request, not on their own.
 */
export const sessionLimitsSchema = z
  .object({
    maxActiveRequests: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Most requests of the session that may be active at once. A request is active from the moment a model admits it until its native work has stopped; a request waiting for a model is queued.'
      ),
    maxQueuedRequests: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Most requests of the session that may wait at once, either for one of its active places or for a model. A request beyond it is refused with SESSION_LIMIT_EXCEEDED.'
      )
  })
  .strict()

export const openSessionRequestSchema = z.strictObject({
  type: z.literal('openSession'),
  sessionId: sessionIdSchema.describe(
    'Identifier the client minted for the new session. Rejected when a session with this id is already open.'
  ),
  name: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Human-readable label for logs and diagnostics.'),
  grant: sessionGrantSchema.optional(),
  limits: sessionLimitsSchema.optional()
})

export const openSessionResponseSchema = z.object({
  type: z.literal('openSession'),
  success: z.boolean(),
  sessionId: z.string(),
  error: z.string().optional()
})

export const closeSessionRequestSchema = z.strictObject({
  type: z.literal('closeSession'),
  sessionId: sessionIdSchema.describe('Identifier of the session to close.')
})

export const closeSessionResponseSchema = z.object({
  type: z.literal('closeSession'),
  success: z.boolean(),
  sessionId: z.string(),
  cancelled: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Number of in-flight requests of the session that this call cancelled.'),
  releasedModels: z
    .array(z.string())
    .optional()
    .describe('Model ids whose lease the session held. Models with no lease left were unloaded.'),
  error: z.string().optional()
})

/**
 * Operations only the owner may call. Most change the shared runtime for
 * every session: pausing and resuming it, deleting its model storage,
 * starting or stopping its RPC servers, and issuing tokens that open sessions
 * on it. The usage report and the last exit change nothing but describe every
 * session's work.
 * A session that calls one is refused with `OwnerOnlyError` before the
 * handler runs. The SDK contract marks them, with session management, as
 * owner-only, so generated clients leave them off a session handle.
 */
export const OWNER_ONLY_OPERATIONS: ReadonlySet<string> = new Set([
  'suspend',
  'resume',
  'deleteCache',
  'cleanupStorage',
  'startRpcServer',
  'stopRpcServer',
  'mintSessionToken',
  'getSessionUsage',
  'getLastRuntimeExit',
  'restore',
  'setHuggingFaceToken'
])

export type SessionLimits = z.infer<typeof sessionLimitsSchema>
export type OpenSessionRequest = z.infer<typeof openSessionRequestSchema>
export type OpenSessionResponse = z.infer<typeof openSessionResponseSchema>
export type CloseSessionRequest = z.infer<typeof closeSessionRequestSchema>
export type CloseSessionResponse = z.infer<typeof closeSessionResponseSchema>

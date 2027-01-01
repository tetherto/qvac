import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'

export const runtimeExitReasonSchema = z
  .enum(['closed', 'suspended', 'crashed', 'out-of-memory', 'user', 'unknown'])
  .describe(
    'How the run ended. `closed`: the engine was closed. `suspended`: the app was ended while the engine was suspended. `crashed`: a native fault or an uncaught exception. `out-of-memory`: the system ended it to free memory. `user`: the user ended the app. `unknown`: the engine ended without closing and the platform gives no cause.'
  )

export const runtimeExitModelSchema = z.object({
  modelId: z.string(),
  modelType: z.string(),
  name: z.string().optional(),
  state: z
    .enum(['loading', 'ready'])
    .describe('`loading` when the run ended during the native load of the model.'),
  busy: z.boolean().describe('Whether a request was running on the model.')
})

export const runtimeExitSchema = z.object({
  reason: runtimeExitReasonSchema,
  consecutiveUnexpectedExits: z
    .number()
    .int()
    .nonnegative()
    .describe(
      'Runs in a row, this one included, that ended as `crashed`, `out-of-memory` or `unknown`. A run that ended another way sets it to 0. Not each of them has to be a crash: iOS gives no cause when the user force-quits the app. In a browser, `unknown` is not counted, because closing a tab also ends that way.'
    ),
  models: z
    .array(runtimeExitModelSchema)
    .describe('Models that were loaded or loading when the run ended.')
})

export const getLastRuntimeExitRequestSchema = z
  .strictObject({
    type: z.literal('getLastRuntimeExit')
  })
  .extend(sessionScopedRequestSchema.shape)

export const getLastRuntimeExitResponseSchema = z.object({
  type: z.literal('getLastRuntimeExit'),
  exit: runtimeExitSchema.optional().describe('Absent when no earlier run is recorded.')
})

/** An end of a process the host knows the cause of. */
export const processExitSchema = z.object({
  pid: z.number().int(),
  reason: runtimeExitReasonSchema,
  /** Unix time in milliseconds. */
  at: z.number()
})

export type RuntimeExitReason = z.infer<typeof runtimeExitReasonSchema>
export type RuntimeExitModel = z.infer<typeof runtimeExitModelSchema>
export type RuntimeExit = z.infer<typeof runtimeExitSchema>
export type ProcessExit = z.infer<typeof processExitSchema>
export type GetLastRuntimeExitRequest = z.infer<typeof getLastRuntimeExitRequestSchema>
export type GetLastRuntimeExitResponse = z.infer<typeof getLastRuntimeExitResponseSchema>

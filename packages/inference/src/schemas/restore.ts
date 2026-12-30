import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'

const recordedRequestSchema = z.record(z.string(), z.unknown())

/**
 * Sent by an SDK client as the first request to the engine that replaces a
 * lost one. The requests inside are the ones the client sent to the lost
 * engine; each is validated again when it runs.
 */
export const restoreRequestSchema = z
  .strictObject({
    type: z.literal('restore'),
    huggingFaceToken: z.string().optional(),
    servers: z
      .array(z.strictObject({ serverId: z.string(), request: recordedRequestSchema }))
      .describe('RPC servers to start again under their ids, with their `startRpcServer` request.'),
    sessions: z
      .array(recordedRequestSchema)
      .describe('`openSession` requests of the open caller sessions.'),
    models: z
      .array(
        z.strictObject({
          modelId: z.string(),
          loads: z
            .array(recordedRequestSchema)
            .describe('One `loadModel` request for each caller that holds the model.'),
          reload: recordedRequestSchema
            .optional()
            .describe('The last configuration change since the load.')
        })
      )
      .describe('Models to load again.'),
    suspended: z.boolean().describe('Whether to suspend the engine once the models are loaded.')
  })
  .extend(sessionScopedRequestSchema.shape)

export const restoreResponseSchema = z.object({
  type: z.literal('restore'),
  modelId: z
    .string()
    .optional()
    .describe(
      'The model this response is about. The first response has none: it says that settings, RPC servers and sessions are in place.'
    ),
  error: z.string().optional().describe('Why the model was not loaded again.')
})

export type RestoreRequest = z.infer<typeof restoreRequestSchema>
export type RestoreResponse = z.infer<typeof restoreResponseSchema>

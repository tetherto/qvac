import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'
import { lifecycleStateSchema } from '@/schemas/lifecycle'

export const readinessReasonSchema = z
  .enum([
    'load-failed',
    'load-cancelled',
    'unloaded',
    'runtime-crashed',
    'runtime-shutdown',
    'runtime-disconnected'
  ])
  .describe(
    'Why a model or capability is not ready. `load-failed`: the load threw; `errorCode` names the error. ' +
      '`load-cancelled`: the load was cancelled or hit its deadline. `unloaded`: the last lease was released. ' +
      '`runtime-crashed`: the runtime that held the model stopped unexpectedly. ' +
      '`runtime-shutdown`: the runtime that held the model was closed. ' +
      '`runtime-disconnected`: the connection of a `connectSession` caller to the runtime ended; the runtime may still be running, or its owner may have replaced it. ' +
      '`@qvac/sdk` reports the three runtime reasons: the first two when it sees its worker end, the third when a connection ends.'
  )

export const runtimeStateSchema = z.enum([...lifecycleStateSchema.options, 'stopped'])

export const runtimeReadinessSchema = z.object({
  runtimeId: z
    .string()
    .describe(
      'Identity of this runtime instance, new each time a runtime starts. A model or snapshot with a ' +
        'different `runtimeId` describes an earlier runtime and is no longer valid.'
    ),
  state: runtimeStateSchema.describe(
    'Lifecycle state. Work runs only while `active`; while suspended no capability is ready. ' +
      '`stopped` is reported only by `@qvac/sdk`, in the last state of a watch whose worker ended or whose connection to the runtime ended; ' +
      'after a worker ended, the next call starts a runtime with a new `runtimeId`; after a connection ended, ' +
      'the caller needs a new session descriptor from the owner.'
  ),
  reason: readinessReasonSchema
    .optional()
    .describe('Why the runtime stopped. Set only when `stopped`.'),
  errorCode: z
    .number()
    .int()
    .optional()
    .describe('QVAC error code of the error that ended the runtime, when it had one.'),
  recoverable: z
    .boolean()
    .optional()
    .describe(
      'Set only when `stopped`. `true`: the next call starts a new runtime in this process. ' +
        '`false`: no call of this caller can reach a runtime again as it is: a `connectSession` caller needs a new ' +
        'session descriptor, and a React Native app whose worklet ended before its cleanup finished has to be relaunched.'
    )
})

export const capabilityReadinessSchema = z.object({
  id: z.string().describe('Capability contract ID, as `getRuntimeCapabilities` reports it.'),
  version: z.number().int().min(1).describe('Major version of the contract.'),
  state: z
    .enum(['registered', 'ready'])
    .describe(
      '`registered`: a plugin declares the contract, but no loaded model of that plugin is ready to run it. ' +
        '`ready`: the runtime is active and at least one loaded model provides the contract, so its native ' +
        'addon, model files and device resources were prepared.'
    ),
  modelIds: z
    .array(z.string())
    .describe('Loaded models whose plugin provides this contract. Empty unless `ready`.'),
  reason: readinessReasonSchema
    .optional()
    .describe(
      'Reason of the most recent model of this contract that failed to load or was lost. Absent when ready, ' +
        'and while a model of this contract is loaded or unloading.'
    ),
  errorCode: z
    .number()
    .int()
    .optional()
    .describe('QVAC error code of that failure, when it had one.')
})

export const modelReadinessSchema = z.object({
  modelId: z.string(),
  runtimeId: z.string().describe('The runtime this entry belongs to.'),
  modelType: z.string().optional().describe('Canonical model type, when known.'),
  state: z
    .enum(['loading', 'ready', 'unloading', 'failed', 'unloaded'])
    .describe(
      '`loading`: `loadModel` is resolving or downloading the model files, or loading them natively; download progress reports through `loadModel` progress. ' +
        '`ready`: loaded and usable. `unloading`: the last lease was released and the model is being freed; it takes no requests ' +
        'and does not make its capability ready. `failed`: the load did not finish. `unloaded`: the model left memory.'
    ),
  reason: readinessReasonSchema.optional(),
  errorCode: z.number().int().optional(),
  changedAt: z.number().describe('Time of the last state change, in milliseconds since the epoch.')
})

export const readinessSchema = z.object({
  runtime: runtimeReadinessSchema,
  capabilities: z
    .array(capabilityReadinessSchema)
    .describe(
      'One entry per contract ID and major a registered plugin declares, sorted like `getRuntimeCapabilities`. ' +
        'For a session with a grant, only the contracts the grant holds an operation of.'
    ),
  models: z
    .array(modelReadinessSchema)
    .describe(
      'Models loading or loaded, then the most recent failed and unloaded ones (at most 32), sorted by model ID. ' +
        'For a session with a grant, only the models whose plugin provides a contract the grant holds an operation of.'
    )
})

export const getReadinessRequestSchema = z
  .strictObject({
    type: z.literal('getReadiness')
  })
  .extend(sessionScopedRequestSchema.shape)

export const getReadinessResponseSchema = z.object({
  type: z.literal('getReadiness'),
  readiness: readinessSchema
})

export const watchReadinessRequestSchema = z
  .strictObject({
    type: z.literal('watchReadiness')
  })
  .extend(sessionScopedRequestSchema.shape)

export const watchReadinessResponseSchema = z.object({
  type: z.literal('watchReadiness'),
  readiness: readinessSchema.describe(
    'The full readiness state. The first response is the state when the watch starts; each later one ' +
      'follows a change. The stream ends when the runtime closes.'
  )
})

export type ReadinessReason = z.infer<typeof readinessReasonSchema>
export type RuntimeState = z.infer<typeof runtimeStateSchema>
export type RuntimeReadiness = z.infer<typeof runtimeReadinessSchema>
export type CapabilityReadiness = z.infer<typeof capabilityReadinessSchema>
export type ModelReadiness = z.infer<typeof modelReadinessSchema>
export type Readiness = z.infer<typeof readinessSchema>
export type GetReadinessRequest = z.infer<typeof getReadinessRequestSchema>
export type GetReadinessResponse = z.infer<typeof getReadinessResponseSchema>
export type WatchReadinessRequest = z.infer<typeof watchReadinessRequestSchema>
export type WatchReadinessResponse = z.infer<typeof watchReadinessResponseSchema>

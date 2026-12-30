import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'

// ============== Delete cache ==============

export const deleteCacheRequestSchema = z.union([
  z
    .strictObject({
      type: z.literal('deleteCache'),
      all: z.literal(true)
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'DeleteCacheAllRequest' }),
  z
    .strictObject({
      type: z.literal('deleteCache'),
      auto: z.literal(true)
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'DeleteCacheAutoRequest' }),
  z
    .strictObject({
      type: z.literal('deleteCache'),
      kvCacheKey: z.string(),
      modelId: z.string().optional()
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'DeleteCacheKvEntryRequest' }),
  z
    .strictObject({
      type: z.literal('deleteCache'),
      modelSrc: z
        .string()
        .describe('registry:// source of the model whose cached download to delete')
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'DeleteCacheModelRequest' })
])

export const deleteCacheResponseSchema = z.object({
  type: z.literal('deleteCache'),
  success: z.boolean(),
  error: z.string().optional()
})

export type DeleteCacheRequest = z.infer<typeof deleteCacheRequestSchema>
export type DeleteCacheResponse = z.infer<typeof deleteCacheResponseSchema>

// ============== Cleanup storage ==============

const cleanupStorageRequestBase = {
  type: z.literal('cleanupStorage')
}

export const cleanupStorageRequestSchema = z.union([
  z
    .strictObject({ ...cleanupStorageRequestBase, action: z.literal('list') })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'CleanupStorageListRequest' }),
  z
    .strictObject({
      ...cleanupStorageRequestBase,
      action: z.literal('removeApp'),
      appName: z.string().min(1).describe('The app whose links and stores to remove'),
      force: z.boolean().optional().describe('Also remove what a running app does not hold')
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'CleanupStorageRemoveAppRequest' }),
  z
    .strictObject({
      ...cleanupStorageRequestBase,
      action: z.literal('removeModel'),
      model: z
        .string()
        .min(1)
        .describe('A model as the listing names it, relative to the models folder'),
      modelsDir: z
        .string()
        .min(1)
        .optional()
        .describe("The model's models folder, as the listing gives it; defaults to this engine's"),
      force: z.boolean().optional().describe('Also drop the links of running apps')
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'CleanupStorageRemoveModelRequest' }),
  z
    .strictObject({ ...cleanupStorageRequestBase, action: z.literal('removePartials') })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'CleanupStorageRemovePartialsRequest' })
])

export const appStorageModelSchema = z
  .object({
    model: z.string().describe('The model, relative to the models folder'),
    bytes: z.number().int().nonnegative(),
    modelsDir: z
      .string()
      .optional()
      .describe("The models folder holding it, when not this engine's")
  })
  .meta({ title: 'AppStorageModel' })

export const appStorageSchema = z
  .object({
    appName: z.string(),
    folder: z.string().describe("The app's folder under apps/"),
    lastRunAt: z.string().optional().describe('ISO time the app last started'),
    running: z.boolean(),
    current: z.boolean().describe('The app this engine runs as'),
    models: z.array(appStorageModelSchema)
  })
  .meta({ title: 'AppStorage' })

export const cleanupStorageSkipSchema = z
  .object({
    reason: z.enum(['running', 'in-use', 'downloading']),
    appName: z.string().optional(),
    model: z.string().optional()
  })
  .meta({ title: 'CleanupStorageSkip' })

export const cleanupStorageResponseSchema = z.object({
  type: z.literal('cleanupStorage'),
  success: z.boolean(),
  error: z.string().optional(),
  apps: z.array(appStorageSchema).optional(),
  unlinked: z
    .array(appStorageModelSchema)
    .optional()
    .describe('Models no app links, such as downloads of SDK 0.24 and earlier'),
  removed: z.array(z.string()).optional().describe('Models no app links any more, gone from disk'),
  skipped: z.array(cleanupStorageSkipSchema).optional(),
  partials: z.number().int().nonnegative().optional()
})

export type CleanupStorageRequest = z.infer<typeof cleanupStorageRequestSchema>
export type CleanupStorageResponse = z.infer<typeof cleanupStorageResponseSchema>
export type AppStorage = z.infer<typeof appStorageSchema>
export type CleanupStorageSkip = z.infer<typeof cleanupStorageSkipSchema>

// ============== Unload model ==============

export const unloadModelParamsSchema = z.object({
  modelId: z.string(),
  clearStorage: z.boolean().default(false),
  autoClose: z.boolean().optional(),
  sessionId: z.string().min(1).optional()
})

export const unloadModelRequestSchema = z
  .strictObject({
    type: z.literal('unloadModel'),
    modelId: z.string(),
    clearStorage: z.boolean().default(false)
  })
  .extend(sessionScopedRequestSchema.shape)

export const unloadModelResponseSchema = z.object({
  type: z.literal('unloadModel'),
  success: z.boolean(),
  error: z.string().optional(),
  hasActiveModels: z.boolean().optional(),
  hasOpenSessions: z
    .boolean()
    .optional()
    .describe('Whether any caller session is still open. The owner only auto-closes when none is.'),
  released: z
    .boolean()
    .optional()
    .describe("Whether the caller's lease on the model was released by this call."),
  unloaded: z
    .boolean()
    .optional()
    .describe(
      'Whether the model left memory. False when another session still holds a lease on it.'
    )
})

export type UnloadModelParams = z.input<typeof unloadModelParamsSchema>
export type UnloadModelRequest = z.infer<typeof unloadModelRequestSchema>
export type UnloadModelResponse = z.infer<typeof unloadModelResponseSchema>

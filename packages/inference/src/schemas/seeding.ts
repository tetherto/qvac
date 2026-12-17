import { z } from 'zod'
import { sessionScopedRequestSchema, trackedRequestSchema } from '@/schemas/request-base'
import { modelSrcInputSchema, MODEL_SOURCE_URI_HINT } from '@/schemas/model-src-utils'

const SEED_MODEL_SRC_DESCRIPTION = `The model to seed: a registry model constant, or a model source: ${MODEL_SOURCE_URI_HINT}.`

export const SEED_ADDRESS_NAME_MAX_LENGTH = 255

// Only a name: the key of a dedicated address is derived from the app's seed store.
export const seedAddressSchema = z
  .strictObject({
    name: z
      .string()
      .min(1)
      .max(SEED_ADDRESS_NAME_MAX_LENGTH)
      .describe(
        'Names a dedicated address owned by this app. The same app and name always give the same address.'
      )
  })
  .describe(
    'A dedicated address owned by this app. seedModel() serves the model there instead of at the address it came from; a model that is not from the registry or a Hyperdrive always gets one, named after its file by default.'
  )
  .meta({ title: 'SeedAddress' })

export const seedAddressTypeSchema = z
  .enum(['registry', 'dedicated', 'hyperdrive'])
  .describe(
    'Where the model is served: the registry blob core it came from, a Hyperdrive owned by this app, or the Hyperdrive a pear:// source came from'
  )
  .meta({ title: 'SeedAddressType' })

export const seedAddressInfoSchema = z
  .object({
    type: seedAddressTypeSchema,
    name: z.string().optional().describe('The name of a dedicated address'),
    key: z.string().optional().describe('The hex key of the core or Hyperdrive that is served')
  })
  .meta({ title: 'SeedAddressInfo' })

export const seedStateSchema = z
  .enum(['seeding', 'paused', 'pending', 'external'])
  .describe(
    '`seeding`: announced and served by this process. `paused`: seeding is disabled in the config. `pending`: not served yet, see `error`. `external`: served by another process of this app.'
  )
  .meta({ title: 'SeedState' })

export const seededSourceSchema = z
  .object({
    src: z.string().describe('The source another device loads'),
    sha256Checksum: z.string().optional(),
    expectedSize: z.number().optional()
  })
  .meta({ title: 'SeededSource' })

export const seedEntrySchema = z
  .object({
    modelSrc: z.string().describe('The source that was seeded'),
    source: seededSourceSchema,
    address: seedAddressInfoSchema,
    state: seedStateSchema,
    error: z.string().optional().describe('Why a pending model is not served')
  })
  .meta({ title: 'SeedEntry' })

export const seedModelOptionsSchema = z.strictObject({
  modelSrc: modelSrcInputSchema.describe(SEED_MODEL_SRC_DESCRIPTION),
  address: seedAddressSchema.optional(),
  requestId: z.string().min(1).optional()
})

export const seedModelRequestSchema = z
  .strictObject({
    type: z.literal('seedModel'),
    modelSrc: z.string().describe(SEED_MODEL_SRC_DESCRIPTION),
    sha256Checksum: z
      .string()
      .optional()
      .describe("The model descriptor's sha256Checksum, checked against the resolved file."),
    address: seedAddressSchema.optional()
  })
  .extend(trackedRequestSchema.shape)

// Flat: a generated client names an object by its title, and one that nests
// another titled type cannot be shared between two responses.
export const seedModelResponseSchema = z.object({
  type: z.literal('seedModel'),
  success: z.boolean(),
  source: seededSourceSchema.optional(),
  addressType: seedAddressTypeSchema.optional(),
  addressName: z.string().optional().describe('The name of a dedicated address'),
  addressKey: z
    .string()
    .optional()
    .describe('The hex key of the core or Hyperdrive that is served'),
  state: seedStateSchema.optional(),
  error: z.string().optional()
})

const stopSeedingRequestBase = { type: z.literal('stopSeeding') }

export const stopSeedingRequestSchema = z.union([
  z
    .strictObject({
      ...stopSeedingRequestBase,
      modelSrc: z
        .string()
        .describe('The source that was seeded, or the source seedModel() returned for it')
    })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'StopSeedingModelRequest' }),
  z
    .strictObject({ ...stopSeedingRequestBase, address: seedAddressSchema })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'StopSeedingAddressRequest' }),
  z
    .strictObject({ ...stopSeedingRequestBase, all: z.literal(true) })
    .extend(sessionScopedRequestSchema.shape)
    .meta({ title: 'StopSeedingAllRequest' })
])

export const stopSeedingResponseSchema = z.object({
  type: z.literal('stopSeeding'),
  success: z.boolean(),
  stopped: z.number().int().nonnegative().optional().describe('How many seeded models stopped'),
  error: z.string().optional()
})

export const getSeedingStatusRequestSchema = z
  .strictObject({ type: z.literal('getSeedingStatus') })
  .extend(sessionScopedRequestSchema.shape)

export const getSeedingStatusResponseSchema = z.object({
  type: z.literal('getSeedingStatus'),
  success: z.boolean(),
  enabled: z.boolean().optional().describe('The `seeding.enabled` config value'),
  owner: z
    .boolean()
    .optional()
    .describe("Whether this process owns the app's seed store and serves its models"),
  ownerPid: z.number().int().optional().describe('The process that owns the seed store'),
  uploadLimitBytesPerSecond: z.number().int().optional(),
  seeds: z.array(seedEntrySchema).optional(),
  error: z.string().optional()
})

export type SeedAddress = z.infer<typeof seedAddressSchema>
export type SeedAddressInfo = z.infer<typeof seedAddressInfoSchema>
export type SeedState = z.infer<typeof seedStateSchema>
export type SeededSource = z.infer<typeof seededSourceSchema>
export type SeedEntry = z.infer<typeof seedEntrySchema>
export type SeedModelOptions = z.input<typeof seedModelOptionsSchema>
export type SeedModelRequest = z.infer<typeof seedModelRequestSchema>
export type SeedModelResponse = z.infer<typeof seedModelResponseSchema>
export type StopSeedingRequest = z.infer<typeof stopSeedingRequestSchema>
export type StopSeedingResponse = z.infer<typeof stopSeedingResponseSchema>
export type GetSeedingStatusRequest = z.infer<typeof getSeedingStatusRequestSchema>
export type GetSeedingStatusResponse = z.infer<typeof getSeedingStatusResponseSchema>

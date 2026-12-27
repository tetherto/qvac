import { z } from 'zod'
import { trackedRequestSchema } from '@/schemas/request-base'

// ============== Storage vocabulary ==============

/**
 * Storage modes of the native vector index. The `TURBOVEC_*` modes are the
 * quantised TurboVec formats (4, 3 and 2 bits per component) and require a
 * dimension divisible by 8 and no greater than 16384. `F32`, `Q8` and `Q4` are the generic stores of the same
 * addon and accept any dimension. Declared as a name-to-value map, like
 * `ModelType`, so the contract carries the names for generated clients.
 */
export const VectorIndexStorage = {
  F32: 'f32',
  Q8: 'q8',
  Q4: 'q4',
  TURBOVEC_Q4: 'turbovec-q4',
  TURBOVEC_Q3: 'turbovec-q3',
  TURBOVEC_Q2: 'turbovec-q2'
} as const
export type VectorIndexStorage = (typeof VectorIndexStorage)[keyof typeof VectorIndexStorage]
export const vectorIndexStorageSchema = z.enum(VectorIndexStorage)
export const DEFAULT_VECTOR_INDEX_STORAGE: VectorIndexStorage = VectorIndexStorage.TURBOVEC_Q4

// ============== Threads ==============

const VECTOR_INDEX_MAX_THREADS = 256
const threadsSchema = z.number().int().min(1).max(VECTOR_INDEX_MAX_THREADS)

// ============== Ids ==============

/**
 * The native index pads short search result rows with UINT64_MAX, so that
 * value can never be used as an id.
 */
export const VECTOR_ID_RESERVED = '18446744073709551615'
const RESERVED_ID = BigInt(VECTOR_ID_RESERVED)

const VECTOR_ID_PATTERN = /^(0|[1-9][0-9]{0,19})$/

// Zod runs every check even after the regex fails, so the range check must
// not call BigInt on a string the pattern already rejected.
const vectorIdStringSchema = z
  .string()
  .regex(VECTOR_ID_PATTERN, 'id must be a decimal unsigned 64-bit integer')
  .refine(
    (value) => VECTOR_ID_PATTERN.test(value) && BigInt(value) < RESERVED_ID,
    `id must be below ${VECTOR_ID_RESERVED}`
  )
const vectorIdNumberSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

/**
 * An id as it travels over the wire: a decimal string holding an unsigned
 * 64-bit integer, or a non-negative safe integer. Results always use the
 * string form so values above 2^53 survive JSON.
 */
export const vectorIdWireSchema = z
  .union([vectorIdStringSchema, vectorIdNumberSchema])
  .meta({ title: 'VectorId' })
export type VectorIdWire = z.infer<typeof vectorIdWireSchema>

/** An id as callers pass it. A `bigint` is converted to its decimal string before sending. */
export type VectorId = VectorIdWire | bigint

const vectorIdsSchema = z.array(vectorIdWireSchema).min(1, 'at least one id is required')
const vectorRowSchema = z.array(z.number()).min(1)
const vectorRowsSchema = z.array(vectorRowSchema).min(1, 'at least one vector is required')
const indexIdSchema = z.string().min(1)
const snapshotPathSchema = z.string().min(1, 'path cannot be empty')
const lengthSchema = z.number().int().min(0)

// ============== Operation params ==============

export const createVectorIndexParamsSchema = z.strictObject({
  dim: z.number().int().positive(),
  storage: vectorIndexStorageSchema.default(DEFAULT_VECTOR_INDEX_STORAGE),
  threads: threadsSchema.optional()
})

export const loadVectorIndexParamsSchema = z.strictObject({
  path: snapshotPathSchema,
  threads: threadsSchema.optional()
})

export const vectorIndexAddParamsSchema = z.strictObject({
  ids: vectorIdsSchema,
  vectors: vectorRowsSchema
})

const INT32_MAX = 2147483647
const ivfCountSchema = z.number().int().positive().max(INT32_MAX)

export const vectorIndexIvfSettingsSchema = z
  .strictObject({
    nLists: ivfCountSchema,
    nProbe: ivfCountSchema,
    nIter: z.number().int().min(0).max(INT32_MAX).optional()
  })
  .meta({ title: 'VectorIndexIvfSettings' })

const vectorIndexIvfStateSchema = vectorIndexIvfSettingsSchema
  .extend({ built: z.boolean() })
  .meta({ title: 'VectorIndexIvfState' })

export const vectorIndexSearchParamsSchema = z.strictObject({
  queries: vectorRowsSchema,
  k: z.number().int().positive(),
  nProbe: ivfCountSchema.optional(),
  // May be empty: a caller whose scope holds no entries gets empty hit lists.
  allowedIds: z.array(vectorIdWireSchema).optional()
})

export const vectorIndexIdsParamsSchema = z.strictObject({
  ids: vectorIdsSchema
})

export const vectorIndexWriteDurabilitySchema = z
  .enum(['durable', 'fast'])
  .meta({ title: 'VectorIndexWriteDurability' })

export const vectorIndexWriteParamsSchema = z.strictObject({
  path: snapshotPathSchema,
  durability: vectorIndexWriteDurabilitySchema.optional()
})

export const vectorIndexSyncParamsSchema = z.strictObject({
  path: snapshotPathSchema
})

export const vectorIndexSetStagedSearchParamsSchema = z.strictObject({
  enabled: z.boolean()
})

export const vectorIndexSetIvfParamsSchema = z.strictObject({
  ivf: vectorIndexIvfSettingsSchema.nullable()
})

// ============== Requests ==============

const vectorIndexTypeField = { type: z.literal('vectorIndex') }
const vectorIndexRequestFields = { ...vectorIndexTypeField, ...trackedRequestSchema.shape }
const handleField = { indexId: indexIdSchema }

const vectorIndexCreateRequestSchema = createVectorIndexParamsSchema.extend({
  ...vectorIndexRequestFields,
  operation: z.literal('create')
})

const vectorIndexLoadRequestSchema = loadVectorIndexParamsSchema.extend({
  ...vectorIndexRequestFields,
  operation: z.literal('load')
})

const vectorIndexAddRequestSchema = vectorIndexAddParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('add')
})

const vectorIndexSearchRequestSchema = vectorIndexSearchParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('search')
})

const vectorIndexRemoveRequestSchema = vectorIndexIdsParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('remove')
})

const vectorIndexContainsRequestSchema = vectorIndexIdsParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('contains')
})

const vectorIndexWriteRequestSchema = vectorIndexWriteParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('write')
})

const vectorIndexSyncRequestSchema = vectorIndexSyncParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('sync')
})

const vectorIndexDisposeRequestSchema = z.strictObject({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('dispose')
})

const vectorIndexSetStagedSearchRequestSchema = vectorIndexSetStagedSearchParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('setStagedSearch')
})

const vectorIndexSetIvfRequestSchema = vectorIndexSetIvfParamsSchema.extend({
  ...vectorIndexRequestFields,
  ...handleField,
  operation: z.literal('setIvf')
})

export const vectorIndexRequestSchema = z.discriminatedUnion('operation', [
  vectorIndexCreateRequestSchema,
  vectorIndexLoadRequestSchema,
  vectorIndexAddRequestSchema,
  vectorIndexSearchRequestSchema,
  vectorIndexRemoveRequestSchema,
  vectorIndexContainsRequestSchema,
  vectorIndexWriteRequestSchema,
  vectorIndexSyncRequestSchema,
  vectorIndexSetStagedSearchRequestSchema,
  vectorIndexSetIvfRequestSchema,
  vectorIndexDisposeRequestSchema
])

// ============== Responses ==============

export const vectorIndexHitSchema = z.object({
  id: z.string(),
  score: z.number()
})

const vectorIndexResponseBaseSchema = z.object({
  ...vectorIndexTypeField,
  requestId: z.string().optional().describe('Identity of the request.')
})

// External providers may omit controls introduced after the original contract.
// `ivf` is null while IVF is off, so only a missing field means unsupported.
// The generated Python and Kotlin models read both as null.
const vectorIndexStateFields = {
  calibrated: z.boolean().optional(),
  stagedSearch: z.boolean().optional(),
  ivf: vectorIndexIvfStateSchema.nullable().optional()
}
const vectorIndexStateSchema = z.object(vectorIndexStateFields)

const vectorIndexCreateResponseSchema = vectorIndexResponseBaseSchema.extend({
  ...vectorIndexStateFields,
  operation: z.literal('create'),
  indexId: indexIdSchema,
  dim: z.number().int().positive(),
  storage: vectorIndexStorageSchema,
  length: lengthSchema
})

// The native index reports a loaded snapshot's storage. An external provider
// that reports only a bit width cannot tell `q4` from `turbovec-q4`, so a
// 4-bit load through it leaves the storage out.
const vectorIndexLoadResponseSchema = vectorIndexResponseBaseSchema.extend({
  ...vectorIndexStateFields,
  operation: z.literal('load'),
  indexId: indexIdSchema,
  dim: z.number().int().positive(),
  storage: vectorIndexStorageSchema.optional(),
  length: lengthSchema
})

const vectorIndexAddResponseSchema = vectorIndexResponseBaseSchema.extend({
  ...vectorIndexStateFields,
  operation: z.literal('add'),
  length: lengthSchema
})

const vectorIndexSearchResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('search'),
  results: z.array(z.array(vectorIndexHitSchema))
})

const vectorIndexRemoveResponseSchema = vectorIndexResponseBaseSchema.extend({
  ...vectorIndexStateFields,
  operation: z.literal('remove'),
  removed: z.array(z.boolean()),
  length: lengthSchema
})

const vectorIndexContainsResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('contains'),
  present: z.array(z.boolean())
})

const vectorIndexWriteResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('write'),
  path: z.string()
})

const vectorIndexSyncResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('sync'),
  path: z.string()
})

const vectorIndexDisposeResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('dispose'),
  disposed: z.boolean()
})

const vectorIndexSetStagedSearchResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('setStagedSearch'),
  stagedSearch: z.boolean()
})

const vectorIndexSetIvfResponseSchema = vectorIndexResponseBaseSchema.extend({
  operation: z.literal('setIvf'),
  ivf: vectorIndexIvfStateSchema.nullable()
})

export const vectorIndexResponseSchema = z.discriminatedUnion('operation', [
  vectorIndexCreateResponseSchema,
  vectorIndexLoadResponseSchema,
  vectorIndexAddResponseSchema,
  vectorIndexSearchResponseSchema,
  vectorIndexRemoveResponseSchema,
  vectorIndexContainsResponseSchema,
  vectorIndexWriteResponseSchema,
  vectorIndexSyncResponseSchema,
  vectorIndexSetStagedSearchResponseSchema,
  vectorIndexSetIvfResponseSchema,
  vectorIndexDisposeResponseSchema
])

// ============== Types ==============

export type VectorIndexRequest = z.input<typeof vectorIndexRequestSchema>
export type VectorIndexResponse = z.infer<typeof vectorIndexResponseSchema>
export type VectorIndexHit = z.infer<typeof vectorIndexHitSchema>

export type CreateVectorIndexParams = z.input<typeof createVectorIndexParamsSchema>
export type LoadVectorIndexParams = z.infer<typeof loadVectorIndexParamsSchema>
export interface VectorIndexAddParams {
  ids: VectorId[]
  vectors: number[][]
}
export interface VectorIndexIdsParams {
  ids: VectorId[]
}
export interface VectorIndexSearchOptions {
  k: number
  nProbe?: number
  allowedIds?: VectorId[]
}
export type VectorIndexSearchParams =
  | ({ query: number[] } & VectorIndexSearchOptions)
  | ({ queries: number[][] } & VectorIndexSearchOptions)
export type VectorIndexWriteParams = z.infer<typeof vectorIndexWriteParamsSchema>
export type VectorIndexWriteDurability = z.infer<typeof vectorIndexWriteDurabilitySchema>
export type VectorIndexSyncParams = z.infer<typeof vectorIndexSyncParamsSchema>
export type VectorIndexSetStagedSearchParams = z.infer<
  typeof vectorIndexSetStagedSearchParamsSchema
>
export type VectorIndexIvfSettings = z.infer<typeof vectorIndexIvfSettingsSchema>
export type VectorIndexIvfState = z.infer<typeof vectorIndexIvfStateSchema>
export type VectorIndexState = z.infer<typeof vectorIndexStateSchema>

// ============== Helpers shared by the in-process and RPC clients ==============

export function toWireVectorIds(ids: readonly VectorId[]): VectorIdWire[] {
  return ids.map((id) => (typeof id === 'bigint' ? id.toString() : id))
}

/** Index of the first row whose length differs from `dim`, or -1 when every row matches. */
export function findVectorRowLengthMismatch(
  rows: readonly (readonly number[])[],
  dim: number
): number {
  return rows.findIndex((row) => row.length !== dim)
}

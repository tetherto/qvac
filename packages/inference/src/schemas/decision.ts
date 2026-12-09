import { z } from 'zod'
import { trackedRequestSchema } from '@/schemas/request-base'
import { modelSrcInputSchema } from '@/schemas/model-src-utils'

// Nested JSON stays inline in the wire contract. The refinement rejects values
// that JSON serialization would discard or change before reaching the model.
function isJson(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object' || ancestors.has(value)) return false
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return false
  ancestors.add(value)
  const valid = Object.values(value).every((child) => isJson(child, ancestors))
  ancestors.delete(value)
  return valid
}

export const decisionStateSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.record(z.string(), z.unknown()).refine(isJson, 'Expected JSON values'),
  z.array(z.unknown()).refine(isJson, 'Expected JSON values')
])

const instructionsSchema = decisionStateSchema
  .refine((value) => value !== '', 'Instructions cannot be empty')
  .nullable()
  .optional()
  .describe(
    'What the question asks. Most models require it. vllm-d3 and h2o-lightning have a default, and openbmb-minicpm-ocr-jev rejects it because its prompt carries one fixed question.'
  )

export const decisionQuestionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('choice'),
      instructions: instructionsSchema,
      criteria: z
        .record(z.string(), decisionStateSchema.nullable())
        .describe('Option key to its description. Null shows the key alone.')
    })
    .strict(),
  z
    .object({
      type: z.literal('score'),
      instructions: instructionsSchema,
      criteria: z
        .array(decisionStateSchema)
        .describe(
          "Level descriptions, lowest first. The model's `scoreLevels` bounds how many it takes."
        )
    })
    .strict(),
  z
    .object({
      type: z.literal('noul'),
      instructions: instructionsSchema,
      criteria: z
        .object({
          true: decisionStateSchema.nullable().optional(),
          false: decisionStateSchema.nullable().optional()
        })
        .strict()
        .nullable()
        .optional()
    })
    .strict()
])

const decisionFields = {
  questions: z
    .record(z.string(), decisionQuestionSchema)
    .describe('Question ID to decision question.'),
  files: z
    .array(z.string().startsWith('data:', 'Expected a data URL'))
    .optional()
    .describe(
      'Images or audio clips as data URLs, sent with every state. Needs a model loaded with `projectionModelSrc` whose `images` or `audio` capability is true.'
    )
}

const nullableStateSchema = decisionStateSchema.nullable()

export const decisionSingleRequestSchema = z
  .object({ ...decisionFields, state: nullableStateSchema })
  .strict()
export const decisionBatchRequestSchema = z
  .object({
    ...decisionFields,
    states: z
      .array(nullableStateSchema)
      .describe('States answered with the same questions in one run, batched over the slots.')
  })
  .strict()
export const decisionRequestSchema = z.union([
  decisionSingleRequestSchema,
  decisionBatchRequestSchema
])

const envelope = { modelId: z.string().min(1) }
export const decideParamsSchema = z.union([
  decisionSingleRequestSchema.extend(envelope),
  decisionBatchRequestSchema.extend(envelope)
])
const wireEnvelope = {
  ...envelope,
  type: z.literal('decide'),
  ...trackedRequestSchema.shape
}
export const decideRequestSchema = z.union([
  decisionSingleRequestSchema.extend(wireEnvelope).meta({ title: 'DecideSingleRequest' }),
  decisionBatchRequestSchema.extend(wireEnvelope).meta({ title: 'DecideBatchRequest' })
])

export const decisionAnswerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('choice'),
    choice: z.string().describe('The most probable option key.'),
    probabilities: z.record(z.string(), z.number()),
    confidence: z.number()
  }),
  z.object({
    type: z.literal('score'),
    score: z
      .number()
      .describe(
        "The expected level, or the median level when the model's `score` capability is `median_level`."
      ),
    legend: z
      .record(z.string(), z.unknown())
      .describe('Level index to its description, as the model read it.'),
    probabilities: z.record(z.string(), z.number()),
    confidence: z.number()
  }),
  z.object({
    type: z.literal('noul'),
    noul: z
      .number()
      .describe(
        "The probability of true, or the normalized expected rating when the model's `noul` capability is `expected_rating`."
      )
  })
])

export const decisionResultSchema = z.object({
  model: z.string(),
  answers: z.record(z.string(), decisionAnswerSchema),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number()
  })
})
export const decisionResponseSchema = z.union([decisionResultSchema, z.array(decisionResultSchema)])
export const decideResponseSchema = z.object({
  type: z.literal('decide'),
  result: decisionResponseSchema
})

export const decisionInfoSchema = z
  .object({
    decisionType: z
      .string()
      .describe('Upstream decision type, such as `laya`, `openjev` or `lev`.'),
    noul: z
      .enum(['probability', 'expected_rating', 'unknown'])
      .describe(
        'What a `noul` answer means: the probability of true, or the expected rating normalized to 0..1. `unknown` for a decision type the addon does not list; treat its `noul` as neither.'
      ),
    joint: z.boolean().describe('Whether the model answers all questions in one prompt.'),
    sharedPrefix: z.boolean(),
    images: z.boolean().describe('Whether requests may carry images in `files`.'),
    audio: z.boolean().describe('Whether requests may carry audio in `files`.'),
    scoreLevels: z
      .object({ min: z.number(), max: z.number() })
      .nullable()
      .describe('How many levels a score question may have. Null when the model takes none.'),
    score: z
      .enum(['expected_level', 'median_level'])
      .nullable()
      .describe('What a score answer is. Null when the model takes no score questions.'),
    maxJsonDepth: z
      .number()
      .describe('Deepest nesting a state, instructions or criterion may have.'),
    ctxSize: z.number().describe('Loaded context size in tokens.'),
    maxInputTokens: z
      .number()
      .describe(
        'Longest input a request can have: a state with one question and its options. A non-causal model (Laya) rejects a longer one. A causal model may still fit one when fewer slots are busy.'
      ),
    model: z.string()
  })
  .meta({ title: 'DecisionModelInfo' })

export const decisionConfigBaseSchema = z
  .object({
    device: z.enum(['cpu', 'gpu']).optional().describe("Compute device. Default 'gpu'."),
    gpuLayers: z
      .number()
      .int()
      .optional()
      .describe('Layers to offload on gpu. Unset lets the addon choose placement.'),
    ctxSize: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Context size in tokens. Unset fits the context to free device memory.'),
    batchSize: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Tokens per forward pass. For a non-causal model (Laya) with `ubatchSize` unset, it is also the longest input, 2048 unless set.'
      ),
    ubatchSize: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Micro-batch size in tokens. For a non-causal model (Laya) it is the longest input; unset, it follows `batchSize`.'
      ),
    threads: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('CPU threads, at most the CPU count. Zero uses every CPU.'),
    parallel: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Slots that run a request's questions and a batch's states together. Unset uses 4 slots sharing one KV cache; set, each slot has its own share of the context."
      ),
    projectionModelSrc: modelSrcInputSchema
      .optional()
      .describe('Projector model for decision models that take images or audio.'),
    imageMaxMegapixels: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Largest image a request may carry, in megapixels. Default 50.'),
    audioMaxSeconds: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Longest audio a request may carry, in seconds. Default 600.'),
    verbosity: z
      .number()
      .int()
      .min(0)
      .max(3)
      .optional()
      .describe('Native log level: 0 error, 1 warn, 2 info, 3 debug.'),
    openclCacheDir: z
      .string()
      .optional()
      .describe('Writable OpenCL kernel cache directory, required on Android.')
  })
  .strict()

export type DecisionConfigInput = z.infer<typeof decisionConfigBaseSchema>

export const decisionLoadConfigSchema = decisionConfigBaseSchema.superRefine((config, ctx) => {
  // Truthy, as the plugin's check: an empty projectionModelSrc loads no projector.
  if (config.projectionModelSrc) return
  for (const key of ['imageMaxMegapixels', 'audioMaxSeconds'] as const) {
    if (config[key] !== undefined) {
      ctx.addIssue({ code: 'custom', path: [key], message: `${key} requires projectionModelSrc.` })
    }
  }
})

export const DECISION_CONFIG_DEFAULTS = {
  device: 'gpu'
} as const satisfies Partial<DecisionConfigInput>

export const decisionConfigSchema = decisionConfigBaseSchema.transform((data) => ({
  ...DECISION_CONFIG_DEFAULTS,
  ...data,
  device: data.device ?? DECISION_CONFIG_DEFAULTS.device
}))

export type DecisionState = z.infer<typeof decisionStateSchema>
export type DecisionQuestion = z.infer<typeof decisionQuestionSchema>
export type DecisionAnswer = z.infer<typeof decisionAnswerSchema>
export type DecisionResult = z.infer<typeof decisionResultSchema>
export type DecisionResponse = z.infer<typeof decisionResponseSchema>
export type DecisionRequest = z.infer<typeof decisionRequestSchema>
type InferredDecideParams = z.infer<typeof decideParamsSchema>
export type DecideParams =
  | (Extract<InferredDecideParams, { state: unknown }> & { states?: never })
  | (Extract<InferredDecideParams, { states: unknown }> & { state?: never })
export type DecideRequest = z.infer<typeof decideRequestSchema>
export type DecisionConfig = z.infer<typeof decisionConfigSchema>
export type DecisionInfo = z.infer<typeof decisionInfoSchema>

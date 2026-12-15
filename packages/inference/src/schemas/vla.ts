import { z } from 'zod'
import { base64String } from '@/schemas/base64'
import { base64ByteLength } from '@/schemas/raw-rgb'

// ============================================
// Embodiment selection (GR00T, and MolmoAct2 norm tags)
// ============================================

// Bounds mirrored from @qvac/vla-ggml: a cat_id indexes GR00T's
// CategorySpecificLinear bank whose category dim the architecture fixes at 32,
// and the native resolver caps camera counts at 64.
const MAX_EMBODIMENT_CAT_ID = 31
const MAX_NUM_CAMERAS = 64

// Sanity bound, not an addon contract — the addon only requires non-empty.
// Real tags are short snake_case identifiers (longest known: 37 chars); the
// cap stops a garbage or hostile string from travelling into the native
// resolver while leaving ample headroom for legitimate tags.
const MAX_EMBODIMENT_TAG_LENGTH = 256

const embodimentTagSchema = z
  .string()
  .min(1)
  .max(MAX_EMBODIMENT_TAG_LENGTH)
  .describe(
    "Embodiment tag string as stored in the GGUF (e.g. 'libero_sim' for GR00T, " +
      "'franka_droid' for a MolmoAct2 norm tag)."
  )

const embodimentCatIdSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_EMBODIMENT_CAT_ID)
  .describe("The embodiment's numeric `cat_id` (0..31).")

const embodimentObjectSchema = z
  .strictObject({
    tag: embodimentTagSchema.optional(),
    catId: embodimentCatIdSchema.optional(),
    numCameras: z
      .number()
      .int()
      .min(1)
      .max(MAX_NUM_CAMERAS)
      .optional()
      .describe(
        'Overrides the camera count stored in the GGUF for the selected ' +
          'embodiment. Required to select an embodiment whose count was ' +
          'unknown at conversion time.'
      )
  })
  .refine((value) => value.tag === undefined || value.catId === undefined, {
    message: 'embodiment accepts either tag or catId, not both'
  })

/**
 * How a GR00T embodiment is named when selecting one: a tag string, its
 * numeric `cat_id` (0..31), or an object carrying either plus an optional
 * camera-count override. Mirrors the addon's `VlaEmbodimentSelector`.
 * MolmoAct2 selects a norm tag the same way, by tag only: the addon rejects a
 * `catId` with `INVALID_CONFIG`.
 *
 * On the load path (`config.embodiment`) an object naming neither `tag` nor
 * `catId` is allowed — the GGUF's default embodiment is used, with only the
 * `numCameras` override applied.
 */
export const vlaEmbodimentSelectorSchema = z.union([
  embodimentTagSchema,
  embodimentCatIdSchema,
  embodimentObjectSchema
])

export type VlaEmbodimentSelector = z.input<typeof vlaEmbodimentSelectorSchema>

/**
 * The selector shape `vlaSetEmbodiment` accepts: a switch must name an
 * embodiment, so the neither-tag-nor-catId object form is rejected here
 * (matching the addon's `setEmbodiment` validation).
 */
export const vlaEmbodimentSelectionSchema = z.union([
  embodimentTagSchema,
  embodimentCatIdSchema,
  embodimentObjectSchema.refine((value) => value.tag !== undefined || value.catId !== undefined, {
    message: 'embodiment must name a tag or a catId'
  })
])

/**
 * The static type matching `vlaEmbodimentSelectionSchema`. Hand-written
 * because zod refinements don't narrow the inferred type — `z.input` of the
 * schema would still allow the load-path-only `{ numCameras }` / `{}`
 * spellings that the switch schema rejects at runtime. The `never` fields
 * encode "exactly one of tag / catId" structurally.
 */
export type VlaEmbodimentSelection =
  | string
  | number
  | { tag: string; catId?: never; numCameras?: number }
  | { catId: number; tag?: never; numCameras?: number }

// ============================================
// Load-time config
// ============================================

export const vlaConfigSchema = z.strictObject({
  backend: z
    .array(z.enum(['auto', 'cpu', 'cuda', 'vulkan', 'metal', 'opencl', 'hip', 'rocm', 'sycl']))
    .min(1)
    .refine(
      (value) => !value.includes('cpu') || value.length === 1,
      'CPU must be selected on its own'
    )
    .optional()
    .describe(
      "Ordered backend names, such as ['cuda', 'vulkan']. " +
        "Omitted or ['auto'] uses the native default order. " +
        'Supported GPU names: cuda, vulkan, metal, opencl, hip, rocm, sycl. ' +
        'Names are tried in order; if none has an accepted device, selection falls back to the native default order. ' +
        "['cpu'] forces CPU regardless of available accelerators and must be used on its own."
    ),
  verbosity: z
    .number()
    .int()
    .optional()
    .describe('Native log verbosity forwarded to the addon (0=ERROR, 1=WARN, 2=INFO, 3=DEBUG).'),
  embodiment: vlaEmbodimentSelectorSchema
    .optional()
    .describe(
      'GR00T and MolmoAct2: which embodiment of a multi-embodiment GGUF to ' +
        'activate at load — a tag string, a numeric `cat_id` (0..31), or ' +
        "`{ tag | catId, numCameras }`. Omitted = the GGUF's default embodiment. " +
        'MolmoAct2 picks a norm tag (`franka_droid` by default) by tag only, and ' +
        'the addon rejects a `catId` there. For MolmoAct2 `numCameras` sets the ' +
        'maximum camera count, required for a tag that stores none. Every other ' +
        'architecture rejects this option at load.'
    ),
  centerCrop: z
    .boolean()
    .optional()
    .describe(
      "Diffusion Policy only: center-crop every frame to the checkpoint's crop " +
        'ratio (0.95 for UMI) and resize it back, as the UMI encoder does. ' +
        'Defaults to true, so pass full frames. Set false for frames that are ' +
        'already cropped. The addon fails the load for any other architecture.'
    )
})

export type VlaConfig = z.input<typeof vlaConfigSchema>

// ============================================
// Hparams (returned by the addon after load)
// ============================================

export const vlaHparamsSchema = z.object({
  architecture: z
    .string()
    .optional()
    .describe(
      "The architecture the GGUF loaded as: `'smolvla'`, `'pi05'`, `'groot'`, " +
        "`'diffusion_policy'` or `'molmoact2'` (MolmoAct2 and MolmoAct2-Think). " +
        'Use it to tell models apart where the input-mode fields are not enough. ' +
        'Older addon builds omit it.'
    ),
  chunkSize: z.number().int().nonnegative(),
  actionDim: z.number().int().nonnegative(),
  maxActionDim: z.number().int().nonnegative(),
  maxStateDim: z.number().int().nonnegative(),
  tokenizerMaxLength: z
    .number()
    .int()
    .nonnegative()
    .describe(
      'Fixed length of `tokens` and `mask`. 0 when the model takes no fixed ' +
        'length: Diffusion Policy takes no instruction, and MolmoAct2 takes a ' +
        'prompt of any non-empty length.'
    ),
  visionImageSize: z.number().int().nonnegative(),
  numCameras: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Number of camera views the model expects (2 for SmolVLA and GR00T, 3 ' +
        'for π₀.₅). Pass exactly this many preprocessed frames in `images`. ' +
        'For Diffusion Policy it counts obs frames, one per frame of every camera. ' +
        "For MolmoAct2 it is the norm tag's maximum: pass 1 to `numCameras` " +
        'frames. Optional for back-compat — older addon builds may omit it.'
    ),
  stateInputMode: z
    .enum(['continuous', 'discrete'])
    .optional()
    .describe(
      "How the robot state is consumed. `'continuous'` (SmolVLA, GR00T): the " +
        '`state` Float32Array is projected by an in-model linear layer. ' +
        "`'discrete'` (π₀.₅, MolmoAct2): the state is tokenised into the language prompt " +
        'and the `state` buffer is ignored — pass an empty `Float32Array(0)`. ' +
        'Optional for back-compat.'
    ),
  imageInputMode: z
    .enum(['pixels', 'patches'])
    .optional()
    .describe(
      "How images are supplied. `'pixels'` (SmolVLA, π₀.₅): each `images` " +
        'entry is a `3 · imgWidth · imgHeight` CHW plane from ' +
        "`vlaPreprocessImage`. `'patches'` (GR00T, MolmoAct2): each entry is a " +
        'pre-patchified buffer of length `imagePatchElems`; for MolmoAct2 it ' +
        'comes from `vlaPreprocessMolmoAct2Image`. Optional for back-compat.'
    ),
  imagePatchElems: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "For patch-input models (`imageInputMode === 'patches'`), the exact " +
        'per-camera patch buffer length each `images` entry must have. Absent ' +
        'for pixel-input models.'
    ),
  selectedEmbodimentTag: z
    .string()
    .optional()
    .describe(
      'GR00T and MolmoAct2: the embodiment tag (for MolmoAct2 the norm tag) ' +
        'resolved at load / after `vlaSetEmbodiment`. Absent for SmolVLA / ' +
        'π₀.₅. Present is not the ' +
        'same as switchable — a single-embodiment GGUF reports its baked tag ' +
        'and still rejects `vlaSetEmbodiment`.'
    ),
  selectedEmbodimentCatId: z
    .number()
    .int()
    .min(0)
    .max(MAX_EMBODIMENT_CAT_ID)
    .optional()
    .describe(
      "The resolved embodiment's numeric `cat_id` — the value to pass back " +
        'to select the same embodiment by id. Absent when no embodiment was ' +
        'resolved (SmolVLA / π₀.₅).'
    ),
  depthReasoning: z
    .boolean()
    .optional()
    .describe(
      'MolmoAct2-Think: `true` when each run decodes a depth map before the ' +
        'actions, returned as `depthBins` by `vla()`. Absent for every other model.'
    ),
  depthCodes: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'MolmoAct2-Think: cells of the depth grid, one depth code each (100 for ' +
        'MolmoAct2-Think-LIBERO). Present only with `depthReasoning`.'
    )
})

export type VlaHparams = z.infer<typeof vlaHparamsSchema>

// ============================================
// Stats
// ============================================

export const vlaStatsSchema = z.object({
  visionMs: z.number().optional(),
  prefillComputeMs: z.number().optional(),
  prefillTotalMs: z.number().optional(),
  odeMs: z.number().optional(),
  depthMs: z
    .number()
    .optional()
    .describe(
      'MolmoAct2-Think depth-token decode time (ms), shorter when adaptive ' +
        'depth reuses cached cells. 0 for other models.'
    ),
  totalTime: z.number().optional(),
  backendDevice: z
    .number()
    .optional()
    .describe('0 = CPU backend, 1 = GPU backend, including CUDA, ROCm, Vulkan, Metal, or OpenCL.')
})

export type VlaStats = z.infer<typeof vlaStatsSchema>

// ============================================
// Run request / response (wire format)
//
// Typed arrays travel as base64-encoded ArrayBuffers because JSON-RPC can't
// carry them natively. The client API helpers (`vla()` in client/api/vla.ts)
// keep the consumer-facing `Float32Array | Int32Array | Uint8Array` shape
// and handle the encoding internally.
// ============================================

const vlaRgbImageWireSchema = z.object({
  pixels: base64String()
    .min(1)
    .describe('Base64-encoded RGB bytes, row-major `height x width x 3`.'),
  width: z.number().int().positive(),
  height: z.number().int().positive()
})

const vlaDepthCacheWireSchema = z.object({
  image: vlaRgbImageWireSchema.describe('The `depthImage` of the run that decoded `depthBins`.'),
  depthBins: base64String()
    .min(1)
    .refine((value) => base64ByteLength(value) % 4 === 0, {
      message: 'depthBins must decode to whole int32 values'
    })
    .describe('Base64-encoded `Int32Array` of `hparams.depthCodes` depth codes.')
})

export const vlaRunRequestSchema = z.object({
  type: z.literal('vlaRun'),
  modelId: z.string(),
  images: z
    .array(base64String().min(1))
    .min(1)
    .describe(
      'Base64-encoded preprocessed images, one per camera. Each entry is the ' +
        'underlying ArrayBuffer of a `Float32Array`. For pixel-input models ' +
        '(SmolVLA, π₀.₅) it comes from `vlaPreprocessImage(...)` and its length ' +
        'must equal `3 * imgWidth * imgHeight`. For patch-input models (GR00T, ' +
        "`hparams.imageInputMode === 'patches'`) it is a pre-patchified buffer " +
        'of length `hparams.imagePatchElems`. Diffusion Policy takes one ' +
        'buffer per obs frame, camera-major and oldest first: a ' +
        '`3 * visionImageSize * visionImageSize` CHW frame in `[0, 1]` with no ' +
        'letterbox, so `vlaPreprocessImage` does not fit it. MolmoAct2 takes 1 ' +
        'to `hparams.numCameras` patch buffers of `hparams.imagePatchElems` ' +
        'floats from `vlaPreprocessMolmoAct2Image`, one per image block in the ' +
        'prompt.'
    ),
  imgWidth: z.number().int().positive(),
  imgHeight: z.number().int().positive(),
  state: base64String().describe(
    'Base64-encoded `Float32Array`. For continuous-state models (SmolVLA, GR00T) ' +
      'this is length `hparams.maxStateDim` — use ' +
      '`vlaPadState(state, hparams.maxStateDim)` to zero-pad. For ' +
      "discrete-state models (π₀.₅, `stateInputMode: 'discrete'`) the state " +
      'is tokenised into the prompt and this buffer is ignored — encode an ' +
      'empty `Float32Array(0)` (which is the empty string). MolmoAct2 is ' +
      'discrete-state as well. Diffusion Policy takes exactly ' +
      '`hparams.maxStateDim` unnormalised floats, with no padding.'
  ),
  tokens: base64String().describe(
    'Base64-encoded `Int32Array` of length `hparams.tokenizerMaxLength`. ' +
      'Diffusion Policy takes no instruction and reports a length of 0, so ' +
      'encode an empty `Int32Array(0)`. MolmoAct2 also reports 0 but needs a ' +
      'non-empty prompt of any length: one image block per camera, then the ' +
      'task and the discretised state, tokenised with the checkpoint tokenizer.'
  ),
  mask: base64String().describe(
    'Base64-encoded `Uint8Array` the same length as `tokens`: ' +
      '`hparams.tokenizerMaxLength`, empty for Diffusion Policy. MolmoAct2 does ' +
      'not read it.'
  ),
  noise: base64String()
    .min(1)
    .optional()
    .describe(
      'Optional base64-encoded `Float32Array` of length ' +
        '`hparams.chunkSize * hparams.maxActionDim`. Only SmolVLA samples its ' +
        'own prior when it is omitted. Diffusion Policy, π₀.₅, GR00T and ' +
        'MolmoAct2 reject a run without it.'
    ),
  adaptiveDepth: z
    .boolean()
    .optional()
    .describe(
      'MolmoAct2-Think only. Adaptive depth, on by default as the checkpoint ' +
        'recommends: with a `depthCache` from the previous run of the same ' +
        'camera stream, only the depth cells whose part of the first camera ' +
        'changed are decoded. `false` decodes the whole map every run and ' +
        'ignores `depthCache`.'
    ),
  depthImage: vlaRgbImageWireSchema
    .optional()
    .describe(
      'MolmoAct2-Think only: the RGB frame `images[0]` was preprocessed from. ' +
        'Needed to use a `depthCache` and to get one back.'
    ),
  depthCache: vlaDepthCacheWireSchema
    .optional()
    .describe(
      'MolmoAct2-Think only: the `depthCache` the previous run of the same ' +
        'camera stream returned. Needs `depthImage`.'
    )
})

export type VlaRunRequest = z.input<typeof vlaRunRequestSchema>

export const vlaRunResponseSchema = z.object({
  actions: base64String()
    .min(1)
    .describe('Base64-encoded `Float32Array` of length `hparams.chunkSize * hparams.actionDim`.'),
  actionDim: z.number().int().positive(),
  chunkSize: z.number().int().positive(),
  stats: vlaStatsSchema.optional(),
  depthBins: base64String()
    .optional()
    .describe(
      'MolmoAct2-Think only: base64-encoded `Int32Array` of the depth map this ' +
        'run decoded, one code per cell, row-major over the depth grid. Absent ' +
        'for models without depth reasoning.'
    ),
  depthCacheReady: z
    .boolean()
    .optional()
    .describe(
      'MolmoAct2-Think only: `true` when the run decoded a full depth grid for ' +
        'its `depthImage`, so `depthImage` and `depthBins` form the adaptive ' +
        'depth cache for the next run. The client builds that cache, so the ' +
        'frame does not travel back over the wire.'
    )
})

export type VlaRunResponse = z.infer<typeof vlaRunResponseSchema>

// ============================================
// Hparams request / response (plugin handler)
// ============================================

export const vlaHparamsRequestSchema = z.object({
  type: z.literal('vlaHparams'),
  modelId: z.string()
})

export type VlaHparamsRequest = z.input<typeof vlaHparamsRequestSchema>

export const vlaHparamsResponseSchema = z.object({
  hparams: vlaHparamsSchema,
  backendName: z.string().nullable()
})

export type VlaHparamsResponse = z.infer<typeof vlaHparamsResponseSchema>

// ============================================
// Set-embodiment request / response (plugin handler)
// ============================================

export const vlaSetEmbodimentRequestSchema = z.object({
  type: z.literal('vlaSetEmbodiment'),
  modelId: z.string(),
  embodiment: vlaEmbodimentSelectionSchema.describe(
    'The embodiment to switch the loaded GR00T model to — a tag string, a ' +
      'numeric `cat_id` (0..31), or `{ tag | catId, numCameras }` — or the ' +
      'norm tag to switch a MolmoAct2 model to, by tag only. Must name a tag ' +
      'or a catId.'
  )
})

export type VlaSetEmbodimentRequest = z.input<typeof vlaSetEmbodimentRequestSchema>

export const vlaSetEmbodimentResponseSchema = z.object({
  hparams: vlaHparamsSchema.describe(
    'The refreshed hparams after the switch — `numCameras`, `actionDim` and ' +
      'the `selectedEmbodiment*` fields follow the newly active embodiment.'
  )
})

export type VlaSetEmbodimentResponse = z.infer<typeof vlaSetEmbodimentResponseSchema>

// ============================================
// Client-facing input shapes
// ============================================

/** An RGB frame, row-major `height x width x 3` bytes. */
export interface VlaRgbImage {
  pixels: Uint8Array | Uint8ClampedArray
  width: number
  height: number
}

/**
 * The adaptive depth cache of one MolmoAct2-Think camera stream: a run's
 * `depthImage` and the depth codes it decoded. Pass the one a `vla()` call
 * returned as `depthCache` to the next call on the same stream.
 */
export interface VlaDepthCache {
  image: VlaRgbImage
  depthBins: Int32Array
}

export interface VlaClientRunParams {
  modelId: string
  images: Float32Array[]
  imgWidth: number
  imgHeight: number
  state: Float32Array
  tokens: Int32Array
  mask: Uint8Array
  noise?: Float32Array
  /** MolmoAct2-Think only. Adaptive depth, on by default. */
  adaptiveDepth?: boolean
  /** MolmoAct2-Think only: the RGB frame `images[0]` was preprocessed from. */
  depthImage?: VlaRgbImage
  /** MolmoAct2-Think only: the `depthCache` of the previous run of this stream. */
  depthCache?: VlaDepthCache
}

export interface VlaClientRunResult {
  actions: Float32Array
  actionDim: number
  chunkSize: number
  stats?: VlaStats
  /** MolmoAct2-Think only: the depth map this run decoded. */
  depthBins?: Int32Array
  /**
   * MolmoAct2-Think only: the adaptive depth cache to pass to the next run of
   * the same camera stream. Present when the run had a `depthImage` and
   * decoded a full depth grid.
   */
  depthCache?: VlaDepthCache
}

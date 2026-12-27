import { z } from 'zod'

// Bounds mirrored from the SDK's embodiment selector: GR00T fixes 32 embodiment
// categories, and the native resolver caps camera counts at 64.
export const MAX_EMBODIMENT_CAT_ID = 31
export const MAX_CAMERAS = 64
const MAX_EMBODIMENT_TAG_LENGTH = 256
// Tokens are copied into an Int32Array, which would wrap anything wider.
const INT32_MAX = 2 ** 31 - 1
const INT32_MIN = -(2 ** 31)

// No repeated group: a backtracking `(?:...{4})*` overflows the stack on camera-sized frames.
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

const base64 = z
  .string()
  .min(1)
  .refine((value) => value.length % 4 === 0 && BASE64_RE.test(value), 'Expected base64.')

const pixelsImage = z.strictObject({
  pixels: base64.describe(
    'Base64 RGB bytes, 8 bits per channel, `width * height * 3` bytes. The server ' +
      "resizes, letterboxes and normalises them to the model's vision size, like the " +
      "SDK's `vlaPreprocessImage()`. Diffusion Policy takes them at the vision size " +
      'only, and the server scales them to [0, 1] without resizing. For MolmoAct2 the ' +
      "server stretches them to 378x378 and cuts them into patches, like the SDK's " +
      '`vlaPreprocessMolmoAct2Image()`.'
  ),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  layout: z
    .enum(['hwc', 'chw'])
    .optional()
    .describe('Channel layout of `pixels`. Default `hwc` (interleaved RGB).')
})

const tensorImage = z.strictObject({
  tensor: base64.describe(
    'Base64 little-endian float32 values, passed to the model as-is: a `3 x size x size` ' +
      'CHW plane in [-1, 1] for pixel-input models, or the pre-patchified buffer of ' +
      '`hparams.imagePatchElems` values for patch-input models (GR00T, MolmoAct2). Diffusion ' +
      'Policy takes a full `3 x size x size` CHW frame in [0, 1], with no letterbox.'
  )
})

export const vlaImage = z.union([pixelsImage, tensorImage])

const rgbFrame = z.strictObject({
  pixels: base64.describe('Base64 RGB bytes, row-major `height x width x 3`.'),
  width: z.number().int().positive(),
  height: z.number().int().positive()
})

/** Mirrors the SDK's `vla()` arguments, with the buffers as JSON. */
export const vlaActionsBody = z.strictObject({
  model: z.string().min(1),
  images: z
    .array(vlaImage)
    .min(1)
    .max(MAX_CAMERAS)
    .describe(
      'One frame per camera, in the order the model was trained on. π₀.₅ also takes fewer, ' +
        'the leading cameras. MolmoAct2 takes 1 to `hparams.numCameras`, one per image ' +
        'block in the prompt. Diffusion Policy takes one frame per obs step, camera-major ' +
        'and oldest first.'
    ),
  state: z
    .array(z.number())
    .optional()
    .describe(
      'Robot state. Zero-padded to `hparams.maxStateDim`, like `vlaPadState()`. Ignored by ' +
        'discrete-state models (π₀.₅, MolmoAct2). Diffusion Policy takes exactly `hparams.maxStateDim` ' +
        'unnormalised values, unpadded. Default empty.'
    ),
  tokens: z
    .array(z.number().int().min(0).max(INT32_MAX))
    .optional()
    .describe(
      "The tokenized instruction, from the model's own tokenizer. Zero-padded to " +
        '`hparams.tokenizerMaxLength`, or sent as is when that is 0 (GR00T, MolmoAct2). Required, ' +
        'except for Diffusion Policy, which takes no instruction and refuses it.'
    ),
  attentionMask: z
    .array(z.union([z.literal(0), z.literal(1)]))
    .optional()
    .describe(
      'Attention mask, one entry per token. Default 1 for every token sent. MolmoAct2 ' +
        'does not read it.'
    ),
  noise: z
    .array(z.number())
    .optional()
    .describe(
      'Noise prior of `hparams.chunkSize * hparams.maxActionDim` values. Required for GR00T, ' +
        'π₀.₅, Diffusion Policy and MolmoAct2; SmolVLA samples its own when omitted.'
    ),
  adaptiveDepth: z
    .boolean()
    .optional()
    .describe(
      'MolmoAct2-Think only. Adaptive depth, on by default: with a `depthCache`, only the ' +
        'depth cells whose part of the first camera changed are decoded. `false` decodes ' +
        'the whole map every run and ignores `depthCache`.'
    ),
  depthImage: rgbFrame
    .optional()
    .describe(
      'MolmoAct2-Think uses the first camera pixels by default. An explicit frame must ' +
        'match their dimensions and RGB bytes in HWC order. For a first camera sent as ' +
        'a `tensor`, supply the original RGB frame here to use caching.'
    ),
  depthCache: z
    .strictObject({
      image: rgbFrame.describe('The previous first camera frame in HWC order.'),
      depthBins: z
        .array(z.number().int().min(INT32_MIN).max(INT32_MAX))
        .min(1)
        .describe('The `depth_bins` that request returned, `hparams.depthCodes` values.')
    })
    .optional()
    .describe(
      'MolmoAct2-Think only: the adaptive depth cache of the same camera stream, from ' +
        'an earlier request that answered `depth_cache_ready: true`. Supply `depthImage` ' +
        'when `images[0]` is a `tensor` and adaptive depth is on.'
    )
})

export type VlaActionsBody = z.infer<typeof vlaActionsBody>
export type VlaImageInput = z.infer<typeof vlaImage>

const embodimentObject = z
  .strictObject({
    tag: z.string().min(1).max(MAX_EMBODIMENT_TAG_LENGTH).optional(),
    catId: z.number().int().min(0).max(MAX_EMBODIMENT_CAT_ID).optional(),
    numCameras: z
      .number()
      .int()
      .min(1)
      .max(MAX_CAMERAS)
      .optional()
      .describe('Overrides the camera count stored in the GGUF for this embodiment.')
  })
  .refine((value) => (value.tag === undefined) !== (value.catId === undefined), {
    message: 'Name exactly one of tag or catId.'
  })

/** Mirrors the SDK's `vlaSetEmbodiment()` arguments. */
export const vlaEmbodimentBody = z.strictObject({
  embodiment: z
    .union([
      z.string().min(1).max(MAX_EMBODIMENT_TAG_LENGTH),
      z.number().int().min(0).max(MAX_EMBODIMENT_CAT_ID),
      embodimentObject
    ])
    .describe(
      'An embodiment tag such as `libero_sim`, a `cat_id` (0..31), or ' +
        '`{ tag | catId, numCameras }`.'
    )
})

export const vlaModelParams = z.strictObject({ model: z.string().min(1) })

// Loose, so a field the SDK adds later still reaches the client.
const hparams = z.looseObject({
  architecture: z
    .string()
    .optional()
    .describe(
      '`smolvla`, `pi05`, `groot`, `diffusion_policy` or `molmoact2`. Older addon builds omit it.'
    ),
  chunkSize: z.number().int(),
  actionDim: z.number().int(),
  maxActionDim: z.number().int(),
  maxStateDim: z.number().int(),
  tokenizerMaxLength: z.number().int(),
  visionImageSize: z.number().int(),
  numCameras: z.number().int().optional(),
  stateInputMode: z.enum(['continuous', 'discrete']).optional(),
  imageInputMode: z.enum(['pixels', 'patches']).optional(),
  imagePatchElems: z.number().int().optional(),
  selectedEmbodimentTag: z.string().optional(),
  selectedEmbodimentCatId: z.number().int().optional(),
  depthReasoning: z
    .boolean()
    .optional()
    .describe('MolmoAct2-Think: `true` when each run decodes a depth map before the actions.'),
  depthCodes: z
    .number()
    .int()
    .optional()
    .describe('MolmoAct2-Think: cells of the depth grid, one depth code each.')
})

export const vlaModel = z.object({
  object: z.literal('vla.model'),
  model: z.string(),
  backend_name: z
    .string()
    .nullable()
    .optional()
    .describe('The ggml backend the model runs on, such as `MTL0`. Not sent after a switch.'),
  hparams: hparams.describe("The SDK's `VlaHparams`, verbatim.")
})

export const vlaActions = z.object({
  object: z.literal('vla.actions'),
  model: z.string(),
  chunk_size: z.number().int(),
  action_dim: z.number().int(),
  actions: z
    .array(z.array(z.number()))
    .describe('`chunk_size` rows of `action_dim` values, in execution order.'),
  stats: z.looseObject({}).describe("The SDK's per-stage timings, verbatim."),
  depth_bins: z
    .array(z.number().int())
    .optional()
    .describe(
      'MolmoAct2-Think only: the depth map this run decoded, one code per cell, row-major ' +
        'over the depth grid.'
    ),
  depth_cache_ready: z
    .boolean()
    .optional()
    .describe(
      'MolmoAct2-Think only. When true, send the first camera RGB frame in HWC order ' +
        'and these `depth_bins` as `depthCache` with the next request on the same stream.'
    )
})

export const VLA_FIELD_CODES: Record<string, string> = {
  images: 'invalid_images',
  state: 'invalid_state',
  tokens: 'invalid_tokens',
  attentionMask: 'invalid_attention_mask',
  noise: 'invalid_noise',
  adaptiveDepth: 'invalid_depth',
  depthImage: 'invalid_depth',
  depthCache: 'invalid_depth',
  embodiment: 'invalid_embodiment'
}

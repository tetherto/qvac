import { z } from 'zod'
import { base64String } from '@/schemas/base64'
import { ggmlModelConfigShape } from '@/schemas/ggml-model-config'
import { modelSrcInputSchema } from '@/schemas/model-src-utils'
import { base64ByteLength } from '@/schemas/raw-rgb'
import { trackedRequestSchema } from '@/schemas/request-base'
import {
  base64ToOwnedBytes,
  typedArrayToBase64,
  type BufferFromArrayBuffer,
  type BufferFromBase64
} from '@/utils/encoding'

/** Side of the square RGB crop CleanPose takes, in pixels. */
const OBJECT_POSE_CROP_SIDE = 224

const RGB_VALUES = 3 * OBJECT_POSE_CROP_SIDE * OBJECT_POSE_CROP_SIDE
const POINT_COUNT = 1024
const BANK_ROWS = 12
const KEYPOINT_VALUES = 96 * 3

export const objectPoseConfigSchema = z
  .object({
    ...ggmlModelConfigShape,
    mode: z
      .enum(['pose', 'grounding'])
      .optional()
      .describe(
        "Use 'pose' for CleanPose or 'grounding' for WorldGround3D on desktop. Defaults to 'pose' after applying device settings."
      ),
    textModelSrc: modelSrcInputSchema
      .optional()
      .describe('WorldGround3D Q8_0 text model source. Defaults to the file beside the head.'),
    projectionModelSrc: modelSrcInputSchema
      .optional()
      .describe('WorldGround3D F16 vision projector source. Defaults to the file beside the head.')
  })
  .refine(
    ({ mode, textModelSrc, projectionModelSrc }) =>
      mode !== 'pose' || (textModelSrc === undefined && projectionModelSrc === undefined),
    { message: "textModelSrc and projectionModelSrc require mode: 'grounding'.", path: ['mode'] }
  )

// A partial client config or device pattern can inherit its mode.
export const resolvedObjectPoseConfigSchema = objectPoseConfigSchema.safeExtend({
  mode: objectPoseConfigSchema.shape.mode.default('pose')
})

const modelId = z.string().min(1).describe('Loaded `ggml-object-pose` model.')
const category = z
  .number()
  .int()
  .min(0)
  .max(9)
  .describe('Zero-based object category in the selected checkpoint.')

const IMAGE_DESCRIPTION =
  'Packed 224x224 RGB crop, 8 bits per channel, row-major. The engine scales it to [0, 1] and ' +
  'normalizes it with the ImageNet mean and standard deviation. Pass either `image` or `rgb`.'
const RGB_DESCRIPTION =
  'ImageNet-normalized planar RGB crop [3, 224, 224]. Pass either `image` or `rgb`.'

const SCALAR_BYTES = { float32: 4, int32: 4, uint8: 1 } as const

function wireTensor(elements: number, scalar: keyof typeof SCALAR_BYTES, description: string) {
  const byteLength = elements * SCALAR_BYTES[scalar]
  const encodedLength = Math.ceil(byteLength / 3) * 4
  const unit = scalar === 'uint8' ? 'bytes' : `little-endian ${scalar} values`
  return base64String()
    .length(encodedLength)
    .refine((value) => base64ByteLength(value) === byteLength, {
      message: `Expected ${byteLength} decoded bytes`
    })
    .describe(`${description} Base64 of ${elements} ${unit}.`)
}

function checkOneCrop(input: { image?: unknown; rgb?: unknown }, ctx: z.RefinementCtx) {
  if ((input.image === undefined) === (input.rgb === undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['image'],
      message: 'Pass exactly one of image and rgb'
    })
  }
}

export const estimateObjectPoseClientParamsSchema = z
  .object({
    modelId,
    image: z
      .instanceof(Uint8Array)
      .refine((value) => value.length === RGB_VALUES, {
        message: 'Expected a packed 224x224 RGB crop'
      })
      .optional()
      .describe(IMAGE_DESCRIPTION),
    rgb: z
      .instanceof(Float32Array)
      .refine((value) => value.length === RGB_VALUES, {
        message: 'Expected a planar 3x224x224 RGB crop'
      })
      .optional()
      .describe(RGB_DESCRIPTION),
    points: z.instanceof(Float32Array).refine((value) => value.length === POINT_COUNT * 3, {
      message: 'Expected 1024 XYZ points'
    }),
    pixels: z.instanceof(Int32Array).refine((value) => value.length === POINT_COUNT, {
      message: 'Expected 1024 pixel indices'
    }),
    category,
    bankIndices: z
      .instanceof(Int32Array)
      .refine((value) => value.length === BANK_ROWS, { message: 'Expected 12 bank rows' })
      .optional()
  })
  .superRefine(checkOneCrop)

export const estimateObjectPoseRequestSchema = z
  .strictObject({
    type: z.literal('estimateObjectPose'),
    modelId,
    image: wireTensor(RGB_VALUES, 'uint8', IMAGE_DESCRIPTION).optional(),
    rgb: wireTensor(RGB_VALUES, 'float32', RGB_DESCRIPTION).optional(),
    points: wireTensor(POINT_COUNT * 3, 'float32', 'Camera-space XYZ in metres [1024, 3].'),
    pixels: wireTensor(POINT_COUNT, 'int32', 'Row-major crop pixel index for each point.'),
    category,
    bankIndices: wireTensor(
      BANK_ROWS,
      'int32',
      'Distinct category-local bank rows. Omit for random sampling.'
    ).optional()
  })
  .extend(trackedRequestSchema.shape)
  .superRefine(checkOneCrop)

export const objectPoseStatsSchema = z.object({
  totalTime: z.number().optional().describe('Native inference time in milliseconds.'),
  backendId: z
    .number()
    .int()
    .optional()
    .describe('Native backend ID: CPU=0, Metal=1, CUDA=2, Vulkan=3, OpenCL=4, other=99.'),
  cpuFallbackNodes: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Graph nodes the scheduler placed on the CPU while a GPU was selected.'),
  weightBytes: z.number().nonnegative().optional().describe('Allocated model weight bytes.')
})

export const estimateObjectPoseResponseSchema = z.object({
  type: z.literal('estimateObjectPose'),
  rotation: wireTensor(9, 'float32', 'Row-major object-to-camera rotation [3, 3].'),
  translation: wireTensor(3, 'float32', 'Camera-space translation in metres.'),
  size: wireTensor(3, 'float32', 'Object size in metres.'),
  keypoints: wireTensor(KEYPOINT_VALUES, 'float32', 'Camera-space keypoints in metres [96, 3].'),
  nocs: wireTensor(KEYPOINT_VALUES, 'float32', 'Normalized object coordinates [96, 3].'),
  stats: objectPoseStatsSchema.optional()
})

type CropInput = { image: Uint8Array; rgb?: undefined } | { rgb: Float32Array; image?: undefined }

export type ObjectPoseConfig = z.input<typeof objectPoseConfigSchema>
export type ObjectPoseStats = z.infer<typeof objectPoseStatsSchema>
/** The crop goes in as either `image` (packed 8-bit RGB) or `rgb` (normalized planar floats). */
export type EstimateObjectPoseClientParams = Omit<
  z.input<typeof estimateObjectPoseClientParamsSchema>,
  'image' | 'rgb'
> &
  CropInput
export type EstimateObjectPoseRequest = z.infer<typeof estimateObjectPoseRequestSchema>
export type EstimateObjectPoseResponse = z.infer<typeof estimateObjectPoseResponseSchema>

export interface ObjectPose {
  /** Row-major object-to-camera rotation, [3, 3]. */
  rotation: Float32Array
  /** Camera-space translation in metres, [3]. */
  translation: Float32Array
  /** Object size in metres, [3]. */
  size: Float32Array
  /** Camera-space keypoints in metres, [96, 3]. */
  keypoints: Float32Array
  /** Corresponding normalized object coordinates, [96, 3]. */
  nocs: Float32Array
  /** Native timing and backend details. */
  stats?: ObjectPoseStats
}

export function encodeObjectPoseRequest(
  {
    modelId,
    image,
    rgb,
    points,
    pixels,
    category,
    bankIndices
  }: z.output<typeof estimateObjectPoseClientParamsSchema>,
  requestId: string,
  buffer?: BufferFromArrayBuffer
): EstimateObjectPoseRequest {
  return {
    type: 'estimateObjectPose',
    requestId,
    modelId,
    ...(image !== undefined && { image: typedArrayToBase64(image, buffer) }),
    ...(rgb !== undefined && { rgb: typedArrayToBase64(rgb, buffer) }),
    points: typedArrayToBase64(points, buffer),
    pixels: typedArrayToBase64(pixels, buffer),
    category,
    ...(bankIndices !== undefined && { bankIndices: typedArrayToBase64(bankIndices, buffer) })
  }
}

export function decodeObjectPoseResponse(
  response: EstimateObjectPoseResponse,
  buffer?: BufferFromBase64
): ObjectPose {
  const decode = (value: string) => new Float32Array(base64ToOwnedBytes(value, 4, buffer).buffer)
  return {
    rotation: decode(response.rotation),
    translation: decode(response.translation),
    size: decode(response.size),
    keypoints: decode(response.keypoints),
    nocs: decode(response.nocs),
    ...(response.stats !== undefined && { stats: response.stats })
  }
}

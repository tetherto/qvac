import { z } from 'zod'
import { base64String } from '@/schemas/base64'
import { ggmlModelConfigShape } from '@/schemas/ggml-model-config'
import { base64ByteLength } from '@/schemas/raw-rgb'
import { trackedRequestSchema } from '@/schemas/request-base'
import {
  base64ToOwnedBytes,
  typedArrayToBase64,
  type BufferFromArrayBuffer,
  type BufferFromBase64
} from '@/utils/encoding'

const RGB_VALUES = 3 * 224 * 224
const POINT_COUNT = 1024
const BANK_ROWS = 12
const KEYPOINT_VALUES = 96 * 3

export const objectPoseConfigSchema = z.object(ggmlModelConfigShape)

const modelId = z.string().min(1).describe('Loaded `ggml-object-pose` model.')
const category = z
  .number()
  .int()
  .min(0)
  .max(9)
  .describe('Zero-based object category in the selected checkpoint.')

function wireTensor(elements: number, scalar: 'float32' | 'int32', description: string) {
  const byteLength = elements * 4
  const encodedLength = Math.ceil(byteLength / 3) * 4
  return base64String()
    .length(encodedLength)
    .refine((value) => base64ByteLength(value) === byteLength, {
      message: `Expected ${byteLength} decoded bytes`
    })
    .describe(`${description} Base64 of ${elements} little-endian ${scalar} values.`)
}

export const estimateObjectPoseClientParamsSchema = z.object({
  modelId,
  rgb: z.instanceof(Float32Array).refine((value) => value.length === RGB_VALUES, {
    message: 'Expected a planar 3x224x224 RGB crop'
  }),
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

export const estimateObjectPoseRequestSchema = z
  .object({
    type: z.literal('estimateObjectPose'),
    modelId,
    rgb: wireTensor(RGB_VALUES, 'float32', 'ImageNet-normalized planar RGB crop [3, 224, 224].'),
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

export const estimateObjectPoseResponseSchema = z.object({
  type: z.literal('estimateObjectPose'),
  rotation: wireTensor(9, 'float32', 'Row-major object-to-camera rotation [3, 3].'),
  translation: wireTensor(3, 'float32', 'Camera-space translation in metres.'),
  size: wireTensor(3, 'float32', 'Object size in metres.'),
  keypoints: wireTensor(KEYPOINT_VALUES, 'float32', 'Camera-space keypoints in metres [96, 3].'),
  nocs: wireTensor(KEYPOINT_VALUES, 'float32', 'Normalized object coordinates [96, 3].')
})

export type ObjectPoseConfig = z.infer<typeof objectPoseConfigSchema>
export type EstimateObjectPoseClientParams = z.input<typeof estimateObjectPoseClientParamsSchema>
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
}

export function encodeObjectPoseRequest(
  { modelId, rgb, points, pixels, category, bankIndices }: EstimateObjectPoseClientParams,
  requestId: string,
  buffer?: BufferFromArrayBuffer
): EstimateObjectPoseRequest {
  return {
    type: 'estimateObjectPose',
    requestId,
    modelId,
    rgb: typedArrayToBase64(rgb, buffer),
    points: typedArrayToBase64(points, buffer),
    pixels: typedArrayToBase64(pixels, buffer),
    category,
    ...(bankIndices === undefined ? {} : { bankIndices: typedArrayToBase64(bankIndices, buffer) })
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
    nocs: decode(response.nocs)
  }
}

import { z } from 'zod'
import { base64String } from '@/schemas/base64'
import { ggmlModelConfigShape } from '@/schemas/ggml-model-config'
import {
  base64ByteLength,
  rawRgbByteLength,
  validateRawRgbDimensions,
  type RawRgbDimensions
} from '@/schemas/raw-rgb'
import { trackedRequestSchema } from '@/schemas/request-base'
import {
  base64ToOwnedBytes,
  typedArrayToBase64,
  type BufferFromArrayBuffer,
  type BufferFromBase64
} from '@/utils/encoding'

const maxSide = 4096
const maxPixels = 1920 * 1080
const pixelLimitMessage = `Image exceeds ${maxPixels} pixels`
// RtmDetMasks.hpp allows 16 bytes per supported pixel for image data and metadata.
const maxEncodedBytes = 16 * maxPixels
// At 1080p, 40 base64 masks leave about 2.8 MiB in a 16 MiB worker reply.
export const defaultMaxInstances = 40
const maxInstances = 100
const cocoClassCount = 80
const side = z.number().int().min(1).max(maxSide)

export const instanceSegmentationConfigSchema = z.object(ggmlModelConfigShape)

const requestFields = {
  modelId: z.string().min(1).describe('Loaded instance segmentation model.'),
  width: side.optional().describe('Raw RGB width in pixels.'),
  height: side.optional().describe('Raw RGB height in pixels.'),
  channels: z.literal(3).optional().describe('Raw RGB channel count.'),
  scoreThreshold: z
    .number()
    .gt(0)
    .lt(1)
    .optional()
    .describe('Confidence threshold. Defaults to 0.05.'),
  maxInstances: z
    .number()
    .int()
    .min(1)
    .max(maxInstances)
    .optional()
    .describe(`Maximum number of detections. Defaults to ${defaultMaxInstances}.`)
}

function validateImage(input: RawRgbDimensions, bytes: number, ctx: z.RefinementCtx) {
  validateRawRgbDimensions(input, ctx)
  const expected = rawRgbByteLength(input)
  if (expected !== undefined && expected > maxPixels * 3) {
    ctx.addIssue({ code: 'custom', path: ['width'], message: pixelLimitMessage })
  }
  if (bytes > maxEncodedBytes || (expected !== undefined && bytes !== expected)) {
    ctx.addIssue({
      code: 'custom',
      path: ['image'],
      message: 'Image byte length is outside the limits or does not match the raw RGB dimensions'
    })
  }
}

export const segmentImageRequestSchema = z
  .strictObject({
    type: z.literal('segmentImage'),
    ...requestFields,
    image: base64String().min(1).describe('JPEG, PNG, or packed RGB bytes encoded as base64.')
  })
  .extend(trackedRequestSchema.shape)
  .superRefine((input, ctx) => validateImage(input, base64ByteLength(input.image), ctx))

export const segmentImageClientParamsSchema = z
  .object({
    ...requestFields,
    image: z.instanceof(Uint8Array).refine((value) => value.byteLength > 0, 'Image cannot be empty')
  })
  .superRefine((input, ctx) => validateImage(input, input.image.byteLength, ctx))

export const instanceSegmentationStatsSchema = z.object({
  totalTime: z.number().nonnegative().optional().describe('Native inference time in milliseconds.'),
  backendId: z.number().int().optional().describe('Native backend ID.'),
  weightBytes: z.number().nonnegative().optional().describe('Allocated model weight bytes.'),
  computeBytes: z.number().nonnegative().optional().describe('Allocated graph compute bytes.')
})

const coordinate = z.number().nonnegative()
const segmentedInstanceSchema = z.object({
  classId: z
    .number()
    .int()
    .min(0)
    .max(cocoClassCount - 1)
    .describe('Zero-based COCO class ID.'),
  score: z.number().min(0).max(1),
  box: z
    .array(coordinate)
    .length(4)
    .describe('Left, top, right, and bottom in the original image, in pixels.')
})

function validateMasks(
  result: {
    width: number
    height: number
    instances: { box: number[]; mask: string | Uint8Array }[]
  },
  ctx: z.RefinementCtx
) {
  const { width, height, instances } = result
  const pixels = width * height
  if (pixels > maxPixels) {
    ctx.addIssue({ code: 'custom', path: ['width'], message: pixelLimitMessage })
  }
  const maskBytes = Math.ceil(pixels / 8)
  for (const [index, { box, mask }] of instances.entries()) {
    const length = typeof mask === 'string' ? base64ByteLength(mask) : mask.byteLength
    if (length !== maskBytes) {
      ctx.addIssue({
        code: 'custom',
        path: ['instances', index, 'mask'],
        message: 'Mask must contain one packed bit per image pixel'
      })
    }
    const [left, top, right, bottom] = box as [number, number, number, number]
    if (left > right || top > bottom || right > width || bottom > height) {
      ctx.addIssue({
        code: 'custom',
        path: ['instances', index, 'box'],
        message: 'Box must be ordered and lie inside the image'
      })
    }
  }
}

function responseWithMask<T extends z.ZodType<string | Uint8Array>>(mask: T) {
  return z.object({
    type: z.literal('segmentImage'),
    width: side,
    height: side,
    instances: z.array(segmentedInstanceSchema.extend({ mask })).max(maxInstances),
    stats: instanceSegmentationStatsSchema.optional()
  })
}

export const segmentImageResponseSchema = responseWithMask(
  base64String().describe('Full-image mask bytes packed row-major, least-significant bit first.')
).superRefine(validateMasks)

// Check native masks before encoding. The RPC transport validates base64 on the wire.
export const segmentImageNativeResultSchema = responseWithMask(
  z.instanceof(Uint8Array)
).superRefine(validateMasks)
export const segmentImageMetadataSchema = responseWithMask(z.string()).superRefine(validateMasks)

export type InstanceSegmentationConfig = z.infer<typeof instanceSegmentationConfigSchema>
export type InstanceSegmentationStats = z.infer<typeof instanceSegmentationStatsSchema>
export type SegmentImageClientParams = z.input<typeof segmentImageClientParamsSchema>
export type SegmentImageRequest = z.infer<typeof segmentImageRequestSchema>
export type SegmentImageResponse = z.infer<typeof segmentImageResponseSchema>

export interface SegmentedInstance {
  classId: number
  score: number
  /** Left, top, right, and bottom in original image pixels. */
  box: Float32Array
  /** Full-image mask packed row-major, least-significant bit first. */
  mask: Uint8Array
}

export interface InstanceSegmentationResult {
  width: number
  height: number
  instances: SegmentedInstance[]
  stats?: InstanceSegmentationStats
}

export function encodeSegmentImageRequest(
  { image, ...fields }: SegmentImageClientParams,
  requestId: string,
  buffer?: BufferFromArrayBuffer
): SegmentImageRequest {
  return { type: 'segmentImage', requestId, ...fields, image: typedArrayToBase64(image, buffer) }
}

export function decodeSegmentImageResult(
  { width, height, instances, stats }: SegmentImageResponse,
  Buffer?: BufferFromBase64
): InstanceSegmentationResult {
  return {
    width,
    height,
    instances: instances.map(({ classId, score, box, mask }) => ({
      classId,
      score,
      box: new Float32Array(box),
      mask: base64ToOwnedBytes(mask, 1, Buffer)
    })),
    ...(stats !== undefined && { stats })
  }
}

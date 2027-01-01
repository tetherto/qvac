import { z } from 'zod'
import { base64String } from '@/schemas/base64'
import { base64ByteLength } from '@/schemas/raw-rgb'
import { trackedRequestSchema } from '@/schemas/request-base'
import { typedArrayToBase64, type BufferFromArrayBuffer } from '@/utils/encoding'

const maxPixels = 67_108_864
const size = z.number().int().positive().max(maxPixels)
const camera = z
  .array(z.number())
  .length(9)
  .refine(
    ([fx, skew, , yx, fy, , zx, zy, scale]) =>
      fx! > 0 && fy! > 0 && skew === 0 && yx === 0 && zx === 0 && zy === 0 && scale === 1,
    'Expected a row-major pinhole camera matrix with positive focal lengths and no skew'
  )
const prompt = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('point'),
    x: z.number().nonnegative(),
    y: z.number().nonnegative()
  }),
  z.strictObject({
    type: z.literal('box'),
    left: z.number(),
    top: z.number(),
    right: z.number(),
    bottom: z.number()
  })
])
const querySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('category'), text: z.string() }),
  z.strictObject({
    kind: z.literal('referring'),
    text: z.string().refine((text) => text.trim().length > 0, 'Referring text cannot be blank')
  }),
  z.strictObject({
    kind: z.literal('visual'),
    prompts: z.array(prompt).min(1).max(100),
    units: z.enum(['norm1000', 'pixel']).optional()
  })
])

const fields = {
  modelId: z.string().min(1),
  query: querySchema,
  rawRgb: z.strictObject({ width: size, height: size, channels: z.literal(3) }).optional(),
  intrinsics: camera.optional(),
  scoreThreshold: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('Minimum text query score. Defaults to 0.35.'),
  topK: z
    .number()
    .int()
    .positive()
    .max(600)
    .optional()
    .describe('Maximum text query results. Defaults to 100.')
}

function validateInput(
  {
    image,
    rawRgb,
    query
  }: {
    image: string | Uint8Array
    rawRgb?: { width: number; height: number } | undefined
    query: Ground3DQuery
  },
  ctx: z.RefinementCtx
) {
  if (rawRgb) {
    const pixels = rawRgb.width * rawRgb.height
    const bytes = typeof image === 'string' ? base64ByteLength(image) : image.byteLength
    if (pixels > maxPixels || bytes !== pixels * 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['image'],
        message: 'Expected three RGB bytes per pixel and at most 67,108,864 pixels'
      })
    }
  }
  if (query.kind !== 'visual') return
  const pixels = query.units === 'pixel'
  const width = pixels ? (rawRgb?.width ?? Infinity) : 1000
  const height = pixels ? (rawRgb?.height ?? Infinity) : 1000
  query.prompts.forEach((p, index) => {
    // The addon checks pixel bounds after decoding JPEG or PNG. Pixel boxes may overhang.
    const valid =
      p.type === 'point'
        ? p.x <= width && p.y <= height
        : p.left < p.right &&
          p.top < p.bottom &&
          p.left < width &&
          p.top < height &&
          p.right > 0 &&
          p.bottom > 0 &&
          (pixels || (p.left >= 0 && p.top >= 0 && p.right <= width && p.bottom <= height))
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        path: ['query', 'prompts', index],
        message: 'Invalid visual prompt coordinates'
      })
    }
  })
}

export const ground3DRequestSchema = z
  .strictObject({
    type: z.literal('ground3D'),
    ...fields,
    image: base64String().min(1).describe('Base64 JPEG, PNG or packed RGB bytes.'),
    ...trackedRequestSchema.shape
  })
  .superRefine(validateInput)

export const ground3DClientParamsSchema = z
  .strictObject({
    ...fields,
    image: z.instanceof(Uint8Array).refine((image) => image.byteLength > 0, 'Image cannot be empty')
  })
  .superRefine(validateInput)

const detection = z
  .object({
    score: z.number().min(0).max(1),
    promptIndex: z.number().int().min(0).max(99).optional(),
    box2d: z
      .array(z.number())
      .length(4)
      .refine(([x1, y1, x2, y2]) => x1! <= x2! && y1! <= y2!, 'Expected ordered box coordinates'),
    center: z.array(z.number()).length(3).optional(),
    dimensions: z.array(z.number().positive()).length(3).optional(),
    rotation: z.array(z.number()).length(9).optional(),
    rpy: z.array(z.number()).length(3).optional(),
    corners: z.array(z.number()).length(24).optional()
  })
  .refine((d) => {
    const box = [d.center, d.dimensions, d.rotation, d.rpy, d.corners]
    return (
      box.every((v) => v !== undefined) ||
      (d.promptIndex !== undefined && box.every((v) => v === undefined))
    )
  }, 'Only a visual detection may omit the entire 3D box')

export const ground3DStatsSchema = z.object({
  totalTime: z.number().optional().describe('Native inference time in milliseconds.'),
  backendId: z
    .number()
    .int()
    .optional()
    .describe('Native backend ID: CPU=0, Metal=1, CUDA=2, Vulkan=3, OpenCL=4, other=99.'),
  promptTokens: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Tokens in the prompt, image tokens included.'),
  imageReused: z
    .boolean()
    .optional()
    .describe("Whether the call reused the previous call's encoded image."),
  keptImageBytes: z
    .number()
    .nonnegative()
    .optional()
    .describe('Host memory holding the last encoded image for reuse.'),
  headWeightBytes: z
    .number()
    .nonnegative()
    .optional()
    .describe('Allocated weight bytes of the detection head.')
})

export const ground3DResponseSchema = z
  .object({
    type: z.literal('ground3D'),
    width: size,
    height: size,
    intrinsics: camera,
    intrinsicsSource: z.enum(['input', 'predicted']),
    detections: z.array(detection).max(600),
    stats: ground3DStatsSchema.optional()
  })
  .refine((r) => r.width * r.height <= maxPixels, 'Image exceeds 67,108,864 pixels')

export type Ground3DQuery = z.infer<typeof querySchema>
export type Ground3DPrompt = z.infer<typeof prompt>
export type Ground3DDetection = z.infer<typeof detection>
export type Ground3DStats = z.infer<typeof ground3DStatsSchema>
export type Ground3DClientParams = z.input<typeof ground3DClientParamsSchema>
export type Ground3DRequest = z.infer<typeof ground3DRequestSchema>
export type Ground3DResponse = z.infer<typeof ground3DResponseSchema>
export type Ground3DResult = Omit<Ground3DResponse, 'type'>

export function encodeGround3DRequest(
  { image, ...params }: Ground3DClientParams,
  requestId: string,
  buffer?: BufferFromArrayBuffer
): Ground3DRequest {
  return { type: 'ground3D', requestId, ...params, image: typedArrayToBase64(image, buffer) }
}

export function ground3DResponseFor({
  query,
  rawRgb,
  intrinsics,
  topK
}: Ground3DClientParams | Ground3DRequest) {
  return ground3DResponseSchema.refine((result) => {
    if (
      result.intrinsicsSource !== (intrinsics ? 'input' : 'predicted') ||
      (rawRgb && (rawRgb.width !== result.width || rawRgb.height !== result.height))
    ) {
      return false
    }
    const { detections } = result
    if (query.kind === 'visual') {
      let previous = -1
      for (const { promptIndex } of detections) {
        if (
          promptIndex === undefined ||
          promptIndex <= previous ||
          promptIndex >= query.prompts.length
        ) {
          return false
        }
        previous = promptIndex
      }
      return true
    }
    return (
      detections.length <= (topK ?? 100) &&
      detections.every(
        (d, i) => d.promptIndex === undefined && (i === 0 || d.score <= detections[i - 1]!.score)
      )
    )
  }, 'Detections or camera do not match the grounding request')
}

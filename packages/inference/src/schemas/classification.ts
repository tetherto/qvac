import { z } from 'zod'
import { trackedRequestSchema } from '@/schemas/request-base'

export const classificationConfigSchema = z.strictObject({
  modelPath: z
    .string()
    .optional()
    .describe(
      'Absolute path to the GGUF weights file. Defaults to the bundled model inside @qvac/classification-ggml.'
    ),
  topK: z
    .number()
    .int()
    .optional()
    .describe('Limit returned results to the top-K classes. Default: all classes.'),
  nativeLogger: z
    .boolean()
    .optional()
    .describe('Forward native C++ log lines through the engine logger. Off by default.')
})

export const classifyParamsSchema = z.strictObject({
  modelId: z.string(),
  /** JPEG or PNG buffer encoded as base64, or raw RGB bytes. */
  image: z.string(),
  topK: z.number().int().optional(),
  /** Raw RGB image width (required for raw bytes). */
  width: z.number().int().optional(),
  /** Raw RGB image height (required for raw bytes). */
  height: z.number().int().optional(),
  /** Channel count — must be 3 for raw RGB. */
  channels: z.literal(3).optional()
})

export const classifyRequestSchema = classifyParamsSchema
  .extend({
    type: z.literal('classify')
  })
  .extend(trackedRequestSchema.shape)

export const classificationResultSchema = z.object({
  label: z.string(),
  confidence: z.number()
})

export const classifyResponseSchema = z.object({
  type: z.literal('classify'),
  requestId: z.string().optional().describe('Identity of the request, on the terminal frame.'),
  results: z.array(classificationResultSchema),
  done: z.boolean().optional()
})

export type ClassificationConfig = z.infer<typeof classificationConfigSchema>
export type ClassifyParams = z.infer<typeof classifyParamsSchema>
export type ClassifyRequest = z.infer<typeof classifyRequestSchema>
export type ClassificationResult = z.infer<typeof classificationResultSchema>
export type ClassifyResponse = z.infer<typeof classifyResponseSchema>

export interface ClassifyClientParams {
  modelId: string
  /** JPEG or PNG buffer. */
  image: Uint8Array
  topK?: number
  /** Raw RGB image width (required for raw bytes). */
  width?: number
  /** Raw RGB image height (required for raw bytes). */
  height?: number
  /** Channel count — must be 3 for raw RGB. */
  channels?: 3
}

import { z } from 'zod'

const sourceShape = {
  url: z.string().describe('Where the file is.'),
  retries: z.number().default(3).describe('How many times to try again.'),
}

export const sourceSchema = z.object(sourceShape)

const textConfigSchema = z.object({ size: z.number().optional().describe('Tokens of context.') })
const imageConfigSchema = z.object({ steps: z.number().default(20).describe('Steps of the image.') })

export const openSchema = z.discriminatedUnion('engine', [
  z.object({ engine: z.enum(['text', 'chat']), source: sourceSchema, config: textConfigSchema.optional() }),
  z.object({ engine: z.literal('image'), source: sourceSchema, config: imageConfigSchema.optional() }),
])

export const settingsSchema = z.object({
  device: z.enum(['cpu', 'gpu']).default('gpu').describe('Where it runs.'),
  config: textConfigSchema.extend({ seed: z.number().optional().describe('Repeats a result.') }),
})

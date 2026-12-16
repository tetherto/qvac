import type { LogLevel } from '@qvac/logging'
import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'

const logLevelValues: LogLevel[] = ['error', 'warn', 'info', 'debug', 'off'] as const
export const logLevelSchema = z.enum(logLevelValues)

const loggingParamsSchema = z.strictObject({
  id: z.string()
})

export const loggingStreamRequestSchema = loggingParamsSchema
  .extend({
    type: z.literal('loggingStream')
  })
  .extend(sessionScopedRequestSchema.shape)

export const loggingStreamResponseSchema = z.object({
  type: z.literal('loggingStream'),
  id: z.string(),
  level: logLevelSchema,
  namespace: z.string(),
  message: z.string(),
  timestamp: z.number()
})

export type LoggingParams = z.infer<typeof loggingParamsSchema>
export type LoggingStreamRequest = z.infer<typeof loggingStreamRequestSchema>
export type LoggingStreamResponse = z.infer<typeof loggingStreamResponseSchema>

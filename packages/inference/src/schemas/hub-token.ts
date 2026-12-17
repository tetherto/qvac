import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'

export const setHuggingFaceTokenRequestSchema = z
  .strictObject({
    type: z.literal('setHuggingFaceToken'),
    token: z
      .string()
      // Printable ASCII without spaces: the token becomes an HTTP header value.
      .regex(/^[\x21-\x7e]+$/)
      .max(512)
      .nullish()
      .describe(
        'Hugging Face access token for gated and private repositories; `null` or no token clears it. ' +
          'Replaces the token set before.'
      )
  })
  .extend(sessionScopedRequestSchema.shape)

export const setHuggingFaceTokenResponseSchema = z.object({
  type: z.literal('setHuggingFaceToken'),
  tokenSet: z.boolean().describe('Whether the runtime holds a token after the call.')
})

export type SetHuggingFaceTokenRequest = z.infer<typeof setHuggingFaceTokenRequestSchema>
export type SetHuggingFaceTokenResponse = z.infer<typeof setHuggingFaceTokenResponseSchema>

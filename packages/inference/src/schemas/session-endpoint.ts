import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'
import { sessionGrantSchema } from '@/schemas/session-grants'
import { sessionLimitsSchema } from '@/schemas/session'

export const mintSessionTokenRequestSchema = z
  .strictObject({
    type: z.literal('mintSessionToken'),
    name: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe('Human-readable label of the session the token opens, for logs and diagnostics.'),
    grant: sessionGrantSchema.describe(
      'Permissions of the session the token opens, in the form `openSession` takes. Required: a ' +
        'token never opens an unrestricted session. An empty list allows only operations that ' +
        'need no permission.'
    ),
    limits: sessionLimitsSchema
      .optional()
      .describe('Limits on the requests of the session the token opens. Unlimited when omitted.')
  })
  .extend(sessionScopedRequestSchema.shape)

export const mintSessionTokenResponseSchema = z.object({
  type: z.literal('mintSessionToken'),
  descriptor: z
    .string()
    .describe(
      'What a caller passes to `connectSession`: the address of the runtime and the token. ' +
        'Hand it to the caller over a channel only the caller reads.'
    ),
  sessionId: z
    .string()
    .describe('Identifier the session gets once a caller connects with the token.'),
  runtimeId: z.string().describe('Identifier of this start of the runtime.'),
  expiresAt: z
    .number()
    .describe('Unix time in milliseconds after which the token no longer opens a session.')
})

export type MintSessionTokenRequest = z.infer<typeof mintSessionTokenRequestSchema>
export type MintSessionTokenResponse = z.infer<typeof mintSessionTokenResponseSchema>

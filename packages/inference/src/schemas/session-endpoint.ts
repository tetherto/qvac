import { z } from 'zod'
import { sessionScopedRequestSchema } from '@/schemas/request-base'
import { sessionGrantSchema } from '@/schemas/session-grants'

export const mintSessionTokenRequestSchema = z
  .object({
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
    )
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
  tokenId: z.string().describe('Identifier of the token for logs. It does not open a session.'),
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

/** What `mintSessionToken` takes: the session a redeemed token opens. */
export interface SessionTokenOptions {
  /** Label of the session in runtime logs. */
  name?: string | undefined
  /** Permissions of the session, as `openSession` takes them. */
  grant: readonly string[]
}

/** What `mintSessionToken` returns to the runtime owner. */
export interface SessionAccess {
  /** Pass this to `connectSession` in the caller process. */
  descriptor: string
  tokenId: string
  /** The id the session gets once the caller connects. */
  sessionId: string
  runtimeId: string
  expiresAt: number
}

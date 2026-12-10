import type { MintSessionTokenRequest, MintSessionTokenResponse } from '@/schemas/session-endpoint'
import { encodeSessionDescriptor } from '@/endpoint/protocol'
import { listenForSessions } from '@/runtime/session-endpoint'
import { getRuntimeId } from '@/runtime/runtime-id'
import { issueSessionToken } from '@/runtime/session-tokens'

/**
 * Issues a token for one session and returns the descriptor a caller connects
 * with. The first mint starts the listener, so a runtime that never mints never
 * listens.
 */
export async function handleMintSessionToken(
  request: MintSessionTokenRequest
): Promise<MintSessionTokenResponse> {
  // The listener starts first: a token issued before a listener that fails to
  // start would stay redeemable for nothing.
  const address = await listenForSessions()
  const issued = issueSessionToken({
    name: request.name,
    grant: request.grant,
    limits: request.limits
  })
  const runtimeId = getRuntimeId()
  return {
    type: 'mintSessionToken',
    descriptor: encodeSessionDescriptor({ address, token: issued.token, runtimeId }),
    sessionId: issued.sessionId,
    runtimeId,
    expiresAt: issued.expiresAt
  }
}

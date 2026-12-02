import type { MintSessionTokenRequest, MintSessionTokenResponse } from '@/schemas/session-endpoint'
import { SessionEndpointUnavailableError } from '@/errors/index'
import { encodeSessionDescriptor } from '@/endpoint/protocol'
import { getRuntimeId } from '@/runtime/runtime-id'
import { getSessionEndpoint } from '@/runtime/session-endpoint'
import { discardSessionToken, issueSessionToken } from '@/runtime/session-tokens'

/**
 * Issues a token for one session and returns the descriptor a caller connects
 * with. The first mint starts the listener, so a runtime that never mints never
 * listens.
 */
export async function handleMintSessionToken(
  request: MintSessionTokenRequest
): Promise<MintSessionTokenResponse> {
  const endpoint = getSessionEndpoint()
  if (!endpoint) {
    throw new SessionEndpointUnavailableError('this runtime host did not enable a session endpoint')
  }
  // The grant is checked before the listener starts, so a bad grant opens no socket.
  const issued = issueSessionToken({ name: request.name, grant: request.grant })
  let address: string
  try {
    address = await endpoint.listen()
  } catch (error) {
    discardSessionToken(issued.token)
    throw error
  }
  const runtimeId = getRuntimeId()
  return {
    type: 'mintSessionToken',
    descriptor: encodeSessionDescriptor({ address, token: issued.token, runtimeId }),
    tokenId: issued.id,
    sessionId: issued.sessionId,
    runtimeId,
    expiresAt: issued.expiresAt
  }
}

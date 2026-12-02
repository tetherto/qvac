// The host side of the session endpoint, for a process that runs the engine:
// the wire framing, the listener, and minting. Bare only: it loads the engine
// and the native pipe module. `index.ts` does not import it, so a host that
// accepts no connections loads none of it.

import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import type { SessionAccess, SessionTokenOptions } from '@/schemas/session-endpoint'

export { serveRequest, type Caller, type ServeOptions } from '@/endpoint/serve'
export {
  enableSessionEndpoint,
  HELLO_TIMEOUT_MS,
  MAX_ENDPOINT_CONNECTIONS
} from '@/endpoint/listen'
export { SESSION_TOKEN_REDEEM_WINDOW_MS } from '@/runtime/session-tokens'
export { getRuntimeId } from '@/runtime/runtime-id'
export type { SessionAccess, SessionTokenOptions }

/**
 * Issues a token that opens one session with `options.grant` on the runtime in
 * this process, and returns the descriptor a caller in another process passes
 * to its connect function. Call `enableSessionEndpoint()` first.
 *
 * A token opens one session, once, and stops working 60 seconds after it is
 * minted or when the runtime closes.
 *
 * @throws {SessionEndpointUnavailableError} When no endpoint is enabled or the
 *   listener cannot start.
 * @throws {SessionGrantInvalidError} When the grant names a permission the
 *   runtime does not have.
 */
export async function mintSessionToken(options: SessionTokenOptions): Promise<SessionAccess> {
  const response = await send({
    type: 'mintSessionToken',
    grant: [...options.grant],
    ...(options.name !== undefined && { name: options.name })
  })
  if (response.type !== 'mintSessionToken') throw new InvalidResponseError('mintSessionToken')
  const { descriptor, tokenId, sessionId, runtimeId, expiresAt } = response
  return { descriptor, tokenId, sessionId, runtimeId, expiresAt }
}

import type { OpenSessionRequest } from '@/schemas/index'
import type { SessionAccess, SessionTokenOptions } from '@/schemas/session-endpoint'
import * as operations from '@/api/index'
import { createVectorIndexClient } from '@/api/vector-index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { createSessionHandle, type OpenSessionOptions, type SessionHandle } from '@/session/handle'
import { createSessionRecord } from '@/session/record'

/** A caller session on the runtime this process hosts. See `SessionHandle`. */
export type QvacSession = SessionHandle<typeof operations>

/**
 * Opens a caller session on the runtime this process hosts and returns its
 * handle at once. The `openSession` request runs in the background; calls made
 * on the handle wait for it, so the handle is usable immediately.
 *
 * The runtime limits the handle's calls to `grant`. Code in the same process
 * that calls the module-level functions instead of the handle runs as the
 * owner, so a handle limits only the code that uses nothing but the handle. A
 * session that another process connects to is limited by the runtime itself;
 * see `mintSessionToken`.
 *
 * @param options - `name` labels the session in runtime logs; `grant` limits
 *   the session to the listed permissions.
 * @returns The session handle.
 * @throws {SessionGrantInvalidError} Through `session.opened` and every call,
 *   when the grant names a permission the runtime does not have.
 *
 * @example
 * ```typescript
 * const session = openSession({ name: 'summariser', grant: ['completion/completionStream'] })
 * const run = session.completion({ modelId, history })
 * await session.loadModel({ modelSrc }) // CapabilityNotGrantedError
 * await session.close()
 * ```
 */
export function openSession(options: OpenSessionOptions = {}): QvacSession {
  const sessionId = generateRandomRequestId()
  const name = options.name
  const grant = options.grant ? [...options.grant] : undefined
  const opened = sendOpenSession({
    type: 'openSession',
    sessionId,
    ...(name && { name }),
    ...(grant && { grant })
  })
  // Later calls surface the failure themselves; an unobserved rejection here
  // must not crash the host.
  opened.catch(() => {})
  return createSessionHandle({
    record: createSessionRecord(sessionId, opened),
    name,
    grant,
    operations,
    send,
    createVectorIndexClient
  })
}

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

async function sendOpenSession(request: OpenSessionRequest): Promise<void> {
  const response = await send(request)
  if (response.type !== 'openSession') throw new InvalidResponseError('openSession')
}

import type { RPCOptions, SessionLimits } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidResponseError } from '@/utils/errors-client'

export interface SessionTokenOptions {
  /** Label of the session in worker logs. */
  name?: string
  /**
   * Permissions of the session, as `openSession` takes them. Required: a token
   * never opens an unrestricted session. An empty list allows only operations
   * that need no permission.
   */
  grant: readonly string[]
  /**
   * How many of the session's requests may be active and waiting at once.
   * Unlimited when omitted.
   */
  limits?: SessionLimits
}

/** What the owner hands to the caller process. */
export interface SessionAccess {
  /** Pass this to `connectSession` in the caller process. It holds the token. */
  descriptor: string
  /** The id the session gets once the caller connects. */
  sessionId: string
  runtimeId: string
  /** Unix time in milliseconds after which the descriptor no longer opens a session. */
  expiresAt: number
}

/**
 * Issues a descriptor that lets one other process of the same user use this
 * process's runtime as one session, limited to `grant`, without starting a
 * worker of its own. The descriptor works once, within 60 seconds. The first
 * call makes the worker listen on a Unix domain socket, or a named pipe on
 * Windows, that only the current user can connect to. Only the owner may call
 * it; a session handle has no `mintSessionToken`.
 *
 * @param options - `grant` sets what the session may call; `limits` caps how
 *   many of its requests may be active and queued at once; `name` labels it in
 *   logs.
 * @returns The descriptor and the id the session will have.
 * @throws {SessionGrantInvalidError} When the grant names a permission the
 *   worker does not have.
 * @throws {SessionEndpointUnavailableError} On iOS and Android, where only
 *   the owner app can reach the runtime, in a browser, which cannot listen on a
 *   socket, or when the worker cannot listen.
 *
 * @example
 * ```typescript
 * const { descriptor } = await mintSessionToken({
 *   grant: capabilityPermissions(CAPABILITY_CONTRACTS.embedding)
 * })
 * // Hand `descriptor` to the other process over a channel only it reads,
 * // such as its standard input; it calls connectSession(descriptor).
 * ```
 */
export async function mintSessionToken(
  options: SessionTokenOptions,
  rpcOptions?: RPCOptions
): Promise<SessionAccess> {
  const response = await send(
    {
      type: 'mintSessionToken',
      grant: [...options.grant],
      ...(options.name && { name: options.name }),
      ...(options.limits && { limits: { ...options.limits } })
    },
    rpcOptions
  )
  if (response.type !== 'mintSessionToken') {
    throw new InvalidResponseError('mintSessionToken')
  }
  return {
    descriptor: response.descriptor,
    sessionId: response.sessionId,
    runtimeId: response.runtimeId,
    expiresAt: response.expiresAt
  }
}

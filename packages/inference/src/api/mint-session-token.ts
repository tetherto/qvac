import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import type { SessionLimits } from '@/schemas/session'

export interface SessionTokenOptions {
  /** Label of the session in runtime logs. */
  name?: string
  /**
   * Permissions of the session, as `openSession` takes them. Required: a token
   * never opens an unrestricted session. An empty list allows only operations
   * that need no permission.
   */
  grant: readonly string[]
  /** Limits on the session's requests. Unlimited when omitted. */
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
 * runtime as one session, limited to `grant`, without starting a runtime of
 * its own. The descriptor works once, within 60 seconds. The first call
 * starts the runtime's listener: a Unix domain socket, or a named pipe on
 * Windows, that only the current user can connect to.
 *
 * @param options - `grant` sets what the session may call; `limits` caps how
 *   many of its requests may be active and queued at once; `name` labels it in
 *   logs.
 * @returns The descriptor and the id the session will have.
 * @throws {SessionGrantInvalidError} When the grant names a permission the
 *   runtime does not have.
 * @throws {SessionEndpointUnavailableError} On iOS and Android, where only
 *   the owner app can reach the runtime, or when the listener cannot start.
 *
 * @example
 * const { descriptor } = await mintSessionToken({
 *   grant: capabilityPermissions(CAPABILITY_CONTRACTS.embedding)
 * })
 * // Hand `descriptor` to the other process over a channel only it reads.
 */
export async function mintSessionToken(options: SessionTokenOptions): Promise<SessionAccess> {
  const response = await send({
    type: 'mintSessionToken',
    grant: [...options.grant],
    ...(options.name && { name: options.name }),
    ...(options.limits && { limits: { ...options.limits } })
  })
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

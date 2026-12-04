import type { GetSessionUsageResponse, RPCOptions } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidResponseError } from '@/utils/errors-client'

export type SessionUsageReport = Omit<GetSessionUsageResponse, 'type'>

/**
 * Reports what the owner and each open session are using: their queued and
 * active requests and the models they hold a lease on. The report has ids,
 * kinds, counts and times, and no request input or output. `sharedResources`
 * says what the worker cannot divide by session, such as the memory of a model
 * several sessions use. Only the owner may call it; a session handle has no
 * `getSessionUsage`.
 *
 * @returns One entry for the owner and one per open session.
 * @throws {InvalidResponseError} If the worker returns a different response type.
 *
 * @example
 * ```typescript
 * const { sessions } = await getSessionUsage()
 * for (const session of sessions) {
 *   console.log(session.sessionId, session.activeRequests, session.queuedRequests)
 * }
 * ```
 */
export async function getSessionUsage(options?: RPCOptions): Promise<SessionUsageReport> {
  const response = await send({ type: 'getSessionUsage' }, options)
  if (response.type !== 'getSessionUsage') {
    throw new InvalidResponseError('getSessionUsage')
  }
  return { sessions: response.sessions, sharedResources: response.sharedResources }
}

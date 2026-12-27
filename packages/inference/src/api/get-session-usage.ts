import type { GetSessionUsageResponse } from '@/schemas/index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'

export type SessionUsageReport = Omit<GetSessionUsageResponse, 'type'>

/**
 * Reports what the owner and each open session are using: their queued and
 * active requests and the models they hold a lease on. The report has ids,
 * kinds, counts and times, and no request input or output. `sharedResources`
 * says what the runtime cannot divide by session, such as the memory of a
 * model several sessions use. Only the owner may call it.
 *
 * @example
 * const { sessions } = await getSessionUsage()
 * for (const session of sessions) {
 *   console.log(session.sessionId, session.activeRequests, session.queuedRequests)
 * }
 */
export async function getSessionUsage(): Promise<SessionUsageReport> {
  const response = await send({ type: 'getSessionUsage' })
  if (response.type !== 'getSessionUsage') {
    throw new InvalidResponseError('getSessionUsage')
  }
  return { sessions: response.sessions, sharedResources: response.sharedResources }
}

import type {
  GetSessionUsageRequest,
  GetSessionUsageResponse,
  SessionUsage
} from '@/schemas/session-usage'
import { getRequestRegistry } from '@/runtime/request-context'
import { getModelEntry, getModelIdsLeasedBy } from '@/runtime/model-registry'
import { listClosingSessions, listSessions, type SessionEntry } from '@/runtime/session-registry'
import { OWNER_SESSION_ID } from '@/runtime/session-id'

const SHARED_RESOURCES =
  'Memory and compute of a loaded model are shared by every session that holds a lease on it, ' +
  'and native work runs in one process, so the runtime does not divide memory, compute or ' +
  'device time by session. Requests and leases are counted per session.'

/**
 * Reports, for the owner and each open or closing session, its requests and
 * the models it holds a lease on. It reports ids, kinds, counts and times
 * only: no request input, no output and no grant.
 */
export function handleGetSessionUsage(_request: GetSessionUsageRequest): GetSessionUsageResponse {
  const sessions: SessionUsage[] = [
    usageOf(OWNER_SESSION_ID),
    ...listSessions().map((session) => sessionUsage(session, false)),
    ...listClosingSessions().map((session) => sessionUsage(session, true))
  ]
  return { type: 'getSessionUsage', sessions, sharedResources: SHARED_RESOURCES }
}

function sessionUsage(session: SessionEntry, closing: boolean): SessionUsage {
  return {
    ...usageOf(session.id),
    ...(session.name !== undefined && { name: session.name }),
    openedAt: session.openedAt.getTime(),
    ...(session.limits && { limits: { ...session.limits } }),
    ...(closing && { closing: true as const })
  }
}

function usageOf(sessionId: string): SessionUsage {
  const requests = getRequestRegistry()
    .sessionRequests(sessionId)
    .map((request) => ({
      requestId: request.requestId,
      kind: request.kind,
      ...(request.modelId !== undefined && { modelId: request.modelId }),
      state: request.state,
      since: request.since
    }))
  const models = getModelIdsLeasedBy(sessionId).map((modelId) => ({
    modelId,
    leases: getModelEntry(modelId)?.leases.size ?? 0
  }))
  return {
    sessionId,
    activeRequests: requests.filter((request) => request.state === 'active').length,
    queuedRequests: requests.filter((request) => request.state === 'queued').length,
    requests,
    models
  }
}

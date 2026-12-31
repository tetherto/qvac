import type {
  OpenSessionRequest,
  OpenSessionResponse,
  CloseSessionRequest,
  CloseSessionResponse
} from '@/schemas/session'
import { openSession, closeSession, finishSessionClose } from '@/runtime/session-registry'
import { assertSessionGrantValid } from '@/runtime/session-grants'
import { getRequestRegistry } from '@/runtime/request-context'
import { getModelIdsLeasedBy } from '@/runtime/model-registry'
import { disposeSessionVectorIndexes } from '@/runtime/vector-index-registry'
import { deleteSessionKvCacheState } from '@/plugins/builtin/llamacpp-completion/ops/kv-cache-session'
import { unloadModel } from '@/plugins/ops/unload-model'
import { getEngineLogger } from '@/logging/index'

const logger = getEngineLogger()

export function handleOpenSession(request: OpenSessionRequest): OpenSessionResponse {
  if (request.grant) assertSessionGrantValid(request.sessionId, request.grant)
  const entry = openSession(request.sessionId, request.name, request.grant, request.limits)
  return { type: 'openSession', success: true, sessionId: entry.id }
}

/**
 * Closing a session cancels its requests, waits for them to leave the
 * registry, then disposes the vector indexes it opened and releases every
 * model lease it holds. A model whose last lease was released is unloaded.
 * The KV caches of a session with a grant are deleted last, so a model that
 * writes a conversation out while it unloads does not leave a file behind.
 * The session record is removed first so a
 * call racing the close is refused at dispatch instead of starting work on a
 * session that is going away. Its id is not reusable until the close returns.
 */
export async function handleCloseSession(
  request: CloseSessionRequest
): Promise<CloseSessionResponse> {
  const { sessionId } = request
  closeSession(sessionId)
  try {
    const cancelled = await getRequestRegistry().drainSession(sessionId, 'sessionClosed')
    await disposeSessionVectorIndexes(sessionId)

    const releasedModels = getModelIdsLeasedBy(sessionId)
    for (const modelId of releasedModels) {
      try {
        await unloadModel({ modelId, sessionId })
      } catch (error) {
        logger.error(`Error releasing model ${modelId} for session ${sessionId}:`, error)
      }
    }

    return { type: 'closeSession', success: true, sessionId, cancelled, releasedModels }
  } finally {
    await deleteSessionKvCacheState(sessionId)
    finishSessionClose(sessionId)
  }
}

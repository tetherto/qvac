import type { CloseSessionResponse, SessionLimits } from '@/schemas/index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { isModelLoaded } from '@/runtime/model-registry'
import { stopLoggingStreamForModel } from '@/api/logging-stream-registry'
import { closeSessionHandle, createSessionHandleRecord } from '@/utils/session-handle'
import {
  endInProcessSession,
  trackInProcessSession,
  untrackInProcessSession
} from '@/runtime/in-process-sessions'

export interface OpenSessionOptions {
  /** Label for runtime logs and diagnostics. */
  name?: string
  /**
   * Permissions the session may use, one per operation, such as
   * `transcription/transcribe` or `runtime/loadModel`. Omitted: the session is
   * unrestricted. The runtime refuses an operation outside the grant with
   * `CapabilityNotGrantedError`.
   */
  grant?: readonly string[]
  /** How many of the session's requests may be active and waiting at once. */
  limits?: SessionLimits
}

export type SessionCloseReport = Omit<CloseSessionResponse, 'type' | 'success'>

/**
 * A session on the runtime this process owns. Pass `sessionId` in the
 * `rpcOptions` of a call to run the call as the session.
 */
export interface InProcessSession {
  readonly sessionId: string
  /**
   * Cancels the session's requests, disposes the vector indexes it opened and
   * releases its model leases. A model no other session or the owner holds is
   * unloaded.
   *
   * @throws {SessionInvalidatedError} When the session was already closed
   *   (`closed`) or the runtime was closed since (`shutdown`). Nothing is sent
   *   then, so a closed runtime is not started again.
   */
  close(): Promise<SessionCloseReport>
}

/**
 * Opens a session on the runtime this process owns. A call made with the
 * session's id in its `rpcOptions` runs as the session: `cancel` reaches only
 * the session's requests, `loadModel` takes a lease that `unloadModel` and
 * `close()` release, and the grant and limits apply.
 *
 * @throws {SessionGrantInvalidError} When the grant names a permission the
 *   runtime does not have.
 *
 * @example
 * const session = await openSession({ name: 'chat-assistant' })
 * const modelId = await loadModel({ modelSrc, modelType: 'llm' }, { sessionId: session.sessionId })
 * const run = completion({ modelId, history, rpcOptions: { sessionId: session.sessionId } })
 * await run.text
 * await session.close() // releases the lease; the model unloads unless another holder remains
 */
export async function openSession(options: OpenSessionOptions = {}): Promise<InProcessSession> {
  const sessionId = generateRandomRequestId()
  const record = createSessionHandleRecord(sessionId, Promise.resolve())
  // Tracked before the open is sent, so an engine close() during the open ends
  // this handle too, and its close() is refused instead of starting a runtime.
  trackInProcessSession(record)
  try {
    const response = await send({
      type: 'openSession',
      sessionId,
      ...(options.name !== undefined && { name: options.name }),
      ...(options.grant && { grant: [...options.grant] }),
      ...(options.limits && { limits: { ...options.limits } })
    })
    if (response.type !== 'openSession') throw new InvalidResponseError('openSession')
  } catch (error) {
    untrackInProcessSession(record)
    throw error
  }
  return {
    sessionId,
    async close() {
      const closed = await closeSessionHandle(record, {
        send: (request) => send(request),
        end: endInProcessSession
      })
      // A released model another holder keeps stays loaded and keeps its log stream.
      for (const modelId of closed.releasedModels ?? []) {
        if (!isModelLoaded(modelId)) stopLoggingStreamForModel(modelId)
      }
      return {
        sessionId: closed.sessionId,
        cancelled: closed.cancelled,
        releasedModels: closed.releasedModels
      }
    }
  }
}

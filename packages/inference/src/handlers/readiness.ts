import type {
  GetReadinessRequest,
  GetReadinessResponse,
  WatchReadinessRequest,
  WatchReadinessResponse
} from '@/schemas/index'
import type { StreamHandlerContext } from '@/handlers/types'
import { getReadinessSnapshot } from '@/runtime/readiness'
import { onReadinessChange, onReadinessClose } from '@/runtime/readiness-events'
import { readinessForSession } from '@/runtime/session-grants'
import { isOwnerSession, isSessionOpen, onSessionClose } from '@/runtime/session-registry'
import { resolveSessionId } from '@/runtime/session-id'

export function handleGetReadiness(request?: GetReadinessRequest): GetReadinessResponse {
  return {
    type: 'getReadiness',
    readiness: readinessForSession(getReadinessSnapshot(), request?.sessionId)
  }
}

export async function* handleWatchReadiness(
  request: WatchReadinessRequest,
  context: StreamHandlerContext = {}
): AsyncGenerator<WatchReadinessResponse> {
  const { signal } = context
  if (signal?.aborted) return
  // A watch is not a registered request, so the session close that drains
  // requests would not reach it; it ends on its own close listener.
  const sessionId = resolveSessionId(request)
  const scoped = !isOwnerSession(sessionId)
  if (scoped && !isSessionOpen(sessionId)) return

  let changed = false
  let stopped = false
  let pendingResolve: (() => void) | null = null
  const wake = () => {
    const resolve = pendingResolve
    pendingResolve = null
    resolve?.()
  }
  const stop = () => {
    stopped = true
    wake()
  }

  const removeChangeListener = onReadinessChange(() => {
    changed = true
    wake()
  })
  const removeRuntimeCloseListener = onReadinessClose(stop)
  const removeSessionCloseListener = scoped ? onSessionClose(sessionId, stop) : undefined
  signal?.addEventListener('abort', stop, { once: true })

  try {
    const first = readinessForSession(getReadinessSnapshot(), sessionId)
    let lastSent = JSON.stringify(first)
    yield { type: 'watchReadiness', readiness: first }
    while (true) {
      if (stopped || signal?.aborted) return
      if (changed) {
        changed = false
        const readiness = readinessForSession(getReadinessSnapshot(), sessionId)
        // A model's registration and the end of its load are separate
        // changes that can leave the reported state the same, and a change
        // outside a session's grant leaves its filtered state the same.
        const serialized = JSON.stringify(readiness)
        if (serialized === lastSent) continue
        lastSent = serialized
        yield { type: 'watchReadiness', readiness }
        continue
      }
      await new Promise<void>((resolve) => {
        pendingResolve = resolve
      })
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    removeChangeListener()
    removeRuntimeCloseListener()
    removeSessionCloseListener?.()
  }
}

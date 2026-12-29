import type {
  AbortableRPCOptions,
  GetReadinessRequest,
  Readiness,
  ReadinessReason,
  RPCOptions,
  WatchReadinessRequest
} from '@qvac/inference/surface'
import { send, stream } from '@/client/rpc/rpc-client'
import { recoversAfter } from '@/client/recovery'
import { InvalidResponseError } from '@/utils/errors-client'
import { SDK_CLIENT_ERROR_CODES } from '@/schemas/sdk-errors-client'
import { SDK_SERVER_ERROR_CODES } from '@/schemas/sdk-errors-server'

/**
 * Report whether the runtime, each capability contract and each model is
 * ready to run work.
 *
 * `getRuntimeCapabilities` lists the contracts plugins declare. Here a
 * capability is `ready` only while the runtime is `active` and a loaded model
 * provides it, which means its native addon, model files and device resources
 * were prepared. A capability that is not ready carries the reason of its most
 * recent failed or lost model.
 *
 * Every entry carries the `runtimeId` of the worker it describes. The worker
 * that replaces one that ended has a new `runtimeId`, so a stored state with
 * the old id no longer applies.
 *
 * Allowed while the runtime is suspended and before any plugin registers.
 *
 * @param options - Optional RPC options.
 * @throws {InvalidResponseError} If the worker returns a different response type.
 * @throws {WorkerStartupError} If the call started a worker that failed to start.
 *
 * @example
 * ```typescript
 * const readiness = await getReadiness()
 * const completion = readiness.capabilities.find((c) => c.id === 'completion')
 * if (completion?.state !== 'ready') console.log('not ready:', completion?.reason)
 * ```
 */
export async function getReadiness(options?: RPCOptions): Promise<Readiness> {
  const request: GetReadinessRequest = { type: 'getReadiness' }
  const response = await send(request, options)
  if (response.type !== 'getReadiness') {
    throw new InvalidResponseError('getReadiness')
  }
  return response.readiness
}

function errorCodeOf(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'number' && Number.isInteger(code) ? code : undefined
}

// Matched by code, not class: an app can load the error classes from more
// than one copy of the SDK.
function stopReasonOf(error: unknown): ReadinessReason | undefined {
  const code = errorCodeOf(error)
  if (code === SDK_CLIENT_ERROR_CODES.WORKER_CRASHED) return 'runtime-crashed'
  if (code === SDK_CLIENT_ERROR_CODES.WORKER_SHUTDOWN) return 'runtime-shutdown'
  if (code === SDK_CLIENT_ERROR_CODES.SESSION_INVALIDATED) {
    const reason = (error as { reason?: unknown }).reason
    if (reason === 'crashed') return 'runtime-crashed'
    if (reason === 'shutdown') return 'runtime-shutdown'
    if (reason === 'disconnected') return 'runtime-disconnected'
  }
  if (code === SDK_SERVER_ERROR_CODES.ENDPOINT_CONNECTION_LOST) return 'runtime-disconnected'
  return undefined
}

// A lost connection is never recoverable for its caller, whichever error
// reports it: the session is gone and a new one needs a descriptor from the owner.
function recoverableAfter(error: unknown, reason: ReadinessReason): boolean {
  if (reason === 'runtime-disconnected') return false
  return (error as { recoverable?: unknown }).recoverable !== false
}

/**
 * The last state of a runtime that ended: nothing it held is ready any more,
 * and each model and capability names the reason.
 */
export function stoppedReadiness(
  last: Readiness,
  reason: ReadinessReason,
  recoverable: boolean,
  errorCode?: number
): Readiness {
  const withCode = errorCode === undefined ? {} : { errorCode }
  const changedAt = Date.now()
  return {
    runtime: {
      runtimeId: last.runtime.runtimeId,
      state: 'stopped',
      reason,
      ...withCode,
      recoverable
    },
    capabilities: last.capabilities.map(({ id, version }) => ({
      id,
      version,
      state: 'registered',
      modelIds: [],
      reason,
      ...withCode
    })),
    models: last.models.map((model) =>
      model.state === 'ready' || model.state === 'loading' || model.state === 'unloading'
        ? { ...model, state: 'unloaded', reason, ...withCode, changedAt }
        : model
    )
  }
}

/**
 * Yield the readiness state at once and again after each change: a model
 * starting to load, becoming ready, failing or unloading, and the runtime
 * suspending or resuming.
 *
 * When the worker ends, the watch yields a state with
 * `runtime.state: 'stopped'`, the reason (`runtime-crashed` or
 * `runtime-shutdown`) and every model and capability not ready. After a crash
 * the SDK replaces the worker and the watch continues with it, under a new
 * `runtimeId`. The watch ends after the `stopped` state when the owner closed
 * the runtime, when `recoverable` is false, or with `recovery: 'manual'`.
 * A watch opened on a session handle ends without that state when the
 * session closes, because the runtime is still running. A watch on a
 * `connectSession` handle whose connection ends yields the same last state
 * with reason `runtime-disconnected`: the runtime may still be running or its
 * owner may have replaced it, and the caller needs a new descriptor from the
 * owner to reach it.
 *
 * @param options - Call options. Abort `options.signal` to end the watch.
 * @throws {InvalidResponseError} If the worker returns a different response type.
 * @throws {WorkerStartupError} If the watch started a worker that failed to start.
 *
 * @example
 * ```typescript
 * for await (const readiness of watchReadiness()) {
 *   render(readiness)
 * }
 * ```
 */
export function watchReadiness(options?: AbortableRPCOptions): AsyncGenerator<Readiness> {
  return watchReadinessOf(options)
}

/**
 * `watchReadiness` for a session handle. `runtimeId` is the runtime a
 * `connectSession` handle is on: a connection that ends before the first
 * state arrives still ends the watch with a `stopped` state for it.
 * `replaced` is the last state of the lost runtime this watch continues from.
 */
export async function* watchReadinessOf(
  options: AbortableRPCOptions | undefined,
  runtimeId?: string,
  replaced?: Readiness
): AsyncGenerator<Readiness> {
  const request: WatchReadinessRequest = { type: 'watchReadiness' }
  let last: Readiness | undefined =
    runtimeId === undefined
      ? replaced
      : { runtime: { runtimeId, state: 'active' }, capabilities: [], models: [] }
  let received = false
  try {
    for await (const response of stream(request, options)) {
      if (response.type !== 'watchReadiness') {
        throw new InvalidResponseError('watchReadiness')
      }
      last = response.readiness
      received = true
      yield last
    }
  } catch (error) {
    const reason = stopReasonOf(error)
    if (last === undefined || reason === undefined) throw error
    if (!received && !replaced && reason !== 'runtime-disconnected') throw error
    yield stoppedReadiness(last, reason, recoverableAfter(error, reason), errorCodeOf(error))
    // The replacement worker continues the watch.
    if (reason === 'runtime-crashed' && runtimeId === undefined && recoversAfter(error)) {
      yield* watchReadinessOf(options, undefined, last)
    }
    return
  }
  // The worker ends a root watch only when its runtime closes. A session watch
  // also ends when its session closes, while the runtime keeps running.
  if (
    received &&
    last !== undefined &&
    options?.signal?.aborted !== true &&
    options?.sessionId === undefined
  ) {
    yield stoppedReadiness(last, 'runtime-shutdown', true)
  }
}

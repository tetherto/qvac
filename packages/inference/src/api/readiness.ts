import { send, stream } from '@/dispatch'
import type {
  AbortableRPCOptions,
  GetReadinessRequest,
  Readiness,
  RPCOptions,
  WatchReadinessRequest
} from '@/schemas/index'
import { InvalidResponseError } from '@/errors/index'

/**
 * Reports whether the runtime, each capability contract and each model is
 * ready. Unlike `getRuntimeCapabilities`, which lists what plugins declare, a
 * capability here is `ready` only while a loaded model provides it and the
 * runtime is active. Allowed while suspended and before any plugin registers.
 *
 * Every entry carries the `runtimeId` of the runtime it describes. After
 * `close()` the next call starts a runtime with a new id, so a stored state
 * with the old id no longer applies.
 *
 * @throws {InvalidResponseError} If the engine returns a different response type.
 */
export async function getReadiness(options?: RPCOptions): Promise<Readiness> {
  const request: GetReadinessRequest = { type: 'getReadiness' }
  const response = await send(request, options)
  if (response.type !== 'getReadiness') {
    throw new InvalidResponseError('getReadiness')
  }
  return response.readiness
}

/**
 * Yields the readiness state at once and again after each change: a model
 * starting to load, becoming ready, failing or unloading, and the runtime
 * suspending or resuming. Changes made in the same tick yield one state. The
 * stream ends when the runtime closes or `options.signal` aborts.
 *
 * @example
 * ```typescript
 * for await (const readiness of watchReadiness()) {
 *   const completion = readiness.capabilities.find((c) => c.id === 'completion')
 *   if (completion?.state === 'ready') break
 * }
 * ```
 */
export async function* watchReadiness(options?: AbortableRPCOptions): AsyncGenerator<Readiness> {
  const request: WatchReadinessRequest = { type: 'watchReadiness' }
  for await (const response of stream(request, options)) {
    if (response.type !== 'watchReadiness') {
      throw new InvalidResponseError('watchReadiness')
    }
    yield response.readiness
  }
}

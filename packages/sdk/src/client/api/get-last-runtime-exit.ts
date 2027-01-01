import type { RPCOptions, RuntimeExit } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Reports how the previous run of the engine ended and which models it had
 * loaded, so an app can decide what to load after a crash. `reason` is
 * `unknown` when the engine ended without closing and the platform gives no
 * cause. A run is one start of the worker: after the SDK has replaced a lost
 * worker, this reports the lost one. Only the owner may call it; a session
 * handle has no `getLastRuntimeExit`.
 *
 * @returns `undefined` when no earlier run of this app is recorded.
 * @throws {InvalidResponseError} If the worker returns a different response type.
 *
 * @example
 * ```typescript
 * const exit = await getLastRuntimeExit()
 * if (exit && exit.consecutiveUnexpectedExits >= 2) {
 *   const suspects = exit.models.filter((model) => model.state === 'loading' || model.busy)
 *   console.warn('Not loading', suspects.map((model) => model.modelId))
 * }
 * ```
 */
export async function getLastRuntimeExit(options?: RPCOptions): Promise<RuntimeExit | undefined> {
  const response = await send({ type: 'getLastRuntimeExit' }, options)
  if (response.type !== 'getLastRuntimeExit') {
    throw new InvalidResponseError('getLastRuntimeExit')
  }
  return response.exit
}

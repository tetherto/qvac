import type { RuntimeExit } from '@/schemas/index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'

/**
 * Reports how the previous run of the engine ended and which models it had
 * loaded, so an app can decide what to load after a crash. Only the owner may
 * call it. A run that did not call `close()` is reported as `unknown`.
 *
 * @returns `undefined` when no earlier run of this app is recorded.
 *
 * @example
 * const exit = await getLastRuntimeExit()
 * if (exit && exit.consecutiveUnexpectedExits >= 2) {
 *   const suspects = exit.models.filter((model) => model.state === 'loading' || model.busy)
 *   console.warn('Not loading', suspects.map((model) => model.modelId))
 * }
 */
export async function getLastRuntimeExit(): Promise<RuntimeExit | undefined> {
  const response = await send({ type: 'getLastRuntimeExit' })
  if (response.type !== 'getLastRuntimeExit') {
    throw new InvalidResponseError('getLastRuntimeExit')
  }
  return response.exit
}

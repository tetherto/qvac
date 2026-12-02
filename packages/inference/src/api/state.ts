import { send } from '@/dispatch'
import type { LifecycleState, RPCOptions } from '@/schemas/index'
import { InvalidResponseError } from '@/errors/index'

/**
 * Returns the current runtime lifecycle state.
 *
 * Safe to call from any lifecycle state — `state()` is never blocked by the
 * lifecycle gate (along with `suspend()` and `resume()`).
 *
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @returns The current lifecycle state:
 *   - `"active"`: all operations are allowed
 *   - `"suspending"` | `"suspended"` | `"resuming"`: non-lifecycle operations
 *     throw `LifecycleOperationBlockedError`
 *
 * @throws {InvalidResponseError} When the response envelope does not match the request type.
 *
 * @example
 * // Branch on lifecycle state before issuing work
 * const current = await state();
 * if (current !== "active") {
 *   await resume();
 * }
 */
export async function state(options?: RPCOptions): Promise<LifecycleState> {
  const response = await send({ type: 'state' }, options)
  if (response.type !== 'state') {
    throw new InvalidResponseError('state')
  }
  return response.state
}

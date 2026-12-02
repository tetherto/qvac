import type { GetRuntimeCapabilitiesRequest, RuntimeCapability, RPCOptions } from '@/schemas/index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'

/**
 * Lists the capability contracts the registered plugins provide, with the
 * major version of each. Reads plugin registration only, so it loads no
 * model and works before any plugin is registered.
 *
 * @param options - Optional RPC options.
 * @returns One entry per contract ID and major, sorted by ID and then version.
 * @throws {InvalidResponseError} If the engine returns a different response type.
 */
export async function getRuntimeCapabilities(options?: RPCOptions): Promise<RuntimeCapability[]> {
  const request: GetRuntimeCapabilitiesRequest = { type: 'getRuntimeCapabilities' }
  const response = await send(request, options)
  if (response.type !== 'getRuntimeCapabilities') {
    throw new InvalidResponseError('getRuntimeCapabilities')
  }
  return response.capabilities
}

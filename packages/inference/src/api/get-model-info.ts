import { type GetModelInfoRequest, type GetModelInfoParams, type RPCOptions } from '@/schemas/index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'

/**
 * Returns status information for a catalog model, including cache state and loaded instances.
 *
 * @param params - Query parameters.
 * @param params.name - The model's registry name (as found in QVAC's built-in catalog) to look up.
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @returns A promise resolving to the model's status information (cache presence, loaded instances, size on disk, etc.).
 * @throws {QvacErrorBase} When the response type is invalid (`InvalidResponseError`) or the RPC layer fails.
 */
export async function getModelInfo(params: GetModelInfoParams, options?: RPCOptions) {
  const request: GetModelInfoRequest = {
    type: 'getModelInfo',
    name: params.name
  }

  const response = await send(request, options)
  if (response.type !== 'getModelInfo') {
    throw new InvalidResponseError('getModelInfo')
  }

  return response.modelInfo
}

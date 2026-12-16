import type { DeleteCacheRequest, DeleteCacheResponse, RPCOptions } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidDeleteCacheParamsError, DeleteCacheFailedError } from '@/utils/errors-client'

/**
 * Deletes KV cache files, or a registry model's cached download.
 *
 * @param params - The delete cache parameters
 * @param params.all - If true, deletes all cache files, including caller-owned named caches
 * @param params.auto - If true, reclaims only automatic caches (`completion({ kvCache: true })`) that no request is using. Named caches are untouched. Covers this app's whole KV cache directory, which every process of the app shares
 * @param params.kvCacheKey - The cache key to delete
 * @param params.modelId - Optional: specific model ID to delete within the cache key. If not provided, deletes entire cache key.
 * @param params.modelSrc - A `registry://` model source. Drops this app's link to the model and the registry blocks a cancelled or failed download kept in this process's store. The files leave the disk once no app links them. Fails while the model is downloading, or loaded by any process of this app
 * @returns Promise resolving to success status
 * @throws {QvacErrorBase} When the cache parameters are invalid (`InvalidDeleteCacheParamsError`) or the server reports a delete failure (`DeleteCacheFailedError`).
 * @example
 * ```typescript
 * // Delete all caches
 * await deleteCache({ all: true });
 *
 * // Reclaim disk from automatic caches, leaving named caches alone
 * await deleteCache({ auto: true });
 *
 * // Delete entire cache key (all models)
 * await deleteCache({ kvCacheKey: "my-session" });
 *
 * // Delete only specific model within cache key
 * await deleteCache({ kvCacheKey: "my-session", modelId: "model-abc123" });
 *
 * // Discard a paused registry download, or a cached registry model
 * await deleteCache({ modelSrc: QWEN3_600M_INST_Q4.src });
 * ```
 */
export async function deleteCache(
  params:
    | { all: true }
    | { auto: true }
    | { kvCacheKey: string; modelId?: string }
    | { modelSrc: string },
  options?: RPCOptions
) {
  let req: DeleteCacheRequest

  if ('all' in params && params.all) {
    req = {
      type: 'deleteCache',
      all: true
    }
  } else if ('auto' in params && params.auto) {
    req = {
      type: 'deleteCache',
      auto: true
    }
  } else if ('modelSrc' in params) {
    req = {
      type: 'deleteCache',
      modelSrc: params.modelSrc
    }
  } else if ('kvCacheKey' in params) {
    req = {
      type: 'deleteCache',
      kvCacheKey: params.kvCacheKey,
      modelId: params.modelId
    }
  } else {
    throw new InvalidDeleteCacheParamsError()
  }

  const response = (await send(req, options)) as DeleteCacheResponse

  if (!response.success && response.error) {
    throw new DeleteCacheFailedError(response.error)
  }

  return {
    success: response.success
  }
}

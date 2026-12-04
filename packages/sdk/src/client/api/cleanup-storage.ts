import type {
  CleanupStorageRequest,
  CleanupStorageResponse,
  RPCOptions
} from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { CleanupStorageFailedError } from '@/utils/errors-client'

export type CleanupStorageParams =
  | { action?: 'list' }
  | { action: 'removeApp'; appName: string; force?: boolean }
  | { action: 'removeModel'; model: string; modelsDir?: string; force?: boolean }
  | { action: 'removePartials' }

/**
 * Lists the apps that keep storage in this home, with the models each links and
 * when it last ran, and removes what a user no longer wants. Model files are
 * shared by every app, so a model leaves the disk only once no app links it.
 *
 * @param params.action - `list` (the default); `removeApp` to remove one app's links, KV caches and registry stores; `removeModel` to remove a model for every app; `removePartials` to remove partial downloads that nobody is writing
 * @param params.appName - The app to remove, as the listing names it
 * @param params.model - The model to remove, as the listing names it
 * @param params.modelsDir - The model's models folder, as the listing gives it; defaults to this engine's
 * @param params.force - Also act on apps that are running. A model a process has loaded is never removed
 * @returns The apps after the action, the models no app links, and what it removed or skipped
 * @throws {QvacErrorBase} When the server reports a cleanup failure (`CleanupStorageFailedError`).
 * @example
 * ```typescript
 * const { apps } = await cleanupStorage();
 * await cleanupStorage({ action: "removeApp", appName: "old-app" });
 * await cleanupStorage({ action: "removeModel", model: apps[0].models[0].model });
 * ```
 */
export async function cleanupStorage(params: CleanupStorageParams = {}, options?: RPCOptions) {
  const request: CleanupStorageRequest =
    params.action === undefined || params.action === 'list'
      ? { type: 'cleanupStorage', action: 'list' }
      : { type: 'cleanupStorage', ...params }

  const response = (await send(request, options)) as CleanupStorageResponse
  if (!response.success) throw new CleanupStorageFailedError(response.error)

  return {
    apps: response.apps ?? [],
    unlinked: response.unlinked ?? [],
    removed: response.removed ?? [],
    skipped: response.skipped ?? [],
    partials: response.partials ?? 0
  }
}

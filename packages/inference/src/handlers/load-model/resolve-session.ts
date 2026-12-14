import type { AbortSignal } from 'bare-abort-controller'
import type { ModelProgressUpdate, ResolveContext } from '@/schemas/index'
import { resolveModelPath, resolveModelPathWithStats } from '@/handlers/load-model/resolve'
import { cancelTransfer, leaveTransfer } from '@/handlers/load-model/download-manager'
import type {
  DownloadRequestBinding,
  ResolveResult,
  DownloadHooks,
  DownloadSecurityOptions
} from '@/handlers/load-model/types'
import { mergeDownloadStats } from '@/handlers/load-model/download-stats'
import { getRegistryModelPlatformRefusal } from '@/handlers/load-model/coreml-sidecars'
import { ModelLoadFailedError } from '@/errors/index'
import { getRuntimeContext } from '@/runtime/state'
import type { ModelFilesHold } from '@/utils/cache/model-links'

export interface ResolveSessionOptions {
  progressCallback?: ((update: ModelProgressUpdate) => void) | undefined
  seed?: boolean | undefined
  profilingEnabled: boolean
  /**
   * Optional cancel signal — typically `ctx.signal` from the surrounding
   * `await using ctx = await registry.begin(...)` block. When provided,
   * `resolveModelPath` short-circuits with `InferenceCancelledError` if the
   * signal is already aborted on entry; the same signal also propagates
   * to in-progress transfers via the request binding below so cancel
   * tears them down end-to-end.
   */
  signal?: AbortSignal | undefined
  /**
   * Optional per-request binding threaded into every `startOrJoinDownload`
   * call. The download manager wires a per-subscriber abort listener
   * against `binding.signal`, registers a scope-defer cleanup, and stamps
   * the subscriber with `binding.requestId` so the legacy
   * `cancelTransfer(downloadKey)` path can route through
   * `registry.cancel({ requestId })`.
   */
  requestBinding?: DownloadRequestBinding | undefined
  /**
   * Per-call HTTP download security overrides, applied to every resolve in this
   * session — the primary model and every companion asset resolved by a plugin
   * — so an explicit `requireSecureTransport` / `requireHttpChecksum` covers the
   * whole load, not just the main file.
   */
  security?: DownloadSecurityOptions | undefined
}

export interface ResolveSession {
  resolvePrimaryModelPath(modelSrc: unknown, fallbackSrc?: string): Promise<string>
  createResolveContext(modelSrc: string, modelType: string, modelName?: string): ResolveContext
  getAggregateResult(): ResolveResult | undefined
  cancelAll(): void
  /** The in-use marks on every model file resolved so far, handed to the caller. */
  takeFileHolds(): ModelFilesHold[]
  /** Release the marks still here, and any a resolve still running takes later. */
  releaseFileHolds(): void
}

export function createResolveSession(options: ResolveSessionOptions): ResolveSession {
  const { progressCallback, seed, profilingEnabled, signal, requestBinding, security } = options
  let primaryResult: ResolveResult | undefined
  const resolveResults: ResolveResult[] = []
  const activeDownloadKeys = new Set<string>()
  let fileHolds: ModelFilesHold[] = []
  let holdsReleased = false

  const downloadHooks: DownloadHooks = {
    onDownloadKey(key: string) {
      activeDownloadKeys.add(key)
    },
    onModelFilesHeld(hold: ModelFilesHold) {
      if (holdsReleased) hold.release()
      else fileHolds.push(hold)
    },
    ...(requestBinding !== undefined && { requestBinding })
  }

  async function resolvePrimaryModelPath(modelSrc: unknown, fallbackSrc?: string) {
    // A GGUF that only runs with Core ML bundles beside it is refused before
    // its download anywhere the loader cannot stage them. `downloadAsset` does
    // not pass here, so fetching it for another machine still works.
    const refusal = getRegistryModelPlatformRefusal(modelSrc, getRuntimeContext().platform)
    if (refusal !== undefined) throw new ModelLoadFailedError(refusal)

    if (profilingEnabled) {
      const result = await resolveModelPathWithStats(
        modelSrc,
        progressCallback,
        seed,
        signal,
        downloadHooks,
        fallbackSrc,
        security
      )
      primaryResult = result
      resolveResults.push(result)
      return result.path
    }
    return resolveModelPath(
      modelSrc,
      progressCallback,
      seed,
      signal,
      downloadHooks,
      fallbackSrc,
      security
    )
  }

  async function resolveForPlugin(src: unknown) {
    if (profilingEnabled) {
      const result = await resolveModelPathWithStats(
        src,
        progressCallback,
        seed,
        signal,
        downloadHooks,
        undefined,
        security
      )
      resolveResults.push(result)
      return result.path
    }
    return resolveModelPath(src, progressCallback, seed, signal, downloadHooks, undefined, security)
  }

  function createResolveContext(
    modelSrc: string,
    modelType: string,
    modelName?: string
  ): ResolveContext {
    const platform = getRuntimeContext().platform
    return {
      resolveModelPath: resolveForPlugin,
      modelSrc,
      modelType,
      ...(modelName !== undefined && { modelName }),
      ...(platform !== undefined && { platform })
    }
  }

  function getAggregateResult(): ResolveResult | undefined {
    if (!profilingEnabled || resolveResults.length === 0) return undefined

    const downloadStats = mergeDownloadStats(resolveResults)
    return {
      path: primaryResult?.path ?? resolveResults[0]!.path,
      sourceType: primaryResult?.sourceType ?? resolveResults[0]!.sourceType,
      ...(downloadStats !== undefined && { downloadStats })
    }
  }

  // Other requests may share these downloads, so a bound session leaves them instead.
  function cancelAll() {
    for (const key of activeDownloadKeys) {
      if (requestBinding) leaveTransfer(key, requestBinding)
      else cancelTransfer(key)
    }
    activeDownloadKeys.clear()
  }

  function takeFileHolds() {
    const taken = fileHolds
    fileHolds = []
    return taken
  }

  function releaseFileHolds() {
    holdsReleased = true
    for (const hold of takeFileHolds()) hold.release()
  }

  return {
    resolvePrimaryModelPath,
    createResolveContext,
    getAggregateResult,
    cancelAll,
    takeFileHolds,
    releaseFileHolds
  }
}

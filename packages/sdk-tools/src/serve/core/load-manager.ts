import {
  loadModel as sdkLoadModel,
  unloadModel as sdkUnloadModel,
  cancel as sdkCancel
} from '@qvac/sdk'
import type { ModelConstant } from '@qvac/sdk'
import type { ModelFitPolicy } from '@qvac/sdk/schemas'
import type { ModelRegistry } from '@/serve/core/model-registry'
import type { Logger } from '@/logger'
import { isLifecycleBlockedError } from '@/serve/core/lifecycle'
import { isLoopbackHost } from '@/serve/core/cors'
import {
  LoadSkippedError,
  WorkerBackoffError,
  WorkerLostError,
  isWorkerFailure,
  isWorkerLoss,
  isWorkerStartFailure
} from '@/serve/core/worker-errors'
import type { WorkerRecovery } from '@/serve/core/worker-recovery'

/** SDK loader, overridable in tests. `@qvac/sdk`'s `loadModel` is heavily
 * overloaded; this is the shape serve calls it with (free-form `modelType`
 * string), returning a bare model-id promise. The real SDK promise also carries
 * a `requestId` used for cancellation, read defensively at call time. */
export type LoadModelFn = (opts: {
  modelSrc: string | ModelConstant
  modelType: string
  modelConfig: Record<string, unknown>
  modelFitPolicy?: ModelFitPolicy
  fallbackSrc?: string
}) => Promise<string>

export const defaultLoadFn: LoadModelFn = (opts) => sdkLoadModel(opts)

/** SDK cancel/unload, injectable so the cancel + timeout paths can be tested
 * without a live SDK. */
export interface LoadManagerDeps {
  cancel?: (requestId: string) => Promise<void>
  unload?: (modelId: string) => Promise<void>
  /** Backoff gate, readiness watch and loss detection around each load. */
  recovery?: Pick<WorkerRecovery, 'ensureWatch' | 'generation' | 'reportLoss' | 'retryAfterMs'>
}

export interface LoadOptions {
  /** Checked once the load has a slot; `false` skips it with {@link LoadSkippedError}. */
  beforeStart?: () => boolean
}

const defaultCancel = (requestId: string): Promise<void> => sdkCancel({ requestId })
const defaultUnload = async (modelId: string): Promise<void> => {
  await sdkUnloadModel({ modelId })
}

export class ModelLoadTimeoutError extends Error {
  constructor(alias: string, timeoutMs: number) {
    super(`Loading model "${alias}" timed out after ${timeoutMs}ms`)
    this.name = 'ModelLoadTimeoutError'
  }
}

export interface LoadManagerOptions {
  /** Max simultaneous loads across distinct aliases. `1` mirrors preload's
   * sequential behavior and bounds memory under lazy request-time loads. */
  concurrency: number
  /** Per-load deadline; on expiry the SDK load is cancelled and the load
   * rejects with {@link ModelLoadTimeoutError}. `null` = unbounded. */
  timeoutMs: number | null
  /** Load LLMs with `cacheShareAcrossKeys: true` unless their config sets it. */
  shareKvCacheAcrossKeys?: boolean
}

const LLM_SDK_TYPES = new Set(['llm', 'llamacpp-completion'])

// Sharing lets a client probe, via `cached_tokens` or timing, whether another
// client sent a prompt prefix. Default it on only for an unauthenticated
// loopback bind, the single-user setup; an API key means a proxy or several
// clients are expected.
export function shareKvCacheByDefault(host: string, apiKey: string | undefined): boolean {
  return isLoopbackHost(host) && apiKey === undefined
}

export function loadModelConfig(
  sdkType: string,
  config: Record<string, unknown>,
  shareKvCacheAcrossKeys: boolean
): Record<string, unknown> {
  if (!shareKvCacheAcrossKeys || !LLM_SDK_TYPES.has(sdkType)) return config
  if (config['cacheShareAcrossKeys'] !== undefined) return config
  return { ...config, cacheShareAcrossKeys: true }
}

export interface LoadManager {
  /**
   * Load `alias` to READY, deduping concurrent callers onto one SDK load.
   * `signal` (from a request) opts this caller into disconnect-cancellation:
   * when every signalled caller has aborted and no permanent (preload) caller
   * remains, the in-flight SDK load is cancelled. A caller without a signal
   * keeps the load alive regardless of disconnects.
   */
  load: (alias: string, signal?: AbortSignal, opts?: LoadOptions) => Promise<void>
  isLoading: (alias: string) => boolean
  /** Resolve when any in-flight load of `alias` settles (never rejects). */
  settled: (alias: string) => Promise<void>
}

interface InflightLoad {
  promise: Promise<void>
  requestId: string | null
  activeWaiters: number
  hasPermanentWaiter: boolean
  cancelRequested: boolean
  disconnected: AbortController
  timedOut: boolean
  settled: boolean
  disposers: Array<() => void>
  beforeStart: (() => boolean) | undefined
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export function createLoadManager(
  registry: ModelRegistry,
  logger: Logger,
  options: LoadManagerOptions,
  getLoadFn: () => LoadModelFn,
  deps: LoadManagerDeps = {}
): LoadManager {
  const cancelFn = deps.cancel ?? defaultCancel
  const unloadFn = deps.unload ?? defaultUnload
  const recovery = deps.recovery
  const inflight = new Map<string, InflightLoad>()

  const concurrency = Math.max(1, options.concurrency)
  let activeSlots = 0
  const slotQueue: Array<() => void> = []

  function acquireSlot(): Promise<void> {
    if (activeSlots < concurrency) {
      activeSlots++
      return Promise.resolve()
    }
    return new Promise((resolve) => slotQueue.push(resolve))
  }

  function releaseSlot(): void {
    const next = slotQueue.shift()
    if (next) next()
    else activeSlots--
  }

  function cancelSdk(alias: string, rec: InflightLoad): void {
    if (!rec.requestId) return
    cancelFn(rec.requestId).catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn(`Cancel of in-flight load "${alias}" failed: ${message}`)
    })
  }

  function maybeCancelForDisconnect(alias: string, rec: InflightLoad): void {
    if (rec.settled || rec.cancelRequested || rec.hasPermanentWaiter) return
    if (rec.activeWaiters > 0) return
    rec.cancelRequested = true
    logger.info(`All clients for "${alias}" disconnected; cancelling in-flight load.`)
    cancelSdk(alias, rec)
    rec.disconnected.abort(new Error(`Load of "${alias}" was cancelled`))
  }

  function addWaiter(alias: string, rec: InflightLoad, signal?: AbortSignal): void {
    if (rec.settled) return
    if (!signal) {
      rec.hasPermanentWaiter = true
      return
    }
    if (signal.aborted) {
      maybeCancelForDisconnect(alias, rec)
      return
    }
    rec.activeWaiters++
    const onAbort = (): void => {
      rec.activeWaiters--
      maybeCancelForDisconnect(alias, rec)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    rec.disposers.push(() => signal.removeEventListener('abort', onAbort))
  }

  async function run(alias: string, rec: InflightLoad): Promise<void> {
    await acquireSlot()
    let timer: ReturnType<typeof setTimeout> | undefined
    const generation = recovery?.generation() ?? 0
    try {
      if (rec.cancelRequested) throw new Error(`Load of "${alias}" cancelled before start`)
      const entry = registry.getEntry(alias)
      if (!entry) throw new Error(`Model "${alias}" not registered`)
      if (entry.state === registry.STATES.READY) return
      if (rec.beforeStart?.() === false) throw new LoadSkippedError(alias)
      const backoffMs = recovery?.retryAfterMs() ?? 0
      if (backoffMs > 0) throw new WorkerBackoffError(backoffMs)

      const displaySrc = typeof entry.modelSrc === 'string' ? entry.modelSrc : entry.modelSrc.src
      logger.info(`Loading model "${alias}" from ${displaySrc}...`)
      registry.setLoading(alias)

      // One deadline covers opening the readiness watch and the SDK load.
      const deadline = new AbortController()
      if (options.timeoutMs !== null) {
        const timeoutMs = options.timeoutMs
        timer = setTimeout(() => {
          rec.timedOut = true
          cancelSdk(alias, rec)
          deadline.abort(new ModelLoadTimeoutError(alias, timeoutMs))
        }, timeoutMs)
      }
      if (recovery) {
        // No requestId exists yet, so a disconnect has to end this wait itself.
        const waitEnd = AbortSignal.any([deadline.signal, rec.disconnected.signal])
        await untilAborted(recovery.ensureWatch(), waitEnd)
      }

      const modelConfig = loadModelConfig(
        entry.sdkType,
        entry.config,
        options.shareKvCacheAcrossKeys === true
      )
      const loaded = getLoadFn()({
        modelSrc: entry.modelSrc,
        modelType: entry.sdkType,
        modelConfig,
        ...(entry.modelFitPolicy !== undefined && { modelFitPolicy: entry.modelFitPolicy }),
        ...(entry.fallbackSrc !== undefined && { fallbackSrc: entry.fallbackSrc })
      }) as Promise<string> & { requestId?: string }
      rec.requestId = loaded.requestId ?? null
      // A cancel that raced ahead of the requestId: apply it now.
      if (rec.cancelRequested) cancelSdk(alias, rec)
      // If we give up (timeout / disconnect / lost worker) but the SDK load still
      // completes, unload the orphaned model so it doesn't leak. After a loss the
      // SDK may have loaded it into the new worker.
      const workerLost = (): boolean =>
        recovery !== undefined && recovery.generation() !== generation
      loaded.then(
        (id) => {
          if (rec.cancelRequested || rec.timedOut || workerLost()) {
            unloadFn(id).catch(() => {})
          }
        },
        () => {}
      )

      const sdkModelId = await untilAborted(loaded, deadline.signal)

      if (rec.cancelRequested || rec.timedOut) {
        throw new Error(`Load of "${alias}" was cancelled`)
      }
      if (workerLost()) {
        throw new WorkerLostError(`The worker was lost while "${alias}" loaded`)
      }
      registry.setReady(alias, sdkModelId, {
        kvCacheShared: modelConfig['cacheShareAcrossKeys'] === true
      })
      logger.info(`Model "${alias}" loaded (SDK modelId: ${sdkModelId}).`)
    } catch (err) {
      if (recovery && isWorkerFailure(err)) recovery.reportLoss(generation)
      // Refused before it started, so the entry keeps its state.
      if (err instanceof WorkerBackoffError || err instanceof LoadSkippedError) throw err
      // A timeout or a client-disconnect cancel is not a fault: reset to IDLE
      // (retriable, and not shown as `error` in the model listing) but log it so
      // the event isn't silent. Genuine load failures stay ERROR.
      if (rec.timedOut) {
        logger.warn(`Load of "${alias}" timed out; left unloaded (retry on next request).`)
        registry.markUnloaded(alias)
      } else if (rec.cancelRequested) {
        logger.info(`Load of "${alias}" cancelled (client disconnected); left unloaded.`)
        registry.markUnloaded(alias)
      } else if (isLifecycleBlockedError(err)) {
        logger.info(`Load of "${alias}" refused while the runtime is suspended; left unloaded.`)
        registry.markUnloaded(alias)
      } else if (isWorkerLoss(err) && !isWorkerStartFailure(err)) {
        // A worker that failed to start keeps its error in the model listing,
        // though it is still reloaded like any other loss.
        logger.warn(`Load of "${alias}" lost its worker; left unloaded.`)
        registry.markUnloaded(alias)
      } else {
        registry.setError(alias, err)
      }
      throw err
    } finally {
      if (timer) clearTimeout(timer)
      rec.settled = true
      for (const dispose of rec.disposers) dispose()
      inflight.delete(alias)
      releaseSlot()
    }
  }

  function load(alias: string, signal?: AbortSignal, opts: LoadOptions = {}): Promise<void> {
    const entry = registry.getEntry(alias)
    if (!entry) return Promise.reject(new Error(`Model "${alias}" not registered`))
    if (entry.state === registry.STATES.READY) return Promise.resolve()

    let rec = inflight.get(alias)
    if (!rec) {
      rec = {
        promise: Promise.resolve(),
        requestId: null,
        activeWaiters: 0,
        hasPermanentWaiter: false,
        cancelRequested: false,
        disconnected: new AbortController(),
        timedOut: false,
        settled: false,
        disposers: [],
        beforeStart: opts.beforeStart
      }
      inflight.set(alias, rec)
      rec.promise = run(alias, rec)
    }
    addWaiter(alias, rec, signal)
    return rec.promise
  }

  function isLoading(alias: string): boolean {
    return inflight.has(alias)
  }

  function settled(alias: string): Promise<void> {
    const rec = inflight.get(alias)
    if (!rec) return Promise.resolve()
    return rec.promise.then(
      () => {},
      () => {}
    )
  }

  return { load, isLoading, settled }
}

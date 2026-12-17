import type { ModelProgressUpdate } from '@/schemas/index'
import { AbortController, type AbortSignal } from 'bare-abort-controller'
import {
  DeleteCacheFailedError,
  DownloadCancelledError,
  InferenceCancelledError,
  ModelLoadFailedError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { getRequestRegistry } from '@/runtime/index'
import type { DisposableScope } from '@/runtime/disposable-scope'
import type { DownloadHooks } from '@/handlers/load-model/types'
import { coremlBundleNameOf } from '@/utils/cache/layout'

const logger = getEngineLogger()

/**
 * Per-subscriber binding to a registry-tracked request.
 * `startOrJoinDownload` is request-aware: each caller (the
 * `await using ctx = await registry.begin(...)` inside `handleLoadModel` /
 * `handleDownloadAsset`) registers a subscriber bound to its
 * `requestId`. A `cancel({ requestId })` against the registry aborts
 * the subscriber's `ctx.signal`, which:
 *   - rejects this subscriber's promise so the awaiting handler unwinds;
 *   - removes this subscriber from `transfer.subscribers`;
 *   - tears down the transfer iff this was the last subscriber.
 *
 * The shared-transfer dedup logic in `startOrJoinDownload` is preserved
 * — two callers requesting the same `downloadKey` still share one
 * underlying download — but cancel is per-`requestId`-honest:
 * cancelling one subscriber does not affect siblings on the same
 * `downloadKey`.
 */
export interface SubscriberRequestBinding {
  signal: AbortSignal
  scope: DisposableScope
  requestId: string
  sessionId: string
}

export interface Subscriber {
  id: string
  onProgress?: ((progress: ModelProgressUpdate) => void) | undefined
  settled: boolean
  resolve: (path: string) => void
  reject: (error: unknown) => void
  promise: Promise<string>
  /** Identity of the registry request this subscriber belongs to, if any. */
  requestId?: string | undefined
  sessionId?: string | undefined
}

export interface Transfer {
  downloadKey: string
  abortController: AbortController
  subscribers: Map<string, Subscriber>
  lastProgress?: ModelProgressUpdate | undefined
  clearCache: boolean
  cacheHit?: boolean
  recordChecksum?: string | undefined
}

export interface DownloadContext {
  broadcastProgress: (progress: ModelProgressUpdate) => void
  signal: AbortSignal
  shouldClearCache: () => boolean
  setCacheHit: (cacheHit: boolean) => void
  setRecordChecksum: (checksum: string | undefined) => void
}

export interface StartOrJoinResult {
  promise: Promise<string>
  joined: boolean
  getCacheHit: () => boolean | undefined
  /** The SHA-256 in the registry record the file was downloaded through, if any. */
  getRecordChecksum: () => string | undefined
}

const activeTransfers = new Map<string, Transfer>()
// Every download until it settles, including a cancelled one a retry replaced.
const runningDownloads = new Set<Promise<string>>()
const deletingKeys = new Set<string>()
let nextSubscriberId = 0

function createSubscriber(
  onProgress?: (progress: ModelProgressUpdate) => void,
  request?: SubscriberRequestBinding
): Subscriber {
  let resolve!: (path: string) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<string>((res, rej) => {
    resolve = res
    reject = rej
  })

  return {
    id: String(nextSubscriberId++),
    onProgress,
    settled: false,
    resolve,
    reject,
    promise,
    requestId: request?.requestId,
    sessionId: request?.sessionId
  }
}

function settleSubscriber(subscriber: Subscriber, result: string | Error): void {
  if (subscriber.settled) return
  subscriber.settled = true
  if (result instanceof Error) {
    subscriber.reject(result)
  } else {
    subscriber.resolve(result)
  }
}

function deliverProgress(
  transfer: Transfer,
  subscriber: Subscriber,
  progress: ModelProgressUpdate
): void {
  if (subscriber.settled || !subscriber.onProgress) return

  try {
    subscriber.onProgress(progress)
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err))

    logger.warn('Progress callback threw; detaching subscriber', {
      downloadKey: transfer.downloadKey,
      subscriberId: subscriber.id,
      error
    })

    settleSubscriber(subscriber, error)
    removeSubscriber(transfer, subscriber.id)
  }
}

function broadcastTransferProgress(transfer: Transfer, progress: ModelProgressUpdate): void {
  transfer.lastProgress = progress

  for (const sub of Array.from(transfer.subscribers.values())) {
    deliverProgress(transfer, sub, progress)
  }
}

/**
 * Idempotent: remove the subscriber from the transfer's roster and tear
 * the transfer down iff no subscribers remain. Wired from two places per
 * subscriber:
 *
 *   - the `request.signal.addEventListener("abort", ...)` listener that
 *     fires when `registry.cancel({ requestId })` aborts the request's
 *     context — this is the "user clicked Stop" cancel path;
 *   - `request.scope.defer(...)` which runs at request scope unwind —
 *     the safety net catching every other unwind path (handler returns,
 *     handler throws for a non-cancel reason, awaited promise settled
 *     and the `await using` falls out of scope on the success path).
 *
 * Both ends call this helper so an already-cleaned-up subscriber is a
 * no-op the second time around.
 */
function removeSubscriber(transfer: Transfer, subscriberId: string): void {
  if (!transfer.subscribers.has(subscriberId)) return
  transfer.subscribers.delete(subscriberId)
  maybeCancelTransfer(transfer)
}

/**
 * Last-subscriber rule: when every caller has detached (cancel or
 * progress-callback throw), abort the shared transfer so the underlying
 * HTTP / hyperdrive download tears down. Until then the transfer keeps
 * running for the remaining subscribers — the content-addressed dedup
 * semantics callers rely on.
 */
function maybeCancelTransfer(transfer: Transfer): void {
  if (transfer.subscribers.size > 0) return
  if (transfer.abortController.signal.aborted) return
  logger.debug(`[download-manager] last subscriber left, aborting transfer ${transfer.downloadKey}`)
  transfer.abortController.abort(undefined)
}

function attachRequestBinding(
  transfer: Transfer,
  subscriber: Subscriber,
  request: SubscriberRequestBinding
): void {
  const onAbort = () => {
    if (!subscriber.settled) {
      settleSubscriber(subscriber, new InferenceCancelledError(request.requestId))
    }
    removeSubscriber(transfer, subscriber.id)
  }

  if (request.signal.aborted) {
    onAbort()
    return
  }

  request.signal.addEventListener('abort', onAbort, { once: true })

  // Safety net: scope unwind on any handler exit path triggers the same
  // cleanup. If the abort listener already ran it's a no-op. Cleaning
  // up the abort listener here keeps the parent signal from carrying a
  // dangling reference into the next request.
  request.scope.defer(() => {
    request.signal.removeEventListener('abort', onAbort)
    if (!subscriber.settled) {
      settleSubscriber(subscriber, new InferenceCancelledError(request.requestId))
    }
    removeSubscriber(transfer, subscriber.id)
  })
}

export function startOrJoinDownload(
  downloadKey: string,
  startDownload: (ctx: DownloadContext) => Promise<string>,
  onProgress?: (progress: ModelProgressUpdate) => void,
  request?: SubscriberRequestBinding
): StartOrJoinResult {
  if (deletingKeys.has(getCacheResourceKey(downloadKey))) {
    return {
      promise: Promise.reject(
        new ModelLoadFailedError(`The cache for ${downloadKey} is being deleted`)
      ),
      joined: false,
      getCacheHit: () => undefined,
      getRecordChecksum: () => undefined
    }
  }

  const existing = activeTransfers.get(downloadKey)
  if (existing && !existing.abortController.signal.aborted) {
    logger.info(`📥 Reusing existing download for: ${downloadKey}`)
    const subscriber = createSubscriber(onProgress, request)
    existing.subscribers.set(subscriber.id, subscriber)
    if (request) {
      attachRequestBinding(existing, subscriber, request)
    }

    if (existing.lastProgress) {
      deliverProgress(existing, subscriber, existing.lastProgress)
    }

    return {
      promise: subscriber.promise,
      joined: true,
      getCacheHit: () => existing.cacheHit,
      getRecordChecksum: () => existing.recordChecksum
    }
  }

  const abortController = new AbortController()
  const transfer: Transfer = {
    downloadKey,
    abortController,
    subscribers: new Map(),
    clearCache: false
  }

  const initialSubscriber = createSubscriber(onProgress, request)
  transfer.subscribers.set(initialSubscriber.id, initialSubscriber)
  activeTransfers.set(downloadKey, transfer)
  if (request) {
    attachRequestBinding(transfer, initialSubscriber, request)
  }

  const downloadPromise = startDownload({
    broadcastProgress: (progress) => {
      broadcastTransferProgress(transfer, progress)
    },
    signal: abortController.signal,
    shouldClearCache: () => transfer.clearCache,
    setCacheHit: (cacheHit: boolean) => {
      transfer.cacheHit = cacheHit
    },
    setRecordChecksum: (checksum) => {
      transfer.recordChecksum = checksum
    }
  })
  runningDownloads.add(downloadPromise)

  // A finished transfer leaves the table before its subscribers hear the result, so a
  // caller that starts again on that result never joins a transfer that is over.
  const finish = (result: string | Error) => {
    if (activeTransfers.get(downloadKey) === transfer) {
      activeTransfers.delete(downloadKey)
    }
    for (const sub of transfer.subscribers.values()) {
      settleSubscriber(sub, result)
    }
  }

  downloadPromise
    .then(
      (path) => finish(path),
      (error) => finish(error instanceof Error ? error : new Error(String(error)))
    )
    .finally(() => {
      runningDownloads.delete(downloadPromise)
    })

  return {
    promise: initialSubscriber.promise,
    joined: false,
    getCacheHit: () => transfer.cacheHit,
    getRecordChecksum: () => transfer.recordChecksum
  }
}

/**
 * Legacy cancel entry point. Callers (`cancelHandler`'s deprecated
 * `case "downloadAsset"` arm, the shutdown sweep, intra-resolve
 * cleanup) call this with a `downloadKey`. The single source of cancel
 * routing is the request registry, so this function resolves each
 * subscriber's request via `registry.cancel({ requestId })`.
 *
 * Subscribers without a `requestId` (legacy callers that didn't pass a
 * registry binding) are settled directly with `DownloadCancelledError`
 * so we don't leak the transfer if a legacy code path holds the only
 * reference.
 */
/**
 * Set `clearCache=true` on the transfer that owns the subscriber bound
 * to `requestId`, so when the registry's targeted cancel removes that
 * subscriber and we reach last-subscriber teardown, the partial
 * download file is deleted instead of preserved for automatic resume.
 *
 * Lookup is O(transfers * subscribers); transfers are short-lived and
 * subscriber counts per transfer are tiny in practice, so this is
 * fine. Returns `true` if a matching subscriber was found, `false`
 * otherwise — the cancel handler treats both cases identically (the
 * registry cancel still fires) and the return value is informational.
 *
 * Supports `cancel({ requestId, clearCache: true })` for download
 * requests. The subscriber is the unit of `clearCache` even though the
 * flag lives on the shared transfer: if any subscriber on the transfer
 * asks for clearCache, the partial file is deleted when the last
 * subscriber leaves.
 */
export function markClearCacheForRequest(requestId: string, sessionId: string): boolean {
  for (const transfer of activeTransfers.values()) {
    for (const sub of transfer.subscribers.values()) {
      if (sub.requestId === requestId && sub.sessionId === sessionId) {
        transfer.clearCache = true
        return true
      }
    }
  }
  return false
}

/**
 * Runs `fn` while new downloads and loads writing `resourceKey` are refused, so
 * a cache deletion cannot remove files another call is writing or loading.
 */
export async function withDownloadBlocked<T>(
  resourceKeys: string[],
  fn: () => Promise<T>
): Promise<T> {
  const busy = resourceKeys.find((key) => deletingKeys.has(key))
  if (busy) {
    throw new DeleteCacheFailedError(`The cache for ${busy} is already being deleted`)
  }
  for (const key of resourceKeys) deletingKeys.add(key)
  try {
    return await fn()
  } finally {
    for (const key of resourceKeys) deletingKeys.delete(key)
  }
}

export function hasActiveTransfer(resourceKey: string): boolean {
  for (const [downloadKey, transfer] of activeTransfers) {
    if (getCacheResourceKey(downloadKey) !== resourceKey) continue
    if (!transfer.abortController.signal.aborted) return true
  }
  return false
}

// The registry cache is laid out by path alone, so every source of a path
// writes the same files.
export function createRegistryCacheKey(registryPath: string): string {
  return `registry-cache:${keyedRegistryPath(registryPath)}`
}

// A `.mlmodelc` bundle stages to the same files with or without a trailing
// slash, so both spellings share one download, lock and deletion. On any other
// path the slash is meaningful: `…/klein4b_512/` is a folder of Core ML chunk
// bundles and `…/klein4b_512` a file of that name (see `coremlDirectoryOf`), so
// the key keeps it, collapsed to one slash.
function keyedRegistryPath(registryPath: string): string {
  return coremlBundleNameOf(registryPath) !== undefined
    ? registryPath.replace(/\/+$/, '')
    : registryPath.replace(/\/+$/, '/')
}

function getCacheResourceKey(downloadKey: string): string {
  const registry = /^registry:[^:]*:(.*)$/.exec(downloadKey)
  return registry ? createRegistryCacheKey(registry[1]!) : downloadKey
}

export function cancelTransfer(downloadKey: string, clearCache = false): void {
  const transfer = activeTransfers.get(downloadKey)
  if (!transfer) return

  transfer.clearCache = clearCache

  const registry = getRequestRegistry()
  const orphanSubs: Subscriber[] = []
  for (const sub of Array.from(transfer.subscribers.values())) {
    if (sub.requestId !== undefined) {
      registry.cancel({
        requestId: sub.requestId,
        sessionId: sub.sessionId,
        reason: 'download-transfer-cancel'
      })
    } else {
      orphanSubs.push(sub)
    }
  }

  if (orphanSubs.length === 0) {
    return
  }

  // Legacy subscribers (no registry binding): settle each with
  // `DownloadCancelledError` and route removal through the
  // `removeSubscriber` helper so the last-subscriber teardown rule is
  // enforced in one place. Registry-bound subscribers are handled by
  // their `attachRequestBinding` listener triggered above.
  for (const sub of orphanSubs) {
    settleSubscriber(sub, new DownloadCancelledError())
    removeSubscriber(transfer, sub.id)
  }
}

/**
 * Detaches one request from the transfer of `downloadKey`. Other callers keep
 * their share of it; the transfer stops once no subscriber is left.
 */
export function leaveTransfer(
  downloadKey: string,
  request: Pick<SubscriberRequestBinding, 'requestId' | 'sessionId'>
): void {
  const transfer = activeTransfers.get(downloadKey)
  if (!transfer) return
  for (const sub of Array.from(transfer.subscribers.values())) {
    if (sub.requestId !== request.requestId || sub.sessionId !== request.sessionId) continue
    settleSubscriber(sub, new InferenceCancelledError(request.requestId))
    removeSubscriber(transfer, sub.id)
  }
}

export function createHyperdriveDownloadKey(hyperdriveKey: string, modelFileName: string): string {
  return `${hyperdriveKey}:${modelFileName}`
}

export function createHttpDownloadKey(url: string): string {
  return `http:${url}`
}

export function createRegistryDownloadKey(registrySource: string, registryPath: string): string {
  return `registry:${registrySource}:${keyedRegistryPath(registryPath)}`
}

export function applyJoinedDownloadStats(
  result: StartOrJoinResult,
  hooks?: DownloadHooks
): Promise<string> {
  if (!result.joined) return result.promise
  hooks?.onJoinedDownload?.()

  return result.promise.then((path) => {
    const cacheHit = result.getCacheHit()

    if (cacheHit === true) {
      hooks?.markCacheHit?.()
    } else if (cacheHit === false) {
      hooks?.markCacheMiss?.()
      hooks?.markSharedTransfer?.()
    } else {
      hooks?.markSharedTransfer?.()
    }

    return path
  })
}

export function cancelAllDownloads(): void {
  logger.info(`🧹 Cancelling ${activeTransfers.size} active downloads`)

  for (const key of Array.from(activeTransfers.keys())) {
    cancelTransfer(key)
  }
}

let isCleaningUp = false

export async function cleanupDownloads(): Promise<void> {
  if (isCleaningUp) return
  isCleaningUp = true

  try {
    const downloadPromises = Array.from(runningDownloads, (download) => download.catch(() => {}))

    cancelAllDownloads()

    if (downloadPromises.length > 0) {
      await Promise.allSettled(downloadPromises)
    }
  } catch (error) {
    logger.error('❌ Error during download cleanup:', error)
  } finally {
    isCleaningUp = false
  }
}

import { closeRpcResources } from '@/handlers/rpc-server'
import { initEnv, type EnvOptions } from '@/runtime/env'
import { disposeAllVectorIndexes } from '@/runtime/vector-index-registry'
import { cleanupDownloads } from '@/handlers/load-model/download-manager'
import { closeSeedingHyperdrives } from '@/handlers/load-model/hyperdrive'
import { unloadAllModels } from '@/runtime/model-registry'
import { closeRegistryClient, setRegistryShuttingDown } from '@/runtime/registry-client'
import {
  clearAllLoggingStreams,
  startLogBuffering,
  stopLogBufferingWithTimeout
} from '@/runtime/logging-stream-registry'
import { clearAllAddonLoggers, getEngineLogger, LOG_ID, ALL_LOG_ID } from '@/logging/index'
import { clearPlugins } from '@/plugins/index'
import { clearSessions } from '@/runtime/session-registry'
import { endAllInProcessSessions } from '@/runtime/in-process-sessions'
import { startReadiness, stopReadiness } from '@/runtime/readiness'
import { closeSessionEndpoint } from '@/runtime/session-endpoint'
import { clearSessionTokens } from '@/runtime/session-tokens'
import { setHuggingFaceToken } from '@/runtime/hub-token'
import { acquireCacheLock, releaseCacheLock } from '@/runtime/cache-lock'
import { releaseRunSlot } from '@/runtime/app-storage'
import { clearUnrestoredModels } from '@/runtime/unrestored-models'
import { endRunRecord } from '@/runtime/run-record'
import { nativeResourceCollectorDependencies } from '@/resources/native'
import { destroyResourceCollector, initializeResourceCollector } from '@/resources/instance'

// The host application owns the Bare runtime lifecycle: this module sets up the
// shared engine state and tears it back down on `close()`, but never claims
// process signals or calls `Bare.exit`.

let initialized = false
let cleanupRan = false
let cleanupPromise: Promise<void> | null = null

const logger = getEngineLogger()

export type InitializeOptions = EnvOptions

/**
 * Initialize the engine: start log buffering, set the home folder, and acquire
 * the cache lock (guards the cache dir against a second instance in the same
 * home). Idempotent: options are only read by the first call.
 */
export function initialize(options: InitializeOptions = {}): void {
  if (initialized) return

  startLogBuffering(LOG_ID)
  startLogBuffering(ALL_LOG_ID)

  initEnv(options)
  acquireCacheLock()
  initializeResourceCollector(nativeResourceCollectorDependencies)

  // A `subscribeServerLogs` consumer can attach right away. Bound the global
  // startup buffer the same way model-load buffering is bounded: if nothing
  // subscribes within the grace window, stop buffering so the buffer doesn't
  // keep churning. A subscriber that connects in time cancels the timeout and
  // flushes the buffer.
  stopLogBufferingWithTimeout(ALL_LOG_ID)

  initialized = true
  startReadiness()
  logger.debug('Engine initialized')
}

export function isInitialized(): boolean {
  return initialized
}

/** True from `initialize` until cleanup starts. */
export function isRuntimeOpen(): boolean {
  return initialized && !cleanupPromise && !cleanupRan
}

function clearRegistries(): void {
  clearAllLoggingStreams()
  clearAllAddonLoggers()
  clearPlugins()
}

/**
 * Run the shared cleanup body: clear plugin registries (each addon's
 * `releaseLogger` frees env-bound `js_ref_t` state), unload all loaded models
 * (each addon's `destroyInstance`), and close infra (swarm, downloads,
 * registry client). Idempotent. Does not release the cache lock.
 */
async function runCleanup(keepFailedModels = false): Promise<void> {
  if (cleanupPromise) return cleanupPromise
  if (cleanupRan) return
  cleanupPromise = (async () => {
    // Before the first await: a handle's close() made once shutdown has begun
    // is refused, instead of starting a runtime to close a session it never had.
    endAllInProcessSessions()
    clearUnrestoredModels()
    setRegistryShuttingDown(true)
    destroyResourceCollector()
    // Callers in other processes lose their connection before their sessions
    // are dropped, and no token of this start opens a session afterwards.
    await closeSessionEndpoint()
    clearSessionTokens()
    setHuggingFaceToken(undefined)
    // Root shutdown ends every caller session; their models go with
    // `unloadAllModels` below and their requests with the engine.
    clearSessions()
    clearRegistries()
    const unloaded = unloadAllModels({ keepFailed: keepFailedModels })
    await Promise.allSettled([
      disposeAllVectorIndexes(),
      cleanupDownloads(),
      unloaded,
      closeRegistryClient()
    ])
    // After the downloads: one that finishes while they wind down may still start seeding.
    await closeSeedingHyperdrives()
    const failure = await unloaded.then(
      () => undefined,
      (error: unknown) => ({ error })
    )
    // A model kept for a retry keeps the RPC servers its buffers may use.
    if (failure && keepFailedModels) throw failure.error
    // Models may own buffers on our RPC servers. Release them before closing their sockets.
    await closeRpcResources()
    cleanupRan = true
    if (failure) throw failure.error
  })()
  try {
    await cleanupPromise
  } finally {
    cleanupPromise = null
  }
}

/**
 * Pre-terminate cleanup, callable while the isolate is still alive. Runs the
 * shared cleanup body without releasing the cache lock, leaving the host to
 * tear the runtime down. Addons hold static `js_ref_t` handles into the current
 * isolate; without this cleanup they survive into the next isolate and crash on
 * first access.
 */
export async function cleanupForTerminate(): Promise<void> {
  if (cleanupRan) return
  logger.info('🧹 Pre-terminate cleanup starting...')
  try {
    await runCleanup()
    logger.info('✅ Pre-terminate cleanup completed')
  } catch (error) {
    logger.error('❌ Error during pre-terminate cleanup:', error)
    throw error
  } finally {
    await endRunRecord()
    // The run folder's lock descriptors outlive the isolate; a next one in this
    // process needs them free, even when a model failed to unload.
    releaseRunSlot()
  }
}

export interface CloseOptions {
  /**
   * Keep a model that fails to unload, with the cache lock, the app's run folder
   * and the RPC servers, so a later close retries it. For a host that can call
   * close again, such as the browser worker; otherwise everything is released.
   */
  keepFailedModels?: boolean
}

/**
 * Tear the engine down: run cleanup and release the cache lock. Safe to call
 * more than once. A model that fails to unload makes the call reject with its
 * error; see `CloseOptions.keepFailedModels`. Does not exit the process — the
 * host owns that.
 */
export async function close(options: CloseOptions = {}): Promise<void> {
  let kept = false
  try {
    await runCleanup(options.keepFailedModels)
  } catch (error) {
    kept = options.keepFailedModels === true
    logger.error('❌ Error during cleanup:', error)
    throw error
  } finally {
    // A model kept after a failed unload keeps its process's cache and its
    // app's storage until a later close unloads it.
    if (!kept) {
      await endRunRecord()
      releaseCacheLock()
      releaseRunSlot()
    }
    setRegistryShuttingDown(false)
    initialized = false
    stopReadiness()
    cleanupRan = false
  }
}

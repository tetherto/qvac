import { closeRpcResources } from '@/handlers/rpc-server'
import { initEnv, type EnvOptions } from '@/runtime/env'
import { disposeAllVectorIndexes } from '@/runtime/vector-index-registry'
import { cleanupDownloads } from '@/handlers/load-model/download-manager'
import { closeSeedingHyperdrives } from '@/handlers/load-model/hyperdrive'
import { getAllModelIds, unloadAllModels } from '@/runtime/model-registry'
import { closeRegistryClient, setRegistryShuttingDown } from '@/runtime/registry-client'
import {
  clearAllLoggingStreams,
  startLogBuffering,
  stopLogBufferingWithTimeout
} from '@/runtime/logging-stream-registry'
import { clearAllAddonLoggers, getEngineLogger, LOG_ID, ALL_LOG_ID } from '@/logging/index'
import { clearPlugins } from '@/plugins/index'
import { clearSessions } from '@/runtime/session-registry'
import { acquireCacheLock, releaseCacheLock } from '@/runtime/cache-lock'
import { releaseRunSlot } from '@/runtime/app-storage'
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
  logger.debug('Engine initialized')
}

export function isInitialized(): boolean {
  return initialized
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
async function runCleanup(): Promise<void> {
  if (cleanupPromise) return cleanupPromise
  if (cleanupRan) return
  cleanupPromise = (async () => {
    setRegistryShuttingDown(true)
    destroyResourceCollector()
    // Root shutdown ends every caller session; their models go with
    // `unloadAllModels` below and their requests with the engine.
    clearSessions()
    clearRegistries()
    const unloaded = unloadAllModels()
    await Promise.allSettled([
      disposeAllVectorIndexes(),
      cleanupDownloads(),
      unloaded,
      closeRegistryClient()
    ])
    // After the downloads: one that finishes while they wind down may still start seeding.
    await closeSeedingHyperdrives()
    // A model that failed to unload, such as one whose state was not saved,
    // stays loaded for a retry, with the RPC servers its buffers may use.
    await unloaded
    // Models may own buffers on our RPC servers. Release them before closing their sockets.
    await closeRpcResources()
    cleanupRan = true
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
    // Unlike close(), nothing retries after a terminate: close the RPC servers a
    // model that failed to unload kept open, before the isolate goes.
    await closeRpcResources().catch((closeError: unknown) => {
      logger.error('❌ Error closing RPC resources during pre-terminate cleanup:', closeError)
    })
    throw error
  } finally {
    // The run folder's lock descriptors outlive the isolate; a next one in this
    // process needs them free, even when a model failed to unload.
    releaseRunSlot()
  }
}

/**
 * Tear the engine down: run cleanup and release the cache lock. Safe to call
 * more than once. A model that fails to unload stays loaded and the call
 * rejects with its error, keeping the cache lock and the app's run folder
 * until a later call unloads it. Does not exit the process — the host owns that.
 */
export async function close(): Promise<void> {
  try {
    await runCleanup()
  } catch (error) {
    logger.error('❌ Error during cleanup:', error)
    throw error
  } finally {
    // A model that failed to unload is still loaded, so its process keeps the
    // cache and its app's storage until a later close unloads it.
    if (getAllModelIds().length === 0) {
      releaseCacheLock()
      releaseRunSlot()
    }
    setRegistryShuttingDown(false)
    initialized = false
    cleanupRan = false
  }
}

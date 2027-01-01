import type { AbortSignal } from 'bare-abort-controller'
import { QVACRegistryClient } from '@qvac/registry-client'
import { getRunPath } from '@/runtime/app-storage'
import { openRepairingStore } from '@/runtime/store-repair'
import {
  getLifecycleState,
  onResume,
  registerCorestore,
  unregisterCorestore,
  type SuspendableStore
} from '@/runtime/runtime-lifecycle'
import { getEngineLogger } from '@/logging/index'
import { getConfig } from '@/runtime/state'
import { DEFAULT_REGISTRY_CORE_KEY } from '@/constants/index'
import { DownloadCancelledError } from '@/errors/index'
import '@/runtime/dispose-symbols'

const logger = getEngineLogger()

// Each process opens its own registry store in its run folder, so no process
// waits on another's registry work. The store and its swarm stay open while a
// lease is held and close a grace period after the last one ends: an app that
// is not using the registry keeps no peer connections and no DHT node.

export interface AcquireRegistryClientOptions {
  signal?: AbortSignal | undefined
  /** The error a cancelled call rejects with. Defaults to `DownloadCancelledError`. */
  cancelled?: () => Error
}

// The registry client, held open until disposed. Hold one lease for as long as
// the client or anything it returned is in use, a download included.
export interface RegistryClientLease extends AsyncDisposable {
  readonly client: QVACRegistryClient
}

interface OpenStore {
  client: QVACRegistryClient
  lifecycle: SuspendableStore
}

// Long enough that the steps of one operation, or a user paging through
// results, reuse the open store instead of joining the swarm again.
const DEFAULT_IDLE_CLOSE_MS = 30_000

let idleCloseMs = DEFAULT_IDLE_CLOSE_MS
let store: OpenStore | null = null
let opening: Promise<OpenStore> | null = null
let closing: Promise<void> | null = null
let refs = 0
// Bumped on every close, so a lease from an earlier store cannot release a later one.
let generation = 0
let idleTimer: ReturnType<typeof setTimeout> | null = null
// Set while the engine shuts down: a store opened then would outlive the run folder's lock.
let shuttingDown = false

/** Refuse new registry calls from the start of engine shutdown until its run folder is released. */
export function setRegistryShuttingDown(value: boolean): void {
  shuttingDown = value
}

// Test seam: shorten the idle close. Called without an argument, restores the default.
export function setRegistryIdleCloseForTest(ms: number = DEFAULT_IDLE_CLOSE_MS): void {
  idleCloseMs = ms
}

/** Lease this process's registry client, opening its store if it is closed. */
export async function acquireRegistryClient(
  options: AcquireRegistryClientOptions = {}
): Promise<RegistryClientLease> {
  const cancelled = options.cancelled ?? (() => new DownloadCancelledError())
  for (;;) {
    if (options.signal?.aborted) throw cancelled()
    if (closing) await untilAborted(closing, options.signal, cancelled)
    if (shuttingDown) throw cancelled()
    if (store) return takeLease(store)
    opening ??= openStore().finally(() => {
      opening = null
    })
    const opened = await untilAborted(opening, options.signal, cancelled)
    // Closed by engine shutdown before this caller resumed.
    if (store === opened) return takeLease(opened)
  }
}

function takeLease(open: OpenStore): RegistryClientLease {
  refs++
  cancelIdleClose()
  const leaseGeneration = generation
  let released = false
  return {
    client: open.client,
    async [Symbol.asyncDispose]() {
      if (released) return
      released = true
      if (leaseGeneration !== generation) return
      refs--
      if (refs === 0) scheduleIdleClose()
    }
  }
}

function cancelIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
}

function scheduleIdleClose(): void {
  cancelIdleClose()
  const timer = setTimeout(closeIfIdle, idleCloseMs)
  // The wait alone must not keep the process running.
  ;(timer as { unref?: () => void }).unref?.()
  idleTimer = timer
}

function closeIfIdle(): void {
  idleTimer = null
  if (!store || refs > 0) return
  // A suspended store is left as the runtime put it; look again once it is back.
  if (getLifecycleState() !== 'active') {
    scheduleIdleClose()
    return
  }
  void closeStore('idle')
}

// A cancelled caller stops waiting; the open carries on for the others.
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  cancelled: () => Error
): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancelled())
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) reject(cancelled())
        else resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

async function openStore(): Promise<OpenStore> {
  const storage = getRunPath('registry-corestore', DEFAULT_REGISTRY_CORE_KEY)
  logger.info('🔗 Creating new registry client...')
  const client = await openRepairingStore(storage, () => openClient(storage))

  const lifecycle: SuspendableStore = {
    suspend: () => client.suspend(),
    resume: () => client.resume()
  }
  registerCorestore(lifecycle, { label: 'registry-client', createdAt: Date.now() })
  try {
    await matchLifecycle(client)
  } catch (error) {
    unregisterCorestore(lifecycle)
    await client.close().catch(() => {})
    throw error
  }
  store = { client, lifecycle }
  // Every caller may have been cancelled during the open, leaving no lease to end.
  scheduleIdleClose()
  logger.info('✅ Registry client ready')
  return store
}

async function openClient(storage: string): Promise<QVACRegistryClient> {
  // The client prints its log straight to the console, so it follows the
  // engine's console setting.
  const client = new QVACRegistryClient({
    registryCoreKey: DEFAULT_REGISTRY_CORE_KEY,
    storage,
    corestoreOpts: { wait: false },
    logger: { enabled: getConfig().loggerConsoleOutput === true }
  })
  try {
    await client.ready()
  } catch (error) {
    await releaseHandles(client)
    throw error
  }
  return client
}

// A store registered during a transition may have missed it: a suspend that
// already took its snapshot, or a resume that ran before this store suspended.
async function matchLifecycle(client: QVACRegistryClient): Promise<void> {
  const state = getLifecycleState()
  if (state !== 'suspending' && state !== 'suspended') return
  await client.suspend()
  const after = getLifecycleState()
  if (after === 'active') await client.resume()
  else if (after === 'resuming') {
    const stop = onResume(() => {
      stop()
      client.resume().catch((error: unknown) => {
        logger.warn('Registry client could not resume', { error })
      })
    })
  }
}

// A failed open never reaches the client's own close, and a failed close stops
// part way, so release what is still open: the store with its file lock, and
// the swarm. The next open of this run folder needs that lock.
async function releaseHandles(client: QVACRegistryClient): Promise<void> {
  const opened = client as unknown as {
    hyperswarm: { destroy(): Promise<void> } | null
    corestore: { close(): Promise<void> } | null
  }
  try {
    await opened.hyperswarm?.destroy()
  } catch {}
  try {
    await opened.corestore?.close()
  } catch {}
}

function closeStore(reason: 'idle' | 'shutdown'): Promise<void> {
  const open = store!
  store = null
  refs = 0
  generation++
  cancelIdleClose()
  logger.info(`🔌 Closing registry client (${reason})...`)
  closing = (async () => {
    try {
      await open.client.close()
      logger.info('✅ Registry client closed')
    } catch (error) {
      logger.error(
        '❌ Error closing registry client:',
        error instanceof Error ? error.message : String(error)
      )
      await releaseHandles(open.client)
    } finally {
      unregisterCorestore(open.lifecycle)
    }
  })().finally(() => {
    closing = null
  })
  return closing
}

/** Close the store, releasing every lease still held. Used by engine shutdown. */
export async function closeRegistryClient(): Promise<void> {
  if (opening) await opening.catch(() => {})
  if (store) await closeStore('shutdown')
  else if (closing) await closing
}

export function hasActiveRegistryClient(): boolean {
  return store !== null
}

import type { AbortSignal } from 'bare-abort-controller'
import { QVACRegistryClient } from '@qvac/registry-client'
import { getRunPath } from '@/runtime/app-storage'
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

// Each process opens its own registry store in its run folder and keeps it open
// until the engine closes, so no process waits on another's registry work.

export interface GetRegistryClientOptions {
  signal?: AbortSignal | undefined
  /** The error a cancelled call rejects with. Defaults to `DownloadCancelledError`. */
  cancelled?: () => Error
}

interface OpenStore {
  client: QVACRegistryClient
  lifecycle: SuspendableStore
}

let store: OpenStore | null = null
let opening: Promise<OpenStore> | null = null
let closing: Promise<void> | null = null
// Set while the engine shuts down: a store opened then would outlive the run folder's lock.
let shuttingDown = false

/** Refuse new registry calls from the start of engine shutdown until its run folder is released. */
export function setRegistryShuttingDown(value: boolean): void {
  shuttingDown = value
}

/** This process's registry client, opening its store on first use. */
export async function getRegistryClient(
  options: GetRegistryClientOptions = {}
): Promise<QVACRegistryClient> {
  const cancelled = options.cancelled ?? (() => new DownloadCancelledError())
  if (options.signal?.aborted || shuttingDown) throw cancelled()
  if (store) return store.client
  if (closing) await closing
  if (shuttingDown) throw cancelled()
  opening ??= openStore().finally(() => {
    opening = null
  })
  const opened = await untilAborted(opening, options.signal, cancelled)
  return opened.client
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
    await discardFailedOpen(client)
    throw error
  }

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
  logger.info('✅ Registry client ready')
  return store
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

// A failed open never reaches the client's own close, so release what it had
// opened: the store with its file lock, and the swarm.
async function discardFailedOpen(client: QVACRegistryClient): Promise<void> {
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

/** Close the store. Used by engine shutdown. */
export async function closeRegistryClient(): Promise<void> {
  if (opening) await opening.catch(() => {})
  const open = store
  if (!open) return
  store = null
  logger.info('🔌 Closing registry client...')
  closing = (async () => {
    try {
      await open.client.close()
      logger.info('✅ Registry client closed')
    } catch (error) {
      logger.error(
        '❌ Error closing registry client:',
        error instanceof Error ? error.message : String(error)
      )
    } finally {
      unregisterCorestore(open.lifecycle)
    }
  })().finally(() => {
    closing = null
  })
  await closing
}

export function hasActiveRegistryClient(): boolean {
  return store !== null
}

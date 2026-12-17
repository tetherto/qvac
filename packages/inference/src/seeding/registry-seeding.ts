import path from 'bare-path'
import type { AbortSignal } from 'bare-abort-controller'
import { QVACRegistryClient } from '@qvac/registry-client'
import { DEFAULT_REGISTRY_CORE_KEY } from '@/constants/index'
import { getConfig } from '@/runtime/state'
import {
  getLifecycleState,
  registerCorestore,
  unregisterCorestore,
  type SuspendableStore
} from '@/runtime/runtime-lifecycle'
import { DEFAULT_REGISTRY_STREAM_TIMEOUT_MS } from '@/handlers/load-model/registry-client-options'
import { DownloadCancelledError, SeedingFailedError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import type { SeedBlobBinding } from '@/seeding/seed-list'
import type { LimitedConnection, UploadLimiter } from '@/seeding/upload-limiter'

const logger = getEngineLogger()

// The one place that depends on the registry client's seeding calls. They are
// read structurally, so a client without them is refused here by name.
interface SeedingCalls {
  seedBlob(binding: SeedBlobBinding): Promise<void>
  unseedBlob(binding: SeedBlobBinding, options?: { clearBlocks?: boolean }): Promise<void>
  downloadBlobBlocks(
    binding: SeedBlobBinding,
    options?: {
      signal?: AbortSignal
      timeout?: number
      maxRetries?: number
      clearBlocksOnCancel?: () => boolean
    }
  ): Promise<void>
}

const BLOCKS_MISSING = 'BLOB_BLOCKS_MISSING'

export interface SeedRegistryClient {
  /** The client itself, for a download that keeps its blocks in this store. */
  readonly client: QVACRegistryClient
  /** Announce and serve a blob, fetching the blocks this store lacks first. */
  seed(binding: SeedBlobBinding, signal?: AbortSignal): Promise<void>
  /** Stop serving a blob and free its blocks. */
  unseed(binding: SeedBlobBinding): Promise<void>
  close(): Promise<void>
}

export type SeedRegistryClientFactory = (
  storage: string,
  limiter: UploadLimiter
) => Promise<SeedRegistryClient>

let factory: SeedRegistryClientFactory = openRegistryClient

/** Replace the registry client the seed store opens. For tests. */
export function setSeedRegistryClientFactoryForTest(
  replacement: SeedRegistryClientFactory | undefined
): void {
  factory = replacement ?? openRegistryClient
}

export function getSeedRegistryDir(seedDir: string): string {
  return path.join(seedDir, 'registry')
}

/** Open the registry client that keeps and serves the app's seeded registry blocks. */
export function openSeedRegistryClient(
  storage: string,
  limiter: UploadLimiter
): Promise<SeedRegistryClient> {
  return factory(storage, limiter)
}

async function openRegistryClient(
  storage: string,
  limiter: UploadLimiter
): Promise<SeedRegistryClient> {
  const client = new QVACRegistryClient({
    registryCoreKey: DEFAULT_REGISTRY_CORE_KEY,
    storage,
    corestoreOpts: { wait: false },
    logger: { enabled: getConfig().loggerConsoleOutput === true }
  })
  const opened = client as unknown as {
    hyperswarm: {
      destroy(): Promise<void>
      on(event: 'connection', listener: (connection: LimitedConnection) => void): void
    } | null
    corestore: { close(): Promise<void> } | null
  }
  try {
    await client.ready()
  } catch (error) {
    // A failed open never reaches the client's own close.
    await opened.hyperswarm?.destroy().catch(() => {})
    await opened.corestore?.close().catch(() => {})
    throw new SeedingFailedError('could not open the registry seed store', error)
  }

  const calls = client as unknown as Partial<SeedingCalls>
  if (
    typeof calls.seedBlob !== 'function' ||
    typeof calls.unseedBlob !== 'function' ||
    typeof calls.downloadBlobBlocks !== 'function'
  ) {
    await client.close().catch(() => {})
    throw new SeedingFailedError(
      'the installed @qvac/registry-client cannot seed; registry models need a newer version'
    )
  }
  const seeding = calls as SeedingCalls

  opened.hyperswarm?.on('connection', (connection) => limiter.attach(connection))

  const lifecycle: SuspendableStore = {
    suspend: () => client.suspend(),
    resume: () => client.resume()
  }
  registerCorestore(lifecycle, { label: 'seed-registry-client', createdAt: Date.now() })
  const state = getLifecycleState()
  if (state === 'suspending' || state === 'suspended') await client.suspend().catch(() => {})

  return {
    client,
    async seed(binding, signal) {
      if (signal?.aborted) throw new DownloadCancelledError()
      try {
        await seeding.seedBlob.call(client, binding)
        return
      } catch (error) {
        if (!isBlocksMissing(error)) throw error
      }
      logger.info('Fetching the blocks of a registry model to seed it')
      const config = getConfig()
      try {
        await seeding.downloadBlobBlocks.call(client, binding, {
          timeout: config.registryStreamTimeoutMs ?? DEFAULT_REGISTRY_STREAM_TIMEOUT_MS,
          ...(config.registryDownloadMaxRetries !== undefined && {
            maxRetries: config.registryDownloadMaxRetries
          }),
          // An interrupted fetch resumes from its blocks; unseed() frees them.
          clearBlocksOnCancel: () => false,
          ...(signal && { signal })
        })
      } catch (error) {
        if (signal?.aborted) throw new DownloadCancelledError()
        throw error
      }
      await seeding.seedBlob.call(client, binding)
    },
    async unseed(binding) {
      await seeding.unseedBlob.call(client, binding, { clearBlocks: true })
    },
    async close() {
      try {
        await client.close()
      } finally {
        unregisterCorestore(lifecycle)
      }
    }
  }
}

function isBlocksMissing(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === BLOCKS_MISSING
}

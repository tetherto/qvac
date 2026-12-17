import fs from 'bare-fs'
import path from 'bare-path'
import Corestore from 'corestore'
import Hyperswarm, { type Connection } from 'hyperswarm'
import Hyperdrive from 'hyperdrive'
import type { BlobsCore, HyperdriveBlob } from 'hyperdrive'
import type { Readable, Writable } from 'bare-stream'
import type { AbortSignal } from 'bare-abort-controller'
import { Buffer } from 'bare-buffer'
import { getSwarmOptions } from '@/runtime/swarm-options'
import {
  getLifecycleState,
  registerCorestore,
  registerSwarm,
  unregisterCorestore,
  unregisterSwarm
} from '@/runtime/runtime-lifecycle'
import { DownloadCancelledError, SeedingFailedError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import type { LimitedConnection, UploadLimiter } from '@/seeding/upload-limiter'

const logger = getEngineLogger()

// Part of every dedicated address: changing it changes the addresses.
const ADDRESS_NAMESPACE = 'qvac-seed-address:'
const STORE_LABEL = 'seed-store'

export interface SeedStore {
  /** The Hyperdrive of a dedicated address, writable, opened once. */
  openDedicated(name: string): Promise<Hyperdrive>
  /** A replica of somebody else's Hyperdrive, opened once. */
  openReplica(key: string): Promise<Hyperdrive>
  /** Announce a drive and serve it. `lookup` also connects to its other peers. */
  announce(drive: Hyperdrive, lookup: boolean): void
  unannounce(drive: Hyperdrive): Promise<void>
  /** Resolves once the announced topics were looked up, or at once without a swarm. */
  flush(): Promise<void>
  closeDrive(drive: Hyperdrive): Promise<void>
  /** False when seeding is disabled: the store is open but nothing is announced. */
  readonly online: boolean
  close(): Promise<void>
}

export interface SeedStoreOptions {
  dir: string
  /** Open a swarm. Without one nothing is announced, served or fetched. */
  online: boolean
  limiter: UploadLimiter
}

/** Open the app's seed store. Only the process that owns seeding calls this. */
export async function openSeedStore(options: SeedStoreOptions): Promise<SeedStore> {
  fs.mkdirSync(options.dir, { recursive: true })
  const corestore = new Corestore(options.dir)
  let swarm: Hyperswarm | null = null
  try {
    await corestore.ready()
    if (options.online) {
      swarm = new Hyperswarm(getSwarmOptions())
      swarm.on('connection', (connection: Connection) => {
        options.limiter.attach(connection as unknown as LimitedConnection)
        corestore.replicate(connection)
      })
    }
  } catch (error) {
    await swarm?.destroy().catch(() => {})
    await corestore.close().catch(() => {})
    throw error
  }

  registerCorestore(corestore, { label: STORE_LABEL, createdAt: Date.now() })
  if (swarm) registerSwarm(swarm, { label: STORE_LABEL, createdAt: Date.now() })
  // Opened while the runtime is suspended: the resume that follows wakes both.
  const lifecycle = getLifecycleState()
  if (lifecycle === 'suspending' || lifecycle === 'suspended') {
    await corestore.suspend().catch(() => {})
    if (swarm && !swarm.suspended) await swarm.suspend().catch(() => {})
  }

  const drives = new Map<string, Promise<Hyperdrive>>()
  const announced = new Set<Hyperdrive>()

  function open(id: string, create: () => Hyperdrive): Promise<Hyperdrive> {
    let opening = drives.get(id)
    if (!opening) {
      opening = (async () => {
        const drive = create()
        try {
          await drive.ready()
        } catch (error) {
          await drive.close().catch(() => {})
          throw error
        }
        return drive
      })()
      drives.set(id, opening)
      opening.catch(() => drives.delete(id))
    }
    return opening
  }

  async function closeDrive(drive: Hyperdrive): Promise<void> {
    for (const [id, opening] of drives) {
      if ((await opening.catch(() => null)) === drive) drives.delete(id)
    }
    await unannounce(drive)
    await drive.close().catch((error: unknown) => {
      logger.debug('Could not close a seeded drive', { error })
    })
  }

  async function unannounce(drive: Hyperdrive): Promise<void> {
    if (!announced.delete(drive) || !swarm) return
    try {
      await swarm.leave(drive.discoveryKey)
    } catch (error) {
      logger.debug('Could not leave a seeded topic', { error })
    }
  }

  return {
    online: swarm !== null,
    // Each drive gets its own session: closing a drive closes the store it was given.
    openDedicated: (name) =>
      open(`name:${name}`, () => new Hyperdrive(corestore.namespace(ADDRESS_NAMESPACE + name))),
    openReplica: (key) =>
      open(`key:${key}`, () => new Hyperdrive(corestore.session(), Buffer.from(key, 'hex'))),
    announce(drive, lookup) {
      if (!swarm || announced.has(drive)) return
      announced.add(drive)
      swarm.join(drive.discoveryKey, { server: true, client: lookup })
    },
    unannounce,
    async flush() {
      if (swarm) await swarm.flush()
    },
    closeDrive,
    async close() {
      try {
        if (swarm) {
          // Not suspended first: a suspended swarm cannot withdraw its announcements.
          await swarm.destroy().catch((error: unknown) => {
            logger.debug('Could not destroy the seeding swarm', { error })
          })
        }
        for (const opening of drives.values()) {
          const drive = await opening.catch(() => null)
          await drive?.close().catch(() => {})
        }
        drives.clear()
        announced.clear()
        await corestore.close()
      } finally {
        if (swarm) unregisterSwarm(swarm)
        unregisterCorestore(corestore)
      }
    }
  }
}

export function getSeedStoreDir(seedDir: string): string {
  return path.join(seedDir, 'store')
}

export interface StoredFile {
  blob: HyperdriveBlob
  /** The SHA-256 recorded when this engine published the file, on a dedicated address. */
  sha256: string | undefined
}

/** The file's entry when the drive holds it with every block. */
export async function findStoredFile(
  drive: Hyperdrive,
  drivePath: string
): Promise<StoredFile | null> {
  const entry = await drive.entry(drivePath, { wait: false }).catch(() => null)
  const blob = entry?.value?.blob
  if (!blob) return null
  const blobs = await drive.getBlobs()
  const complete =
    blob.blockLength === 0 ||
    (await blobs.core.has(blob.blockOffset, blob.blockOffset + blob.blockLength))
  if (!complete) return null
  const sha256 = entry.value?.metadata?.['sha256']
  return { blob, sha256: typeof sha256 === 'string' ? sha256 : undefined }
}

/**
 * Write a file into a drive at `drivePath`, replacing what the drive held: an
 * address serves one file. The blocks of what it replaces are freed.
 */
export async function publishFile(
  drive: Hyperdrive,
  drivePath: string,
  filePath: string,
  sha256: string | undefined,
  signal: AbortSignal | undefined
): Promise<void> {
  if (signal?.aborted) throw new DownloadCancelledError()
  const blobs = await drive.getBlobs()
  const replaced = await listBlobs(drive)
  const lengthBefore = (blobs.core as unknown as { length: number }).length

  const source = fs.createReadStream(filePath) as unknown as Readable
  const target = drive.createWriteStream(drivePath, {
    ...(sha256 !== undefined && { metadata: { sha256 } })
  }) as unknown as Writable
  const closed = new Promise<void>((resolve) => target.once('close', resolve))
  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new DownloadCancelledError())
      signal?.addEventListener('abort', onAbort, { once: true })
      const settle = (error?: unknown) => {
        signal?.removeEventListener('abort', onAbort)
        if (error === undefined) resolve()
        else reject(error instanceof Error ? error : new Error(String(error)))
      }
      source.on('error', settle)
      target.on('error', settle)
      closed.then(() => settle())
      source.pipe(target)
    })
  } catch (error) {
    source.destroy()
    target.destroy()
    // Appends still in flight land before the stream closes.
    await closed
    // The entry is written last, so a failed write leaves only blocks nothing names.
    const lengthAfter = (blobs.core as unknown as { length: number }).length
    await clearRange(blobs.core, lengthBefore, lengthAfter)
    if (error instanceof DownloadCancelledError) throw error
    throw new SeedingFailedError(`could not store ${path.basename(filePath)}`, error)
  }

  for (const old of replaced) {
    if (old.key !== drivePath) await drive.del(old.key).catch(() => {})
    await clearRange(blobs.core, old.blob.blockOffset, old.blob.blockOffset + old.blob.blockLength)
  }
}

/** Remove every file from a drive and free its blocks. The drive keeps its address. */
export async function emptyDrive(drive: Hyperdrive): Promise<void> {
  const blobs = await drive.getBlobs()
  for (const old of await listBlobs(drive)) {
    await drive.del(old.key).catch(() => {})
    await clearRange(blobs.core, old.blob.blockOffset, old.blob.blockOffset + old.blob.blockLength)
  }
}

async function listBlobs(drive: Hyperdrive): Promise<{ key: string; blob: HyperdriveBlob }[]> {
  const found: { key: string; blob: HyperdriveBlob }[] = []
  for await (const entry of drive.list('/', { recursive: true, wait: false })) {
    const blob = entry.value?.blob
    if (blob) found.push({ key: entry.key, blob })
  }
  return found
}

async function clearRange(core: BlobsCore, start: number, end: number): Promise<void> {
  if (end <= start) return
  try {
    await core.clear(start, end)
  } catch (error) {
    logger.debug('Could not free seeded blocks', { error })
  }
}

import fs, { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { AbortController, type AbortSignal } from 'bare-abort-controller'
import type Hyperdrive from 'hyperdrive'
import { Buffer } from 'bare-buffer'
import { QvacErrorBase } from '@qvac/error'
import { DEFAULT_SEED_UPLOAD_LIMIT } from '@/schemas/config'
import {
  hyperdriveUrlSchema,
  registryUrlSchema,
  SUPPORTED_ARCHIVE_EXTENSIONS,
  type SeedAddress,
  type SeedEntry,
  type SeedState
} from '@/schemas/index'
import { getConfig, getConfiguredCacheDir, isAndroid, isIOS, isMobile } from '@/runtime/state'
import { appFolderName, getAppName } from '@/runtime/app-storage'
import { getModelByPath, getModelBySrc } from '@/models/registry/models'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import { getHyperdriveCachePath } from '@/handlers/load-model/hyperdrive'
import { planRegistryModelFiles } from '@/handlers/load-model/registry-delete'
import { getCoremlBundle } from '@/handlers/load-model/coreml-bundle'
import type { DownloadHooks, DownloadRequestBinding } from '@/handlers/load-model/types'
import {
  calculateCachedFileChecksum,
  detectShardedModel,
  getShardedModelCacheDir
} from '@/utils/index'
import {
  managedRelPath,
  sharedPathForLink,
  unitOf,
  unitsForSharedPaths
} from '@/utils/cache/model-links'
import {
  DownloadCancelledError,
  SeedingFailedError,
  SeedingNotSupportedError,
  SeedingOwnedByAnotherProcessError,
  SeedingSourceNotSupportedError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import {
  getSeedDir,
  readSeedList,
  updateSeedList,
  type SeedBlobBinding,
  type SeedFile,
  type SeedRecord
} from '@/seeding/seed-list'
import { tryTakeSeedOwnership, type SeedOwnership } from '@/seeding/seed-owner'
import {
  emptyDrive,
  findStoredFile,
  getSeedStoreDir,
  openSeedStore,
  publishFile,
  type SeedStore
} from '@/seeding/seed-store'
import {
  getSeedRegistryDir,
  openSeedRegistryClient,
  type SeedRegistryClient
} from '@/seeding/registry-seeding'
import { createUploadLimiter, type UploadLimiter } from '@/seeding/upload-limiter'
import { setSeedRemovalListener } from '@/seeding/removal'

const logger = getEngineLogger()

// How often a process looks at the app's seed list: to take over from an owner
// that exited, to act on removals other processes marked, and to retry.
const WATCH_INTERVAL_MS = 2_000
const RETRY_MIN_MS = 5_000
const RETRY_MAX_MS = 5 * 60_000
const DRIVE_ENTRY_TIMEOUT_MS = 30_000

interface SeedStatus {
  state: 'seeding' | 'pending'
  error?: string
  attempts: number
  retryAt: number
}

// What the process that owns the app's seed stores holds.
interface Runtime {
  seedDir: string
  ownership: SeedOwnership
  limiter: UploadLimiter
  /** False while seeding is disabled: nothing is announced, served or fetched. */
  online: boolean
  store: Promise<SeedStore> | null
  registry: Promise<SeedRegistryClient> | null
  status: Map<string, SeedStatus>
  /** Removals that failed, by record id: the watch waits before it tries one again. */
  failedRemovals: Map<string, { attempts: number; retryAt: number }>
}

let runtime: Runtime | null = null
let started = false
let shutDown = false
let queue: Promise<unknown> = Promise.resolve()
let timer: ReturnType<typeof setTimeout> | null = null
let ticking = false
let tickFailure: string | undefined
let background: AbortController | null = null
let otherOwnerPid: number | undefined
let ownedElsewhere = false
const userWork = new Set<AbortController>()

export interface SeedModelParams {
  modelSrc: string
  sha256Checksum?: string | undefined
  address?: SeedAddress | undefined
}

export interface SeedModelContext {
  signal?: AbortSignal | undefined
  requestBinding?: DownloadRequestBinding | undefined
}

export type StopSeedingTarget = { modelSrc: string } | { address: SeedAddress } | { all: true }

export interface SeedingStatus {
  enabled: boolean
  owner: boolean
  ownerPid?: number
  uploadLimitBytesPerSecond: number
  seeds: SeedEntry[]
}

// ============== Engine lifecycle ==============

/**
 * Start watching the app's seed list. Seeding of the listed models resumes in
 * the background; nothing here delays or fails the engine's start.
 */
export function startSeeding(): void {
  if (!isSupported()) return
  shutDown = false
  if (started) return
  started = true
  background = new AbortController()
  tick()
}

/** Stop serving and close the seed stores. The seed list and the blocks stay. */
export async function closeSeeding(): Promise<void> {
  shutDown = true
  started = false
  if (timer !== null) clearTimeout(timer)
  timer = null
  background?.abort(new DownloadCancelledError())
  background = null
  for (const controller of userWork) controller.abort(new DownloadCancelledError())
  await enqueue(async () => {
    const current = runtime
    runtime = null
    ownedElsewhere = false
    otherOwnerPid = undefined
    if (!current) return
    try {
      const registry = await current.registry?.catch(() => null)
      await registry?.close().catch((error: unknown) => {
        logger.warn('Could not close the registry seed store', { error })
      })
      const store = await current.store?.catch(() => null)
      await store?.close().catch((error: unknown) => {
        logger.warn('Could not close the seed store', { error })
      })
    } finally {
      current.limiter.destroy()
      current.ownership.release()
    }
  })
}

// ============== Public operations ==============

/** Persist a model in the app's seed list and serve it. Resolves once it is served or paused. */
export async function seedModel(
  params: SeedModelParams,
  context: SeedModelContext = {}
): Promise<SeedEntry> {
  assertSupported()
  const target = classifySource(params)
  ensureStarted()

  const controller = new AbortController()
  const onAbort = () => controller.abort(new DownloadCancelledError())
  context.signal?.addEventListener('abort', onAbort, { once: true })
  if (context.signal?.aborted) controller.abort(new DownloadCancelledError())
  userWork.add(controller)
  const signal = controller.signal
  // A model the user asked for goes before models resuming in the background.
  preemptBackground()

  try {
    // Before any download: a process that does not own seeding is refused at once.
    await enqueue(() => {
      takeOwnership()
    })
    const prepared = await prepareRecord(target, params, signal, context.requestBinding)
    // Again: a model that began resuming during the download would hold this call back.
    preemptBackground()
    return await enqueue(async () => {
      const current = takeOwnership()
      await removeMarked(current)

      const existed = readSeedList(current.seedDir).some((record) => record.id === prepared.id)
      const { localFile, ...unlisted } = prepared
      let record: SeedRecord = unlisted
      try {
        if (signal.aborted) throw new DownloadCancelledError()
        record = await storeRecord(current, prepared, signal)
        // A removal since the model was resolved found no record of this call to mark.
        if (localFile !== undefined && !fs.existsSync(localFile)) {
          throw new SeedingFailedError(`${record.modelSrc} was removed while it was being seeded`)
        }
        updateSeedList(current.seedDir, (records) => [
          ...records.filter((other) => other.id !== record.id),
          record
        ])
      } catch (error) {
        // Never listed: nothing else frees the blocks this call put in an open store.
        const store = record.kind === 'registry' ? current.registry : current.store
        if (!existed && store !== null) await forget(current, record)
        throw error
      }
      current.status.delete(record.id)
      try {
        await activate(current, record, signal)
      } catch (error) {
        if (existed) {
          markPending(current, record.id, error)
        } else {
          await forget(current, record)
        }
        throw error
      }
      return toEntry(record, stateOf(record.id))
    })
  } catch (error) {
    if (signal.aborted && !(error instanceof DownloadCancelledError)) {
      throw new DownloadCancelledError(error)
    }
    throw toSeedingError(error)
  } finally {
    context.signal?.removeEventListener('abort', onAbort)
    userWork.delete(controller)
    tick()
  }
}

/** Stop seeding and free the kept blocks. The model files stay. Returns how many stopped. */
export async function stopSeeding(target: StopSeedingTarget): Promise<number> {
  assertSupported()
  ensureStarted()
  preemptBackground()
  try {
    return await enqueue(async () => {
      const seedDir = getSeedDir()
      const matched = readSeedList(seedDir).filter(
        (record) => record.removing !== true && matchesTarget(record, target)
      )
      if (matched.length === 0) return 0
      const current = takeOwnership()
      const ids = new Set(matched.map((record) => record.id))
      updateSeedList(seedDir, (records) =>
        records.map((record) => (ids.has(record.id) ? { ...record, removing: true } : record))
      )
      await removeMarked(current)
      return matched.length
    })
  } catch (error) {
    throw toSeedingError(error)
  } finally {
    tick()
  }
}

// A store or file failure reaches the caller as a seeding error, with its cause.
function toSeedingError(error: unknown): unknown {
  if (error instanceof QvacErrorBase) return error
  return new SeedingFailedError(error instanceof Error ? error.message : String(error), error)
}

/** What the app seeds and at which address. Reads the list; opens nothing. */
export function getSeedingStatus(): SeedingStatus {
  assertSupported()
  const config = getConfig().seeding
  const records = readSeedList(getSeedDir()).filter((record) => record.removing !== true)
  return {
    enabled: isEnabled(),
    owner: runtime !== null,
    ...(runtime === null && otherOwnerPid !== undefined && { ownerPid: otherOwnerPid }),
    uploadLimitBytesPerSecond: config?.uploadLimitBytesPerSecond ?? DEFAULT_SEED_UPLOAD_LIMIT,
    seeds: records.map((record) => toEntry(record, stateOf(record.id)))
  }
}

// ============== Ownership and the watch ==============

function isSupported(): boolean {
  return !isMobile() && !isAndroid() && !isIOS()
}

function assertSupported(): void {
  if (!isSupported()) throw new SeedingNotSupportedError()
}

function isEnabled(): boolean {
  return getConfig().seeding?.enabled !== false
}

function ensureStarted(): void {
  if (shutDown) throw new SeedingFailedError('the engine is closing')
  startSeeding()
}

function enqueue<T>(work: () => Promise<T> | T): Promise<T> {
  const run = queue.then(work, work)
  queue = run.catch(() => {})
  return run
}

function preemptBackground(): void {
  background?.abort(new DownloadCancelledError())
  background = started ? new AbortController() : null
}

function takeOwnership(): Runtime {
  if (runtime) return runtime
  if (!started) throw new SeedingFailedError('the engine is closing')
  const seedDir = getSeedDir()
  let attempt
  try {
    attempt = tryTakeSeedOwnership(seedDir)
  } catch (error) {
    throw new SeedingFailedError(`cannot use the seed folder ${seedDir}`, error)
  }
  if (!attempt.owned) {
    ownedElsewhere = true
    otherOwnerPid = attempt.ownerPid
    throw new SeedingOwnedByAnotherProcessError(attempt.ownerPid)
  }
  ownedElsewhere = false
  otherOwnerPid = undefined
  const limit = getConfig().seeding?.uploadLimitBytesPerSecond ?? DEFAULT_SEED_UPLOAD_LIMIT
  runtime = {
    seedDir,
    ownership: attempt.ownership,
    limiter: createUploadLimiter(limit),
    online: isEnabled(),
    store: null,
    registry: null,
    status: new Map(),
    failedRemovals: new Map()
  }
  logger.info(`This process owns seeding for ${getAppName()}`)
  return runtime
}

function tick(): void {
  if (!started || ticking) return
  ticking = true
  enqueue(runTick)
    .then(
      () => {
        tickFailure = undefined
      },
      (error: unknown) => {
        // Once per cause: the watch runs every few seconds.
        const message = error instanceof Error ? error.message : String(error)
        if (message !== tickFailure) logger.warn('Seeding could not resume', { error })
        tickFailure = message
      }
    )
    .finally(() => {
      ticking = false
      scheduleTick()
    })
}

function scheduleTick(): void {
  if (!started) return
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    tick()
  }, WATCH_INTERVAL_MS)
  // The watch alone never keeps the process alive.
  const unref = (timer as unknown as { unref?: () => void }).unref
  if (typeof unref === 'function') unref.call(timer)
}

async function runTick(): Promise<void> {
  if (!started) return
  if (!runtime) {
    // An app that seeds nothing opens nothing and takes no lock.
    if (readSeedList(getSeedDir()).length === 0) {
      ownedElsewhere = false
      otherOwnerPid = undefined
      return
    }
    try {
      takeOwnership()
    } catch (error) {
      if (error instanceof SeedingOwnedByAnotherProcessError) return
      throw error
    }
  }
  const current = runtime
  if (!current) return
  await removeMarked(current, false)
  await resumeListed(current)
}

// A removal in this app marked seeded models: act on it now when this process can.
setSeedRemovalListener(async (appFolder) => {
  if (!started || appFolder !== appFolderName(getAppName())) return
  preemptBackground()
  await enqueue(async () => {
    if (!started) return
    try {
      await removeMarked(takeOwnership())
    } catch (error) {
      // Another process owns the stores and acts on the mark within its watch interval.
      if (!(error instanceof SeedingOwnedByAnotherProcessError)) throw error
    }
  }).catch((error: unknown) => {
    logger.warn('Could not stop seeding a removed model yet', { error })
  })
})

// ============== Classifying and preparing a source ==============

type SeedTarget =
  | { kind: 'registry'; registryPath: string; registrySource: string }
  | { kind: 'hyperdrive'; key: string; drivePath: string }
  | { kind: 'dedicated'; name: string; fileName: string }

function classifySource(params: SeedModelParams): SeedTarget {
  const src = params.modelSrc
  if (src === '') throw new SeedingSourceNotSupportedError(src, 'it names no model')
  if (params.address === undefined) {
    if (src.startsWith('registry://')) {
      const parsed = registryUrlSchema.safeParse(src)
      if (!parsed.success) {
        throw new SeedingSourceNotSupportedError(src, 'it is not a registry://source/path source')
      }
      return { kind: 'registry', ...parsed.data }
    }
    if (src.startsWith('pear://')) {
      const parsed = hyperdriveUrlSchema.safeParse(src)
      if (!parsed.success) {
        throw new SeedingSourceNotSupportedError(src, 'it is not a pear://<key>/<file> source')
      }
      return { kind: 'hyperdrive', key: parsed.data.key.toLowerCase(), drivePath: parsed.data.path }
    }
  }
  const fileName = fileNameOf(src)
  if (fileName === '') throw new SeedingSourceNotSupportedError(src, 'it names no file')
  assertSingleFile(src, fileName)
  return { kind: 'dedicated', name: params.address?.name ?? fileName, fileName }
}

function fileNameOf(src: string): string {
  const withoutQuery = /^https?:\/\//.test(src) ? (src.split(/[?#]/)[0] ?? '') : src
  const name = withoutQuery.split(/[\\/]/).pop() ?? ''
  try {
    return /^https?:\/\//.test(src) ? decodeURIComponent(name) : name
  } catch {
    return name
  }
}

// A dedicated address serves one file, with the one checksum its source carries.
function assertSingleFile(src: string, fileName: string): void {
  const reason = 'the model is made of several files and a dedicated address serves one'
  const lower = fileName.toLowerCase()
  if (
    detectShardedModel(fileName).isSharded ||
    SUPPORTED_ARCHIVE_EXTENSIONS.some((extension) => lower.endsWith(extension))
  ) {
    throw new SeedingSourceNotSupportedError(src, reason)
  }
  const registry = src.startsWith('registry://') ? registryUrlSchema.safeParse(src) : undefined
  if (!registry?.success) return
  const { registryPath, registrySource } = registry.data
  const entry = getModelByPath(registryPath)
  if (
    entry?.companionSet ||
    entry?.shardMetadata?.length ||
    getCoremlBundle(registrySource, registryPath)
  ) {
    throw new SeedingSourceNotSupportedError(src, reason)
  }
}

interface PreparedRecord extends SeedRecord {
  /** Where the model resolved to on this device. A dedicated address is filled from it. */
  localFile?: string
}

async function prepareRecord(
  target: SeedTarget,
  params: SeedModelParams,
  signal: AbortSignal,
  requestBinding: DownloadRequestBinding | undefined
): Promise<PreparedRecord> {
  const modelSrc = params.modelSrc
  const modelsDir = path.resolve(getConfiguredCacheDir())
  const base = { modelSrc, createdAt: new Date().toISOString() }
  const source =
    params.sha256Checksum === undefined
      ? modelSrc
      : { src: modelSrc, sha256Checksum: params.sha256Checksum }
  const hooks: DownloadHooks = { ...(requestBinding !== undefined && { requestBinding }) }

  if (target.kind === 'hyperdrive') {
    const catalog = getModelBySrc(target.drivePath, target.key)
    const shards = detectShardedModel(target.drivePath).isSharded
      ? catalog?.shardMetadata
      : undefined
    const files: SeedFile[] = shards?.length
      ? shards.map((shard) => ({
          drivePath: toDrivePath(shard.filename),
          sha256: shard.sha256Checksum,
          size: shard.expectedSize
        }))
      : [
          {
            drivePath: toDrivePath(target.drivePath),
            sha256: params.sha256Checksum?.toLowerCase() ?? catalog?.sha256Checksum,
            size: catalog?.expectedSize
          }
        ]
    const cached = shards?.length
      ? getShardedModelCacheDir(target.key)
      : getHyperdriveCachePath(target.key, target.drivePath)
    return {
      ...base,
      id: `hyperdrive:${target.key}/${target.drivePath}`,
      kind: 'hyperdrive',
      key: target.key,
      files,
      modelsDir,
      units: unitsForSharedPaths([cached], modelsDir)
    }
  }

  if (target.kind === 'registry') {
    // Through the seed store when it can: the blocks then stay where they are served from.
    const online = runtime?.online === true
    const resolved = await resolveModelPath(source, undefined, signal, {
      ...hooks,
      ...(online && { seedRegistryClient: seedRegistryClientForDownload })
    })
    const plan = await planRegistryModelFiles(target.registryPath, target.registrySource)
    const bindings = plan.bindings.map(toSeedBinding)
    if (bindings.length === 0) {
      throw new SeedingFailedError(`the registry lists no blob for ${modelSrc}`)
    }
    return {
      ...base,
      id: `registry:${modelSrc}`,
      kind: 'registry',
      bindings,
      modelsDir,
      units: unitsForSharedPaths(plan.targets, modelsDir),
      localFile: resolved
    }
  }

  const linked = await resolveModelPath(source, undefined, signal, hooks)
  let stats
  try {
    stats = await fsPromises.stat(linked)
  } catch (error) {
    throw new SeedingFailedError(`${linked} cannot be read`, error)
  }
  if (!stats.isFile()) {
    throw new SeedingSourceNotSupportedError(
      modelSrc,
      'the model is made of several files and a dedicated address serves one'
    )
  }
  const sha256 = await calculateCachedFileChecksum(linked)
  if (signal.aborted) throw new DownloadCancelledError()
  const rel = managedRelPath(sharedPathForLink(linked, modelsDir) ?? linked, modelsDir)
  return {
    ...base,
    id: `dedicated:${target.name}`,
    kind: 'dedicated',
    name: target.name,
    files: [{ drivePath: toDrivePath(target.fileName), sha256, size: stats.size }],
    localFile: linked,
    ...(rel === null ? { filePath: path.resolve(linked) } : { modelsDir, units: [unitOf(rel)] })
  }
}

function toDrivePath(fileName: string): string {
  return `/${fileName.replace(/^[./\\]+/, '').replace(/\\/g, '/')}`
}

function toSeedBinding(binding: {
  coreKey: unknown
  blockOffset: number
  blockLength: number
  byteOffset?: number | undefined
  byteLength?: number | undefined
  sha256?: string | undefined
}): SeedBlobBinding {
  const coreKey =
    typeof binding.coreKey === 'string'
      ? binding.coreKey
      : Buffer.from(binding.coreKey as Uint8Array).toString('hex')
  return {
    coreKey,
    blockOffset: binding.blockOffset,
    blockLength: binding.blockLength,
    byteOffset: binding.byteOffset ?? 0,
    byteLength: binding.byteLength ?? 0,
    sha256: binding.sha256 ?? ''
  }
}

async function seedRegistryClientForDownload() {
  const current = runtime
  if (!current || !started) throw new DownloadCancelledError()
  return (await getRegistry(current)).client
}

// ============== The stores ==============

function getStore(current: Runtime): Promise<SeedStore> {
  if (!current.store) {
    const opening = openSeedStore({
      dir: getSeedStoreDir(current.seedDir),
      online: current.online,
      limiter: current.limiter
    })
    current.store = opening
    opening.catch(() => {
      if (current.store === opening) current.store = null
    })
  }
  return current.store
}

function getRegistry(current: Runtime): Promise<SeedRegistryClient> {
  if (!current.registry) {
    const opening = openSeedRegistryClient(getSeedRegistryDir(current.seedDir), current.limiter)
    current.registry = opening
    opening.catch(() => {
      if (current.registry === opening) current.registry = null
    })
  }
  return current.registry
}

/** Fill a dedicated address from its file, and give the record the address's key. */
async function storeRecord(
  current: Runtime,
  prepared: PreparedRecord,
  signal: AbortSignal
): Promise<SeedRecord> {
  const { localFile, ...record } = prepared
  if (record.kind !== 'dedicated' || localFile === undefined) return record
  const file = record.files![0]!
  const store = await getStore(current)
  const drive = await store.openDedicated(record.name!)
  const stored = await findStoredFile(drive, file.drivePath)
  const unchanged =
    stored !== null && stored.blob.byteLength === file.size && stored.sha256 === file.sha256
  if (!unchanged) await publishFile(drive, file.drivePath, localFile, file.sha256, signal)
  return { ...record, key: keyOf(drive) }
}

function keyOf(drive: Hyperdrive): string {
  return Buffer.from(drive.key).toString('hex')
}

/** Announce and serve a listed model. Fetches what the stores lack first. */
async function activate(current: Runtime, record: SeedRecord, signal: AbortSignal): Promise<void> {
  if (!current.online) return
  if (signal.aborted) throw new DownloadCancelledError()

  if (record.kind === 'registry') {
    const registry = await getRegistry(current)
    for (const binding of record.bindings ?? []) await registry.seed(binding, signal)
  } else {
    const store = await getStore(current)
    if (record.kind === 'dedicated') {
      const drive = await store.openDedicated(record.name!)
      for (const file of record.files ?? []) {
        if ((await findStoredFile(drive, file.drivePath)) === null) {
          throw new SeedingFailedError(
            `the stored copy of ${file.drivePath} is incomplete; call seedModel() again`
          )
        }
      }
      store.announce(drive, false)
    } else {
      const drive = await store.openReplica(record.key!)
      store.announce(drive, true)
      await fetchReplicaFiles(store, drive, record.files ?? [], signal)
    }
  }
  current.status.set(record.id, { state: 'seeding', attempts: 0, retryAt: 0 })
}

async function fetchReplicaFiles(
  store: SeedStore,
  drive: Hyperdrive,
  files: SeedFile[],
  signal: AbortSignal
): Promise<void> {
  const missing: SeedFile[] = []
  for (const file of files) {
    if ((await findStoredFile(drive, file.drivePath)) === null) missing.push(file)
  }
  if (missing.length === 0) return

  const foundPeers = drive.findingPeers()
  store.flush().then(foundPeers, foundPeers)
  await untilAborted(drive.update({ wait: true }), signal)
  for (const file of missing) {
    let entry
    try {
      entry = await untilAborted(
        drive.entry(file.drivePath, { wait: true, timeout: DRIVE_ENTRY_TIMEOUT_MS }),
        signal
      )
    } catch (error) {
      if (error instanceof DownloadCancelledError) throw error
      throw new SeedingFailedError(`no peer answered for ${file.drivePath}`, error)
    }
    if (!entry?.value?.blob) {
      throw new SeedingFailedError(
        `${file.drivePath} was not found in the Hyperdrive; no peer serves it, or it is not there`
      )
    }
    const download = drive.download(file.drivePath)
    try {
      await untilAborted(download.done(), signal)
    } finally {
      download.destroy()
    }
    if ((await findStoredFile(drive, file.drivePath)) === null) {
      throw new SeedingFailedError(`could not fetch every block of ${file.drivePath}`)
    }
  }
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      work.catch(() => {})
      reject(new DownloadCancelledError())
      return
    }
    const onAbort = () => reject(new DownloadCancelledError())
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    )
  })
}

/** Stop serving a model and free its blocks. `others` are the models that stay listed. */
async function release(current: Runtime, record: SeedRecord, others: SeedRecord[]): Promise<void> {
  if (record.kind === 'registry') {
    const kept = new Set(
      others.filter((other) => other.kind === 'registry').flatMap((other) => bindingIds(other))
    )
    const freed = (record.bindings ?? []).filter((binding) => !kept.has(bindingId(binding)))
    // A store that was never opened holds no blocks.
    if (
      freed.length > 0 &&
      (current.registry || fs.existsSync(getSeedRegistryDir(current.seedDir)))
    ) {
      const borrowed = current.registry === null
      const registry = await getRegistry(current)
      try {
        for (const binding of freed) await registry.unseed(binding)
      } finally {
        // Opened only to free the blocks while seeding is disabled.
        if (borrowed && !current.online) {
          current.registry = null
          await registry.close().catch(() => {})
        }
      }
    }
  } else if (current.store || fs.existsSync(getSeedStoreDir(current.seedDir))) {
    const store = await getStore(current)
    if (record.kind === 'dedicated') {
      const drive = await store.openDedicated(record.name!)
      await store.unannounce(drive)
      await emptyDrive(drive)
      await store.closeDrive(drive)
    } else {
      const sharing = others.filter(
        (other) => other.kind === 'hyperdrive' && other.key === record.key
      )
      const keptPaths = new Set(sharing.flatMap((other) => (other.files ?? []).map(drivePathOf)))
      const drive = await store.openReplica(record.key!)
      for (const file of record.files ?? []) {
        if (!keptPaths.has(file.drivePath)) await drive.clear(file.drivePath).catch(() => {})
      }
      if (sharing.length === 0) await store.closeDrive(drive)
    }
  }
  current.status.delete(record.id)
}

function drivePathOf(file: SeedFile): string {
  return file.drivePath
}

function bindingId(binding: SeedBlobBinding): string {
  return `${binding.coreKey}:${binding.blockOffset}`
}

function bindingIds(record: SeedRecord): string[] {
  return (record.bindings ?? []).map(bindingId)
}

/** Drop a model that could not be served when it was first seeded. */
async function forget(current: Runtime, record: SeedRecord): Promise<void> {
  const others = readSeedList(current.seedDir).filter(
    (other) => other.id !== record.id && other.removing !== true
  )
  try {
    await release(current, record, others)
  } catch (error) {
    logger.warn(`Could not free the blocks of ${record.modelSrc}`, { error })
  }
  updateSeedList(current.seedDir, (records) => records.filter((other) => other.id !== record.id))
}

/**
 * Stop serving every model marked for removal and take it off the list. With
 * `retryNow` false, a removal that failed waits out its delay first.
 */
async function removeMarked(current: Runtime, retryNow = true): Promise<void> {
  const records = readSeedList(current.seedDir)
  const marked = records.filter((record) => record.removing === true)
  if (marked.length === 0) return
  const live = records.filter((record) => record.removing !== true)
  const removed = new Set<string>()
  for (const record of marked) {
    const failed = current.failedRemovals.get(record.id)
    if (!retryNow && failed && Date.now() < failed.retryAt) continue
    try {
      await release(current, record, live)
      removed.add(record.id)
      current.failedRemovals.delete(record.id)
      logger.info(`Stopped seeding ${record.modelSrc}`)
    } catch (error) {
      // The mark stays, so the model is not listed, and a later pass tries again.
      const attempts = (failed?.attempts ?? 0) + 1
      current.failedRemovals.set(record.id, {
        attempts,
        retryAt: Date.now() + retryDelay(attempts)
      })
      logger.warn(`Could not free the blocks of ${record.modelSrc} yet`, { error })
    }
  }
  if (removed.size === 0) return
  updateSeedList(current.seedDir, (latest) =>
    latest.filter((record) => !(record.removing === true && removed.has(record.id)))
  )
}

/** Serve the listed models that are not served yet. */
async function resumeListed(current: Runtime): Promise<void> {
  if (!current.online) return
  const signal = background?.signal
  if (!signal) return
  const now = Date.now()
  for (const record of readSeedList(current.seedDir)) {
    if (record.removing === true) continue
    const status = current.status.get(record.id)
    if (status?.state === 'seeding') continue
    if (status && now < status.retryAt) continue
    if (signal.aborted || !started) return
    try {
      await activate(current, record, signal)
      logger.info(`Seeding ${record.modelSrc}`)
    } catch (error) {
      if (signal.aborted) return
      markPending(current, record.id, error)
      logger.warn(`Could not seed ${record.modelSrc} yet`, { error })
    }
  }
}

function markPending(current: Runtime, id: string, error: unknown): void {
  const attempts = (current.status.get(id)?.attempts ?? 0) + 1
  current.status.set(id, {
    state: 'pending',
    error: error instanceof Error ? error.message : String(error),
    attempts,
    retryAt: Date.now() + retryDelay(attempts)
  })
}

function retryDelay(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (attempts - 1))
}

// ============== Reporting ==============

function matchesTarget(record: SeedRecord, target: StopSeedingTarget): boolean {
  if ('all' in target) return true
  if ('address' in target) return record.kind === 'dedicated' && record.name === target.address.name
  return record.modelSrc === target.modelSrc || servedSource(record) === target.modelSrc
}

function servedSource(record: SeedRecord): string {
  if (record.kind === 'registry' || record.key === undefined) return record.modelSrc
  if (record.kind === 'hyperdrive') return record.modelSrc
  const file = record.files?.[0]
  return file ? `pear://${record.key}${file.drivePath}` : record.modelSrc
}

function stateOf(id: string): { state: SeedState; error?: string } {
  if (!isEnabled()) return { state: 'paused' }
  if (!runtime) return { state: ownedElsewhere ? 'external' : 'pending' }
  const status = runtime.status.get(id)
  if (!status) return { state: 'pending' }
  return status.error === undefined
    ? { state: status.state }
    : { state: status.state, error: status.error }
}

function toEntry(record: SeedRecord, status: { state: SeedState; error?: string }): SeedEntry {
  const file = record.files?.length === 1 ? record.files[0] : undefined
  return {
    modelSrc: record.modelSrc,
    source: {
      src: servedSource(record),
      ...(record.kind !== 'registry' &&
        file?.sha256 !== undefined && { sha256Checksum: file.sha256 }),
      ...(record.kind !== 'registry' && file?.size !== undefined && { expectedSize: file.size })
    },
    address: {
      type: record.kind,
      ...(record.name !== undefined && { name: record.name }),
      ...(record.key !== undefined && { key: record.key })
    },
    state: status.state,
    ...(status.error !== undefined && { error: status.error })
  }
}

/** Forget every seeding state of this process. For tests. */
export async function resetSeedingForTest(): Promise<void> {
  await closeSeeding()
  shutDown = false
}

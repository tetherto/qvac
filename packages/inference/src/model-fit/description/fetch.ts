import fs, { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { AbortController, type AbortSignal } from 'bare-abort-controller'
import type { QVACBlobBinding } from '@qvac/registry-client'

import { getCacheDir } from '@/utils/cache/paths'
import { calculateFileChecksum, SHA256_HEX } from '@/utils/checksum'
import { getEngineLogger } from '@/logging/index'
import type { Logger } from '@/logging/types'

/**
 * A weightless description of an artifact, served by the registry beside the
 * weights: for a GGUF, the tensor list and the settings with the tokenizer
 * tables stripped and no data section — tens of KB against gigabytes. The
 * fitter reads it exactly as it reads the artifact, so a projection can be made
 * before anything is downloaded.
 */
export interface FitStubRef {
  name: string
  sha256Checksum: string
  /** Registry coordinates. A constant that carries neither cannot be resolved. */
  registryPath?: string | undefined
  registrySource?: string | undefined
}

export interface FitStubSetMember extends FitStubRef {
  targetName: string
}

export interface FitStubSet {
  primary: FitStubSetMember
  others: readonly FitStubSetMember[]
}

export type FitStubUnavailableReason =
  /** The ref carries no registry coordinates to look up. */
  | 'unresolvable-ref'
  /** The registry has no entry at those coordinates. */
  | 'not-in-registry'
  /**
   * The entry predates fit blobs, its description could not be built, or its
   * binding does not carry a SHA-256 digest.
   */
  | 'no-fit-blob'
  | 'download-failed'
  /** The lookup and the fetch together did not finish within the budget. */
  | 'timed-out'
  /** The engine's fitter reads the files themselves and no registry description. */
  | 'files-only-engine'
  /**
   * Only the GGUF of a Core ML family is in the models cache, while the load
   * needs its bundles or stages them beside it, so no file describes the load.
   */
  | 'coreml-bundles-not-cached'

export type FitStubUnavailable = {
  status: 'unavailable'
  reason: FitStubUnavailableReason
  message?: string
}

export type FitStubOutcome =
  /** `path` is the caller's to remove once the fitter has read it. */
  { status: 'ready'; path: string; bytes: number } | FitStubUnavailable

export type FitBlobBinding = QVACBlobBinding

export interface FitStubEntry {
  fitBlobBinding?: FitBlobBinding | undefined
}

/**
 * Injection seams. Every field defaults to the real runtime dependency; tests
 * substitute them rather than mocking modules.
 */
export interface FitStubOptions {
  signal?: AbortSignal
  /** Where stubs are staged. Defaults to `fit-stubs` under the QVAC cache root. */
  cacheDir?: string
  /** Overall budget for the lookup and the fetch. Defaults to `FIT_STUB_BUDGET_MS`. */
  budgetMs?: number
  logger?: Logger
  getEntry?: (
    registryPath: string,
    registrySource: string,
    signal?: AbortSignal
  ) => Promise<FitStubEntry | null>
  downloadBlob?: (
    binding: FitBlobBinding,
    outputFile: string,
    signal?: AbortSignal
  ) => Promise<unknown>
  /**
   * Writes a placeholder of `size` bytes for a Core ML sidecar file the fitter
   * sizes by its length. Defaults to a sparse file, which costs no disk on
   * APFS.
   */
  stageFile?: (target: string, size: number) => Promise<void>
  /**
   * Fetches the root `coremldata.bin` of a Core ML bundle, which Core ML reads
   * the model's inputs and outputs from, to `target`. Defaults to downloading
   * its registry blob with `downloadBlob`, kept only when its length and
   * SHA-256 digest match the binding. Resolves to why it could not, if so.
   */
  fetchCoremlModelSpec?: (
    binding: FitBlobBinding,
    target: string,
    signal: AbortSignal
  ) => Promise<FitStubUnavailable | undefined>
}

/**
 * Bounds the registry lookup and the blob fetch together. The client's own
 * defaults — 30s per attempt, three attempts, a peer wait between them, and an
 * uncapped wait for the registry view on first use — suit a weights download.
 * Here an unreachable registry is the whole latency of the call, so it is
 * capped. Work still in flight at expiry is abandoned: the download is
 * aborted, and a lookup that cannot be cancelled settles on its own with
 * nothing waiting for it.
 *
 * One budget covers a whole companion set, so it holds the slowest case: every
 * member of a multi-stage voice model staged over a mobile network. It sits
 * above the client's per-attempt timeout rather than on it, so an attempt that
 * is about to answer is not cut at the moment it would have.
 */
export const FIT_STUB_BUDGET_MS = 40_000

async function defaultGetEntry(
  registryPath: string,
  registrySource: string,
  signal?: AbortSignal
): Promise<FitStubEntry | null> {
  const { acquireRegistryClient } = await import('@/runtime/registry-client')
  await using lease = await acquireRegistryClient({ signal })
  return await lease.client.getModel(registryPath, registrySource)
}

async function defaultDownloadBlob(
  binding: FitBlobBinding,
  outputFile: string,
  signal?: AbortSignal
): Promise<unknown> {
  const { acquireRegistryClient } = await import('@/runtime/registry-client')
  await using lease = await acquireRegistryClient({ signal })
  return await lease.client.downloadBlob(binding, {
    outputFile,
    maxRetries: 1,
    ...(signal !== undefined && { signal })
  })
}

/** Removes a fetched stub and the directory it was staged in. Never throws. */
export async function removeStub(stubPath: string): Promise<void> {
  await fsPromises.rm(path.dirname(stubPath), { recursive: true, force: true }).catch(() => {})
}

function unavailable(reason: FitStubUnavailableReason, message?: string): FitStubUnavailable {
  return message === undefined
    ? { status: 'unavailable', reason }
    : { status: 'unavailable', reason, message }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/**
 * Fetches the fit stub for one artifact into its own staging directory and
 * returns its path. The stub is a per-call payload, not a cache: the caller
 * removes it once the fitter has read it, so nothing accumulates under the
 * QVAC root and no cleanup path has to know about it.
 *
 * Never throws: a missing entry, an entry without a description, a failed or
 * corrupt download and an expired budget are all `unavailable`, because a
 * pre-download assessment has to survive an offline caller and an older
 * registry record.
 *
 * Only the artifact named by `ref` is fetched. A split model's shards each
 * carry their own binding, and the fitter needs the whole set laid out under
 * llama's shard naming to read any of it — assembling that is not done here.
 */
export async function fetchFitStub(
  ref: FitStubRef,
  options: FitStubOptions = {}
): Promise<FitStubOutcome> {
  return withinBudget(ref.name, options, (signal) => fetchWithin(ref, options, signal))
}

/**
 * Stages a companion set under its target names in one directory, the layout a
 * downloaded set has, for engines that find their companions beside the
 * checkpoint. The primary decides the outcome; a member the registry holds no
 * description for is skipped.
 */
export async function fetchFitStubSet(
  set: FitStubSet,
  options: FitStubOptions = {}
): Promise<FitStubOutcome> {
  return withinBudget(set.primary.name, options, (signal) => fetchSetWithin(set, options, signal))
}

/**
 * Runs registry work for one fit under the `budgetMs` budget and the caller's
 * signal. At expiry the caller gets `timed-out` and `work`'s signal aborts:
 * work that finishes later must remove what it staged, since nobody waits for
 * it.
 */
export function withinBudget<T>(
  name: string,
  options: FitStubOptions,
  work: (signal: AbortSignal) => Promise<T | FitStubUnavailable>
): Promise<T | FitStubUnavailable> {
  const budgetMs = options.budgetMs ?? FIT_STUB_BUDGET_MS
  const controller = new AbortController()
  const onAbort = () => controller.abort(new Error('fit stub fetch aborted by the caller'))
  options.signal?.addEventListener('abort', onAbort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<FitStubUnavailable>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error('fit stub budget expired'))
      resolve(
        unavailable('timed-out', `no fit stub for ${name} from the registry within ${budgetMs}ms`)
      )
    }, budgetMs)
  })

  return Promise.race([work(controller.signal), expiry]).finally(() => {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  })
}

// The staged file of a single fetch. Its directory is already unique, and no
// value from the record ever reaches a path.
const STUB_NAME = 'stub.gguf'

// One directory per fetch, so two assessments of the same model never share a
// file that one of them is about to remove.
export async function makeStagingDir(options: FitStubOptions): Promise<string> {
  const root = options.cacheDir ?? getCacheDir('fit-stubs')
  await fsPromises.mkdir(root, { recursive: true })
  // On Windows `mkdtemp` returns the `\\?\` namespaced form of the path, and
  // an engine that derives a companion's path by appending `/<name>` to it
  // (bci's colocated embedder) then names a file that does not resolve.
  // Keep the root as given and take only the generated directory name.
  const created = await fsPromises.mkdtemp(path.join(root, 'stub-'))
  return path.join(root, path.basename(created))
}

async function bindingFor(
  ref: FitStubRef,
  options: FitStubOptions,
  signal: AbortSignal
): Promise<FitBlobBinding | FitStubUnavailableReason> {
  const { registryPath, registrySource } = ref
  if (!registryPath || !registrySource) return 'unresolvable-ref'

  const getEntry = options.getEntry ?? defaultGetEntry
  const entry = await getEntry(registryPath, registrySource, signal)
  if (entry === null || entry === undefined) return 'not-in-registry'

  const binding = entry.fitBlobBinding
  if (binding === undefined || binding === null) return 'no-fit-blob'
  // A binding without a digest could never verify, so it is not fetched.
  if (!SHA256_HEX.test(binding.sha256)) {
    const logger = options.logger ?? getEngineLogger()
    logger.warn(
      `fit stub for ${ref.name} refused: the record's sha256 ${JSON.stringify(binding.sha256)} is not a SHA-256 digest`
    )
    return 'no-fit-blob'
  }
  return binding
}

/**
 * Downloads one registry blob to `dest` and keeps it only when its length and
 * SHA-256 digest match the binding and the budget has not expired.
 */
export async function stageOne(
  ref: FitStubRef,
  binding: FitBlobBinding,
  dest: string,
  options: FitStubOptions,
  signal: AbortSignal
): Promise<{ status: 'staged'; bytes: number } | FitStubUnavailable> {
  const downloadBlob = options.downloadBlob ?? defaultDownloadBlob
  let verified = false
  try {
    await downloadBlob(binding, dest, signal)

    const bytes = fs.statSync(dest).size
    if (bytes !== binding.byteLength) {
      return unavailable(
        'download-failed',
        `fit stub for ${ref.name} is ${bytes} bytes, the record says ${binding.byteLength}`
      )
    }

    // The record binds the description by digest; a stub that reads back
    // differently is not the description the fitter should answer for.
    const digest = await calculateFileChecksum(dest)
    if (digest.toLowerCase() !== binding.sha256.toLowerCase()) {
      return unavailable(
        'download-failed',
        `fit stub for ${ref.name} hashes to ${digest}, the record says ${binding.sha256}`
      )
    }

    // Past the budget nobody is waiting for this result, so the stub must
    // not be marked as kept.
    if (signal.aborted) return unavailable('timed-out')

    verified = true
    return { status: 'staged', bytes }
  } catch (error) {
    return unavailable('download-failed', describe(error))
  } finally {
    // A short, corrupt, half-written or late stub must not outlive the call.
    if (!verified) await fsPromises.rm(dest, { force: true }).catch(() => {})
  }
}

async function fetchWithin(
  ref: FitStubRef,
  options: FitStubOptions,
  signal: AbortSignal
): Promise<FitStubOutcome> {
  const logger = options.logger ?? getEngineLogger()

  let dir: string | undefined
  let ready = false

  try {
    const binding = await bindingFor(ref, options, signal)
    if (typeof binding === 'string') return unavailable(binding)
    if (signal.aborted) return unavailable('timed-out')

    dir = await makeStagingDir(options)
    const dest = path.join(dir, STUB_NAME)

    const staged = await stageOne(ref, binding, dest, options, signal)
    if (staged.status !== 'staged') return staged

    ready = true
    return { status: 'ready', path: dest, bytes: staged.bytes }
  } catch (error) {
    logger.debug(`fit stub for ${ref.name} unavailable: ${describe(error)}`)
    return unavailable('download-failed', describe(error))
  } finally {
    if (!ready && dir !== undefined) {
      await fsPromises.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

async function fetchSetWithin(
  set: FitStubSet,
  options: FitStubOptions,
  signal: AbortSignal
): Promise<FitStubOutcome> {
  const logger = options.logger ?? getEngineLogger()
  let dir: string | undefined
  let ready = false

  try {
    const binding = await bindingFor(set.primary, options, signal)
    if (typeof binding === 'string') return unavailable(binding)
    if (signal.aborted) return unavailable('timed-out')

    dir = await makeStagingDir(options)
    const dest = path.join(dir, set.primary.targetName)

    const staged = await stageOne(set.primary, binding, dest, options, signal)
    if (staged.status !== 'staged') return staged

    for (const member of set.others) {
      if (signal.aborted) break
      const memberBinding = await bindingFor(member, options, signal)
      if (typeof memberBinding === 'string') {
        logger.debug(`companion ${member.targetName} has no fit stub: ${memberBinding}`)
        continue
      }
      const memberDest = path.join(dir, member.targetName)
      const memberStaged = await stageOne(member, memberBinding, memberDest, options, signal)
      if (memberStaged.status !== 'staged') {
        logger.debug(`companion ${member.targetName} was not staged`)
      }
    }

    // The budget races this work and has already answered the caller once it
    // expires, so a set finished after that point is staged for nobody.
    // The budget answers the caller on its own, so a set finished after it
    // expired is staged for nobody.
    if (signal.aborted) return unavailable('timed-out')

    ready = true
    return { status: 'ready', path: dest, bytes: staged.bytes }
  } catch (error) {
    logger.debug(`fit stub set for ${set.primary.name} unavailable: ${describe(error)}`)
    return unavailable('download-failed', describe(error))
  } finally {
    if (!ready && dir !== undefined) {
      await fsPromises.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

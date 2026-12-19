import { promises as fs } from 'bare-fs'
import path from 'bare-path'
import type { AbortSignal } from 'bare-abort-controller'

import {
  type CoremlBundle,
  findCachedCoremlBundle,
  getCoremlBundle,
  isCoremlModelSpec,
  writeCoremlFolderManifest
} from '@/handlers/load-model/coreml-bundle'
import { buildBlobBinding } from '@/handlers/load-model/registry-download-utils'
import type { RegistryItem } from '@/models/registry/models'
import { joinWithinBase } from '@/utils/path-security'
import {
  type FitBlobBinding,
  type FitStubOptions,
  type FitStubUnavailable,
  type FitStubUnavailableReason,
  makeStagingDir,
  removeStub,
  stageOne,
  withinBudget
} from './fetch'

export type CoremlFitBundle =
  /** The bundle the loader staged in the models cache: the caller must not remove it. */
  | { status: 'cached'; path: string }
  /** Each bundle's real `coremldata.bin` and placeholders of its other files: `path` is the caller's to remove. */
  | { status: 'staged'; path: string }
  | { status: 'unavailable'; reason: FitStubUnavailableReason; message?: string }

// Sparse APFS placeholders preserve catalog sizes without downloading weights.
async function sparseFile(target: string, size: number): Promise<void> {
  const file = await fs.open(target, 'wx')
  try {
    await file.truncate(size)
  } finally {
    await file.close()
  }
}

/** Downloads a bundle's root `coremldata.bin`, kept when its length and digest match. */
async function fetchModelSpec(
  binding: FitBlobBinding,
  target: string,
  options: FitStubOptions,
  signal: AbortSignal
): Promise<FitStubUnavailable | undefined> {
  const ref = { name: target, sha256Checksum: binding.sha256 }
  const fetched = await stageOne(ref, binding, target, options, signal)
  return fetched.status === 'staged' ? undefined : fetched
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type CompanionSet = NonNullable<RegistryItem['companionSet']>

/**
 * The directory a fitter sizes a registry Core ML sidecar from. A bundle the
 * loader already staged is read where it is. Otherwise the bundle is staged
 * from the catalog's listing or the one saved when it was downloaded, with a
 * folder's file list inside it as the loader leaves it. The fitter sizes a
 * bundle by its weights' length, so those are placeholders of their registry
 * sizes. It also reads a FLUX.2 denoiser's input sizes from Core ML's model
 * description, which Core ML takes from each bundle's root `coremldata.bin`:
 * those few hundred bytes are fetched from the registry, within the same
 * budget as a GGUF description.
 */
export async function resolveCoremlFitBundle(
  source: { registrySource: string; registryPath: string },
  options: FitStubOptions
): Promise<CoremlFitBundle> {
  const bundle = getCoremlBundle(source.registrySource, source.registryPath)
  if (!bundle) return { status: 'unavailable', reason: 'unresolvable-ref' }
  if (options.signal?.aborted) return { status: 'unavailable', reason: 'timed-out' }

  const cached = await findCachedCoremlBundle(bundle)
  if (cached.directory !== undefined) return { status: 'cached', path: cached.directory }
  const set = cached.set
  if (!set) return { status: 'unavailable', reason: 'no-fit-blob' }

  return withinBudget<CoremlFitBundle>(bundle.bundlePath, options, (signal) =>
    stageBundle(bundle, set, options, signal)
  )
}

async function stageBundle(
  bundle: CoremlBundle,
  set: CompanionSet,
  options: FitStubOptions,
  signal: AbortSignal
): Promise<CoremlFitBundle> {
  const stageFile = options.stageFile ?? sparseFile
  const fetchSpec =
    options.fetchCoremlModelSpec ??
    ((binding: FitBlobBinding, target: string, within: AbortSignal) =>
      fetchModelSpec(binding, target, options, within))
  let directory: string | undefined
  let ready = false
  try {
    const root = await makeStagingDir(options)
    directory = path.resolve(root, bundle.kind === 'bundle' ? 'bundle.mlmodelc' : 'chunks')
    for (const file of set.files) {
      if (signal.aborted) return { status: 'unavailable', reason: 'timed-out' }
      const { key, expectedSize } = file
      if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
        throw new Error(`invalid size for ${key}`)
      }
      const target = joinWithinBase(directory, key)
      await fs.mkdir(path.dirname(target), { recursive: true })
      if (!isCoremlModelSpec(bundle, key)) {
        await stageFile(target, expectedSize)
        continue
      }
      const failed = await fetchSpec(buildBlobBinding(file), target, signal)
      if (failed !== undefined) return failed
    }
    if (bundle.kind === 'folder') await writeCoremlFolderManifest(directory, set)
    // Past the budget the caller has its answer, so this staging is for nobody.
    if (signal.aborted) return { status: 'unavailable', reason: 'timed-out' }
    ready = true
    return { status: 'staged', path: directory }
  } catch (error) {
    // An unwritable or full staging directory leaves this load unsized, as a
    // GGUF stub that cannot be staged does.
    return { status: 'unavailable', reason: 'download-failed', message: describe(error) }
  } finally {
    if (!ready && directory !== undefined) await removeStub(directory)
  }
}

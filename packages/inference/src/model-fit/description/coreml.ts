import { promises as fs } from 'bare-fs'
import path from 'bare-path'

import {
  findCachedCoremlBundle,
  getCoremlBundle,
  writeCoremlFolderManifest
} from '@/handlers/load-model/coreml-bundle'
import { joinWithinBase } from '@/utils/path-security'
import {
  type FitStubOptions,
  type FitStubUnavailableReason,
  makeStagingDir,
  removeStub
} from './fetch'

export type CoremlFitBundle =
  /** The bundle the loader staged in the models cache: the caller must not remove it. */
  | { status: 'cached'; path: string }
  /** Placeholders of the registry sizes: `path` is the caller's to remove. */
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The directory a fitter sizes a registry Core ML sidecar from. A bundle the
 * loader already staged is read where it is. Otherwise the bundle's files are
 * staged as placeholders of their registry sizes, from the catalog's listing
 * or the one saved when the bundle was downloaded, with a folder's file list
 * inside it as the loader leaves it.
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

  const stageFile = options.stageFile ?? sparseFile
  let directory: string | undefined
  try {
    const root = await makeStagingDir(options)
    directory = path.resolve(root, bundle.kind === 'bundle' ? 'bundle.mlmodelc' : 'chunks')
    for (const { key, expectedSize } of set.files) {
      if (options.signal?.aborted) {
        await removeStub(directory)
        return { status: 'unavailable', reason: 'timed-out' }
      }
      if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
        throw new Error(`invalid size for ${key}`)
      }
      const target = joinWithinBase(directory, key)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await stageFile(target, expectedSize)
    }
    if (bundle.kind === 'folder') await writeCoremlFolderManifest(directory, set)
    return { status: 'staged', path: directory }
  } catch (error) {
    // An unwritable or full staging directory leaves this load unsized, as a
    // GGUF stub that cannot be staged does.
    if (directory !== undefined) await removeStub(directory)
    return { status: 'unavailable', reason: 'download-failed', message: describe(error) }
  }
}

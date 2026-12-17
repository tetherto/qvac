import { promises as fs } from 'bare-fs'
import path from 'bare-path'

import { findCatalogCoremlBundleSet, getCoremlBundle } from '@/handlers/load-model/coreml-bundle'
import { joinWithinBase } from '@/utils/path-security'
import { type FitStubOptions, makeStagingDir, removeStub } from './fetch'

// Sparse APFS placeholders preserve catalog sizes without downloading weights.
async function stageComponent(target: string, size: number): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const file = await fs.open(target, 'wx')
  try {
    await file.truncate(size)
  } finally {
    await file.close()
  }
}

export async function stageCoremlFitBundle(
  source: { registrySource: string; registryPath: string },
  options: FitStubOptions
): Promise<string | undefined> {
  const bundle = getCoremlBundle(source.registrySource, source.registryPath)
  if (!bundle || options.signal?.aborted) return undefined
  const set = findCatalogCoremlBundleSet(bundle)
  if (!set) return undefined
  const root = await makeStagingDir(options)
  const directory = path.resolve(root, bundle.kind === 'bundle' ? 'bundle.mlmodelc' : 'chunks')
  try {
    for (const { key, expectedSize } of set.files) {
      if (options.signal?.aborted) throw new Error('fit cancelled')
      if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) throw new Error('invalid size')
      await stageComponent(joinWithinBase(directory, key), expectedSize)
    }
    if (bundle.kind === 'folder') {
      // A contiguous prefix is indistinguishable from a complete export without the catalog.
      await fs.writeFile(path.join(directory, '.coreml-bundle.json'), JSON.stringify(set))
    }
    return directory
  } catch {
    await removeStub(directory)
    return undefined
  }
}

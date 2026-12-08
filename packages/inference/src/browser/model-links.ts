// Browser replacement for utils/cache/model-links.ts. OPFS has no hard links
// and the origin's apps share one storage namespace, so a model loads from its
// resolved path. A loaded model holds its units in this worker, which keeps
// deleteCache from removing them; deleteCache and unloadModel({ clearStorage })
// remove the files themselves. Taking a hold and removing a unit run one at a
// time, so a removal never deletes files a load has just held, and a load
// finds files removed before its hold gone and resolves them again.
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { getConfiguredCacheDir } from '@/runtime/state'
import { detectShardedModel, generateShardFilenames } from '@/utils/shard-utils'
import {
  SharedFileGoneError,
  fromUnit,
  managedRelPath,
  unitOf,
  type LinkedModel,
  type ModelFilesHold,
  type RemoveUnitOptions,
  type RemoveUnitResult
} from '@/utils/cache/model-units'

export {
  SharedFileGoneError,
  managedRelPath,
  sharedRelPath,
  unitOf,
  unitsForSharedPaths,
  type LinkedModel,
  type ModelFilesHold,
  type RemoveUnitOptions,
  type RemoveUnitResult
} from '@/utils/cache/model-units'

const PARTIAL_SUFFIX = '.part'
const COMPLETE_SUFFIX = '.complete'

const held = new Map<string, number>()
let queue: Promise<unknown> = Promise.resolve()

function exclusive<T>(work: () => T | Promise<T>): Promise<T> {
  const run = queue.then(work)
  queue = run.catch(() => {})
  return run
}

function holdUnits(units: string[]): ModelFilesHold {
  for (const unit of units) held.set(unit, (held.get(unit) ?? 0) + 1)
  let released = false
  return {
    units,
    release() {
      if (released) return
      released = true
      for (const unit of units) {
        const count = (held.get(unit) ?? 1) - 1
        if (count > 0) held.set(unit, count)
        else held.delete(unit)
      }
    }
  }
}

export async function linkModelPath(
  sharedPath: string,
  colocated: readonly string[] = []
): Promise<LinkedModel> {
  const modelsDir = getConfiguredCacheDir()
  if (managedRelPath(sharedPath, modelsDir) === null) {
    return { path: sharedPath, hold: holdUnits([]) }
  }
  const units = [
    ...new Set(
      [sharedPath, ...colocated]
        .map((file) => managedRelPath(file, modelsDir))
        .filter((file): file is string => file !== null)
        .map(unitOf)
    )
  ]
  const files = filesToLoad(sharedPath, colocated)
  const hold = await exclusive(() => holdUnits(units))
  // A removal that ran before the hold was taken, even during the resolve, may
  // have removed some of the files, and a folder keeps its partial downloads.
  try {
    for (const file of files) {
      if (!(await statOrNull(file))) throw new SharedFileGoneError(file)
    }
  } catch (error) {
    hold.release()
    throw error
  }
  return { path: sharedPath, hold }
}

// Every file the load reads: the model, each of its shards, and the files beside it.
function filesToLoad(sharedPath: string, colocated: readonly string[]): string[] {
  const name = path.basename(sharedPath)
  const shard = detectShardedModel(name)
  // A name that only looks like a shard, such as one of 00000, is checked as
  // one file; the addon rejects it when validating the filename.
  const shards =
    shard.isSharded && shard.totalShards
      ? generateShardFilenames(name).map((file) => path.join(path.dirname(sharedPath), file))
      : [sharedPath]
  return [...new Set([sharedPath, ...shards, ...colocated])]
}

export async function holdModelsWhileResolving(): Promise<() => void> {
  return () => {}
}

export async function restoreSharedNames(): Promise<void> {}

export function claimModelsForCleanup(): () => void {
  return () => {}
}

/** Whether a model loaded in this worker holds the unit. */
export function isUnitInUse(unit: string): boolean {
  return held.has(unit)
}

/** No path is a link in the browser. */
export function sharedPathForLink(): null {
  return null
}

/** Remove a unit's files unless a model loaded in this worker holds it. */
export async function removeUnitForApp(
  unit: string,
  options: RemoveUnitOptions = {}
): Promise<RemoveUnitResult> {
  return exclusive(async () => {
    if (isUnitInUse(unit)) return 'in-use'
    if (options.linkOnly === true) return 'kept'
    const target = fromUnit(options.modelsDir ?? getConfiguredCacheDir(), unit)
    const remaining = await removeFiles(target, options.removePartials === true)
    return remaining ? 'kept' : 'removed'
  })
}

async function statOrNull(
  target: string
): Promise<Awaited<ReturnType<typeof fsPromises.stat>> | null> {
  try {
    return await fsPromises.stat(target)
  } catch {
    return null
  }
}

/** Remove the files under `target`, keeping `.part` files unless asked. True when something is left. */
async function removeFiles(target: string, removePartials: boolean): Promise<boolean> {
  const stats = await statOrNull(target)
  if (!stats?.isDirectory()) {
    await fsPromises.rm(target, { force: true })
    await fsPromises.rm(`${target}${COMPLETE_SUFFIX}`, { force: true })
    if (removePartials) await fsPromises.rm(`${target}${PARTIAL_SUFFIX}`, { force: true })
    return false
  }

  let remaining = false
  const entries = (await fsPromises.readdir(target)) as string[]
  for (const name of entries) {
    const entry = path.join(target, name)
    if (name.endsWith(COMPLETE_SUFFIX)) continue
    if (name.endsWith(PARTIAL_SUFFIX)) {
      if (removePartials) await fsPromises.rm(entry, { force: true })
      else remaining = true
      continue
    }
    if (await removeFiles(entry, removePartials)) remaining = true
  }
  for (const name of entries) {
    if (!name.endsWith(COMPLETE_SUFFIX)) continue
    const entry = path.join(target, name)
    if (await statOrNull(entry.slice(0, -COMPLETE_SUFFIX.length))) remaining = true
    else await fsPromises.rm(entry, { force: true })
  }
  if (!remaining) await fsPromises.rm(target, { recursive: true, force: true })
  return remaining
}

// Browser replacement for utils/cache/model-links.ts. OPFS has no hard links
// and the origin's apps share one storage namespace, so a model loads from its
// resolved path. A loaded model holds its units, which keeps deleteCache from
// removing them; deleteCache and unloadModel({ clearStorage }) remove the files
// themselves. Every worker of the origin shares the files, so a hold is also a
// shared Web Lock per unit, and a removal runs under that unit's exclusive lock,
// taken only if no worker holds it. Taking a hold and removing a unit therefore
// run one at a time across workers: a removal never deletes files a load has
// just held, and a load finds files removed before its hold gone and resolves
// them again.
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { browser } from './globals'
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

const UNIT_LOCK_PREFIX = 'qvac-model-unit:'

type UnitHold = { count: number; release: () => void; released: Promise<void> }

const held = new Map<string, UnitHold>()
// Units whose shared lock this worker is still giving back.
const releasing = new Map<string, Promise<void>>()
let queue: Promise<unknown> = Promise.resolve()

function exclusive<T>(work: () => T | Promise<T>): Promise<T> {
  const run = queue.then(work)
  queue = run.catch(() => {})
  return run
}

/** Hold the unit's shared lock until `release`; resolves once it is granted. */
async function lockUnit(unit: string): Promise<Omit<UnitHold, 'count'>> {
  const locks = browser.navigator?.locks
  if (!locks) return { release: () => {}, released: Promise.resolve() }
  let release = () => {}
  const holding = new Promise<void>((resolve) => {
    release = resolve
  })
  let granted = () => {}
  const grant = new Promise<void>((resolve) => {
    granted = resolve
  })
  const released = locks
    .request(UNIT_LOCK_PREFIX + unit, { mode: 'shared' }, () => {
      granted()
      return holding
    })
    // Without the lock the hold still protects the unit in this worker.
    .catch(() => granted())
  await grant
  return { release, released }
}

async function holdUnits(units: string[]): Promise<ModelFilesHold> {
  for (const unit of units) {
    const current = held.get(unit)
    if (current) {
      current.count++
      continue
    }
    held.set(unit, { count: 1, ...(await lockUnit(unit)) })
  }
  let released = false
  return {
    units,
    release() {
      if (released) return
      released = true
      for (const unit of units) {
        const current = held.get(unit)
        if (!current) continue
        if (--current.count > 0) continue
        held.delete(unit)
        current.release()
        const done = current.released.then(() => {
          if (releasing.get(unit) === done) releasing.delete(unit)
        })
        releasing.set(unit, done)
      }
    }
  }
}

/** Run `work` under the unit's exclusive lock, or answer 'in-use' when a worker holds it. */
async function withUnitFree(
  unit: string,
  work: () => Promise<RemoveUnitResult>
): Promise<RemoveUnitResult> {
  await releasing.get(unit)
  const locks = browser.navigator?.locks
  if (!locks) return work()
  let result: RemoveUnitResult = 'in-use'
  await locks.request(UNIT_LOCK_PREFIX + unit, { ifAvailable: true }, async (lock) => {
    if (lock) result = await work()
  })
  return result
}

export async function linkModelPath(
  sharedPath: string,
  colocated: readonly string[] = []
): Promise<LinkedModel> {
  const modelsDir = getConfiguredCacheDir()
  if (managedRelPath(sharedPath, modelsDir) === null) {
    return { path: sharedPath, hold: await holdUnits([]) }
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

// Natively, resolving holds a lock on the models folder that a cleanup cannot
// take, because a downloaded file is unprotected until it is linked. The browser
// skips that lock: once a load holds a model's unit, its Web Lock protects the
// files, but before that another tab's cleanup can remove them. The resolver
// then downloads a downloadable source once more, and fails if a cleanup wins
// again; a caller's own path cannot be downloaded again.
export async function holdModelsWhileResolving(): Promise<() => void> {
  return () => {}
}

export function claimModelsForCleanup(): () => void {
  return () => {}
}

// Natively this restores shared names an older SDK removed from linked files.
// OPFS has no links, so there is nothing to restore.
export async function restoreSharedNames(): Promise<void> {}

/** Whether a model loaded in this worker holds the unit. Removal also checks the other workers. */
export function isUnitInUse(unit: string): boolean {
  return held.has(unit)
}

/** No path is a link in the browser. */
export function sharedPathForLink(): null {
  return null
}

/** Remove a unit's files unless a model loaded in any worker of the origin holds it. */
export async function removeUnitForApp(
  unit: string,
  options: RemoveUnitOptions = {}
): Promise<RemoveUnitResult> {
  return exclusive(async () => {
    if (isUnitInUse(unit)) return 'in-use'
    if (options.linkOnly === true) return 'kept'
    return withUnitFree(unit, async () => {
      const target = fromUnit(options.modelsDir ?? getConfiguredCacheDir(), unit)
      const remaining = await removeFiles(target, options.removePartials === true)
      return remaining ? 'kept' : 'removed'
    })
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

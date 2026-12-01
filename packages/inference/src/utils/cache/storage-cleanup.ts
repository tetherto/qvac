import fs, { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import {
  appFolderName,
  getAppDir,
  getAppLinksDir,
  getAppName,
  getAppsRoot,
  getLinksRoot,
  isAppRunning,
  listRunDirs,
  readAppInfo,
  removeRunDir,
  tryLockFile,
  unlockAndClose
} from '@/runtime/app-storage'
import { getConfiguredCacheDir } from '@/runtime/state'
import {
  listAppUnits,
  removeUnitForApp,
  sharedRelPath,
  unitOf,
  type LinkedUnit
} from '@/utils/cache/model-links'
import { getEngineLogger } from '@/logging/index'
import { CleanupStorageFailedError } from '@/errors/index'

const logger = getEngineLogger()

const LOCK_DIR_NAME = '.locks'

export interface AppStorageEntry {
  appName: string
  /** The app's folder under `apps/`. */
  folder: string
  lastRunAt?: string | undefined
  /** A process of the app holds one of its run folders. */
  running: boolean
  /** The app this process runs as. */
  current: boolean
  models: LinkedUnit[]
}

export type CleanupSkipReason = 'running' | 'in-use' | 'downloading'

export interface CleanupSkip {
  reason: CleanupSkipReason
  appName?: string | undefined
  model?: string | undefined
}

export interface CleanupOutcome {
  /** Models whose files are gone from disk: no app links them any more. */
  removed: string[]
  skipped: CleanupSkip[]
  /** Partial downloads removed. */
  partials: number
}

/** Every app with storage under this home, with the models it links. */
export async function listAppStorage(): Promise<AppStorageEntry[]> {
  const current = appFolderName(getAppName())
  const appsRoot = getAppsRoot()
  const folders = new Set([...listFolders(appsRoot), ...listFolders(getLinksRoot())])
  const apps: AppStorageEntry[] = []
  for (const folder of [...folders].sort()) {
    const appDir = path.join(appsRoot, folder)
    const info = readAppInfo(appDir)
    apps.push({
      appName: info?.name ?? folder,
      folder,
      ...(info?.lastRunAt !== undefined && { lastRunAt: info.lastRunAt }),
      running: isAppRunning(appDir),
      current: folder === current,
      models: await listAppUnits(folder)
    })
  }
  return apps
}

/**
 * Remove one app's links and stores. A running app is skipped unless `force`
 * is set; then its loaded models and the run folders its processes hold stay.
 */
export async function removeAppStorage(appName: string, force = false): Promise<CleanupOutcome> {
  const outcome: CleanupOutcome = { removed: [], skipped: [], partials: 0 }
  const folder = appFolderName(appName)
  const appDir = getAppDir(folder)
  const running = isAppRunning(appDir)
  if (running && !force) {
    outcome.skipped.push({ appName, reason: 'running' })
    return outcome
  }

  for (const { unit } of await listAppUnits(folder)) {
    const result = await removeUnitForApp(unit, { appFolder: folder })
    if (result === 'in-use') outcome.skipped.push({ appName, model: unit, reason: 'in-use' })
    else if (result === 'removed') outcome.removed.push(unit)
  }
  for (const runDir of listRunDirs(appDir)) removeRunDir(runDir)

  if (!running && outcome.skipped.length === 0) {
    await fsPromises.rm(appDir, { recursive: true, force: true })
    await fsPromises.rm(path.dirname(getAppLinksDir(folder)), { recursive: true, force: true })
  }
  logger.info(`🧹 Removed the storage of app ${appName}`)
  return outcome
}

/**
 * Remove a model for every app: each app's link to it, then its files. An app
 * that is running keeps its link unless `force` is set, and a process that has
 * the model loaded always keeps it.
 */
export async function removeModelForAllApps(model: string, force = false): Promise<CleanupOutcome> {
  const outcome: CleanupOutcome = { removed: [], skipped: [], partials: 0 }
  const modelsDir = getConfiguredCacheDir()
  const unit = toUnit(model, modelsDir)
  const current = appFolderName(getAppName())

  for (const app of await listAppStorage()) {
    if (app.current || !app.models.some((linked) => linked.unit === unit)) continue
    if (app.running && !force) {
      outcome.skipped.push({ appName: app.appName, model: unit, reason: 'running' })
      continue
    }
    if ((await removeUnitForApp(unit, { appFolder: app.folder })) === 'in-use') {
      outcome.skipped.push({ appName: app.appName, model: unit, reason: 'in-use' })
    }
  }
  // Last, as this app: also removes files that only older SDKs used, which hold no links.
  const result = await removeUnitForApp(unit, { appFolder: current })
  if (result === 'in-use') {
    outcome.skipped.push({ appName: getAppName(), model: unit, reason: 'in-use' })
  } else if (result === 'removed') {
    outcome.removed.push(unit)
  }
  logger.info(`🧹 Removed ${unit} for every app it could`)
  return outcome
}

/**
 * Remove partial downloads that nobody is writing. Every download holds a lock
 * under `.locks/` while it runs, so nothing is removed while any lock is held.
 */
export async function removeIdlePartials(): Promise<CleanupOutcome> {
  const outcome: CleanupOutcome = { removed: [], skipped: [], partials: 0 }
  const modelsDir = getConfiguredCacheDir()
  const lockDir = path.join(modelsDir, LOCK_DIR_NAME)
  const held: number[] = []
  try {
    for (const name of listFiles(lockDir)) {
      const lock = tryLockFile(path.join(lockDir, name), false, false)
      if (lock === 'held') {
        outcome.skipped.push({ reason: 'downloading' })
        return outcome
      }
      if (typeof lock === 'number') held.push(lock)
    }
    for (const partial of await findPartials(modelsDir)) {
      await fsPromises.rm(partial, { force: true })
      outcome.partials++
    }
  } finally {
    for (const fd of held) unlockAndClose(fd)
  }
  if (outcome.partials > 0) logger.info(`🧹 Removed ${outcome.partials} partial download(s)`)
  return outcome
}

function toUnit(model: string, modelsDir: string): string {
  const rel = sharedRelPath(path.join(modelsDir, model), modelsDir)
  if (rel === null || unitOf(rel) !== rel) {
    throw new CleanupStorageFailedError(`${model} is not a model in the shared models folder`)
  }
  return rel
}

async function findPartials(dir: string, isRoot = true): Promise<string[]> {
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
  try {
    entries = (await fsPromises.readdir(dir, { withFileTypes: true })) as unknown as typeof entries
  } catch {
    return []
  }
  const found: string[] = []
  for (const entry of entries) {
    // Lock files and, in a custom folder, the apps' links.
    if (isRoot && entry.name.startsWith('.')) continue
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await findPartials(entryPath, false)))
    else if (entry.isFile() && entry.name.endsWith('.part')) found.push(entryPath)
  }
  return found
}

function listFolders(dir: string): string[] {
  try {
    return (
      fs.readdirSync(dir, { withFileTypes: true }) as unknown as Array<{
        name: string
        isDirectory(): boolean
      }>
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function listFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir) as string[]
  } catch {
    return []
  }
}

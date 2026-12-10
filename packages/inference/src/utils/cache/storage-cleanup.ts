import fs, { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import {
  appFolderName,
  claimAppForRemoval,
  getAppDir,
  getAppLinksDir,
  getAppName,
  getAppsRoot,
  getLinksRoot,
  isAppRunning,
  listRunDirs,
  readAppInfo,
  removeRunDir,
  tryLockForRemoval,
  unlockAndClose
} from '@/runtime/app-storage'
import { getConfiguredCacheDir } from '@/runtime/state'
import {
  claimModelsForCleanup,
  isModelUnit,
  listAppUnits,
  listSharedUnits,
  managedRelPath,
  removeUnitForApp,
  sharedRelPath,
  type LinkedUnit
} from '@/utils/cache/model-links'
import { getQvacPath } from '@/utils/qvac-paths'
import { getEngineLogger } from '@/logging/index'
import { CleanupStorageFailedError } from '@/errors/index'

const logger = getEngineLogger()

const LOCK_DIR_NAME = '.locks'
const CLEANUP_LOCK_FILE = 'cleanup.lock'

export interface AppStorageEntry {
  appName: string
  /** The app's folder under `apps/`. */
  folder: string
  lastRunAt?: string | undefined
  /** A process of the app holds one of its run folders. */
  running: boolean
  /** The app this process runs as. */
  current: boolean
  models: AppStorageModel[]
}

export interface AppStorageModel extends LinkedUnit {
  /** The models folder holding it, when not this engine's. */
  modelsDir?: string | undefined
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
  const configured = path.resolve(getConfiguredCacheDir())
  const apps: AppStorageEntry[] = []
  for (const folder of [...folders].sort()) {
    const appDir = path.join(appsRoot, folder)
    const info = readAppInfo(appDir)
    const models: AppStorageModel[] = []
    for (const modelsDir of modelsDirsOf(info)) {
      for (const linked of await listAppUnits(folder, modelsDir)) {
        models.push(modelsDir === configured ? linked : { ...linked, modelsDir })
      }
    }
    apps.push({
      appName: info?.name ?? folder,
      folder,
      ...(info?.lastRunAt !== undefined && { lastRunAt: info.lastRunAt }),
      running: isAppRunning(appDir),
      current: folder === current,
      models
    })
  }
  return apps
}

/**
 * Models no app links, such as those downloaded by SDK 0.24 and earlier or
 * left behind by a removed app, in every models folder the apps use.
 */
export async function listUnlinkedModels(apps: AppStorageEntry[]): Promise<AppStorageModel[]> {
  const configured = path.resolve(getConfiguredCacheDir())
  const unlinked: AppStorageModel[] = []
  for (const modelsDir of knownModelsDirs()) {
    const linked = new Set(
      apps.flatMap((app) =>
        app.models
          .filter((model) => (model.modelsDir ?? configured) === modelsDir)
          .map((model) => model.unit)
      )
    )
    for (const shared of await listSharedUnits(modelsDir)) {
      if (linked.has(shared.unit)) continue
      unlinked.push(modelsDir === configured ? shared : { ...shared, modelsDir })
    }
  }
  return unlinked
}

/**
 * Remove one app's links and stores. A running app is skipped unless `force`
 * is set; then its loaded models and the run folders its processes hold stay.
 * Nothing is removed from a models folder while a model is being resolved into it.
 */
export async function removeAppStorage(appName: string, force = false): Promise<CleanupOutcome> {
  const outcome: CleanupOutcome = { removed: [], skipped: [], partials: 0 }
  const folder = listedAppFolder(appName)
  const appDir = getAppDir(folder)
  // Held to the end, so the app cannot start while its folder is removed.
  const releaseApp = claimAppForRemoval(appDir)
  if (!releaseApp && !force) {
    outcome.skipped.push({ appName, reason: 'running' })
    return outcome
  }

  try {
    const modelsDirs = modelsDirsOf(readAppInfo(appDir))
    for (const modelsDir of modelsDirs) {
      // A folder the app links nothing into is not waited on for others' downloads.
      if ((await listAppUnits(folder, modelsDir)).length === 0) continue
      const releaseModels = claimModelsForCleanup(modelsDir)
      if (!releaseModels) {
        outcome.skipped.push({ appName, reason: 'downloading' })
        continue
      }
      try {
        for (const { unit } of await listAppUnits(folder, modelsDir)) {
          const result = await removeUnitForApp(unit, { appFolder: folder, modelsDir })
          if (result === 'in-use') outcome.skipped.push({ appName, model: unit, reason: 'in-use' })
          else if (result === 'removed') outcome.removed.push(unit)
        }
      } finally {
        releaseModels()
      }
    }
    for (const runDir of listRunDirs(appDir)) removeRunDir(runDir, releaseApp !== null)

    const whole = releaseApp !== null && outcome.skipped.length === 0
    if (whole) {
      for (const modelsDir of modelsDirs) {
        await fsPromises.rm(path.dirname(getAppLinksDir(folder, modelsDir)), {
          recursive: true,
          force: true
        })
      }
      await fsPromises.rm(appDir, { recursive: true, force: true })
    }
    logger.info(
      whole
        ? `🧹 Removed the storage of app ${appName}`
        : `🧹 Removed part of the storage of app ${appName}; the rest is in use`
    )
  } finally {
    releaseApp?.()
  }
  return outcome
}

// The listing names an app by its recorded name, or by its folder when it has none.
function listedAppFolder(appName: string): string {
  const listed = new Set([...listFolders(getAppsRoot()), ...listFolders(getLinksRoot())])
  const folder = appFolderName(appName)
  if (listed.has(folder)) return folder
  if (listed.has(appName) && readAppInfo(getAppDir(appName)) === null) return appName
  throw new CleanupStorageFailedError(`${appName} is not an app with storage here`)
}

/**
 * Remove a model for every app: each app's link to it, then its files. `modelsDir`
 * picks a models folder other than this engine's, as the listing gives it. An app
 * that is running keeps its link unless `force` is set, and a process that has
 * the model loaded always keeps it. Nothing is removed while a model is being
 * resolved: a download's finished files have no link yet to keep them.
 */
export async function removeModelForAllApps(
  model: string,
  force = false,
  modelsDir: string = getConfiguredCacheDir()
): Promise<CleanupOutcome> {
  const outcome: CleanupOutcome = { removed: [], skipped: [], partials: 0 }
  const configured = path.resolve(getConfiguredCacheDir())
  const apps = await listAppStorage()
  modelsDir = path.resolve(modelsDir)
  if (!knownModelsDirs().includes(modelsDir)) {
    throw new CleanupStorageFailedError(`${modelsDir} is not a models folder an app uses`)
  }
  const unit = toUnit(model, modelsDir)
  const linked = apps.some((app) =>
    app.models.some((entry) => entry.unit === unit && (entry.modelsDir ?? configured) === modelsDir)
  )
  if (!linked && !pathExists(path.join(modelsDir, ...unit.split('/')))) {
    throw new CleanupStorageFailedError(`${model} is not in the models folder`)
  }
  const current = appFolderName(getAppName())
  const releaseModels = claimModelsForCleanup(modelsDir)
  if (!releaseModels) {
    outcome.skipped.push({ model: unit, reason: 'downloading' })
    return outcome
  }

  try {
    for (const app of apps) {
      const links = app.models.some(
        (linked) => linked.unit === unit && (linked.modelsDir ?? configured) === modelsDir
      )
      if (app.current || !links) continue
      // Held while removing, so an app that started since the listing keeps its link.
      const releaseApp = force ? () => {} : claimAppForRemoval(getAppDir(app.folder))
      if (!releaseApp) {
        outcome.skipped.push({ appName: app.appName, model: unit, reason: 'running' })
        continue
      }
      try {
        if ((await removeUnitForApp(unit, { appFolder: app.folder, modelsDir })) === 'in-use') {
          outcome.skipped.push({ appName: app.appName, model: unit, reason: 'in-use' })
        }
      } finally {
        releaseApp()
      }
    }
    // Last, as this app: also removes files that only older SDKs used, which hold no links.
    const result = await removeUnitForApp(unit, { appFolder: current, modelsDir })
    if (result === 'in-use') {
      outcome.skipped.push({ appName: getAppName(), model: unit, reason: 'in-use' })
    } else if (result === 'removed') {
      outcome.removed.push(unit)
    }
  } finally {
    releaseModels()
  }
  logger.info(`🧹 Removed ${unit} for every app it could`)
  return outcome
}

/**
 * Remove partial downloads that nobody is writing. Nothing is removed while a
 * model is being resolved, or while an older SDK, which only takes the
 * per-download locks under `.locks/`, holds one of them.
 */
export async function removeIdlePartials(): Promise<CleanupOutcome> {
  const outcome: CleanupOutcome = { removed: [], skipped: [], partials: 0 }
  const modelsDir = getConfiguredCacheDir()
  const lockDir = path.join(modelsDir, LOCK_DIR_NAME)
  const releaseModels = claimModelsForCleanup(modelsDir)
  if (!releaseModels) {
    outcome.skipped.push({ reason: 'downloading' })
    return outcome
  }
  const held: number[] = []
  try {
    for (const name of listFiles(lockDir)) {
      // Download locks only: `loaded/` holds the shared-path marks, not downloads.
      if (name === CLEANUP_LOCK_FILE || !name.endsWith('.lock')) continue
      const lock = tryLockForRemoval(path.join(lockDir, name), false)
      if (lock === 'held') {
        outcome.skipped.push({ reason: 'downloading' })
        return outcome
      }
      if (typeof lock === 'number') held.push(lock)
    }
    for (const partial of await findPartials(modelsDir)) {
      // Only the SDK's own downloads: a user's folder may hold `.part` files of its own.
      if (managedRelPath(partial.slice(0, -'.part'.length), modelsDir) === null) continue
      await fsPromises.rm(partial, { force: true })
      outcome.partials++
    }
  } finally {
    for (const fd of held) unlockAndClose(fd)
    releaseModels()
  }
  if (outcome.partials > 0) logger.info(`🧹 Removed ${outcome.partials} partial download(s)`)
  return outcome
}

function toUnit(model: string, modelsDir: string): string {
  const rel = sharedRelPath(path.join(modelsDir, model), modelsDir)
  if (rel === null || !isModelUnit(rel, modelsDir)) {
    throw new CleanupStorageFailedError(`${model} is not a model in the shared models folder`)
  }
  return rel
}

// Every models folder any app recorded, with this engine's and the default one.
function knownModelsDirs(): string[] {
  const dirs = new Set<string>()
  for (const folder of [undefined, ...listFolders(getAppsRoot())]) {
    const info = folder === undefined ? null : readAppInfo(path.join(getAppsRoot(), folder))
    for (const dir of modelsDirsOf(info)) dirs.add(dir)
  }
  return [...dirs]
}

function pathExists(target: string): boolean {
  try {
    fs.lstatSync(target)
    return true
  } catch {
    return false
  }
}

// This engine's models folder, the default one, and the custom ones the app recorded.
function modelsDirsOf(info: { modelsDirs?: string[] | undefined } | null): string[] {
  return [
    ...new Set([
      path.resolve(getConfiguredCacheDir()),
      path.resolve(getQvacPath('models')),
      ...(info?.modelsDirs ?? []).map((dir) => path.resolve(dir))
    ])
  ]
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
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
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

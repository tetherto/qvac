import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import fsx from 'fs-native-extensions'
import { getQvacPath } from '@/utils/qvac-paths'
import { getAppFolderName } from '@/utils/cache/layout'
import { getConfig, getConfiguredCacheDir } from '@/runtime/state'
import { getEngineLogger } from '@/logging/index'
import { CleanupStorageFailedError } from '@/errors/index'
import { isEndedRun, startRunRecord } from '@/runtime/run-record'

const logger = getEngineLogger()

// <home>/.qvac/models/                 model files, shared by every app
// <home>/.qvac/apps/<app>/             links to the app's models, KV caches
// <home>/.qvac/apps/<app>/run/<n>/     one running process: registry and Hyperdrive stores
// <home>/.qvac/apps/.locks/<app>.lock  held by every process of the app while it runs
//
// With a custom cacheDirectory, or a models folder on another disk, the links sit
// in <cacheDirectory>/.apps/<app>/, on the same disk as the files they link.

export const DEFAULT_APP_NAME = 'default'

const APP_INFO_FILE = 'app.json'
const RUN_LOCK_FILE = '.lock'
const RUN_RECORD_FILE = 'run.json'
const APP_LOCK_DIR = '.locks'
const MAX_RUN_SLOTS = 1024
// Engines in one process share the pid, so the pid alone does not keep their names apart.
const REMOVAL_TOKEN = Math.random().toString(36).slice(2, 10)
let removals = 0

/** What `app.json` in an app's folder records. */
export interface AppInfo {
  name: string
  lastRunAt?: string | undefined
  /** Custom model folders the app has linked into, which hold its links. */
  modelsDirs?: string[] | undefined
}

interface RunSlot {
  appDir: string
  index: number
  dir: string
  /** `null` when the filesystem cannot lock: the slot is then used unlocked. */
  fd: number | null
  appLock: number | null
}

let slot: RunSlot | null = null

/** The app name in use: the configured `appName`, or `default`. */
export function getAppName(): string {
  return getConfig().appName ?? DEFAULT_APP_NAME
}

/** The folder an app name is stored under. */
export function appFolderName(name: string): string {
  return getAppFolderName(name)
}

/** `<home>/.qvac/apps`: every app's folder. */
export function getAppsRoot(): string {
  return getQvacPath('apps')
}

/** `<home>/.qvac/apps/<app>` for this process's app, or the named one. */
export function getAppDir(appFolder: string = appFolderName(getAppName())): string {
  return path.join(getAppsRoot(), appFolder)
}

/**
 * Where apps keep their links into `modelsDir`: beside the shared folder by
 * default, inside a custom one as `.apps`.
 */
export function getLinksRoot(modelsDir: string = getConfiguredCacheDir()): string {
  const appsRoot = getAppsRoot()
  return isDefaultModelsDir(modelsDir) && isOnDiskOf(modelsDir, appsRoot)
    ? appsRoot
    : path.join(modelsDir, '.apps')
}

// Hard links cannot cross disks, so a default models folder mounted or linked
// from another disk keeps its links inside it, as a custom one does.
function isOnDiskOf(modelsDir: string, appsRoot: string): boolean {
  const models = deviceOf(modelsDir)
  const apps = deviceOf(appsRoot) ?? deviceOf(path.dirname(appsRoot))
  return models === null || apps === null || models === apps
}

function deviceOf(target: string): number | null {
  try {
    return fs.statSync(target).dev
  } catch {
    return null
  }
}

/** The folder holding an app's links, mirroring the shared folder's layout. */
export function getAppLinksDir(
  appFolder: string = appFolderName(getAppName()),
  modelsDir: string = getConfiguredCacheDir()
): string {
  return path.join(getLinksRoot(modelsDir), appFolder, 'models')
}

function isDefaultModelsDir(modelsDir: string): boolean {
  return path.resolve(modelsDir) === path.resolve(getQvacPath('models'))
}

export function getKvCacheRoot(): string {
  return path.join(getAppDir(), 'kv-cache')
}

export function getKvCacheDirIdsRoot(): string {
  return path.join(getAppDir(), 'kv-cache-dir-ids')
}

/**
 * This process's run folder, `apps/<app>/run/<n>`, taken on first use: the
 * lowest one no other process holds. The OS frees it when the process exits,
 * so an app with one process returns to the same folder, and its stores, on
 * every start.
 */
export function getRunDir(): string {
  const appDir = getAppDir()
  if (slot?.appDir !== appDir) {
    releaseRunSlot()
    slot = takeRunSlot(appDir)
  }
  return slot.dir
}

/** Take the run folder now, for engine startup. */
export async function takeRunDir(): Promise<void> {
  getRunDir()
}

/** A subfolder of this process's run folder, created if missing. */
export function getRunPath(...subPaths: string[]): string {
  const dir = path.join(getRunDir(), ...subPaths)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Release the run folder. Its stores stay for the next process to take. */
export function releaseRunSlot(): void {
  if (!slot) return
  if (slot.fd !== null) unlockAndClose(slot.fd)
  if (slot.appLock !== null) unlockAndClose(slot.appLock)
  slot = null
}

function appLockPath(appDir: string): string {
  return path.join(path.dirname(appDir), APP_LOCK_DIR, `${path.basename(appDir)}.lock`)
}

function lockApp(appDir: string, shared: boolean): number | 'held' | 'unsupported' {
  const file = appLockPath(appDir)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
  } catch {}
  return tryLockFile(file, shared)
}

/** Whether another process is removing this app's storage right now. */
export function isAppStorageBeingRemoved(appDir: string = getAppDir()): boolean {
  if (slot?.appDir === appDir) return false
  const lock = lockApp(appDir, true)
  if (typeof lock === 'number') unlockAndClose(lock)
  return lock === 'held'
}

/**
 * Take an app's storage for removal: no process of it runs, and none can start
 * until this is released. `null` while one runs. The lock sits outside the
 * app's folder, so removing the folder does not remove it.
 */
export function claimAppForRemoval(appDir: string): (() => void) | null {
  if (slot?.appDir === appDir) return null
  try {
    fs.mkdirSync(path.dirname(appLockPath(appDir)), { recursive: true })
  } catch {}
  const lock = tryLockForRemoval(appLockPath(appDir))
  if (lock === 'held') return null
  if (lock === 'unsupported') return isAppRunning(appDir) ? null : () => {}
  if (isAppRunning(appDir)) {
    unlockAndClose(lock)
    return null
  }
  return () => unlockAndClose(lock)
}

function takeRunSlot(appDir: string): RunSlot {
  // Before anything is created in the app's folder: a removal in progress would take it too.
  const appLock = lockApp(appDir, true)
  if (appLock === 'held') {
    throw new CleanupStorageFailedError(`The storage of ${appDir} is being removed; try again`)
  }
  const heldAppLock = appLock === 'unsupported' ? null : appLock
  try {
    const runRoot = path.join(appDir, 'run')
    fs.mkdirSync(runRoot, { recursive: true })
    for (const index of runSlotOrder(appDir)) {
      const dir = path.join(runRoot, String(index))
      fs.mkdirSync(dir, { recursive: true })
      const lockFile = path.join(dir, RUN_LOCK_FILE)
      const lock = tryLockFile(lockFile, false)
      if (lock === 'held') continue
      // A cleanup may have moved the folder aside between the open and the lock.
      if (typeof lock === 'number' && !isFileAt(lock, lockFile)) {
        unlockAndClose(lock)
        continue
      }
      const taken: RunSlot = {
        appDir,
        index,
        dir,
        fd: lock === 'unsupported' ? null : lock,
        appLock: heldAppLock
      }
      if (lock === 'unsupported') {
        logger.warn(`Cannot lock ${dir}; a second process of this app would share its stores`)
      }
      try {
        onRunSlotTaken(taken)
      } catch (error) {
        if (taken.fd !== null) unlockAndClose(taken.fd)
        throw error
      }
      return taken
    }
    throw new CleanupStorageFailedError(`Every run folder of ${appDir} is in use`)
  } catch (error) {
    if (heldAppLock !== null) unlockAndClose(heldAppLock)
    throw error
  }
}

// The folder of the process this one replaces comes first: its record says how
// that process ended, and its stores are the ones to go on with.
function* runSlotOrder(appDir: string): Generator<number> {
  const replaced = listRunDirs(appDir)
    .filter((dir) => isEndedRun(path.join(dir, RUN_RECORD_FILE)))
    .map((dir) => Number(path.basename(dir)))
  yield* replaced
  for (let index = 0; index < MAX_RUN_SLOTS; index++) {
    if (!replaced.includes(index)) yield index
  }
}

function onRunSlotTaken(taken: RunSlot): void {
  // Scene packs belong to the session that wrote them, and any left here were
  // left by a process that ended without unloading.
  fs.rmSync(path.join(taken.dir, 'world-scenes'), { recursive: true, force: true })
  const modelsDir = getConfiguredCacheDir()
  updateAppInfo(taken.appDir, (info) => {
    const modelsDirs = new Set(info?.modelsDirs ?? [])
    if (!isDefaultModelsDir(modelsDir)) modelsDirs.add(path.resolve(modelsDir))
    return {
      name: getAppName(),
      lastRunAt: new Date().toISOString(),
      ...(modelsDirs.size > 0 && { modelsDirs: [...modelsDirs] })
    }
  })
  startRunRecord(path.join(taken.dir, RUN_RECORD_FILE))
  logger.debug(`Using run folder ${taken.dir}`)
}

function isFileAt(fd: number, file: string): boolean {
  try {
    const opened = fs.fstatSync(fd)
    const named = fs.statSync(file)
    return opened.ino === named.ino && opened.dev === named.dev
  } catch {
    return false
  }
}

// Read, change and write app.json under an exclusive lock, so processes of the
// app starting together keep each other's changes. The lock sits beside the app lock.
function updateAppInfo(appDir: string, change: (info: AppInfo | null) => AppInfo): void {
  const file = path.join(path.dirname(appDir), APP_LOCK_DIR, `${path.basename(appDir)}.info.lock`)
  let fd: number | null = null
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fd = fs.openSync(file, 'a+')
    fsx.waitForLockSync(fd, { shared: false })
  } catch (error) {
    if (fd !== null) closeQuietly(fd)
    fd = null
    logger.debug(`Could not lock ${file}; recording the app without it`, { error })
  }
  try {
    writeAppInfo(appDir, change(readAppInfo(appDir)))
  } finally {
    if (fd !== null) unlockAndClose(fd)
  }
}

/** Record the app's name and when it last ran, for the cleanup listing. */
function writeAppInfo(appDir: string, info: AppInfo): void {
  const file = path.join(appDir, APP_INFO_FILE)
  const temporary = `${file}.${os.pid()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(info))
    fs.renameSync(temporary, file)
  } catch (error) {
    logger.debug(`Could not record ${file}`, { error })
    fs.rmSync(temporary, { force: true })
  }
}

export function readAppInfo(appDir: string): AppInfo | null {
  try {
    const raw = fs.readFileSync(path.join(appDir, APP_INFO_FILE), 'utf-8') as string
    const parsed = JSON.parse(raw) as Partial<AppInfo>
    if (typeof parsed.name !== 'string') return null
    return {
      name: parsed.name,
      ...(typeof parsed.lastRunAt === 'string' && { lastRunAt: parsed.lastRunAt }),
      ...(Array.isArray(parsed.modelsDirs) && {
        modelsDirs: parsed.modelsDirs.filter((dir): dir is string => typeof dir === 'string')
      })
    }
  } catch {
    return null
  }
}

/** The run folders of an app, by index. */
export function listRunDirs(appDir: string): string[] {
  const runRoot = path.join(appDir, 'run')
  let names: string[]
  try {
    names = fs.readdirSync(runRoot) as string[]
  } catch {
    return []
  }
  return names
    .filter((name) => /^\d+$/.test(name))
    .sort((a, b) => Number(a) - Number(b))
    .map((name) => path.join(runRoot, name))
}

/** Whether a process holds this run folder, this one included. */
export function isRunDirHeld(runDir: string): boolean {
  if (slot?.dir === runDir) return true
  const lock = tryLockForRemoval(path.join(runDir, RUN_LOCK_FILE), false)
  if (typeof lock === 'number') {
    unlockAndClose(lock)
    return false
  }
  return lock === 'held'
}

/** An app counts as running while a process holds one of its run folders. */
export function isAppRunning(appDir: string): boolean {
  return listRunDirs(appDir).some(isRunDirHeld)
}

/**
 * Remove a run folder no process holds, with its stores. False while a process
 * holds it. `appClaimed` says the caller holds the app's removal lock, so no
 * process of the app can start meanwhile.
 */
export function removeRunDir(runDir: string, appClaimed = false): boolean {
  if (slot?.dir === runDir) return false
  const lockFile = path.join(runDir, RUN_LOCK_FILE)
  const lock = tryLockForRemoval(lockFile, false)
  if (lock === 'held') return false
  // No lock file yet: a process of an unclaimed app may be taking the folder right now.
  if (lock === 'unsupported' && !appClaimed) return false
  // Another cleanup may have moved the folder aside and a process taken the name since the open.
  if (typeof lock === 'number' && !isFileAt(lock, lockFile)) {
    unlockAndClose(lock)
    return false
  }
  // Moved aside while still locked: a process starting now cannot claim a name it no longer has.
  let target = runDir
  try {
    const aside = path.join(
      path.dirname(runDir),
      `.removing-${os.pid()}-${REMOVAL_TOKEN}-${removals++}`
    )
    fs.renameSync(runDir, aside)
    target = aside
  } catch {
    if (!appClaimed) {
      if (typeof lock === 'number') unlockAndClose(lock)
      return false
    }
  }
  // Closed first: Windows cannot remove a folder holding an open file.
  if (typeof lock === 'number') unlockAndClose(lock)
  fs.rmSync(target, { recursive: true, force: true })
  return true
}

/**
 * Open `file` and lock it without waiting. A number is the locked descriptor;
 * `held` means another descriptor has a conflicting lock; `unsupported` that
 * the file cannot be opened or locked here.
 */
export function tryLockFile(
  file: string,
  shared: boolean,
  create = true
): number | 'held' | 'unsupported' {
  let fd: number
  try {
    // Not 'a': Windows refuses to lock a handle opened for append only.
    fd = fs.openSync(file, create ? 'a+' : 'r+')
  } catch {
    return 'unsupported'
  }
  try {
    if (fsx.tryLock(fd, { shared })) return fd
    closeQuietly(fd)
    return 'held'
  } catch {
    closeQuietly(fd)
    return 'unsupported'
  }
}

/**
 * An exclusive try for a check that decides whether something may be removed. A
 * lock file that exists but cannot be opened may still be held, so it counts as held.
 */
export function tryLockForRemoval(file: string, create = true): number | 'held' | 'unsupported' {
  const lock = tryLockFile(file, false, create)
  if (lock !== 'unsupported') return lock
  try {
    fs.closeSync(fs.openSync(file, 'r+'))
    return 'unsupported'
  } catch (error) {
    // Only a permission error leaves a lock file its owner may still hold; a folder or a missing file holds none.
    const code = (error as { code?: string }).code
    return code === 'EACCES' || code === 'EPERM' ? 'held' : 'unsupported'
  }
}

export function unlockAndClose(fd: number): void {
  // Unlock before closing: Windows may release a closed handle's lock late.
  try {
    fsx.unlock(fd)
  } catch {}
  closeQuietly(fd)
}

function closeQuietly(fd: number): void {
  try {
    fs.closeSync(fd)
  } catch {}
}

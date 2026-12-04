import fs, { promises as fsPromises } from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import type { AbortSignal } from 'bare-abort-controller'
import {
  appFolderName,
  getAppDir,
  getAppLinksDir,
  getAppName,
  getLinksRoot,
  tryLockFile,
  unlockAndClose
} from '@/runtime/app-storage'
import { getConfiguredCacheDir } from '@/runtime/state'
import { generateShortHash } from '@/utils/formatting'
import { SHARD_FILENAME_PATTERN } from '@/utils/cache/layout'
import { getEngineLogger } from '@/logging/index'
import { DownloadCancelledError, ModelLoadFailedError } from '@/errors/index'

const logger = getEngineLogger()

// Model files live once in the shared models folder. Each app hard links the
// files it uses into its own folder, at the same relative paths, and loads
// through those links. The OS counts the links, so a shared file whose only
// name left is its shared one is used by no app and can be removed.
//
// A unit is what is linked and removed together: a shard, companion-set or
// legacy ONNX folder, whose files an addon finds side by side, or one file.

const FOLDER_UNITS = new Set(['sharded', 'sets', 'onnx'])
const PARTIAL_SUFFIX = '.part'
const COMPLETE_SUFFIX = '.complete'
const TEMP_LINK_SUFFIX = '.qvac-link'
// Beside a copy: the shared file's identity when it was copied.
const COPY_SOURCE_SUFFIX = '.qvac-source'
// Beside a copy: held while the copy and its source record are checked or replaced.
const COPY_LOCK_SUFFIX = '.qvac-copy-lock'
const SHARED_MARK_DIR = 'loaded'
// Held by a model loaded in place from the top of the models folder: its
// companion files sit beside it, so no top-level file is removed meanwhile.
const TOP_LEVEL_FILES = '.'
const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'])
const NO_WRITE_CODES = new Set(['EACCES', 'EROFS'])
const MARK_WAIT_MS = 5_000
const MARK_POLL_MS = 50
const LOCK_DIR_NAME = '.locks'
const CLEANUP_LOCK_FILE = 'cleanup.lock'

/** In-use marks on a model's units, held while the model is loaded. */
export interface ModelFilesHold {
  readonly units: readonly string[]
  release(): void
}

export interface LinkedModel {
  /** The path to load from: the app's link, or the shared path when it cannot link. */
  path: string
  hold: ModelFilesHold
}

export type RemoveUnitResult =
  /** No app links the files any more and they are gone from disk. */
  | 'removed'
  /** This app's link is gone. Another app still links or loads the files. */
  | 'kept'
  /** A process of this app has the model loaded; nothing was changed. */
  | 'in-use'

/** Thrown when a shared file vanished between being resolved and being linked. */
export class SharedFileGoneError extends Error {
  readonly sharedPath: string
  constructor(sharedPath: string) {
    super(`${sharedPath} was removed before it could be linked`)
    this.name = 'SharedFileGoneError'
    this.sharedPath = sharedPath
  }
}

class CannotWriteLinksError extends Error {
  constructor(cause: unknown) {
    super("Cannot create this app's links folder", { cause })
    this.name = 'CannotWriteLinksError'
  }
}

let copyMode = false
let cannotLinkWarned = false
let tempCounter = 0
// Engines in one process share the pid, so the pid alone does not keep their temporary names apart.
const TEMP_TOKEN = Math.random().toString(36).slice(2, 10)

function temporaryName(link: string): string {
  return `${link}.${os.pid()}-${TEMP_TOKEN}-${tempCounter++}${TEMP_LINK_SUFFIX}`
}
let restoring: Promise<void> | null = null

/** A path's place in the shared folder, with `/` separators. `null` outside it. */
export function sharedRelPath(
  sharedPath: string,
  modelsDir: string = getConfiguredCacheDir()
): string | null {
  const rel = path.relative(path.resolve(modelsDir), path.resolve(sharedPath))
  if (rel === '' || path.isAbsolute(rel)) return null
  const parts = rel.split(/[\\/]+/)
  if (parts[0] === '..' || parts[0]!.startsWith('.')) return null
  return parts.join('/')
}

/**
 * The place of a file the engine itself keeps in the shared folder: a single
 * model file at its top level, or a file of a folder unit. `null` for anything
 * else, such as a user's own model folder, which is loaded where it is.
 */
export function managedRelPath(
  sharedPath: string,
  modelsDir: string = getConfiguredCacheDir()
): string | null {
  const rel = sharedRelPath(sharedPath, modelsDir)
  if (rel === null) return null
  const parts = rel.split('/')
  if (parts.length === 1) return SHARD_FILENAME_PATTERN.test(rel) ? null : rel
  return parts.length >= 3 && FOLDER_UNITS.has(parts[0]!) ? rel : null
}

/**
 * Whether `unit` names one model the engine keeps in the shared folder: not a
 * folder such as `sharded` that holds many, nor a user's own folder.
 */
export function isModelUnit(unit: string, modelsDir: string = getConfiguredCacheDir()): boolean {
  const parts = unit.split('/')
  if (parts.length === 2) return FOLDER_UNITS.has(parts[0]!)
  if (parts.length !== 1 || FOLDER_UNITS.has(unit) || SHARD_FILENAME_PATTERN.test(unit)) {
    return false
  }
  try {
    return !fs.statSync(path.join(modelsDir, unit)).isDirectory()
  } catch {
    return true
  }
}

/** The unit a shared file belongs to. */
export function unitOf(rel: string): string {
  const parts = rel.split('/')
  if (parts.length >= 3 && FOLDER_UNITS.has(parts[0]!)) return `${parts[0]}/${parts[1]}`
  return rel
}

function fromUnit(base: string, unit: string): string {
  return path.join(base, ...unit.split('/'))
}

/**
 * Link a resolved model into this app and take its in-use mark. `colocated`
 * names other shared files the model is loaded beside, such as a legacy flat
 * companion set. Paths the engine does not keep in the shared folder are
 * returned unchanged. `signal` cancels the waits for other processes. With
 * `inPlace`, the model is held where it is instead of linked.
 */
export async function linkModelPath(
  sharedPath: string,
  colocated: readonly string[] = [],
  signal?: AbortSignal,
  inPlace = false
): Promise<LinkedModel> {
  const modelsDir = getConfiguredCacheDir()
  const rel = managedRelPath(sharedPath, modelsDir)
  if (rel === null) return { path: sharedPath, hold: emptyHold() }

  const units = [
    ...new Set(
      [sharedPath, ...colocated]
        .map((file) => managedRelPath(file, modelsDir))
        .filter((file): file is string => file !== null)
        .map(unitOf)
    )
  ]
  const hold = await holdUnits(units, signal)
  try {
    if (inPlace) {
      const marks = rel.includes('/') ? units : [...units, TOP_LEVEL_FILES]
      return {
        path: sharedPath,
        hold: await holdSharedPaths(hold, units, modelsDir, signal, marks)
      }
    }
    const linksDir = getAppLinksDir(undefined, modelsDir)
    for (const unit of units) {
      if (!(await linkUnit(fromUnit(modelsDir, unit), fromUnit(linksDir, unit), signal))) {
        return { path: sharedPath, hold: await holdSharedPaths(hold, units, modelsDir, signal) }
      }
    }
    return { path: fromUnit(linksDir, rel), hold }
  } catch (error) {
    hold.release()
    throw error
  }
}

// A model loaded from the shared path has no link to keep it, so it holds a mark
// in the models folder that every app's removal checks before removing files.
async function holdSharedPaths(
  hold: ModelFilesHold,
  units: readonly string[],
  modelsDir: string,
  signal: AbortSignal | undefined,
  marks: readonly string[] = units
): Promise<ModelFilesHold> {
  const shared = await holdMarks(marks, (unit) => sharedMarkPath(modelsDir, unit), signal)
  // A removal that ran before the mark was taken may have removed the files.
  for (const unit of units) {
    if (!(await lstatOrNull(fromUnit(modelsDir, unit)))) {
      shared.release()
      throw new SharedFileGoneError(fromUnit(modelsDir, unit))
    }
  }
  return {
    units: hold.units,
    release() {
      shared.release()
      hold.release()
    }
  }
}

/** The mark a process loading `unit` from the shared path holds, and a removal takes. */
export function sharedMarkPath(modelsDir: string, unit: string): string {
  return path.join(modelsDir, LOCK_DIR_NAME, SHARED_MARK_DIR, `${generateShortHash(unit)}.lock`)
}

// False when the unit cannot be linked, as when this app cannot write its links;
// the model then loads from the shared path.
async function linkUnit(
  shared: string,
  link: string,
  signal: AbortSignal | undefined
): Promise<boolean> {
  let stats: Awaited<ReturnType<typeof fsPromises.stat>>
  try {
    stats = await fsPromises.stat(shared)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw new SharedFileGoneError(shared)
    throw error
  }
  // A link to a symbolic link would point elsewhere from the app's folder, as a
  // relative target resolves from where the link sits: such a unit loads in place.
  if (await containsSymlink(shared)) return false
  try {
    if (!stats.isDirectory()) {
      await linkFile(shared, link, signal)
      return true
    }
    for (const file of await listUnitFiles(shared)) {
      await linkFile(path.join(shared, file), path.join(link, file), signal)
    }
    return true
  } catch (error) {
    if (!(error instanceof CannotWriteLinksError) && !NO_WRITE_CODES.has(errorCode(error) ?? '')) {
      throw error
    }
    if (!cannotLinkWarned) {
      cannotLinkWarned = true
      logger.warn(`⚠️ Cannot write this app's model links; loading from the shared folder`, {
        error
      })
    }
    return false
  }
}

async function containsSymlink(target: string): Promise<boolean> {
  const stats = await lstatOrNull(target)
  if (!stats) return false
  if (stats.isSymbolicLink()) return true
  if (!stats.isDirectory()) return false
  const entries = (await fsPromises.readdir(target)) as string[]
  for (const name of entries) {
    if (await containsSymlink(path.join(target, name))) return true
  }
  return false
}

async function linkFile(
  shared: string,
  link: string,
  signal: AbortSignal | undefined
): Promise<void> {
  const sharedStats = await statOrNull(shared)
  if (!sharedStats) throw new SharedFileGoneError(shared)
  const linkStats = await statOrNull(link)
  if (linkStats && isCurrentLink(sharedStats, linkStats, link)) return

  try {
    await fsPromises.mkdir(path.dirname(link), { recursive: true })
  } catch (error) {
    // bare-fs reports a parent it may not write as ENOENT.
    throw new CannotWriteLinksError(error)
  }
  // Built under a temporary name and renamed over the link, so a link is never
  // half made. The pid keeps processes of one app off each other's names.
  if (copyMode) return copyIntoApp(shared, link, signal)
  const temporary = temporaryName(link)
  try {
    try {
      await fsPromises.link(shared, temporary)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOENT') throw new SharedFileGoneError(shared)
      if (!LINK_FALLBACK_CODES.has(code ?? '')) throw error
      copyMode = true
      logger.warn(`⚠️ This filesystem has no hard links; apps copy model files instead`, {
        code
      })
      return await copyIntoApp(shared, link, signal)
    }
    await fsPromises.rename(temporary, link)
  } finally {
    // Also after a rename: one between two names of the same file, as when
    // another process made the same link first, leaves both names in place.
    await fsPromises.rm(temporary, { force: true }).catch(() => {})
  }
}

type FileStats = Awaited<ReturnType<typeof fsPromises.stat>>

// A copy and the record of what it was copied from are checked and replaced under one
// lock per destination, across processes, so the two always describe the same bytes.
async function copyIntoApp(
  shared: string,
  link: string,
  signal: AbortSignal | undefined
): Promise<void> {
  const release = await lockExclusive(`${link}${COPY_LOCK_SUFFIX}`, signal)
  try {
    const sharedStats = await statOrNull(shared)
    if (!sharedStats) throw new SharedFileGoneError(shared)
    const linkStats = await statOrNull(link)
    if (linkStats && isCurrentLink(sharedStats, linkStats, link)) return
    const source = `${link}${COPY_SOURCE_SUFFIX}`
    const temporary = temporaryName(link)
    try {
      await fsPromises.copyFile(shared, temporary)
      // Dropped before the copy changes, so a record never describes other bytes.
      await fsPromises.rm(source, { force: true })
      await fsPromises.rename(temporary, link)
      const after = await statOrNull(shared)
      // A file changed while it was copied gets no record, so the next load copies it again.
      if (after && JSON.stringify(identity(after)) === JSON.stringify(identity(sharedStats))) {
        await fsPromises.writeFile(source, JSON.stringify(identity(sharedStats)))
      }
    } finally {
      await fsPromises.rm(temporary, { force: true }).catch(() => {})
    }
  } finally {
    release()
  }
}

async function lockExclusive(file: string, signal: AbortSignal | undefined): Promise<() => void> {
  for (;;) {
    if (signal?.aborted) throw new DownloadCancelledError()
    const lock = tryLockFile(file, false)
    if (typeof lock === 'number') return once(() => unlockAndClose(lock))
    if (lock === 'unsupported') return () => {}
    await sleep(MARK_POLL_MS)
  }
}

function isCurrentLink(shared: FileStats, link: FileStats, linkPath: string): boolean {
  if (shared.ino && shared.ino === link.ino && shared.dev === link.dev) return true
  if (!copyMode) return false
  // A copy is current while the shared file is the one it was copied from:
  // replacing or rewriting it changes its inode or change time.
  try {
    const source = fs.readFileSync(`${linkPath}${COPY_SOURCE_SUFFIX}`, 'utf-8') as string
    return source === JSON.stringify(identity(shared)) && link.size === shared.size
  } catch {
    return false
  }
}

function identity(stats: FileStats): Record<string, number> {
  return {
    dev: stats.dev,
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs
  }
}

/** The files of a folder unit, relative to it. Partial downloads and markers are skipped. */
async function listUnitFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = (await fsPromises.readdir(path.join(dir, prefix), {
    withFileTypes: true
  })) as unknown as Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
  const files: string[] = []
  for (const entry of entries) {
    const rel = prefix === '' ? entry.name : path.join(prefix, entry.name)
    if (entry.isDirectory()) files.push(...(await listUnitFiles(dir, rel)))
    else if (entry.isFile() && isModelFile(entry.name)) files.push(rel)
  }
  return files
}

function isModelFile(name: string): boolean {
  return (
    !name.endsWith(PARTIAL_SUFFIX) &&
    !name.endsWith(COMPLETE_SUFFIX) &&
    !name.endsWith(TEMP_LINK_SUFFIX) &&
    !name.endsWith(COPY_SOURCE_SUFFIX) &&
    !name.endsWith(COPY_LOCK_SUFFIX)
  )
}

/**
 * Give back a shared name that an older SDK removed while this app still links
 * the file, so other apps find it instead of downloading it again. Concurrent
 * callers share one pass.
 */
export function restoreSharedNames(): Promise<void> {
  restoring ??= restoreAll().finally(() => {
    restoring = null
  })
  return restoring
}

async function restoreAll(): Promise<void> {
  if (copyMode) return
  const modelsDir = getConfiguredCacheDir()
  const linksDir = getAppLinksDir(undefined, modelsDir)
  let files: string[]
  try {
    files = await listUnitFiles(linksDir)
  } catch {
    return
  }
  for (const file of files) {
    const shared = path.join(modelsDir, file)
    if (await statOrNull(shared)) continue
    try {
      await fsPromises.mkdir(path.dirname(shared), { recursive: true })
      await fsPromises.link(path.join(linksDir, file), shared)
      logger.info(`Restored ${shared} from this app's link`)
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') logger.debug(`Could not restore ${shared}`, { error })
    }
  }
}

function inUseMarkPath(appFolder: string, modelsDir: string, unit: string): string {
  const key = generateShortHash(`${path.resolve(modelsDir)}\n${unit}`)
  return path.join(getAppDir(appFolder), 'in-use', `${key}.lock`)
}

/**
 * Mark units as loaded by this process until released. A process removing
 * one of them takes the mark exclusively, so a load waits for a removal in
 * progress and a removal skips a loaded model.
 */
export function holdUnits(units: readonly string[], signal?: AbortSignal): Promise<ModelFilesHold> {
  const appFolder = appFolderName(getAppName())
  const modelsDir = getConfiguredCacheDir()
  return holdMarks(units, (unit) => inUseMarkPath(appFolder, modelsDir, unit), signal)
}

async function holdMarks(
  units: readonly string[],
  markOf: (unit: string) => string,
  signal?: AbortSignal
): Promise<ModelFilesHold> {
  const fds: number[] = []
  for (const unit of units) {
    const file = markOf(unit)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
    } catch {}
    const deadline = Date.now() + MARK_WAIT_MS
    for (;;) {
      const lock = tryLockFile(file, true)
      if (typeof lock === 'number') {
        fds.push(lock)
        break
      }
      if (lock === 'unsupported') break
      if (signal?.aborted || Date.now() >= deadline) {
        // Loading without the mark would leave the model open to removal.
        for (const fd of fds) unlockAndClose(fd)
        if (signal?.aborted) throw new DownloadCancelledError()
        throw new ModelLoadFailedError(`${unit} is being removed; try again`)
      }
      await sleep(MARK_POLL_MS)
    }
  }
  let released = false
  return {
    units,
    release() {
      if (released) return
      released = true
      for (const fd of fds) unlockAndClose(fd)
    }
  }
}

function cleanupLockPath(modelsDir: string): string {
  return path.join(modelsDir, LOCK_DIR_NAME, CLEANUP_LOCK_FILE)
}

/**
 * Held while a model is resolved and linked. Until it is linked, a downloaded
 * file has no link to keep it, so the cleanup takes this exclusively and waits
 * for no one: see `claimModelsForCleanup`.
 */
export async function holdModelsWhileResolving(signal?: AbortSignal): Promise<() => void> {
  const file = cleanupLockPath(getConfiguredCacheDir())
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
  } catch {}
  for (;;) {
    if (signal?.aborted) throw new DownloadCancelledError()
    const lock = tryLockFile(file, true)
    if (typeof lock === 'number') return once(() => unlockAndClose(lock))
    if (lock === 'unsupported') return () => {}
    await sleep(MARK_POLL_MS)
  }
}

/**
 * Take the models folder for a cleanup, or `null` while any process is
 * resolving a model into it.
 */
export function claimModelsForCleanup(
  modelsDir: string = getConfiguredCacheDir()
): (() => void) | null {
  const file = cleanupLockPath(modelsDir)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
  } catch {}
  const lock = tryLockFile(file, false)
  if (lock === 'held') return null
  // Go ahead unlocked only where files cannot be locked at all, never when the lock file cannot be opened.
  if (lock === 'unsupported') return canOpen(file) ? () => {} : null
  return once(() => unlockAndClose(lock))
}

function canOpen(file: string): boolean {
  try {
    fs.closeSync(fs.openSync(file, 'r+'))
    return true
  } catch {
    return false
  }
}

function once(fn: () => void): () => void {
  let done = false
  return () => {
    if (done) return
    done = true
    fn()
  }
}

function emptyHold(): ModelFilesHold {
  return { units: [], release() {} }
}

/** Whether any process of the app has the unit loaded, this one included. */
export function isUnitInUse(
  unit: string,
  appFolder: string = appFolderName(getAppName()),
  modelsDir: string = getConfiguredCacheDir()
): boolean {
  const lock = tryLockFile(inUseMarkPath(appFolder, modelsDir, unit), false, false)
  if (typeof lock === 'number') unlockAndClose(lock)
  return lock === 'held'
}

export interface RemoveUnitOptions {
  appFolder?: string | undefined
  modelsDir?: string | undefined
  /**
   * Also remove `.part` files. Only for a caller that holds the model's
   * download locks, so no download is writing them.
   */
  removePartials?: boolean | undefined
  /** Drop only the app's link; the shared files stay for a later cleanup. */
  linkOnly?: boolean | undefined
}

/**
 * The one removal path for deleteCache, unloadModel({ clearStorage }), GC and
 * the cleanup: drop the app's link to a unit, then remove each shared file no
 * app links any more. Nothing changes while a process of the app has it loaded.
 */
export async function removeUnitForApp(
  unit: string,
  options: RemoveUnitOptions = {}
): Promise<RemoveUnitResult> {
  const appFolder = options.appFolder ?? appFolderName(getAppName())
  const modelsDir = options.modelsDir ?? getConfiguredCacheDir()
  const mark = inUseMarkPath(appFolder, modelsDir, unit)
  // Created if missing: a load that starts during the removal then waits for it.
  try {
    fs.mkdirSync(path.dirname(mark), { recursive: true })
  } catch {}
  const claim = tryLockFile(mark, false)
  if (claim === 'held') return 'in-use'
  try {
    const link = fromUnit(getAppLinksDir(appFolder, modelsDir), unit)
    await fsPromises.rm(link, { recursive: true, force: true })
    await fsPromises.rm(`${link}${COPY_SOURCE_SUFFIX}`, { force: true })
    await removeStaleTempLinks(link)
    // Before any early return: the caller holds the download locks, so no download writes these.
    if (options.removePartials === true) await removePartialsUnder(fromUnit(modelsDir, unit))
    if (options.linkOnly === true) return 'kept'
    // A process that loads the model from the shared path holds this mark.
    // Created if missing and held through the removal, so a reader arriving meanwhile waits.
    const sharedMark = sharedMarkPath(modelsDir, unit)
    try {
      fs.mkdirSync(path.dirname(sharedMark), { recursive: true })
    } catch {}
    const sharedClaim = tryLockFile(sharedMark, false)
    if (sharedClaim === 'held') return 'kept'
    const topClaim = unit.includes('/')
      ? null
      : tryLockFile(sharedMarkPath(modelsDir, TOP_LEVEL_FILES), false)
    try {
      if (topClaim === 'held') return 'kept'
      if (await keptByAnotherApp(unit, appFolder, modelsDir)) return 'kept'
      const remaining = await removeUnlinked(
        fromUnit(modelsDir, unit),
        options.removePartials === true
      )
      return remaining ? 'kept' : 'removed'
    } finally {
      if (typeof topClaim === 'number') unlockAndClose(topClaim)
      if (typeof sharedClaim === 'number') unlockAndClose(sharedClaim)
    }
  } finally {
    // The mark file stays: a holder may have it open, and a new file would not carry its lock.
    if (typeof claim === 'number') unlockAndClose(claim)
  }
}

// A copy, made where hard links are not supported, leaves the shared file's link count at 1.
async function keptByAnotherApp(
  unit: string,
  appFolder: string,
  modelsDir: string
): Promise<boolean> {
  let folders: string[]
  try {
    folders = (await fsPromises.readdir(getLinksRoot(modelsDir))) as string[]
  } catch {
    return false
  }
  for (const folder of folders) {
    if (folder === appFolder || folder.startsWith('.')) continue
    if (await holdsModelFile(fromUnit(getAppLinksDir(folder, modelsDir), unit))) return true
  }
  return false
}

// As the storage listing counts it: a folder with no model file left keeps nothing.
// A read that fails for another reason counts as kept, so it never costs a model.
async function holdsModelFile(target: string): Promise<boolean> {
  try {
    const stats = await fsPromises.lstat(target)
    if (!stats.isDirectory()) return isModelFile(path.basename(target))
    return (await listUnitFiles(target)).length > 0
  } catch (error) {
    // Missing only when the unit itself is gone, not something inside it.
    return errorCode(error) !== 'ENOENT' || (await lstatOrNull(target)) !== null
  }
}

// A process that died while linking leaves its temporary name behind, which
// would keep the shared file's link count up for good.
async function removeStaleTempLinks(link: string): Promise<void> {
  const dir = path.dirname(link)
  const prefix = `${path.basename(link)}.`
  let names: string[]
  try {
    names = (await fsPromises.readdir(dir)) as string[]
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(TEMP_LINK_SUFFIX)) continue
    await fsPromises.rm(path.join(dir, name), { force: true })
  }
}

async function removePartialsUnder(target: string): Promise<void> {
  const stats = await lstatOrNull(target)
  if (!stats?.isDirectory()) {
    await fsPromises.rm(`${target}${PARTIAL_SUFFIX}`, { force: true })
    return
  }
  for (const name of (await fsPromises.readdir(target)) as string[]) {
    const entry = path.join(target, name)
    if (name.endsWith(PARTIAL_SUFFIX)) await fsPromises.rm(entry, { force: true })
    else await removePartialsUnder(entry)
  }
}

/** Remove what no app links under `target`. True when something is left. */
async function removeUnlinked(target: string, removePartials: boolean): Promise<boolean> {
  const stats = await lstatOrNull(target)
  if (!stats) {
    if (removePartials) await fsPromises.rm(`${target}${PARTIAL_SUFFIX}`, { force: true })
    return false
  }
  if (!stats.isDirectory()) {
    if (stats.nlink > 1) return true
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
    if (await removeUnlinked(entry, removePartials)) remaining = true
  }
  for (const name of entries) {
    if (!name.endsWith(COMPLETE_SUFFIX)) continue
    const entry = path.join(target, name)
    if (await lstatOrNull(entry.slice(0, -COMPLETE_SUFFIX.length))) remaining = true
    else await fsPromises.rm(entry, { force: true })
  }
  if (!remaining) await fsPromises.rm(target, { recursive: true, force: true })
  return remaining
}

export interface LinkedUnit {
  unit: string
  /** Bytes of the unit's files as this app sees them. */
  bytes: number
}

/** The units an app links into `modelsDir`. */
export async function listAppUnits(
  appFolder: string,
  modelsDir: string = getConfiguredCacheDir()
): Promise<LinkedUnit[]> {
  const linksDir = getAppLinksDir(appFolder, modelsDir)
  let files: string[]
  try {
    files = await listUnitFiles(linksDir)
  } catch {
    return []
  }
  const units = new Map<string, number>()
  for (const file of files) {
    const unit = unitOf(file.split(/[\\/]+/).join('/'))
    const stats = await statOrNull(path.join(linksDir, file))
    units.set(unit, (units.get(unit) ?? 0) + (stats?.size ?? 0))
  }
  return [...units].map(([unit, bytes]) => ({ unit, bytes }))
}

/** The units the engine keeps in `modelsDir`, linked or not, with their size on disk. */
export async function listSharedUnits(
  modelsDir: string = getConfiguredCacheDir()
): Promise<LinkedUnit[]> {
  let files: string[]
  try {
    files = await listManagedFiles(modelsDir)
  } catch {
    return []
  }
  const units = new Map<string, number>()
  for (const file of files) {
    const rel = managedRelPath(path.join(modelsDir, file), modelsDir)
    if (rel === null) continue
    const stats = await statOrNull(path.join(modelsDir, file))
    const unit = unitOf(rel)
    units.set(unit, (units.get(unit) ?? 0) + (stats?.size ?? 0))
  }
  return [...units].map(([unit, bytes]) => ({ unit, bytes }))
}

// Only where the engine keeps models, unit by unit: a folder that cannot be read hides only itself.
async function listManagedFiles(modelsDir: string): Promise<string[]> {
  const entries = (await fsPromises.readdir(modelsDir, {
    withFileTypes: true
  })) as unknown as Array<{
    name: string
    isDirectory(): boolean
    isFile(): boolean
  }>
  const files: string[] = []
  for (const entry of entries) {
    if (entry.isFile() && isModelFile(entry.name)) files.push(entry.name)
    if (!entry.isDirectory() || !FOLDER_UNITS.has(entry.name)) continue
    let keys: string[]
    try {
      keys = (await fsPromises.readdir(path.join(modelsDir, entry.name))) as string[]
    } catch {
      continue
    }
    for (const key of keys) {
      try {
        files.push(...(await listUnitFiles(modelsDir, path.join(entry.name, key))))
      } catch {}
    }
  }
  return files
}

/** The shared units under `modelsDir` that this path maps to, for callers given shared paths. */
export function unitsForSharedPaths(
  sharedPaths: readonly string[],
  modelsDir: string = getConfiguredCacheDir()
): string[] {
  const units = new Set<string>()
  for (const sharedPath of sharedPaths) {
    const rel = sharedRelPath(sharedPath, modelsDir)
    if (rel !== null) units.add(unitOf(rel))
  }
  return [...units]
}

/** The shared path a link of this app stands for, or `null` for any other path. */
export function sharedPathForLink(
  linkPath: string,
  modelsDir: string = getConfiguredCacheDir()
): string | null {
  const rel = sharedRelPath(linkPath, getAppLinksDir(undefined, modelsDir))
  return rel === null ? null : fromUnit(modelsDir, rel)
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

async function lstatOrNull(
  target: string
): Promise<Awaited<ReturnType<typeof fsPromises.lstat>> | null> {
  try {
    return await fsPromises.lstat(target)
  } catch {
    return null
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Test seam: forget the filesystem probes made so far. */
export function resetModelLinksForTest(): void {
  copyMode = false
  cannotLinkWarned = false
}

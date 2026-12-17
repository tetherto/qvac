import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import fsx from 'fs-native-extensions'
import { appFolderName, getAppDir, getAppName, unlockAndClose } from '@/runtime/app-storage'
import { getEngineLogger } from '@/logging/index'

const logger = getEngineLogger()

// <home>/.qvac/apps/<app>/seed/
//   seeds.json   what the app seeds, read by every process of the app
//   seeds.lock   held while seeds.json is read or rewritten
//   owner.lock   held by the one process that has the stores open
//   owner.pid    that process's pid, for the error another process reports
//   store/       Corestore of the dedicated addresses and re-served Hyperdrives
//   registry/    registry blocks kept for seeding

const SEED_DIR = 'seed'
const LIST_FILE = 'seeds.json'
const LIST_LOCK_FILE = 'seeds.lock'
const LIST_VERSION = 1

export type SeedKind = 'registry' | 'dedicated' | 'hyperdrive'

export interface SeedBlobBinding {
  coreKey: string
  blockOffset: number
  blockLength: number
  byteOffset: number
  byteLength: number
  sha256: string
}

export interface SeedFile {
  /** The file's path inside its Hyperdrive, with a leading slash. */
  drivePath: string
  sha256?: string | undefined
  size?: number | undefined
}

export interface SeedRecord {
  /** `registry:<source>`, `dedicated:<name>` or `hyperdrive:<source>`. */
  id: string
  kind: SeedKind
  /** The source the app asked to seed. */
  modelSrc: string
  createdAt: string
  /** The models folder and the units in it that hold the model's files. */
  modelsDir?: string | undefined
  units?: string[] | undefined
  /** A file loaded where it is, outside the models folder. */
  filePath?: string | undefined
  /** The name of a dedicated address. */
  name?: string | undefined
  /** The hex key of the Hyperdrive that is served. */
  key?: string | undefined
  /** The files served from the Hyperdrive. */
  files?: SeedFile[] | undefined
  /** The registry blobs that are served. */
  bindings?: SeedBlobBinding[] | undefined
  /** Set by a removal in any process; the owner stops serving it and frees its blocks. */
  removing?: boolean | undefined
}

export function getSeedDir(appFolder: string = appFolderName(getAppName())): string {
  return path.join(getAppDir(appFolder), SEED_DIR)
}

/** The app's seed list. Empty when the app never seeded. */
export function readSeedList(seedDir: string = getSeedDir()): SeedRecord[] {
  if (!fs.existsSync(path.join(seedDir, LIST_FILE))) return []
  return withListLock(seedDir, true, () => readRecords(seedDir))
}

/**
 * Read, change and write the seed list under its lock, so processes of the app
 * keep each other's changes. Returns the list as written.
 */
export function updateSeedList(
  seedDir: string,
  change: (records: SeedRecord[]) => SeedRecord[]
): SeedRecord[] {
  fs.mkdirSync(seedDir, { recursive: true })
  return withListLock(seedDir, false, () => {
    const next = change(readRecords(seedDir))
    writeRecords(seedDir, next)
    return next
  })
}

/**
 * Mark an app's seeded models for removal, from any process and for any app.
 * Never creates the app's seed folder. Returns how many were marked.
 */
export function markSeedsRemoving(appFolder: string, matches: (record: SeedRecord) => boolean) {
  const seedDir = getSeedDir(appFolder)
  if (!fs.existsSync(path.join(seedDir, LIST_FILE))) return 0
  let marked = 0
  try {
    withListLock(seedDir, false, () => {
      const records = readRecords(seedDir)
      for (const record of records) {
        if (record.removing === true || !matches(record)) continue
        record.removing = true
        marked++
      }
      if (marked > 0) writeRecords(seedDir, records)
    })
  } catch (error) {
    logger.warn(`Could not update the seed list in ${seedDir}`, { error })
    return 0
  }
  return marked
}

function withListLock<T>(seedDir: string, shared: boolean, work: () => T): T {
  let fd: number | null = null
  try {
    // Not 'a': Windows refuses to lock a handle opened for append only.
    fd = fs.openSync(path.join(seedDir, LIST_LOCK_FILE), 'a+')
    fsx.waitForLockSync(fd, { shared })
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {}
    }
    fd = null
    logger.debug(`Could not lock the seed list in ${seedDir}; using it unlocked`, { error })
  }
  try {
    return work()
  } finally {
    if (fd !== null) unlockAndClose(fd)
  }
}

function readRecords(seedDir: string): SeedRecord[] {
  let raw: string
  try {
    raw = fs.readFileSync(path.join(seedDir, LIST_FILE), 'utf-8') as string
  } catch {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as { seeds?: unknown }
    if (!Array.isArray(parsed.seeds)) return []
    return parsed.seeds.filter(isSeedRecord)
  } catch (error) {
    logger.warn(`Ignoring an unreadable seed list in ${seedDir}`, { error })
    return []
  }
}

function isSeedRecord(value: unknown): value is SeedRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<SeedRecord>
  return (
    typeof record.id === 'string' &&
    typeof record.modelSrc === 'string' &&
    (record.kind === 'registry' || record.kind === 'dedicated' || record.kind === 'hyperdrive')
  )
}

function writeRecords(seedDir: string, records: SeedRecord[]): void {
  const file = path.join(seedDir, LIST_FILE)
  const temporary = `${file}.${os.pid()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify({ version: LIST_VERSION, seeds: records }))
    fs.renameSync(temporary, file)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

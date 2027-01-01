// Browser replacement for runtime/app-storage.ts. Every app of an origin shares
// one OPFS, so the browser keeps a single storage namespace: `appName` gives no
// isolation, and there are no run folders, app folders or file locks. Paths
// stay where the browser build kept them before per-app storage.
import fs, { promises as fsPromises } from 'bare-fs'
import { getQvacPath } from '@/utils/qvac-paths'
import { getConfig } from '@/runtime/state'
import { getEngineLogger } from '@/logging/index'
import { startRunRecord } from '@/runtime/run-record'
import { browser } from './globals'

const logger = getEngineLogger()

const MAX_RUN_RECORDS = 1024

export const DEFAULT_APP_NAME = 'default'

export function getAppName(): string {
  return getConfig().appName ?? DEFAULT_APP_NAME
}

export function getKvCacheRoot(): string {
  return getQvacPath('kv-cache')
}

export function getKvCacheDirIdsRoot(): string {
  return getQvacPath('kv-cache-dir-ids')
}

/** Shared by the origin's workers: no store the browser build opens lives here. */
export function getRunDir(): string {
  return getQvacPath('run')
}

export function getRunPath(...subPaths: string[]): string {
  const dir = getQvacPath('run', ...subPaths)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

let releaseRecordLock: (() => void) | null = null
// Bumped on release, so a lock granted after it is given back at once.
let generation = 0

/**
 * Take the lowest run record no other tab or worker of the origin holds. Web
 * Locks end with the worker that took them, as the native file locks do.
 */
export async function takeRunDir(): Promise<void> {
  if (releaseRecordLock || !browser.navigator.locks) return
  const requested = generation
  for (let index = 0; index < MAX_RUN_RECORDS; index++) {
    const release = await lockRunRecord(index)
    if (!release) continue
    if (requested !== generation) {
      release()
      return
    }
    releaseRecordLock = release
    try {
      const dir = getRunPath()
      // Reads the folder again: another tab may have written the record since this worker started.
      await fsPromises.readdir(dir)
      if (requested === generation) startRunRecord(`${dir}/${index}.json`)
    } catch (error) {
      logger.debug('Could not read the last run record', { error })
    }
    return
  }
}

function lockRunRecord(index: number): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    browser.navigator
      .locks!.request(`qvac-run-${index}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null)
          return undefined
        }
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

export function releaseRunSlot(): void {
  generation++
  releaseRecordLock?.()
  releaseRecordLock = null
}

export function isAppStorageBeingRemoved(): boolean {
  return false
}

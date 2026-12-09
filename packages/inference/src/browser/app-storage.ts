// Browser replacement for runtime/app-storage.ts. Every app of an origin shares
// one OPFS, so the browser keeps a single storage namespace: `appName` gives no
// isolation, and there are no run folders, app folders or file locks. Paths
// stay where the browser build kept them before per-app storage.
import fs from 'bare-fs'
import { getQvacPath } from '@/utils/qvac-paths'
import { getConfig } from '@/runtime/state'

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

export function releaseRunSlot(): void {}

export function isAppStorageBeingRemoved(): boolean {
  return false
}

import fs, { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { getConfiguredCacheDir } from '@/runtime/state'
import { getQvacPath } from '@/utils/qvac-paths'
import { getKvCacheRoot } from '@/runtime/app-storage'
import type { ShardFileMetadata } from '@/schemas/index'
import { calculateCachedFileChecksum } from '@/utils/checksum'
import { validateAndJoinPath, joinWithinBase } from '@/utils/path-security'
import { generateShortHash } from '@/utils/formatting'
import { getSingleFileCacheName } from '@/utils/cache/layout'
import { getEngineLogger } from '@/logging/index'
import { nowMs } from '@/profiling/index'
import { resolveClearStorageTarget, isCacheShardPath } from '@/utils/clear-storage'

const logger = getEngineLogger()

export function getCacheDir(subDir: string): string {
  const cacheDir = getQvacPath(subDir)
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
  } catch (error) {
    logger.error(
      `Error creating cache directory (${subDir}):`,
      error instanceof Error ? error.message : String(error)
    )
  }

  return cacheDir
}

export function getModelsCacheDir(): string {
  const configuredDir = getConfiguredCacheDir()

  try {
    fs.mkdirSync(configuredDir, { recursive: true })
  } catch (error) {
    logger.error(
      `Error creating models cache directory:`,
      error instanceof Error ? error.message : String(error)
    )
  }

  return configuredDir
}

export function getKVCacheDir(): string {
  const dir = getKvCacheRoot()
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (error) {
    logger.error(
      'Error creating KV cache directory:',
      error instanceof Error ? error.message : String(error)
    )
  }
  return dir
}

/**
 * Get cache directory for sharded model
 * Returns: cache/sharded/<hyperdriveKey>/
 */
export function getShardedModelCacheDir(hyperdriveKey: string): string {
  const baseCache = getModelsCacheDir()
  const shardDir = path.join(baseCache, 'sharded', hyperdriveKey)

  try {
    fs.mkdirSync(shardDir, { recursive: true })
  } catch (error) {
    logger.error(
      `Error creating sharded model cache directory:`,
      error instanceof Error ? error.message : String(error)
    )
  }

  return shardDir
}

/**
 * Get cache directory for a companion set.
 * Returns: cache/sets/<setKey>/
 */
export function getCompanionSetCacheDir(setKey: string): string {
  const baseCache = getModelsCacheDir()
  const setDir = validateAndJoinPath(baseCache, 'sets', setKey)

  try {
    fs.mkdirSync(setDir, { recursive: true })
  } catch (error) {
    logger.error(
      `Error creating companion set cache directory:`,
      error instanceof Error ? error.message : String(error)
    )
  }

  return setDir
}

/**
 * Get full path to a file within a companion set cache.
 * Returns: cache/sets/<setKey>/<targetName>
 */
export function getCompanionSetPath(setKey: string, targetName: string): string {
  const setDir = getCompanionSetCacheDir(setKey)
  return validateAndJoinPath(setDir, targetName)
}

/**
 * Get cache path for a single (non-sharded, non-companion) registry model.
 */
export function getSingleFileCachePath(registryPath: string): string {
  return joinWithinBase(
    getModelsCacheDir(),
    getSingleFileCacheName(registryPath, generateShortHash)
  )
}

/** Whether `path` is a file of `expectedSize` bytes. Reads the size only, never the content. */
export async function hasFileOfSize(path: string, expectedSize: number): Promise<boolean> {
  if (expectedSize <= 0) return false
  try {
    return (await fsPromises.stat(path)).size === expectedSize
  } catch {
    return false
  }
}

/**
 * Get full path to specific shard file
 * Returns: cache/sharded/<hyperdriveKey>/<shardFilename>
 */
export function getShardPath(hyperdriveKey: string, shardFilename: string): string {
  const shardDir = getShardedModelCacheDir(hyperdriveKey)
  return validateAndJoinPath(shardDir, shardFilename)
}

/**
 * Marker written next to a verified HTTP download, holding its size.
 */
export function completeMarkerPath(modelPath: string): string {
  return `${modelPath}.complete`
}

/**
 * Returns the deletion target for `clearStorage`. Scoped to the QVAC cache
 * directory — companion set and legacy ONNX paths delete the parent directory.
 */
export function getClearStorageTarget(modelPath: string): {
  path: string
  kind: 'file' | 'directory'
} {
  return resolveClearStorageTarget(modelPath, getModelsCacheDir())
}

/**
 * Returns the deletion targets for `clearStorage` on a sharded model: its
 * cache directory when it lives in the QVAC cache, otherwise only its files.
 */
export function getShardedClearStorageTargets(
  modelPath: string,
  modelFiles: readonly string[]
): { path: string; kind: 'file' | 'directory' }[] {
  const shardDir = path.dirname(modelPath)
  if (isCacheShardPath(modelPath, getModelsCacheDir(), path.sep)) {
    return [{ path: shardDir, kind: 'directory' }]
  }
  return modelFiles.map((name) => ({ path: path.join(shardDir, name), kind: 'file' as const }))
}

/**
 * Check if all shards exist and are valid (size + checksum check)
 * Returns array of missing/invalid shard indices (0-based)
 * @param onChecksumTimeMs - Optional callback to report checksum validation time
 */
export async function checkShardCompleteness(
  hyperdriveKey: string,
  shardFilenames: readonly string[],
  shardMetadata: readonly ShardFileMetadata[],
  onChecksumTimeMs?: (ms: number) => void
): Promise<number[]> {
  const invalidIndices: number[] = []

  for (let i = 0; i < shardFilenames.length; i++) {
    const shardPath = getShardPath(hyperdriveKey, shardFilenames[i]!)
    const fileMeta = shardMetadata[i]

    if (!fileMeta) {
      invalidIndices.push(i)
      continue
    }

    try {
      const stats = await fsPromises.stat(shardPath)
      if (stats.size !== fileMeta.expectedSize) {
        logger.warn(
          `File ${i + 1} size mismatch: expected ${fileMeta.expectedSize}, got ${stats.size}`
        )
        invalidIndices.push(i)
        continue
      }

      if (fileMeta.sha256Checksum) {
        const start = nowMs()
        const actualChecksum = await calculateCachedFileChecksum(shardPath)
        onChecksumTimeMs?.(nowMs() - start)
        if (actualChecksum !== fileMeta.sha256Checksum) {
          logger.warn(
            `File ${i + 1} checksum mismatch for ${fileMeta.filename}. Expected: ${fileMeta.sha256Checksum}. Actual: ${actualChecksum}. Will re-download.`
          )
          invalidIndices.push(i)
        }
      }
    } catch {
      // File doesn't exist
      invalidIndices.push(i)
    }
  }

  return invalidIndices
}

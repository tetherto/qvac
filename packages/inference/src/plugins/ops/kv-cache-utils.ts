import crypto from 'bare-crypto'
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import {
  type CacheMessage,
  getAutoCacheLookupHistory,
  kvCacheDirIdFor,
  resolveKvCacheDirId,
  validateAndJoinPath
} from '@/utils/index'
import { getEngineLogger } from '@/logging/index'
import { PathTraversalError } from '@/errors/index'
import { Buffer } from 'bare-buffer'
import { markAutoCacheKey } from '@/plugins/ops/kv-cache-retention'
import type { Tool } from '@/schemas/tools'

const logger = getEngineLogger()

// In-memory KV-cache state lives in `KvCacheSession`, its single mutation
// point. This module keeps only the pure path / hash utilities that don't
// touch in-memory state.

export function extractSystemPrompt(messages: CacheMessage[]): string | null {
  const systemMessage = messages.find((msg) => msg.role === 'system')
  if (!systemMessage || typeof systemMessage.content !== 'string') return null
  return systemMessage.content
}

// Names the cache file by system prompt only. Tools stay out on purpose: the
// addon compares the rendered prompt against the tokens the file holds, so a
// changed tool set on the same key must reach the same file to be trimmed there.
// The empty `tools` keeps the path earlier releases gave a tool-less cache, so
// an upgrade overwrites those files instead of orphaning them.
export function generateConfigHash(systemPrompt: string | null): string {
  const hash = crypto.createHash('sha-256')
  hash.update(Buffer.from(JSON.stringify({ systemPrompt, tools: [] }), 'utf8'))
  return hash.digest('hex').substring(0, 16)
}

export function generateCacheKey(messages: CacheMessage[], tools?: readonly Tool[]): string {
  const hash = crypto.createHash('sha-256')
  // Before the first assistant reply, the rendered tools are part of the
  // reusable prefix. Keep those primes isolated; established conversations
  // retain history-only keys so the addon can trim a changed tool block.
  const historyString = JSON.stringify(
    tools?.length && !messages.some((message) => message.role === 'assistant')
      ? { messages, tools }
      : messages
  )
  const historyBuffer = Buffer.from(historyString, 'utf8')
  hash.update(historyBuffer)
  const hashString = hash.digest('hex')
  return hashString.substring(0, 16)
}

// Every helper below takes the cache root as a required argument. The root is
// what separates one session's caches from another's (`kvCacheRootFor`), so a
// call that omits it must not compile.

// Resolves the path without creating its directories, for a cache that may
// not exist (a seed source).
export function resolveCacheFilePath(
  cacheRoot: string,
  modelId: string,
  configHash: string,
  cacheKey: string
): string {
  const keyCacheDir = validateAndJoinPath(cacheRoot, cacheKey)
  const modelCacheDir = validateAndJoinPath(keyCacheDir, kvCacheDirIdFor(modelId))
  return path.join(modelCacheDir, `${configHash}.bin`)
}

export async function getCacheFilePath(
  cacheRoot: string,
  modelId: string,
  configHash: string,
  cacheKey: string
): Promise<string> {
  const cachePath = resolveCacheFilePath(cacheRoot, modelId, configHash, cacheKey)
  const modelCacheDir = path.dirname(cachePath)

  try {
    await fsPromises.mkdir(modelCacheDir, { recursive: true })
  } catch {
    // Ignore if directories already exist
  }

  return cachePath
}

// Used for auto-generated cache key
export async function findMatchingCache(
  cacheRoot: string,
  modelId: string,
  configHash: string,
  currentHistory: CacheMessage[],
  tools?: readonly Tool[]
): Promise<{ cacheKey: string; cachePath: string } | null> {
  if (currentHistory.length === 0) {
    return null
  }

  const previousHistory = getAutoCacheLookupHistory(currentHistory)
  if (previousHistory.length === 0 && !tools?.length) return null
  const cacheKey = generateCacheKey(previousHistory, tools)
  const cachePath = resolveCacheFilePath(cacheRoot, modelId, configHash, cacheKey)

  try {
    await fsPromises.access(cachePath)
    await markAutoCacheKey(cacheRoot, cacheKey)
    return { cacheKey, cachePath }
  } catch {
    return null
  }
}

export async function getCurrentCacheInfo(
  cacheRoot: string,
  modelId: string,
  configHash: string,
  currentHistory: CacheMessage[],
  tools?: readonly Tool[]
): Promise<{
  cacheKey: string
  cachePath: string
}> {
  const cacheKey = generateCacheKey(currentHistory, tools)
  await markAutoCacheKey(cacheRoot, cacheKey)
  const cachePath = await getCacheFilePath(cacheRoot, modelId, configHash, cacheKey)
  return { cacheKey, cachePath }
}

export async function renameCacheFile(oldPath: string, newPath: string): Promise<boolean> {
  try {
    await fsPromises.rename(oldPath, newPath)
    return true
  } catch (error) {
    logger.error(
      'Error renaming cache file:',
      error instanceof Error ? error.message : String(error)
    )
    return false
  }
}

export async function pruneEmptyCacheDirectories(
  cacheRoot: string,
  cacheFilePath: string,
  activePaths: readonly string[] = []
): Promise<void> {
  const cacheDirPrefix = `${cacheRoot}${path.sep}`
  let currentDirectory = path.dirname(cacheFilePath)

  while (currentDirectory.startsWith(cacheDirPrefix)) {
    // Keep a directory another in-flight turn still holds (its .bin isn't on disk yet).
    const childPrefix = `${currentDirectory}${path.sep}`
    if (activePaths.some((p) => p.startsWith(childPrefix))) return
    try {
      await fsPromises.rmdir(currentDirectory)
    } catch {
      return
    }
    currentDirectory = path.dirname(currentDirectory)
  }
}

// Cache-existence probing (in-memory registry first, fall back to
// `fs.access`) lives in `KvCacheSession.beginTurn(...)`. Keeping the
// in-memory `initializedCaches` set private to the session module
// avoids drift between the two layers.

export async function deleteCache(
  cacheRoot: string,
  options: { all: true } | { kvCacheKey: string; modelId?: string }
): Promise<string> {
  if ('all' in options) {
    await fsPromises.rm(cacheRoot, { recursive: true, force: true })
    await fsPromises.mkdir(cacheRoot, { recursive: true })
    return cacheRoot
  }

  // validateAndJoinPath sanitizes the key (strips traversal) and rejects
  // escapes, so nested and other in-root keys resolve normally. A key that
  // resolves to the cache root would wipe every cache — reject it BEFORE joining
  // any modelId, so an empty key plus a modelId can't delete a real key dir
  // under the root.
  const kvCacheDir = validateAndJoinPath(cacheRoot, options.kvCacheKey)
  if (path.resolve(kvCacheDir) === path.resolve(cacheRoot)) {
    throw new PathTraversalError(options.kvCacheKey, cacheRoot)
  }
  // Omitting modelId means "delete every model under the key"; a PROVIDED but
  // empty/dot modelId collapses back to that same dir and would silently broaden
  // the delete — reject it.
  const targetDir =
    options.modelId !== undefined
      ? validateAndJoinPath(kvCacheDir, await resolveKvCacheDirId(options.modelId))
      : kvCacheDir
  if (options.modelId !== undefined && path.resolve(targetDir) === path.resolve(kvCacheDir)) {
    throw new PathTraversalError(options.modelId, kvCacheDir)
  }

  await fsPromises.rm(targetDir, { recursive: true, force: true })
  return targetDir
}

import type { ModelProgressUpdate } from '@/schemas/index'
import type { QVACModelEntry, QVACBlobBinding } from '@qvac/registry-client'
import { promises as fsPromises } from 'bare-fs'
import type { AbortSignal } from 'bare-abort-controller'
import {
  generateShortHash,
  detectShardedModel,
  getShardedModelCacheDir,
  getShardPath,
  generateShardFilenames,
  calculatePercentage
} from '@/utils/index'
import { getCompanionSetPath, getSingleFileCachePath } from '@/utils/cache/paths'
import { acceptsLegacyFlatCache } from '@/utils/cache/layout'
import { getModelByPath, type RegistryItem } from '@/models/registry/index'
import { acquireRegistryClient } from '@/runtime/registry-client'
import { createDisposableScope } from '@/runtime/disposable-scope'
import { getRuntimeContext } from '@/runtime/state'
import {
  createRegistryCacheKey,
  createRegistryDownloadKey,
  startOrJoinDownload,
  applyJoinedDownloadStats
} from '@/handlers/load-model/download-manager'
import { acquireDownloadLock, partialDownloadPath } from '@/handlers/load-model/download-lock'
import {
  buildBlobBinding,
  downloadSingleFileFromRegistry
} from '@/handlers/load-model/registry-download-utils'
import { validateCachedFile } from '@/handlers/load-model/cached-file'
import { currentCachedChecksum, keepCachedChecksum } from '@/utils/checksum'
import { downloadCompanionSetFromRegistry } from '@/handlers/load-model/registry-companion-set'
import {
  findCoremlCompanionSet,
  findLocallyCachedCoremlCompanionSet,
  getCoremlOsSelection,
  getCoremlSidecarSpec,
  writeCachedCoremlCompanionSet
} from '@/handlers/load-model/coreml-sidecars'
import {
  downloadCoremlBundleFromRegistry,
  findLiveCoremlBundleSet,
  getCoremlBundle
} from '@/handlers/load-model/coreml-bundle'
import {
  DownloadCancelledError,
  ModelNotFoundError,
  RegistryDownloadFailedError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { isStorageFullError } from '@/handlers/load-model/http'
import type { DownloadHooks } from '@/handlers/load-model/types'
import {
  resolveRegistryDownloadMetadata,
  type ExplicitRegistryMetadata
} from '@/handlers/load-model/registry-metadata'

const logger = getEngineLogger()

/**
 * Find all shards for a model using path prefix query.
 */
export async function findModelShards(
  registryPath: string,
  signal?: AbortSignal
): Promise<
  {
    path: string
    source: string
    size: number
    checksum: string
    blobBinding: QVACBlobBinding | undefined
  }[]
> {
  const shardInfo = detectShardedModel(registryPath.split('/').pop() || '')
  if (!shardInfo.isSharded) {
    throw new RegistryDownloadFailedError(`Not a sharded model path: ${registryPath}`)
  }

  const pathPrefix = registryPath.replace(/-\d{5}-of-\d{5}\./, '.')
  const basePath = pathPrefix.substring(0, pathPrefix.lastIndexOf('.'))

  logger.info(`🔍 Finding shards with prefix: ${basePath}`)

  await using lease = await acquireRegistryClient({ signal })
  const shards: QVACModelEntry[] = await lease.client.findModels({
    gte: { path: basePath },
    lte: { path: basePath + '\uffff' }
  })

  const sortedShards = shards
    .filter((s) => {
      const info = detectShardedModel(s.path.split('/').pop() || '')
      return info.isSharded
    })
    .sort((a, b) => {
      const aInfo = detectShardedModel(a.path.split('/').pop() || '')
      const bInfo = detectShardedModel(b.path.split('/').pop() || '')
      return (aInfo.currentShard || 0) - (bInfo.currentShard || 0)
    })
    .map((s) => ({
      path: s.path,
      source: s.source,
      size: s.blobBinding?.byteLength || 0,
      checksum: (s.blobBinding as unknown as Record<string, string>)?.['sha256'] || s.sha256 || '',
      blobBinding: s.blobBinding
    }))

  logger.info(`📦 Found ${sortedShards.length} shards`)
  return sortedShards
}

/**
 * The shards a registry listing holds for the filename's declared shard group.
 * Fails here, rather than at load time, when the registry is missing one.
 */
export function selectDeclaredShards<T extends { path: string }>(
  registryPath: string,
  remoteShards: T[]
) {
  const dir = registryPath.slice(0, registryPath.lastIndexOf('/') + 1)
  const byPath = new Map(remoteShards.map((s) => [s.path, s]))
  const expected = generateShardFilenames(registryPath.slice(dir.length))
  const declared = expected.flatMap((name) => byPath.get(dir + name) ?? [])
  if (declared.length !== expected.length) {
    throw new RegistryDownloadFailedError(
      `Expected ${expected.length} shards for ${registryPath} but the registry has ${declared.length}`
    )
  }
  return declared
}

/**
 * Download sharded model files from registry.
 * When localShardMetadata is provided, uses pre-computed metadata + blob direct download
 * instead of querying the registry for shard info.
 * When cachedShards is provided, it holds the shards the caller already validated;
 * every other shard is downloaded without checking the cache again.
 */
async function downloadShardedFilesFromRegistry(
  registryPath: string,
  registrySource: string,
  cacheKey: string,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  signal?: AbortSignal,
  localShardMetadata?: RegistryItem['shardMetadata'],
  hooks?: DownloadHooks,
  shouldClearCache?: () => boolean,
  cachedShards?: ReadonlySet<string>
): Promise<string> {
  if (signal?.aborted) {
    throw new DownloadCancelledError()
  }

  // One lease from the lookup through the last shard: hashing shards between
  // two registry calls can outlast the registry's idle close.
  await using registryHold = createDisposableScope()
  let leased = false
  async function holdRegistry(): Promise<void> {
    if (leased) return
    const lease = await acquireRegistryClient({ signal })
    registryHold.defer(async () => await lease[Symbol.asyncDispose]())
    leased = true
  }

  type ShardEntry = {
    filename: string
    size: number
    checksum: string
    path: string
    source: string
    blobBinding?: QVACBlobBinding
  }
  let shards: ShardEntry[]

  if (localShardMetadata?.length) {
    shards = localShardMetadata.map((shard) => ({
      filename: shard.filename,
      size: shard.expectedSize,
      checksum: shard.sha256Checksum,
      path: registryPath,
      source: registrySource,
      blobBinding: buildBlobBinding(shard)
    }))
  } else {
    const filename = registryPath.split('/').pop() || registryPath
    const shardInfo = detectShardedModel(filename)
    if (!shardInfo.isSharded || !shardInfo.totalShards) {
      throw new RegistryDownloadFailedError(`Not a sharded model: ${filename}`)
    }

    await holdRegistry()
    const remoteShards = await findModelShards(registryPath, signal)

    if (remoteShards.length === 0) {
      throw new ModelNotFoundError({ modelId: registryPath, details: 'No shards found.' })
    }

    const declared = selectDeclaredShards(registryPath, remoteShards)

    shards = declared.map((s) => ({
      filename: s.path.split('/').pop() || '',
      size: s.size,
      checksum: s.checksum,
      path: s.path,
      source: s.source
    }))
  }

  const shardDir = getShardedModelCacheDir(cacheKey)
  const downloadKey = createRegistryDownloadKey(registrySource, registryPath)

  logger.info(`📥 Downloading sharded model: ${shards.length} shards to ${shardDir}`)

  const overallTotal = shards.reduce((sum, s) => sum + s.size, 0)
  let overallDownloaded = 0

  for (let i = 0; i < shards.length; i++) {
    if (signal?.aborted) {
      throw new DownloadCancelledError()
    }

    const shard = shards[i]!
    const shardPath = getShardPath(cacheKey, shard.filename)

    const cached = cachedShards
      ? cachedShards.has(shard.filename)
      : await validateCachedFile(shardPath, shard.filename, shard.size, shard.checksum, hooks)

    if (cached) {
      logger.debug(`✅ Shard ${i + 1}/${shards.length} already cached`)
      overallDownloaded += shard.size

      if (progressCallback) {
        progressCallback({
          type: 'modelProgress',
          downloaded: shard.size,
          total: shard.size,
          percentage: 100,
          downloadKey,
          shardInfo: {
            currentShard: i + 1,
            totalShards: shards.length,
            shardName: shard.filename,
            overallDownloaded,
            overallTotal,
            overallPercentage: calculatePercentage(overallDownloaded, overallTotal)
          }
        })
      }
      continue
    }

    logger.info(`📥 Downloading shard ${i + 1}/${shards.length}: ${shard.filename}`)

    const shardProgressCallback = progressCallback
      ? (progress: ModelProgressUpdate) => {
          const currentOverall = overallDownloaded + progress.downloaded
          progressCallback({
            ...progress,
            downloadKey,
            shardInfo: {
              currentShard: i + 1,
              totalShards: shards.length,
              shardName: shard.filename,
              overallDownloaded: currentOverall,
              overallTotal,
              overallPercentage: calculatePercentage(currentOverall, overallTotal)
            }
          })
        }
      : undefined

    await holdRegistry()
    await downloadSingleFileFromRegistry(
      shard.path,
      shard.source,
      shardPath,
      shard.filename,
      downloadKey,
      shard.size,
      shard.checksum,
      shardProgressCallback,
      signal,
      shard.blobBinding,
      hooks,
      shouldClearCache
    )

    overallDownloaded += shard.size
    logger.info(`✅ Shard ${i + 1}/${shards.length} downloaded`)
  }

  if (progressCallback) {
    const lastShard = shards[shards.length - 1]!
    progressCallback({
      type: 'modelProgress',
      downloaded: overallTotal,
      total: overallTotal,
      percentage: 100,
      downloadKey,
      shardInfo: {
        currentShard: shards.length,
        totalShards: shards.length,
        shardName: lastShard.filename,
        overallDownloaded: overallTotal,
        overallTotal,
        overallPercentage: 100
      }
    })
  }

  return getShardPath(cacheKey, shards[0]!.filename)
}

export async function downloadModelFromRegistry(
  registryPath: string,
  registrySource: string,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  expectedChecksum?: string,
  hooks?: DownloadHooks,
  explicitMetadata?: ExplicitRegistryMetadata
): Promise<string> {
  const downloadKey = createRegistryDownloadKey(registrySource, registryPath)
  hooks?.onDownloadKey?.(downloadKey)
  const filename = registryPath.split('/').pop() || registryPath
  const shardInfo = detectShardedModel(filename)

  // Look up model metadata from our generated models.ts
  const modelMetadata = getModelByPath(registryPath)

  const result = startOrJoinDownload(
    downloadKey,
    async (ctx) => {
      // Every source of a registry path writes the same files, so lock the path.
      await using _downloadLock = await acquireDownloadLock(
        createRegistryCacheKey(registryPath),
        ctx.signal
      )
      // A compiled Core ML bundle is a directory of component files, staged
      // with its layout for an addon that takes the bundle's path.
      const coremlBundle = getCoremlBundle(registrySource, registryPath)
      if (coremlBundle) {
        return await downloadCoremlBundleFromRegistry({
          bundle: coremlBundle,
          downloadKey,
          findInRegistry: () => findLiveCoremlBundleSet(coremlBundle, ctx.signal),
          progressCallback: ctx.broadcastProgress,
          signal: ctx.signal,
          hooks: {
            ...hooks,
            markCacheHit: () => {
              hooks?.markCacheHit?.()
              ctx.setCacheHit(true)
            },
            markCacheMiss: () => {
              hooks?.markCacheMiss?.()
              ctx.setCacheHit(false)
            }
          },
          shouldClearCache: ctx.shouldClearCache
        })
      }
      if (shardInfo.isSharded) {
        const cacheKey = generateShortHash(registryPath)
        const localShardMeta = modelMetadata?.shardMetadata

        // FS pre-check for known models: if all shards cached, return immediately
        let cachedShards: Set<string> | undefined
        if (localShardMeta?.length) {
          cachedShards = new Set()
          for (const shard of localShardMeta) {
            if (ctx.signal.aborted) throw new DownloadCancelledError()
            const shardPath = getShardPath(cacheKey, shard.filename)
            const cached = await validateCachedFile(
              shardPath,
              shard.filename,
              shard.expectedSize,
              shard.sha256Checksum,
              hooks
            )
            if (cached) cachedShards.add(shard.filename)
          }

          if (cachedShards.size === localShardMeta.length) {
            const firstShardFilename = localShardMeta[0]!.filename
            logger.info(`✅ All ${localShardMeta.length} shards cached`)
            hooks?.markCacheHit?.()
            ctx.setCacheHit(true)

            const overallTotal = localShardMeta.reduce((sum, s) => sum + s.expectedSize, 0)
            ctx.broadcastProgress({
              type: 'modelProgress',
              downloaded: overallTotal,
              total: overallTotal,
              percentage: 100,
              downloadKey,
              shardInfo: {
                currentShard: localShardMeta.length,
                totalShards: localShardMeta.length,
                shardName: firstShardFilename,
                overallDownloaded: overallTotal,
                overallTotal,
                overallPercentage: 100
              }
            })

            return getShardPath(cacheKey, firstShardFilename)
          }
        }

        hooks?.markCacheMiss?.()
        ctx.setCacheHit(false)
        try {
          return await downloadShardedFilesFromRegistry(
            registryPath,
            registrySource,
            cacheKey,
            ctx.broadcastProgress,
            ctx.signal,
            localShardMeta,
            hooks,
            ctx.shouldClearCache,
            cachedShards
          )
        } catch (error) {
          if (error instanceof DownloadCancelledError && ctx.shouldClearCache()) {
            try {
              await fsPromises.rm(getShardedModelCacheDir(cacheKey), {
                recursive: true,
                force: true
              })
            } catch (cleanupError) {
              logger.debug('Failed to delete shard cache dir during cleanup', {
                cacheKey,
                error: cleanupError
              })
            }
          }
          throw error
        }
      }

      // Apple Core ML sidecars are optional registry assets. Discover them
      // before the ordinary single-file path so the GGUF and its complete
      // .mlmodelc directories share the companion-set cache layout.
      const platform = getRuntimeContext().platform
      let sidecarStorageError: unknown
      let sidecarSetGguf: string | undefined
      if (modelMetadata && getCoremlSidecarSpec(registryPath, registrySource, platform)) {
        const companionHooks: DownloadHooks = {
          ...hooks,
          markCacheHit: () => {
            hooks?.markCacheHit?.()
            ctx.setCacheHit(true)
          },
          markCacheMiss: () => {
            hooks?.markCacheMiss?.()
            ctx.setCacheHit(false)
          }
        }
        try {
          const cachedSet = await findLocallyCachedCoremlCompanionSet(modelMetadata, platform)
          if (cachedSet) {
            sidecarSetGguf = companionSetPrimaryPath(cachedSet)
            return await downloadCompanionSetFromRegistry({
              companionSet: cachedSet,
              downloadKey,
              progressCallback: ctx.broadcastProgress,
              signal: ctx.signal,
              hooks: companionHooks,
              shouldClearCache: ctx.shouldClearCache
            })
          }

          // One lease across the lookup and the download: validating cached files
          // between them can outlast the registry's idle close.
          await using lease = await acquireRegistryClient({ signal: ctx.signal })
          const coremlSet = await findCoremlCompanionSet(lease.client, modelMetadata, platform)
          if (coremlSet) {
            sidecarSetGguf = companionSetPrimaryPath(coremlSet)
            const modelPath = await downloadCompanionSetFromRegistry({
              companionSet: coremlSet,
              downloadKey,
              progressCallback: ctx.broadcastProgress,
              signal: ctx.signal,
              hooks: companionHooks,
              shouldClearCache: ctx.shouldClearCache
            })
            try {
              await writeCachedCoremlCompanionSet(
                coremlSet,
                undefined,
                getCoremlOsSelection(modelMetadata, platform)
              )
            } catch (error) {
              logger.warn('Unable to save Core ML cache metadata', { registryPath, error })
            }
            return modelPath
          }
        } catch (error) {
          if (ctx.signal.aborted || error instanceof DownloadCancelledError) {
            throw new DownloadCancelledError()
          }
          // A cached GGUF still loads; downloading it would fail on the same full disk.
          if (isStorageFullError(error)) {
            sidecarStorageError = error
            logger.warn('Disk full while staging Core ML sidecars; trying a cached GGUF', {
              registryPath,
              error
            })
          } else {
            logger.warn('Core ML sidecar unavailable; loading the GGUF without it', {
              registryPath,
              error
            })
          }
        }
      }

      // Generic companion set via generated metadata
      if (modelMetadata?.companionSet) {
        const companionHooks: DownloadHooks = {
          ...hooks,
          markCacheHit: () => {
            hooks?.markCacheHit?.()
            ctx.setCacheHit(true)
          },
          markCacheMiss: () => {
            hooks?.markCacheMiss?.()
            ctx.setCacheHit(false)
          }
        }

        return await downloadCompanionSetFromRegistry({
          companionSet: modelMetadata.companionSet,
          downloadKey,
          allowLegacyFlatCache: acceptsLegacyFlatCache(modelMetadata.addon),
          progressCallback: ctx.broadcastProgress,
          signal: ctx.signal,
          hooks: companionHooks,
          shouldClearCache: ctx.shouldClearCache
        })
      }

      const modelPath = getSingleFileCachePath(registryPath)

      const { expectedSize, checksum } = resolveRegistryDownloadMetadata(
        modelMetadata,
        explicitMetadata,
        expectedChecksum
      )

      // An app's own hash is checked once the cached file is linked, so a wrong hash
      // fails there instead of downloading the file again.
      let cachedPath = await validateCachedFile(
        modelPath,
        filename,
        expectedSize,
        modelMetadata?.sha256Checksum,
        hooks
      )

      if (!cachedPath && sidecarStorageError && sidecarSetGguf) {
        await reuseSidecarSetGguf(
          sidecarSetGguf,
          modelPath,
          filename,
          expectedSize,
          modelMetadata?.sha256Checksum
        )
        cachedPath = await validateCachedFile(
          modelPath,
          filename,
          expectedSize,
          modelMetadata?.sha256Checksum,
          hooks
        )
      }

      if (cachedPath) {
        logger.info(`✅ Using cached model: ${cachedPath}`)
        hooks?.markCacheHit?.()
        ctx.setCacheHit(true)

        ctx.broadcastProgress({
          type: 'modelProgress',
          downloaded: expectedSize,
          total: expectedSize,
          percentage: 100,
          downloadKey
        })

        return cachedPath
      }

      if (sidecarStorageError) throw sidecarStorageError

      const blobBinding = modelMetadata ? buildBlobBinding(modelMetadata) : undefined

      hooks?.markCacheMiss?.()
      ctx.setCacheHit(false)
      try {
        await downloadSingleFileFromRegistry(
          registryPath,
          registrySource,
          modelPath,
          filename,
          downloadKey,
          expectedSize,
          checksum,
          ctx.broadcastProgress,
          ctx.signal,
          blobBinding,
          hooks,
          ctx.shouldClearCache
        )
      } catch (error) {
        if (error instanceof DownloadCancelledError && ctx.shouldClearCache()) {
          const partialPath = partialDownloadPath(modelPath)
          try {
            await fsPromises.unlink(partialPath)
          } catch (cleanupError) {
            logger.debug('Failed to delete partial model file during cleanup', {
              path: partialPath,
              error: cleanupError
            })
          }
        }
        throw error
      }

      return modelPath
    },
    progressCallback,
    hooks?.requestBinding
  )

  return applyJoinedDownloadStats(result, hooks)
}

function companionSetPrimaryPath(
  set: NonNullable<RegistryItem['companionSet']>
): string | undefined {
  const primary = set.files.find((file) => file.key === set.primaryKey)
  return primary ? getCompanionSetPath(set.setKey, primary.targetName) : undefined
}

// The Core ML set downloads its GGUF before the sidecars, so a sidecar that fills the
// disk can leave a complete GGUF in the set folder. A hard link takes no space and keeps
// the partial sidecars beside it out of the load. It is renamed over a stale file, as a
// download would be, so the path never goes missing.
export async function reuseSidecarSetGguf(
  setGguf: string,
  modelPath: string,
  filename: string,
  expectedSize: number,
  checksum: string | undefined
): Promise<void> {
  const valid = await validateCachedFile(setGguf, filename, expectedSize, checksum)
  if (!valid) return
  const kept = await currentCachedChecksum(setGguf)
  const temporary = `${modelPath}.${Date.now()}-${Math.random().toString(36).slice(2)}.reuse`
  try {
    await fsPromises.link(setGguf, temporary)
    await fsPromises.rename(temporary, modelPath)
    // The link changes ctime; keep the digest so the GGUF is not hashed again.
    await keepCachedChecksum(kept, [setGguf, modelPath])
  } catch (error) {
    logger.debug('Unable to reuse the Core ML set GGUF', { setGguf, error })
  } finally {
    await fsPromises.rm(temporary, { force: true }).catch(() => {})
  }
}

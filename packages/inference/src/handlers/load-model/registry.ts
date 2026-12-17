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
  calculatePercentage,
  verifyFile
} from '@/utils/index'
import { getSingleFileCachePath } from '@/utils/cache/paths'
import { acceptsLegacyFlatCache } from '@/utils/cache/layout'
import { getModelByPath, type RegistryItem } from '@/models/registry/index'
import { getRegistryClient } from '@/runtime/registry-client'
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
import { validateCachedContentAddress, validateCachedFile } from '@/handlers/load-model/cached-file'
import { contentAddressOf } from '@/handlers/load-model/accept-rule'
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
  findRegistryCoremlBundleSet,
  getCoremlBundle
} from '@/handlers/load-model/coreml-bundle'
import {
  DownloadCancelledError,
  ModelNotFoundError,
  RegistryDownloadFailedError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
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

  const client = await getRegistryClient({ signal })
  const shards: QVACModelEntry[] = await client.findModels({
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

    const remoteShards = await findModelShards(registryPath, signal)

    if (remoteShards.length === 0) {
      throw new ModelNotFoundError(`No shards found for ${registryPath}`)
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
          findInRegistry: async () => {
            const client = await getRegistryClient({ signal: ctx.signal })
            return await findRegistryCoremlBundleSet(client, coremlBundle)
          },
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
            return await downloadCompanionSetFromRegistry({
              companionSet: cachedSet,
              downloadKey,
              progressCallback: ctx.broadcastProgress,
              signal: ctx.signal,
              hooks: companionHooks,
              shouldClearCache: ctx.shouldClearCache
            })
          }

          const client = await getRegistryClient({ signal: ctx.signal })
          const coremlSet = await findCoremlCompanionSet(client, modelMetadata, platform)
          if (coremlSet) {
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
          logger.warn('Core ML sidecar unavailable; loading the GGUF without it', {
            registryPath,
            error
          })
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
      const address = contentAddressOf(registryPath)
      const cachedPath =
        address !== undefined
          ? await validateCachedContentAddress(modelPath, filename, address, hooks)
          : await validateCachedFile(
              modelPath,
              filename,
              expectedSize,
              modelMetadata?.sha256Checksum,
              hooks
            )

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

      const blobBinding = modelMetadata ? buildBlobBinding(modelMetadata) : undefined

      hooks?.markCacheMiss?.()
      ctx.setCacheHit(false)
      try {
        const recordChecksum = await downloadSingleFileFromRegistry(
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
        ctx.setRecordChecksum(recordChecksum)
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

  const modelPath = await applyJoinedDownloadStats(result, hooks)
  // The shared download checks the hash of the caller that started it. A caller with
  // no hash of its own is owed the record's check, as if it had downloaded alone.
  if (result.joined && !expectedChecksum) {
    // Alone, it would not have used the cached file that the other caller's fields allowed.
    const singleFile = !modelMetadata && contentAddressOf(registryPath) === undefined
    if (singleFile && result.getCacheHit()) {
      return downloadModelFromRegistry(
        registryPath,
        registrySource,
        progressCallback,
        expectedChecksum,
        hooks,
        explicitMetadata
      )
    }
    hooks?.onJoinedDownloadDone?.()
    const recordChecksum = result.getRecordChecksum()
    if (recordChecksum) await verifyFile(modelPath, recordChecksum, filename, hooks)
  }
  return modelPath
}

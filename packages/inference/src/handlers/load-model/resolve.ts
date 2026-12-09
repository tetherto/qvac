import { models, getModelByPath } from '@/models/registry/models'
import {
  hyperdriveUrlSchema,
  registryUrlSchema,
  SUPPORTED_ARCHIVE_EXTENSIONS,
  modelInputToSrcSchema,
  type ModelProgressUpdate
} from '@/schemas/index'
import {
  getModelsCacheDir,
  getShardedModelCacheDir,
  generateShortHash,
  extractAndValidateShardedArchive,
  assertArchiveSupported,
  measureChecksum
} from '@/utils/index'
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { downloadModelFromHttp } from '@/handlers/load-model/http'
import { downloadModelFromHyperdrive } from '@/handlers/load-model/hyperdrive'
import { downloadModelFromRegistry } from '@/handlers/load-model/registry'
import { getExplicitRegistryMetadata } from '@/handlers/load-model/registry-metadata'
import {
  downloadModelFromHttpWithStats,
  downloadModelFromHyperdriveWithStats,
  downloadModelFromRegistryWithStats
} from '@/handlers/load-model/download-stats'
import type {
  ResolveResult,
  DownloadResult,
  DownloadHooks,
  DownloadSecurityOptions
} from '@/handlers/load-model/types'
import type { AbortSignal } from 'bare-abort-controller'
import {
  ChecksumValidationFailedError,
  DownloadCancelledError,
  InferenceCancelledError,
  ModelFileNotFoundError,
  ModelLoadFailedError,
  ModelNotFoundError,
  SeedingNotSupportedError
} from '@/errors/index'
import { validateAndJoinPath } from '@/utils/path-security'
import { getEngineLogger } from '@/logging/index'
import {
  holdModelsWhileResolving,
  linkModelPath,
  restoreSharedNames,
  SharedFileGoneError
} from '@/utils/cache/model-links'

type ResolveMode = 'base' | 'stats'

const logger = getEngineLogger()

function isArchivePath(filePath: string) {
  const filename = path.basename(filePath).toLowerCase()
  return SUPPORTED_ARCHIVE_EXTENSIONS.some((ext) => filename.endsWith(ext))
}

/**
 * Resolves a local file path or cached file
 */
async function resolveLocalOrCachedFile(modelIdOrPath: string) {
  // Check if it's a hex string (arbitrary hyperdrive key)
  const isHexString = /^[0-9a-fA-F]{64}$/.test(modelIdOrPath)
  if (isHexString) {
    throw new ModelLoadFailedError(
      `Direct hyperdrive keys not supported. Use hyperdriveKey parameter instead. Example: loadModel("model.gguf", "${modelIdOrPath}")`
    )
  }

  // Before the probes below, whose catch would report a refused archive as not found.
  if (isArchivePath(modelIdOrPath)) assertArchiveSupported(modelIdOrPath)

  // Check if it's a cached file or local file
  const cacheDir = getModelsCacheDir()
  const cachedPath = validateAndJoinPath(cacheDir, modelIdOrPath)

  try {
    await fsPromises.access(cachedPath)
    logger.info(`Loading cached model: ${cachedPath}`)

    // Check if cached file is an archive
    if (isArchivePath(cachedPath)) {
      logger.info(`Extracting cached archive: ${cachedPath}`)
      const archiveHash = generateShortHash(cachedPath)
      const extractDir = getShardedModelCacheDir(archiveHash)
      const extractedPath = await extractAndValidateShardedArchive(cachedPath, extractDir)
      return extractedPath
    }

    return cachedPath
  } catch {
    // Try as local file in current directory
    try {
      await fsPromises.access(modelIdOrPath)
      logger.info(`Loading local file: ${modelIdOrPath}`)

      // Check if local file is an archive
      if (isArchivePath(modelIdOrPath)) {
        logger.info(`Extracting local archive: ${modelIdOrPath}`)
        const archiveHash = generateShortHash(modelIdOrPath)
        const extractDir = getShardedModelCacheDir(archiveHash)
        const extractedPath = await extractAndValidateShardedArchive(modelIdOrPath, extractDir)
        return extractedPath
      }

      return modelIdOrPath
    } catch {
      // Invalid model ID - provide helpful error
      const availableModels = models.map((m) => m.modelId)
      throw new ModelNotFoundError(
        `${modelIdOrPath}". Available models: ${availableModels.join(', ')}`
      )
    }
  }
}

function isDownloadResult(value: string | DownloadResult): value is DownloadResult {
  return value !== null && typeof value === 'object' && 'path' in value
}

function buildResult(
  pathOrResult: string | DownloadResult,
  sourceType: ResolveResult['sourceType']
): ResolveResult {
  if (isDownloadResult(pathOrResult)) {
    return pathOrResult.stats
      ? { path: pathOrResult.path, sourceType, downloadStats: pathOrResult.stats }
      : { path: pathOrResult.path, sourceType }
  }
  return { path: pathOrResult, sourceType }
}

// A fallback is a non-P2P source: only HTTP URLs and file paths are valid.
// registry:// and pear:// are rejected.
export async function resolveFallbackModel(
  fallbackSrc: string,
  expectedChecksum: string | undefined,
  progressCallback: ((progress: ModelProgressUpdate) => void) | undefined,
  mode: ResolveMode,
  signal: AbortSignal | undefined,
  hooks: DownloadHooks | undefined,
  security?: DownloadSecurityOptions
): Promise<ResolveResult> {
  if (fallbackSrc.startsWith('registry://') || fallbackSrc.startsWith('pear://')) {
    throw new ModelLoadFailedError('fallbackSrc must be an HTTP URL or a local file path.')
  }

  // seed applies only to hyperdrive sources, which a fallback can never be.
  const result = await resolveModelPathInner(
    fallbackSrc,
    progressCallback,
    false,
    mode,
    signal,
    hooks,
    undefined,
    security
  )

  // Report a missing fallback file as a not-found error before checksumming.
  try {
    await fsPromises.access(result.path)
  } catch {
    throw new ModelFileNotFoundError(result.path)
  }

  if (expectedChecksum && expectedChecksum.length === 64) {
    const actualChecksum = await measureChecksum(result.path, hooks)
    if (actualChecksum !== expectedChecksum) {
      // http downloads are cached under the models dir; drop a corrupt one.
      if (result.sourceType === 'http') {
        await fsPromises.unlink(result.path).catch(() => {})
      }
      throw new ChecksumValidationFailedError(fallbackSrc)
    }
  }

  return result
}

// Registry download with optional fallback. A user-initiated cancel always
// propagates. On any other primary failure: a fallback is taken when present;
// otherwise a known model surfaces a neutral error and an unknown one rethrows.
export async function resolveRegistryModel(params: {
  hasFallback: boolean
  isKnownModel: boolean
  downloadPrimary: () => Promise<ResolveResult>
  resolveFallback: () => Promise<ResolveResult>
  buildUnreachableError: (cause: unknown) => Error
}): Promise<ResolveResult> {
  try {
    return await params.downloadPrimary()
  } catch (error) {
    if (error instanceof InferenceCancelledError || error instanceof DownloadCancelledError) {
      throw error
    }
    if (params.hasFallback) {
      return params.resolveFallback()
    }
    const isCorrectnessError =
      error instanceof ChecksumValidationFailedError ||
      error instanceof ModelNotFoundError ||
      error instanceof ModelFileNotFoundError
    if (params.isKnownModel && !isCorrectnessError) {
      throw params.buildUnreachableError(error)
    }
    throw error
  }
}

async function resolveModelPathInner(
  modelSrc: unknown,
  progressCallback: ((progress: ModelProgressUpdate) => void) | undefined,
  seed: boolean | undefined,
  mode: ResolveMode,
  signal: AbortSignal | undefined,
  hooks?: DownloadHooks,
  fallbackSrc?: string,
  security?: DownloadSecurityOptions
): Promise<ResolveResult> {
  if (signal?.aborted) {
    throw new InferenceCancelledError(hooks?.requestBinding?.requestId ?? 'unknown')
  }
  const srcString = modelInputToSrcSchema.parse(modelSrc)

  // A fallback is validated against the catalog checksum, which exists only for
  // built-in registry models. Other sources have no checksum to validate against.
  if (fallbackSrc !== undefined && !srcString.startsWith('registry://')) {
    throw new ModelLoadFailedError(
      'fallbackSrc is only supported when modelSrc is a built-in registry model.'
    )
  }

  // Empty modelSrc is reserved for plugins that ship bundled weights
  // (e.g. `@qvac/classification-ggml`). The handler skips this resolver
  // for them when `skipPrimaryModelPathValidation` is set, but if it
  // somehow gets called we return an empty path so the plugin's
  // `params.modelPath` falls through to undefined instead of being set
  // to the cache directory itself.
  if (srcString === '') {
    return { path: '', sourceType: 'filesystem' }
  }

  // Parse hyperdrive URLs if present
  let hyperdriveKey: string | undefined
  let actualModelSrc = srcString

  if (srcString.startsWith('pear://')) {
    const { key, path: pathValue } = hyperdriveUrlSchema.parse(srcString)
    hyperdriveKey = key
    actualModelSrc = pathValue
  }

  // Registry source
  if (srcString.startsWith('registry://')) {
    const { registryPath, registrySource } = registryUrlSchema.parse(srcString)
    logger.info(`Loading from registry: ${registryPath}`)

    // Look up model metadata for checksum validation
    const modelMetadata = getModelByPath(registryPath)
    const explicitMetadata = getExplicitRegistryMetadata(modelSrc)
    const expectedChecksum = modelMetadata?.sha256Checksum ?? explicitMetadata?.sha256Checksum

    // An uncatalogued registry path carries no checksum to validate a fallback against.
    if (fallbackSrc !== undefined && !modelMetadata) {
      throw new ModelLoadFailedError(
        'fallbackSrc is only supported when modelSrc is a built-in registry model.'
      )
    }

    // A single-file fallback cannot satisfy a sharded or companion-set model.
    if (
      fallbackSrc !== undefined &&
      (modelMetadata?.shardMetadata || modelMetadata?.companionSet)
    ) {
      throw new ModelLoadFailedError(
        'fallbackSrc is not supported for sharded or multi-file models.'
      )
    }

    return resolveRegistryModel({
      hasFallback: fallbackSrc !== undefined,
      isKnownModel: modelMetadata !== undefined,
      downloadPrimary: async () => {
        const result =
          mode === 'stats'
            ? await downloadModelFromRegistryWithStats(
                registryPath,
                registrySource,
                progressCallback,
                expectedChecksum,
                hooks,
                explicitMetadata
              )
            : await downloadModelFromRegistry(
                registryPath,
                registrySource,
                progressCallback,
                expectedChecksum,
                hooks,
                explicitMetadata
              )
        logger.info(`Loaded Model to ${isDownloadResult(result) ? result.path : result}`)
        return buildResult(result, 'registry')
      },
      resolveFallback: () => {
        logger.info(
          `Registry download failed for ${registryPath}; trying fallbackSrc: ${fallbackSrc}`
        )
        return resolveFallbackModel(
          fallbackSrc!,
          expectedChecksum,
          progressCallback,
          mode,
          signal,
          hooks,
          security
        )
      },
      buildUnreachableError: (cause) =>
        new ModelLoadFailedError(
          `Could not download "${modelMetadata?.modelId}" from the registry on this network ` +
            `(${cause instanceof Error ? cause.message : String(cause)}). ` +
            'If the registry is not reliably reachable here, pass a fallbackSrc ' +
            '(an HTTP URL or local file path) to load this model from an alternate source.',
          cause
        )
    })
  }

  // Validate seeding is only used with hyperdrive models
  if (seed && !hyperdriveKey) {
    throw new SeedingNotSupportedError()
  }

  // HTTP source. Bring-your-own HTTP (any domain, plaintext included) is left
  // as-is and unverified; Hugging Face downloads are verified against the Hub
  // SHA-256 and their transport is hardened inside the download path.
  if (actualModelSrc.startsWith('http://') || actualModelSrc.startsWith('https://')) {
    logger.info(`Loading from HTTP URL: ${actualModelSrc}`)

    const result =
      mode === 'stats'
        ? await downloadModelFromHttpWithStats(actualModelSrc, progressCallback, hooks, security)
        : await downloadModelFromHttp(actualModelSrc, progressCallback, hooks, security)
    logger.info(`Loaded Model to ${isDownloadResult(result) ? result.path : result}`)
    return buildResult(result, 'http')
  }

  // Hyperdrive source
  if (hyperdriveKey) {
    logger.info(`Loading from hyperdrive: ${hyperdriveKey}`)

    const result =
      mode === 'stats'
        ? await downloadModelFromHyperdriveWithStats(
            hyperdriveKey,
            actualModelSrc,
            seed,
            progressCallback,
            hooks
          )
        : await downloadModelFromHyperdrive(
            hyperdriveKey,
            actualModelSrc,
            seed,
            progressCallback,
            hooks
          )
    return buildResult(result, 'hyperdrive')
  }

  // Filesystem source (local files, cached files)
  let resolvedPath: string
  if (actualModelSrc.includes('/') || actualModelSrc.includes('\\')) {
    if (isArchivePath(actualModelSrc)) {
      assertArchiveSupported(actualModelSrc)
      logger.info(`Extracting local archive: ${actualModelSrc}`)
      const archiveHash = generateShortHash(actualModelSrc)
      const extractDir = getShardedModelCacheDir(archiveHash)
      resolvedPath = await extractAndValidateShardedArchive(actualModelSrc, extractDir)
    } else {
      return { path: actualModelSrc, sourceType: 'filesystem', inPlace: true }
    }
  } else {
    resolvedPath = await resolveLocalOrCachedFile(actualModelSrc)
  }

  return { path: resolvedPath, sourceType: 'filesystem' }
}

export async function resolveModelPath(
  modelSrc: unknown,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  seed?: boolean,
  signal?: AbortSignal,
  hooks?: DownloadHooks,
  fallbackSrc?: string,
  security?: DownloadSecurityOptions
): Promise<string> {
  const result = await resolveAndLink(
    modelSrc,
    progressCallback,
    seed,
    'base',
    signal,
    hooks,
    fallbackSrc,
    security
  )
  return result.path
}

export async function resolveModelPathWithStats(
  modelSrc: unknown,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  seed?: boolean,
  signal?: AbortSignal,
  hooks?: DownloadHooks,
  fallbackSrc?: string,
  security?: DownloadSecurityOptions
): Promise<ResolveResult> {
  return resolveAndLink(
    modelSrc,
    progressCallback,
    seed,
    'stats',
    signal,
    hooks,
    fallbackSrc,
    security
  )
}

// Resolves to the shared folder, then links the result into this app and
// returns the link. A shared file removed before it is linked is resolved again
// once, which downloads it again.
async function resolveAndLink(
  modelSrc: unknown,
  progressCallback: ((progress: ModelProgressUpdate) => void) | undefined,
  seed: boolean | undefined,
  mode: ResolveMode,
  signal: AbortSignal | undefined,
  hooks: DownloadHooks | undefined,
  fallbackSrc: string | undefined,
  security: DownloadSecurityOptions | undefined
): Promise<ResolveResult> {
  try {
    const releaseModels = await holdModelsWhileResolving(signal)
    try {
      await restoreSharedNames()
      return await resolveAndLinkHeld(
        modelSrc,
        progressCallback,
        seed,
        mode,
        signal,
        hooks,
        fallbackSrc,
        security
      )
    } finally {
      releaseModels()
    }
  } catch (error) {
    // The handlers pass only this error through as a cancel; any other becomes a failure.
    if (signal?.aborted && error instanceof DownloadCancelledError) {
      throw new InferenceCancelledError(hooks?.requestBinding?.requestId ?? 'unknown', {}, error)
    }
    throw error
  }
}

async function resolveAndLinkHeld(
  modelSrc: unknown,
  progressCallback: ((progress: ModelProgressUpdate) => void) | undefined,
  seed: boolean | undefined,
  mode: ResolveMode,
  signal: AbortSignal | undefined,
  hooks: DownloadHooks | undefined,
  fallbackSrc: string | undefined,
  security: DownloadSecurityOptions | undefined
): Promise<ResolveResult> {
  for (let attempt = 0; ; attempt++) {
    const colocated: string[] = []
    const result = await resolveModelPathInner(
      modelSrc,
      progressCallback,
      seed,
      mode,
      signal,
      {
        ...hooks,
        onColocatedFiles: (files) => {
          colocated.push(...files)
          hooks?.onColocatedFiles?.(files)
        }
      },
      fallbackSrc,
      security
    )
    const { inPlace, ...resolved } = result
    try {
      const linked = await linkModelPath(result.path, colocated, signal, inPlace)
      if (hooks?.onModelFilesHeld) hooks.onModelFilesHeld(linked.hold)
      else linked.hold.release()
      return { ...resolved, path: linked.path }
    } catch (error) {
      if (!(error instanceof SharedFileGoneError)) throw error
      // A path the caller gave is not downloaded again, so it is simply missing.
      if (inPlace) throw new ModelFileNotFoundError(result.path, error)
      if (attempt > 0) throw new ModelLoadFailedError(error.message, error)
      logger.info(`${error.sharedPath} was removed while resolving; resolving it again`)
    }
  }
}

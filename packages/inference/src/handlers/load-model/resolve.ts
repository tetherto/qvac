import { models, getModelByPath, getModelBySrc } from '@/models/registry/models'
import {
  hyperdriveUrlSchema,
  registryUrlSchema,
  SUPPORTED_ARCHIVE_EXTENSIONS,
  modelInputToSrcSchema,
  modelSrcInputSchema,
  modelInputChecksum,
  type ModelProgressUpdate
} from '@/schemas/index'
import {
  getModelsCacheDir,
  getShardedModelCacheDir,
  generateShortHash,
  extractAndValidateShardedArchive,
  assertArchiveSupported,
  detectShardedModel,
  parseExpectedChecksum,
  verifyFile
} from '@/utils/index'
import { promises as fsPromises } from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import {
  downloadModelFromHttp,
  getHttpModelCachePath,
  isStorageFullError
} from '@/handlers/load-model/http'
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
  ChecksumConflictError,
  ChecksumUnavailableError,
  ChecksumUnsupportedSourceError,
  ChecksumValidationFailedError,
  DownloadCancelledError,
  InferenceCancelledError,
  ModelFileNotFoundError,
  ModelLoadFailedError,
  ModelNotFoundError,
  SeedingNotSupportedError
} from '@/errors/index'
import { validateAndJoinPath } from '@/utils/path-security'
import { coremlDirectoryOf } from '@/utils/cache/layout'
import { getRunDir } from '@/runtime/app-storage'
import { assertRuntimePermission } from '@/runtime/session-grants'
import { isNetworkPath } from '@/utils/network-path'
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

  if (expectedChecksum) {
    try {
      await verifyFile(result.path, expectedChecksum, fallbackSrc, hooks)
    } catch (error) {
      // http downloads are cached under the models dir; drop a corrupt one.
      if (error instanceof ChecksumValidationFailedError && result.sourceType === 'http') {
        await fsPromises.unlink(result.path).catch(() => {})
      }
      throw error
    }
  }

  return result
}

// Registry download with optional fallback. A user-initiated cancel always
// propagates. On any other primary failure: a fallback is taken when present, unless
// the disk is full and the fallback would download to it; otherwise a known model
// surfaces a neutral error and an unknown one rethrows.
export async function resolveRegistryModel(params: {
  hasFallback: boolean
  fallbackFillsDisk?: () => Promise<boolean>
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
    const skipFallback = isStorageFullError(error) && (await params.fallbackFillsDisk?.()) === true
    if (params.hasFallback && !skipFallback) {
      return params.resolveFallback()
    }
    // A full disk is not a network problem, so it gets no "pass a fallbackSrc" advice.
    const isLocalError =
      error instanceof ChecksumValidationFailedError ||
      error instanceof ModelNotFoundError ||
      error instanceof ModelFileNotFoundError ||
      isStorageFullError(error)
    if (params.isKnownModel && !isLocalError) {
      throw params.buildUnreachableError(error)
    }
    throw error
  }
}

function isHttpSource(src: string): boolean {
  return src.startsWith('http://') || src.startsWith('https://')
}

function isRemoteSource(src: string): boolean {
  return (
    isHttpSource(src) ||
    src.startsWith('registry://') ||
    src.startsWith('pear://') ||
    isNetworkPath(src, os.platform())
  )
}

// Before the cache is looked at: a cached HTTP file is still checked against its server.
function assertSourceAllowed(modelSrc: unknown, hooks: DownloadHooks | undefined): void {
  const binding = hooks?.requestBinding
  if (!binding || !isRemoteSource(modelInputToSrcSchema.parse(modelSrc))) return
  assertRuntimePermission(binding.sessionId, binding.permission, binding.operation)
}

// A local or cached fallback writes nothing. An HTTP download goes to the models folder,
// which can be on another disk than the registry store, so it may still fit.
async function fallbackFillsSameDisk(fallbackSrc: string): Promise<boolean> {
  if (!isHttpSource(fallbackSrc)) return false
  try {
    await fsPromises.access(getHttpModelCachePath(fallbackSrc))
    return false
  } catch {}
  try {
    const [models, registry] = await Promise.all([
      fsPromises.stat(getModelsCacheDir()),
      fsPromises.stat(getRunDir())
    ])
    return models.dev === registry.dev
  } catch {
    // An HTTP download stops on a full disk, so trying it costs little.
    return false
  }
}

/** The HTTP downloader fetches any URL, a trailing slash or `.mlmodelc` included, as one file. */
function isMultiFileSource(src: string): boolean {
  const location = src.split('?')[0] ?? ''
  const filename = location.split(/[\\/]/).pop() ?? ''
  return (
    detectShardedModel(filename).isSharded ||
    isArchivePath(filename) ||
    (!isHttpSource(src) && coremlDirectoryOf(location) !== undefined)
  )
}

/**
 * The app's own `sha256Checksum` for this load, or `undefined` when it set none.
 * An empty string counts as none: registry listings report a missing hash that way.
 * A catalog model's hash must equal the catalog's. Without a catalog entry, the hash
 * must describe a single file.
 */
export function readPinnedChecksum(params: {
  checksum: string | undefined
  source: string
  catalogChecksum: string | undefined
  multiFile: boolean
}): string | undefined {
  const { checksum, source, catalogChecksum, multiFile } = params
  if (checksum === undefined || checksum === '') return undefined

  const pinned = parseExpectedChecksum(checksum, source)
  if (catalogChecksum !== undefined) {
    if (pinned !== catalogChecksum) throw new ChecksumConflictError(source, pinned, catalogChecksum)
    return pinned
  }
  if (multiFile) throw new ChecksumUnsupportedSourceError(source)
  return pinned
}

/**
 * Runs a download that callers of one source share. The shared download checks the
 * hash of the caller that started it, so a caller that joined it and saw it fail
 * against a hash other than its own downloads once more for itself. So does a
 * pinned caller that joined a download refused for having no checksum to verify.
 */
export async function downloadForOwnChecksum(
  ownChecksum: string | undefined,
  hooks: DownloadHooks | undefined,
  download: (hooks: DownloadHooks | undefined) => Promise<string | DownloadResult>
): Promise<string | DownloadResult> {
  let joined = false
  try {
    return await download({
      ...hooks,
      onJoinedDownload: () => {
        joined = true
        hooks?.onJoinedDownload?.()
      }
    })
  } catch (error) {
    const failedOtherChecksum =
      error instanceof ChecksumValidationFailedError && error.expected !== ownChecksum
    const lackedChecksum = error instanceof ChecksumUnavailableError && ownChecksum !== undefined
    if (!joined || !(failedOtherChecksum || lackedChecksum)) throw error
    logger.info(`A joined download failed on another caller's checksum; downloading again`)
    return await download(hooks)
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
  const ownChecksum = modelInputChecksum(modelSrcInputSchema.parse(modelSrc))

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

    const modelMetadata = getModelByPath(registryPath)
    const explicitMetadata = getExplicitRegistryMetadata(modelSrc)
    const pinned = readPinnedChecksum({
      checksum: ownChecksum,
      source: srcString,
      catalogChecksum: modelMetadata?.sha256Checksum,
      multiFile: isMultiFileSource(registryPath)
    })
    const expectedChecksum = pinned ?? modelMetadata?.sha256Checksum
    // A caller that joins another's download of the path gets a file checked against
    // the first caller's hash, so each caller's own pin is checked on its linked file.
    // A catalog pin equals the catalog hash, which every download of the path checks.
    const pin =
      pinned !== undefined && !modelMetadata ? { checksum: pinned, source: srcString } : undefined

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

    const resolved = await resolveRegistryModel({
      hasFallback: fallbackSrc !== undefined,
      fallbackFillsDisk: () =>
        fallbackSrc === undefined ? Promise.resolve(false) : fallbackFillsSameDisk(fallbackSrc),
      isKnownModel: modelMetadata !== undefined,
      downloadPrimary: async () => {
        const result = await downloadForOwnChecksum(expectedChecksum, hooks, (downloadHooks) =>
          mode === 'stats'
            ? downloadModelFromRegistryWithStats(
                registryPath,
                registrySource,
                progressCallback,
                expectedChecksum,
                downloadHooks,
                explicitMetadata
              )
            : downloadModelFromRegistry(
                registryPath,
                registrySource,
                progressCallback,
                expectedChecksum,
                downloadHooks,
                explicitMetadata
              )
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
    return pin === undefined ? resolved : { ...resolved, pin }
  }

  // Validate seeding is only used with hyperdrive models
  if (seed && !hyperdriveKey) {
    throw new SeedingNotSupportedError()
  }

  const pinned = readPinnedChecksum({
    checksum: ownChecksum,
    source: srcString,
    catalogChecksum: hyperdriveKey
      ? getModelBySrc(actualModelSrc, hyperdriveKey)?.sha256Checksum
      : undefined,
    multiFile: isMultiFileSource(actualModelSrc)
  })

  const result = await resolveDirectSource(
    actualModelSrc,
    hyperdriveKey,
    seed,
    progressCallback,
    mode,
    hooks,
    security,
    pinned
  )
  return pinned === undefined ? result : { ...result, pin: { checksum: pinned, source: srcString } }
}

async function resolveDirectSource(
  actualModelSrc: string,
  hyperdriveKey: string | undefined,
  seed: boolean | undefined,
  progressCallback: ((progress: ModelProgressUpdate) => void) | undefined,
  mode: ResolveMode,
  hooks: DownloadHooks | undefined,
  security: DownloadSecurityOptions | undefined,
  pinned: string | undefined
): Promise<ResolveResult> {
  // HTTP source. A fresh download is verified against the app's sha256Checksum and,
  // from Hugging Face, the Hub SHA-256; Hugging Face transport is hardened inside the
  // download path. A cached file is checked against the pin once it is linked.
  if (isHttpSource(actualModelSrc)) {
    logger.info(`Loading from HTTP URL: ${actualModelSrc}`)

    const result = await downloadForOwnChecksum(pinned, hooks, (downloadHooks) =>
      mode === 'stats'
        ? downloadModelFromHttpWithStats(
            actualModelSrc,
            progressCallback,
            downloadHooks,
            security,
            pinned
          )
        : downloadModelFromHttp(actualModelSrc, progressCallback, downloadHooks, security, pinned)
    )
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
  assertSourceAllowed(modelSrc, hooks)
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
    const { inPlace, pin, ...resolved } = result
    try {
      const linked = await linkModelPath(result.path, colocated, signal, inPlace)
      let pinCheckMs = 0
      // The linked path: on a filesystem without hard links it is the app's own copy.
      // A mismatched file stays, since other loads and apps may share it.
      if (pin) {
        try {
          // A directory, such as a Core ML folder without its trailing slash.
          if ((await fsPromises.stat(linked.path)).isDirectory()) {
            throw new ChecksumUnsupportedSourceError(pin.source)
          }
          await verifyFile(linked.path, pin.checksum, pin.source, {
            ...hooks,
            addChecksumValidationTimeMs: (durationMs) => {
              pinCheckMs += durationMs
              hooks?.addChecksumValidationTimeMs?.(durationMs)
            }
          })
        } catch (error) {
          linked.hold.release()
          throw error
        }
      }
      if (hooks?.onModelFilesHeld) hooks.onModelFilesHeld(linked.hold)
      else linked.hold.release()
      if (mode === 'stats' && pinCheckMs > 0) {
        const { downloadStats } = resolved
        const checksumValidationTimeMs = (downloadStats?.checksumValidationTimeMs ?? 0) + pinCheckMs
        return {
          ...resolved,
          path: linked.path,
          downloadStats: { ...downloadStats, checksumValidationTimeMs }
        }
      }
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

import fs from 'bare-fs'
import path from 'bare-path'

import { PluginLoadConfigValidationFailedError, PluginNotFoundError } from '@/errors/index'
import type { TtsFitWorkload } from '@/schemas/assess-model-fit'
import {
  ModelType,
  type CanonicalModelType,
  type ModelSrcInput,
  type TranscriptionFitWorkload
} from '@/schemas/index'
import { registryUrlSchema } from '@/schemas/load-model'
import { getPlugin } from '@/plugins/registry'
import { getConfiguredCacheDir, getRuntimeContext } from '@/runtime/state'
import {
  acceptsLegacyFlatCache,
  coremlDirectoryOf,
  getModelCacheLayout,
  getSingleFileCacheName
} from '@/utils/cache/layout'
import { hasFileOfSize } from '@/utils/cache/paths'
import {
  findCachedLiveCoremlModel,
  getCoremlOnlyAlternative
} from '@/handlers/load-model/coreml-sidecars'
import { getDarwinMajor } from '@/utils/darwin-version'
import { withoutBackendsDir } from '@/utils/backends-dir'
import { generateShortHash } from '@/utils/formatting'
import { joinWithinBase } from '@/utils/path-security'
import { formatZodError } from '@/utils/zod-error'
import { getModelByPath, type RegistryItem } from '@/models/registry/index'
import {
  fetchFitStub,
  fetchFitStubSet,
  removeStub,
  type FitStubOptions,
  type FitStubSet,
  type FitStubSetMember,
  type FitStubUnavailableReason
} from '@/model-fit/description/fetch'
import { resolveCoremlFitBundle } from '@/model-fit/description/coreml'
import { fitModelPath } from '@/model-fit/model-path'

export interface LoadDescription {
  transcriptionWorkload?: TranscriptionFitWorkload | undefined
  ttsWorkload?: TtsFitWorkload | undefined
  /** Absent for the loads `loadModel` also takes without one. */
  modelSrc?: ModelSrcInput | undefined
  modelType: CanonicalModelType
  modelConfig?: Record<string, unknown> | undefined
}

export type ResolvedLoad = {
  status: 'resolved'
  modelPath: string
  modelConfig: unknown
  artifacts: Record<string, string>
  /** Removes every stub staged for this load. Never throws. */
  release: () => Promise<void>
}

export type LoadResolution =
  ResolvedLoad | { status: 'no-stub'; reason: FitStubUnavailableReason; message?: string }

function srcString(modelSrc: ModelSrcInput): string {
  return typeof modelSrc === 'string' ? modelSrc : modelSrc.src
}

/**
 * The stub ref a source carries, or `undefined` where it names no registry
 * artifact. A catalog constant carries the checksum and coordinates. A
 * `registry://` address, such as the companion source a plugin derives, takes
 * them from its catalog entry. Any other string names a location and nothing
 * the registry can be asked about.
 */
function stubRefFor(modelSrc: ModelSrcInput) {
  if (typeof modelSrc === 'string') {
    const entry = catalogEntryFor(modelSrc)
    if (entry === undefined) return undefined
    return {
      name: entry.name,
      sha256Checksum: entry.sha256Checksum,
      registryPath: entry.registryPath,
      registrySource: entry.registrySource
    }
  }
  const { sha256Checksum, registryPath, registrySource } = modelSrc
  if (sha256Checksum === undefined || registryPath === undefined) return undefined
  return {
    name: modelSrc.name ?? modelSrc.modelId ?? registryPath,
    sha256Checksum,
    registryPath,
    ...(registrySource !== undefined && { registrySource })
  }
}

/** The catalog entry a source names, as a catalog constant or a `registry://` address. */
function catalogEntryFor(modelSrc: ModelSrcInput): RegistryItem | undefined {
  if (typeof modelSrc !== 'string') {
    return modelSrc.registryPath === undefined ? undefined : getModelByPath(modelSrc.registryPath)
  }
  const address = registryUrlSchema.safeParse(modelSrc)
  return address.success ? getModelByPath(address.data.registryPath) : undefined
}

/**
 * The path `loadModel` would load a catalog model from, when every file the
 * loader keeps for it is in the models cache at its registry size. A
 * companion set in the legacy flat cache is read first, as the loader reads it.
 *
 * A Core ML family whose catalog set is not all on disk is read the way the
 * loader left it, as `cachedCoremlFamilyPath` describes.
 *
 * @throws {NoStubError} When only the GGUF of a Core ML family is on disk and
 *   it does not describe the next load.
 */
async function cachedCatalogPath(entry: RegistryItem): Promise<string | undefined> {
  const cacheDir = getConfiguredCacheDir()
  const flat = await legacyFlatCachePath(entry, cacheDir)
  if (flat !== undefined) return flat

  const { platform } = getRuntimeContext()
  const darwinMajor = getDarwinMajor(platform)
  const layout = getModelCacheLayout(entry, platform, generateShortHash, darwinMajor)
  if (layout === undefined) {
    return await cachedCoremlFamilyPath(entry, platform, cacheDir, darwinMajor, false)
  }

  for (const file of layout.files) {
    if (!(await hasFileOfSize(joinWithinBase(cacheDir, file.path), file.size))) {
      return await cachedCoremlFamilyPath(entry, platform, cacheDir, darwinMajor, true)
    }
  }

  if (layout.files.length === 1 && layout.files[0]?.path === layout.path) {
    return joinWithinBase(cacheDir, layout.path)
  }
  const { companionSet } = entry
  const primary = companionSet?.files.find((file) => file.key === companionSet.primaryKey)
  const primaryName = primary?.targetName ?? path.basename(entry.registryPath)
  return joinWithinBase(cacheDir, `${layout.path}/${primaryName}`)
}

/**
 * A Core ML family's model in the models cache when its catalog set is not all
 * on disk: the set the loader staged from live registry metadata, or the GGUF
 * alone where the loader would load it alone again. `undefined` when neither
 * is on disk, and for every model outside a Core ML family.
 *
 * The loader caches the GGUF alone when no bundles could be staged. That file
 * describes the load only when no bundles are known: once the catalog lists
 * them, the next online load stages them beside the GGUF, and the fitter would
 * leave out their memory. An encoder-less GGUF does not run without its
 * bundles at all.
 *
 * @throws {NoStubError} When only the GGUF is on disk and it does not describe
 *   the next load.
 */
async function cachedCoremlFamilyPath(
  entry: RegistryItem,
  platform: string | undefined,
  cacheDir: string,
  darwinMajor: number | undefined,
  catalogListsBundles: boolean
): Promise<string | undefined> {
  const cached = await findCachedLiveCoremlModel(entry, platform, cacheDir, darwinMajor)
  if (cached === undefined || cached.bundles) return cached?.path

  const filename = path.basename(entry.registryPath)
  if (getCoremlOnlyAlternative(entry.registryPath, entry.registrySource) !== undefined) {
    throw new NoStubError(
      'coreml-bundles-not-cached',
      `${filename} has no encoder and loads only with its Core ML bundles, which are not downloaded`
    )
  }
  if (catalogListsBundles) {
    throw new NoStubError(
      'coreml-bundles-not-cached',
      `only ${filename} is downloaded: the next load stages its Core ML bundles beside it, ` +
        'and their memory cannot be measured until they are on disk'
    )
  }
  return cached.path
}

/**
 * The primary file of a companion set kept in the legacy flat cache, one file
 * per registry path, when the loader accepts that cache for it and every file
 * is there at its registry size.
 */
async function legacyFlatCachePath(
  entry: RegistryItem,
  cacheDir: string
): Promise<string | undefined> {
  const { companionSet } = entry
  if (companionSet === undefined || !acceptsLegacyFlatCache(entry.addon)) return undefined

  let primaryPath: string | undefined
  for (const file of companionSet.files) {
    const filePath = joinWithinBase(
      cacheDir,
      getSingleFileCacheName(file.registryPath, generateShortHash)
    )
    if (!(await hasFileOfSize(filePath, file.expectedSize))) return undefined
    if (file.key === companionSet.primaryKey) primaryPath = filePath
  }
  return primaryPath
}

function stubSetFor(registryPath: string): FitStubSet | undefined {
  const companionSet = getModelByPath(registryPath)?.companionSet
  if (companionSet === undefined) return undefined

  let primary: FitStubSetMember | undefined
  const others: FitStubSetMember[] = []

  for (const file of companionSet.files) {
    const member: FitStubSetMember = {
      name: file.targetName,
      sha256Checksum: file.sha256Checksum,
      registryPath: file.registryPath,
      registrySource: file.registrySource,
      targetName: file.targetName
    }
    if (file.key === companionSet.primaryKey) primary = member
    else others.push(member)
  }

  return primary === undefined ? undefined : { primary, others }
}

/**
 * Engines whose fitter sizes the files on disk and reads no registry
 * description, so a stub would be answered for as if it were the model.
 */
const FILES_ONLY_ENGINES: ReadonlySet<CanonicalModelType> = new Set([
  ModelType.nmtcppTranslation,
  ModelType.ggmlClassification,
  ModelType.ggmlImageEmbedding,
  ModelType.ggmlStereoDepth,
  ModelType.ggmlObjectPose,
  ModelType.ggmlInstanceSegmentation
])

class NoStubError extends Error {
  reason: FitStubUnavailableReason

  constructor(reason: FitStubUnavailableReason, message?: string) {
    super(message ?? reason)
    this.reason = reason
  }
}

/**
 * Resolves a load the way `loadModel` would, against the registry's weightless
 * descriptions instead of the weights.
 *
 * The plugin's own `resolveConfig` does the work: it strips the source fields
 * from the config and returns the artifact paths keyed the way its engine
 * expects. Only what a source resolves to differs here, so the config and the
 * keys are the real load's.
 *
 * A source already on disk is read directly, since it describes the load more
 * exactly than a stub does: a path that exists, or a catalog model whose files
 * are in the models cache. A files-only engine reads only sources on disk.
 *
 * @throws {PluginNotFoundError} When no plugin handles the model type.
 * @throws {PluginLoadConfigValidationFailedError} When the plugin's schema
 *   refuses the config.
 * @throws The plugin's own error when its `resolveConfig` refuses the load.
 */
export async function resolveLoadFromStubs(
  load: LoadDescription,
  options: FitStubOptions = {}
): Promise<LoadResolution> {
  const plugin = getPlugin(load.modelType)
  if (!plugin) throw new PluginNotFoundError(load.modelType)

  const parsed = plugin.loadConfigSchema.safeParse(withoutBackendsDir(load.modelConfig ?? {}))
  if (!parsed.success) {
    throw new PluginLoadConfigValidationFailedError(load.modelType, formatZodError(parsed.error))
  }
  const modelConfig = parsed.data as Record<string, unknown>

  const staged: string[] = []
  let released = false
  const release = async () => {
    released = true
    for (const path of staged.splice(0)) await removeStub(path)
  }

  // A sibling in a parallel resolveConfig can fail before this file is staged.
  const trackStub = async (file: string) => {
    if (released) {
      await removeStub(file)
      throw new NoStubError('download-failed')
    }
    staged.push(file)
    return file
  }

  const resolveModelPath = async (src: ModelSrcInput): Promise<string> => {
    const location = srcString(src)
    // Fitters take absolute paths only, while a load also takes one relative
    // to the working directory.
    if (location !== '' && fs.existsSync(location)) return fitModelPath(location)
    if (coremlDirectoryOf(location) !== undefined) {
      if (load.modelType !== ModelType.sdcppGeneration) return location
      const url = registryUrlSchema.safeParse(location)
      if (!url.success) throw new NoStubError('unresolvable-ref', location)
      const bundle = await resolveCoremlFitBundle(url.data, options)
      if (bundle.status === 'cached') return bundle.path
      if (bundle.status !== 'staged') {
        throw new NoStubError(bundle.reason, bundle.message ?? location)
      }
      return trackStub(bundle.path)
    }

    const entry = catalogEntryFor(src)
    const cached = entry === undefined ? undefined : await cachedCatalogPath(entry)
    if (cached !== undefined) return cached

    if (FILES_ONLY_ENGINES.has(load.modelType)) throw new NoStubError('files-only-engine')

    const ref = stubRefFor(src)
    if (ref === undefined) throw new NoStubError('unresolvable-ref', location)

    const set = stubSetFor(ref.registryPath)
    const stub =
      set === undefined ? await fetchFitStub(ref, options) : await fetchFitStubSet(set, options)
    if (stub.status !== 'ready') throw new NoStubError(stub.reason, stub.message)

    return trackStub(stub.path)
  }

  const resolvePrimary = () => (load.modelSrc === undefined ? '' : resolveModelPath(load.modelSrc))

  try {
    // Let the object pose plugin reject mobile grounding before a cache miss
    // returns "unknown". Other engines check the primary before fetching companions.
    const modelPath =
      load.modelType === ModelType.ggmlObjectPose ? undefined : await resolvePrimary()
    const resolved = await plugin.resolveConfig?.(modelConfig, {
      resolveModelPath,
      modelSrc: load.modelSrc === undefined ? '' : srcString(load.modelSrc),
      modelType: load.modelType,
      ...(getRuntimeContext().platform !== undefined && {
        platform: getRuntimeContext().platform
      })
    })

    return {
      status: 'resolved',
      modelPath: modelPath ?? (await resolvePrimary()),
      modelConfig: resolved?.config ?? modelConfig,
      artifacts: (resolved?.artifacts ?? {}) as Record<string, string>,
      release
    }
  } catch (error) {
    await release()
    if (!(error instanceof NoStubError)) throw error
    return error.message === error.reason
      ? { status: 'no-stub', reason: error.reason }
      : { status: 'no-stub', reason: error.reason, message: error.message }
  }
}

import { getModelByPath, models, type RegistryItem } from '@/models/registry/index'
import { registryUrlSchema } from '@/schemas/load-model'
import { getRegistryClient } from '@/runtime/registry-client'
import {
  claimModelsForCleanup,
  isUnitInUse,
  removeUnitForApp,
  unitsForSharedPaths
} from '@/utils/cache/model-links'
import { getRuntimeContext } from '@/runtime/state'
import { detectShardedModel, generateShardFilenames, generateShortHash } from '@/utils/index'
import { validateAndJoinPath } from '@/utils/path-security'
import {
  getClearStorageTarget,
  getCompanionSetCacheDir,
  getModelsCacheDir,
  getShardedModelCacheDir,
  getSingleFileCachePath
} from '@/utils/cache/paths'
import { buildBlobBinding } from '@/handlers/load-model/registry-download-utils'
import {
  clearRegistryBlobs,
  findRegistryBlobRecord,
  type RegistryBlobRange
} from '@/handlers/load-model/registry-blobs'
import {
  holdsDownloadLockHere,
  tryAcquireDownloadLocks,
  waitForDownloadLocksHere
} from '@/handlers/load-model/download-lock'
import { getLegacyCompanionSetPaths } from '@/handlers/load-model/registry-companion-set'
import { acceptsLegacyFlatCache } from '@/utils/cache/layout'
import {
  findLocallyCachedCoremlCompanionSet,
  getCoremlSetKey,
  getCoremlSidecarSpec
} from '@/handlers/load-model/coreml-sidecars'
import { findModelShards } from '@/handlers/load-model/registry'
import {
  findCatalogCoremlBundleSet,
  findRegistryCoremlBundleSet,
  getCoremlBundle,
  getCoremlBundleSetKey,
  readCachedCoremlBundleSet,
  type CoremlBundle
} from '@/handlers/load-model/coreml-bundle'
import {
  createRegistryCacheKey,
  hasActiveTransfer,
  withDownloadBlocked
} from '@/handlers/load-model/download-manager'
import { DeleteCacheFailedError, InvalidDeleteCacheParamsError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'

const logger = getEngineLogger()

// How long a deletion waits for a download this process cancelled to finish its cleanup.
const CANCELLED_DOWNLOAD_STOP_MS = 10_000

type DeletePlan = { targets: string[]; bindings: RegistryBlobRange[]; registryPaths: string[] }

/**
 * Deletes a registry model's cached files and the corestore blocks a cancelled
 * or failed download kept for resume.
 */
export async function deleteRegistryModelCache(modelSrc: string): Promise<void> {
  const parsed = registryUrlSchema.safeParse(modelSrc)
  if (!parsed.success) throw new InvalidDeleteCacheParamsError()
  const { registryPath, registrySource } = parsed.data
  const cacheKey = createRegistryCacheKey(registryPath)
  assertNotDownloading(modelSrc, [cacheKey])

  // Downloads and loads of this path, from any source, are refused until the files are gone.
  await withDownloadBlocked([cacheKey], async () => {
    await using _lock = await lockOutOtherProcesses(modelSrc, [cacheKey])
    const entry = getModelByPath(registryPath)
    const catalogued = entry?.registrySource === registrySource ? entry : undefined
    // Checked first, as downloadModelFromRegistry does.
    const coremlBundle = getCoremlBundle(registrySource, registryPath)
    const plan = coremlBundle
      ? await planCoremlBundle(coremlBundle)
      : catalogued
        ? await planCatalogued(catalogued)
        : await planUncatalogued(registryPath, registrySource)

    // Companion files are shared: clearing one would erase another model's download.
    // A download by content address reads the same blocks under a key of its own.
    const addresses = plan.bindings.flatMap(({ sha256 }) =>
      sha256 ? [`sha256/${sha256.toLowerCase()}`] : []
    )
    const sharedKeys = getModelsSharingFiles([...plan.registryPaths, ...addresses])
      .map(createRegistryCacheKey)
      .filter((key) => key !== cacheKey)
    assertNotDownloading(modelSrc, sharedKeys)

    await withDownloadBlocked(sharedKeys, async () => {
      await using _sharedLock = await lockOutOtherProcesses(modelSrc, sharedKeys)
      const units = unitsForSharedPaths(plan.targets)
      assertNotLoaded(modelSrc, units)

      await clearRegistryBlobs(plan.bindings)

      // Only this app's links go; files another app links stay until it drops them.
      // A resolve in progress may be about to link the files, so then only the links go.
      const releaseModels = claimModelsForCleanup()
      try {
        for (const unit of units) {
          const result = await removeUnitForApp(unit, {
            removePartials: true,
            linkOnly: releaseModels === null
          })
          if (result === 'in-use') throw loadedError(modelSrc)
        }
      } finally {
        releaseModels?.()
      }
    })
  })
  logger.info(`🗑️ Deleted registry model cache: ${modelSrc}`)
}

function assertNotDownloading(modelSrc: string, cacheKeys: string[]): void {
  if (cacheKeys.some(hasActiveTransfer)) {
    throw new DeleteCacheFailedError(`${modelSrc} is downloading; cancel it first`)
  }
}

// Other processes' downloads hold their locks; holding them blocks new ones mid-delete.
// A download this process cancelled keeps its lock until its cleanup ends, so wait for it.
async function lockOutOtherProcesses(
  modelSrc: string,
  cacheKeys: string[]
): Promise<AsyncDisposable> {
  const deadline = Date.now() + CANCELLED_DOWNLOAD_STOP_MS
  for (;;) {
    if (!(await waitForDownloadLocksHere(cacheKeys, deadline - Date.now()))) {
      throw new DeleteCacheFailedError(
        `A cancelled download of ${modelSrc} is still stopping; try again shortly`
      )
    }
    const lock = await tryAcquireDownloadLocks(cacheKeys)
    if (lock) return lock
    if (!holdsDownloadLockHere(cacheKeys)) {
      throw new DeleteCacheFailedError(
        `${modelSrc} is downloading in another process; try again once it finishes`
      )
    }
  }
}

// Every path whose own download writes one of these registry paths.
function getModelsSharingFiles(registryPaths: string[]): string[] {
  const paths = new Set(registryPaths)
  // A sharded model downloads under whichever of its shards the app named.
  const sharing = new Set(registryPaths.flatMap(shardPathsOf))
  for (const model of models as readonly RegistryItem[]) {
    const files = [
      model.registryPath,
      ...(model.companionSet?.files ?? []).map((f) => f.registryPath),
      ...(model.shardMetadata?.length ? shardPathsOf(model.registryPath) : [])
    ]
    if (files.some((file) => paths.has(file))) sharing.add(model.registryPath)
  }
  return [...sharing]
}

function shardPathsOf(registryPath: string): string[] {
  const directory = registryPath.slice(0, registryPath.lastIndexOf('/') + 1)
  const filename = registryPath.slice(directory.length)
  if (!detectShardedModel(filename).isSharded) return [registryPath]
  return generateShardFilenames(filename).map((name) => directory + name)
}

// Loaded by any process of this app, this one included.
function assertNotLoaded(modelSrc: string, units: string[]): void {
  if (units.some((unit) => isUnitInUse(unit))) throw loadedError(modelSrc)
}

function loadedError(modelSrc: string): DeleteCacheFailedError {
  return new DeleteCacheFailedError(`${modelSrc} is loaded; unload it with clearStorage instead`)
}

// Mirrors the layouts downloadModelFromRegistry reads, including legacy ones.
async function planCatalogued(entry: RegistryItem): Promise<DeletePlan> {
  if (entry.shardMetadata?.length) {
    return {
      targets: [getShardedModelCacheDir(generateShortHash(entry.registryPath))],
      bindings: entry.shardMetadata.map(buildBlobBinding),
      registryPaths: [entry.registryPath]
    }
  }

  if (entry.companionSet) {
    return {
      targets: [
        getCompanionSetCacheDir(entry.companionSet.setKey),
        ...getLegacyCompanionSetPaths(entry.companionSet, acceptsLegacyFlatCache(entry.addon))
      ],
      bindings: entry.companionSet.files.map(buildBlobBinding),
      registryPaths: entry.companionSet.files.map((file) => file.registryPath)
    }
  }

  const plan: DeletePlan = {
    targets: [getClearStorageTarget(getSingleFileCachePath(entry.registryPath)).path],
    bindings: [buildBlobBinding(entry)],
    registryPaths: [entry.registryPath]
  }

  const platform = getRuntimeContext().platform
  const spec = getCoremlSidecarSpec(entry.registryPath, entry.registrySource, platform)
  if (spec) {
    plan.targets.push(
      validateAndJoinPath(getModelsCacheDir(), 'sets', getCoremlSetKey(entry, spec))
    )
    const coremlSet = await findLocallyCachedCoremlCompanionSet(entry, platform)
    for (const file of coremlSet?.files ?? []) {
      if (file.registryPath === entry.registryPath) continue
      plan.bindings.push(buildBlobBinding(file))
      plan.registryPaths.push(file.registryPath)
    }
  }
  return plan
}

// Mirrors downloadCoremlBundleFromRegistry: the components sit in the bundle's
// own set directory beside the listing they were staged from. A download that
// never finished saved no listing, so the live registry names its blocks.
async function planCoremlBundle(bundle: CoremlBundle): Promise<DeletePlan> {
  const set =
    findCatalogCoremlBundleSet(bundle) ??
    (await readCachedCoremlBundleSet(bundle)) ??
    (await findLiveCoremlBundleSet(bundle))
  const files = set?.files ?? []
  return {
    targets: [validateAndJoinPath(getModelsCacheDir(), 'sets', getCoremlBundleSetKey(bundle))],
    bindings: files.filter((file) => file.blobCoreKey).map(buildBlobBinding),
    registryPaths: files.map((file) => file.registryPath)
  }
}

async function findLiveCoremlBundleSet(
  bundle: CoremlBundle
): ReturnType<typeof findRegistryCoremlBundleSet> {
  const client = await getRegistryClient()
  return await findRegistryCoremlBundleSet(client, bundle)
}

async function planUncatalogued(registryPath: string, registrySource: string): Promise<DeletePlan> {
  const filename = registryPath.split('/').pop() || registryPath
  if (detectShardedModel(filename).isSharded) {
    // The lookup matches by prefix, so it can return other models' shards.
    const family = shardFamily(registryPath)
    const shards = (await findModelShards(registryPath)).filter(
      (shard) => shard.source === registrySource && shardFamily(shard.path) === family
    )
    return {
      targets: [getShardedModelCacheDir(generateShortHash(registryPath))],
      bindings: shards.flatMap((shard) => (shard.blobBinding ? [shard.blobBinding] : [])),
      registryPaths: [registryPath]
    }
  }

  const record = await findRegistryBlobRecord(registryPath, registrySource)
  return {
    targets: [getClearStorageTarget(getSingleFileCachePath(registryPath)).path],
    bindings: record ? [record.blobBinding] : [],
    // A content address names another path's record, whose blocks these are.
    registryPaths: record ? [registryPath, record.path] : [registryPath]
  }
}

function shardFamily(registryPath: string): string {
  return registryPath.replace(/-\d{5}-of-\d{5}\./, '.')
}

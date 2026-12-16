import env from 'bare-env'
import { QVACRegistryClient, type QVACModelEntry } from '@qvac/registry-client'
import { groupShardedModels } from './shards'
import { groupCompanionSets } from './companions'
import { keepNewestCoremlBuilds } from './coreml-builds'
import { processRegistryModel } from './processing'
import { keepPublishedDeprecated } from './deprecation'
import type { CollectOptions, ProcessedModel } from './types'
import { DEFAULT_REGISTRY_CORE_KEY } from '../../surface'

// Re-export for backward compat
export { processRegistryModel, extractModelName, toHexString } from './processing'

type FindModelsWithDeprecated = (
  query: object,
  opts: { includeDeprecated: boolean }
) => Promise<QVACModelEntry[]>

export async function collectModels(options: CollectOptions = {}): Promise<ProcessedModel[]> {
  const { showDuplicates = false, noDedup = false, published = [] } = options
  const models = await fetchRegistryModels()
  const activeCatalog = buildActiveCatalog(
    models.filter((m) => !m.deprecated),
    showDuplicates,
    noDedup
  )
  const retained = keepPublishedDeprecated(models, activeCatalog, published)
  if (retained.length > 0) {
    console.log(`🕰️  Kept ${retained.length} deprecated model(s) with a published constant`)
  }
  return [...activeCatalog, ...retained]
}

async function fetchRegistryModels(): Promise<ProcessedModel[]> {
  const registryCoreKey: string = env['QVAC_REGISTRY_CORE_KEY'] ?? DEFAULT_REGISTRY_CORE_KEY
  const client = new QVACRegistryClient({ registryCoreKey })

  try {
    await client.ready()
    const findModels = client.findModels.bind(client) as FindModelsWithDeprecated
    const registryModels = await findModels({}, { includeDeprecated: true })
    console.log(`📦 Found ${registryModels.length} entries in registry, deprecated included`)
    return processRegistryModels(registryModels)
  } finally {
    await client.close()
  }
}

function processRegistryModels(registryModels: QVACModelEntry[]): ProcessedModel[] {
  return registryModels.flatMap((registryModel) => {
    const processed = processRegistryModel(registryModel)
    return processed ? [processed] : []
  })
}

function buildActiveCatalog(
  models: ProcessedModel[],
  showDuplicates: boolean,
  noDedup: boolean
): ProcessedModel[] {
  const groupedModels = groupShardedModels(keepNewestCoremlBuilds(models))
  const withCompanions = groupCompanionSets(groupedModels)

  if (noDedup) {
    console.log(`\n⏭️  Skipping deduplication (--no-dedup flag set)`)
    return withCompanions
  }

  return deduplicateModels(withCompanions, showDuplicates)
}

export function deduplicateModels(
  models: ProcessedModel[],
  showDuplicates: boolean
): ProcessedModel[] {
  // Paths referenced as companion files in any companion set. Dropping one of
  // these on sha256 collision would leave its companion set without a
  // standalone RegistryItem that `getModelByPath()` can resolve, causing
  // recursive registry resolutions (e.g. the Bergamot shared vocab) to fall
  // into the metadata-less fallback where `expectedSize` is `0`.
  const companionReferencedPaths = new Set<string>()
  for (const m of models) {
    if (!m.companionSet) continue
    for (const f of m.companionSet.files) {
      companionReferencedPaths.add(`${f.registrySource}:${f.registryPath}`)
    }
  }

  const seenChecksums = new Map<string, string>()
  const dedupedModels: ProcessedModel[] = []
  const skipped: { name: string; checksum: string; reason: string }[] = []

  for (const model of models) {
    if (!model.sha256Checksum || model.sha256Checksum === '') {
      dedupedModels.push(model)
      continue
    }

    if (seenChecksums.has(model.sha256Checksum)) {
      const pathKey = `${model.registrySource}:${model.registryPath}`
      // Core ML sidecars are assembled from exact registry paths at load time.
      // Keep every component even when small files in separate bundles share a hash.
      if (
        model.isCompanionOnly ||
        companionReferencedPaths.has(pathKey) ||
        model.registryPath.includes('.mlmodelc/')
      ) {
        dedupedModels.push(model)
        continue
      }
      skipped.push({
        name: model.registryPath,
        checksum: model.sha256Checksum,
        reason: `Duplicate of ${seenChecksums.get(model.sha256Checksum)}`
      })
      continue
    }

    seenChecksums.set(model.sha256Checksum, model.registryPath)
    dedupedModels.push(model)
  }

  if (skipped.length > 0) {
    console.log(`\n🧹 Removed ${skipped.length} duplicate model(s)`)
    if (showDuplicates) {
      skipped.forEach(({ name, checksum, reason }) => {
        console.log(`  - ${name}`)
        console.log(`    Checksum: ${checksum}`)
        console.log(`    ${reason}`)
      })
    } else {
      console.log(`   Use --show-duplicates to see details`)
    }
  }

  return dedupedModels
}

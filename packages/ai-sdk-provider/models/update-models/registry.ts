import { QVACRegistryClient, type QVACModelEntry } from '@qvac/registry-client'

import { DEFAULT_REGISTRY_CORE_KEY } from './schemas.ts'
import { groupCompanionSets } from './companions.ts'
import { processRegistryModel, UnknownRegistryEngineError } from './processing.ts'
import { keepPublishedDeprecated } from './deprecation.ts'
import { groupShardedModels } from './shards.ts'
import type { CollectOptions, ProcessedModel } from './types.ts'

// Re-export for back-compat with code that previously imported these from `registry.ts`
export { extractModelName, processRegistryModel, toHexString } from './processing.ts'

type FindModelsWithDeprecated = (
  query: object,
  opts: { includeDeprecated: boolean }
) => Promise<QVACModelEntry[]>

export async function collectModels(options: CollectOptions = {}): Promise<ProcessedModel[]> {
  const { showDuplicates = false, noDedup = false, published = [], now = new Date() } = options
  const models = await fetchRegistryModels()
  const activeCatalog = buildActiveCatalog(
    models.filter((m) => !m.deprecated),
    showDuplicates,
    noDedup
  )
  const retained = keepPublishedDeprecated(models, activeCatalog, published, now)
  if (retained.length > 0) {
    console.log(`🕰️  Kept ${retained.length} deprecated model(s) within the deprecation window`)
  }
  return [...activeCatalog, ...retained]
}

async function fetchRegistryModels(): Promise<ProcessedModel[]> {
  const registryCoreKey: string = process.env['QVAC_REGISTRY_CORE_KEY'] ?? DEFAULT_REGISTRY_CORE_KEY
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

function buildActiveCatalog(
  models: ProcessedModel[],
  showDuplicates: boolean,
  noDedup: boolean
): ProcessedModel[] {
  const withCompanions = groupCompanionSets(groupShardedModels(models))

  if (noDedup) {
    console.log(`\n⏭️  Skipping deduplication (--no-dedup flag set)`)
    return withCompanions
  }

  return deduplicateModels(withCompanions, showDuplicates)
}

/**
 * Processes every registry row and fails once, naming every row whose engine
 * did not resolve, so one run shows everything the engine mirror is missing.
 */
export function processRegistryModels(registryModels: readonly QVACModelEntry[]): ProcessedModel[] {
  const models: ProcessedModel[] = []
  const unknown: UnknownRegistryEngineError[] = []

  for (const registryModel of registryModels) {
    try {
      const processed = processRegistryModel(registryModel)
      if (processed) models.push(processed)
    } catch (error) {
      if (!(error instanceof UnknownRegistryEngineError)) throw error
      unknown.push(error)
    }
  }

  if (unknown.length > 0) {
    throw new Error(
      `${unknown.length} registry row(s) have an engine models/update-models/schemas.ts ` +
        `does not resolve. Mirror the engine from @qvac/inference ` +
        `(src/schemas/registry.ts and engine-addon-map.ts), then re-run:\n` +
        unknown.map((error) => `  - ${error.message}`).join('\n')
    )
  }

  return models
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
      if (companionReferencedPaths.has(pathKey)) {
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

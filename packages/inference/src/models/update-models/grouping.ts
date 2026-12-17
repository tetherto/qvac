import { groupCompanionSets } from './companions'
import { keepNewestCoremlBuilds, parseCoremlComponentPath } from './coreml-builds'
import { groupShardedModels } from './shards'
import type { ProcessedModel } from './types'

export function groupRegistryRows(rows: ProcessedModel[]): ProcessedModel[] {
  const active = keepNewestCoremlBuilds(rows.filter((m) => !m.deprecated))
  const deprecated = rows.filter((m) => m.deprecated && !parseCoremlComponentPath(m.registryPath))
  return groupCompanionSets(groupShardedModels([...active, ...deprecated]))
}

export function activeEntries(entries: ProcessedModel[]): ProcessedModel[] {
  const needed = companionFilesOf(entries.filter((m) => !m.deprecated))
  return entries.filter((m) => !m.deprecated || (m.isCompanionOnly && needed.has(locationOf(m))))
}

function companionFilesOf(entries: ProcessedModel[]): Set<string> {
  return new Set(
    entries.flatMap((m) => (m.companionSet?.files ?? []).map((file) => locationOf(file)))
  )
}

function locationOf(file: { registrySource: string; registryPath: string }): string {
  return `${file.registrySource}:${file.registryPath}`
}

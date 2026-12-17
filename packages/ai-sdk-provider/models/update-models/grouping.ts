import { groupCompanionSets } from './companions.ts'
import { getEndpointCategory } from './schemas.ts'
import { groupShardedModels } from './shards.ts'
import type { ProcessedModel } from './types.ts'

export function groupRegistryRows(rows: ProcessedModel[]): ProcessedModel[] {
  return groupCompanionSets(groupShardedModels(rows.filter(hasOpenAIEndpoint)))
}

function hasOpenAIEndpoint(model: ProcessedModel): boolean {
  return getEndpointCategory(model.engine) !== null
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

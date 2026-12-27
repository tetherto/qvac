import { companionRoleOf, groupCompanionSets } from './companions.ts'
import { getEndpointCategory } from './schemas.ts'
import { groupShardedModels } from './shards.ts'
import type { CompanionSetMetadata, ProcessedModel } from './types.ts'

export function groupRegistryRows(rows: ProcessedModel[]): ProcessedModel[] {
  return groupCompanionsPreferringActive(groupShardedModels(rows.filter(hasOpenAIEndpoint)))
}

function groupCompanionsPreferringActive(sharded: ProcessedModel[]): ProcessedModel[] {
  const fromActive = groupCompanionSets(copiesOf(sharded.filter((m) => !m.deprecated)))
  const fromAll = groupCompanionSets(copiesOf(sharded))
  const widerByLocation = new Map(fromAll.map((m) => [locationOf(m), m]))
  return [
    ...fromActive.map((m) => preferActiveSelection(m, widerByLocation.get(locationOf(m))!)),
    ...fromAll.filter((m) => m.deprecated)
  ]
}

function copiesOf(models: ProcessedModel[]): ProcessedModel[] {
  return models.map((m) => ({ ...m }))
}

function preferActiveSelection(own: ProcessedModel, wider: ProcessedModel): ProcessedModel {
  const companionSet = completedSet(own.companionSet, wider.companionSet)
  const selected = companionSet ? { ...own, companionSet } : own
  return wider.isCompanionOnly && !selected.isCompanionOnly
    ? { ...selected, isCompanionOnly: true }
    : selected
}

function completedSet(
  own: CompanionSetMetadata | undefined,
  wider: CompanionSetMetadata | undefined
): CompanionSetMetadata | undefined {
  if (!own || !wider) return own ?? wider
  const covered = new Set(own.files.map((file) => companionRoleOf(file.key)))
  const missing = wider.files.filter((file) => !covered.has(companionRoleOf(file.key)))
  return { ...own, files: [...own.files, ...missing] }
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

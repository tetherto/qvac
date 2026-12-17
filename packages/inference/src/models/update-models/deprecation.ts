import fs from 'bare-fs'
import { deprecationDoc, nameActiveExports, nameCatalogModels } from './codegen'
import { groupCompanionSets } from './companions'
import { keepNewestCoremlBuilds } from './coreml-builds'
import { groupShardedModels } from './shards'
import type { CurrentModel, DeprecationNotice, ProcessedModel } from './types'

const DEPRECATED_EXPORT_PATTERN =
  /\/\*\* @deprecated ([\s\S]*?) \*\/\s*export const (\w+) = \{\s*name:/g

type NamedModel = ProcessedModel & { name: string }

export function keepPublishedDeprecated(
  registryRows: ProcessedModel[],
  activeCatalog: ProcessedModel[],
  published: readonly CurrentModel[]
): ProcessedModel[] {
  const publishedNameByPath = new Map(published.map((m) => [m.registryPath, m.name]))
  const grouped = groupCompanionSets(groupShardedModels(keepNewestCoremlBuilds(registryRows)))
  const candidates = grouped
    .filter((m) => m.deprecated && !m.isCompanionOnly)
    .flatMap((m) => withPublishedName(m, publishedNameByPath))
  const retained = withoutTakenOver(candidates, activeCatalog)
  const noticed = withDeprecationNotices(retained, activeCatalog)
  return [...noticed, ...deprecatedCompanionsOf(noticed, grouped, activeCatalog)]
}

function withoutTakenOver(
  candidates: ProcessedModel[],
  activeCatalog: ProcessedModel[]
): ProcessedModel[] {
  const activeNames = nameActiveExports(activeCatalog, candidates)
  const kept = candidates.filter((m) => !isTakenOver(m, activeNames))
  return kept.length === candidates.length ? kept : withoutTakenOver(kept, activeCatalog)
}

function isTakenOver(
  model: ProcessedModel,
  activeNames: ReadonlyMap<ProcessedModel, string>
): boolean {
  return [...activeNames].some(
    ([active, name]) => active.modelId === model.modelId && name === model.name
  )
}

function withPublishedName(
  model: ProcessedModel,
  publishedNameByPath: ReadonlyMap<string, string>
): ProcessedModel[] {
  const name = publishedNameByPath.get(model.registryPath)
  return name === undefined ? [] : [{ ...model, name, deprecation: {} }]
}

function withDeprecationNotices(
  retained: ProcessedModel[],
  activeCatalog: ProcessedModel[]
): ProcessedModel[] {
  const activeExports = nameCatalogModels([...activeCatalog, ...retained]).filter(
    (m) => !m.isCompanionOnly && !m.deprecated
  )
  return retained.map((m) => ({ ...m, deprecation: deprecationNotice(m, activeExports) }))
}

function deprecationNotice(
  model: ProcessedModel,
  activeExports: readonly NamedModel[]
): DeprecationNotice {
  const replacement = findReplacement(model.replacedBy, activeExports)
  return {
    ...(replacement ? { replacement: replacement.name } : {}),
    ...(model.deprecationReason ? { reason: model.deprecationReason } : {})
  }
}

function findReplacement(
  replacedBy: string | undefined,
  activeExports: readonly NamedModel[]
): NamedModel | undefined {
  if (!replacedBy) return undefined
  return activeExports.find(
    (m) => replacedBy === m.registryPath || replacedBy.endsWith(`/${m.registryPath}`)
  )
}

function deprecatedCompanionsOf(
  retained: ProcessedModel[],
  grouped: ProcessedModel[],
  activeCatalog: ProcessedModel[]
): ProcessedModel[] {
  const activePaths = new Set(activeCatalog.map((m) => m.registryPath))
  const referenced = new Set(
    retained.flatMap((m) => (m.companionSet?.files ?? []).map((f) => f.registryPath))
  )
  return grouped.filter(
    (m) =>
      m.deprecated &&
      m.isCompanionOnly &&
      referenced.has(m.registryPath) &&
      !activePaths.has(m.registryPath)
  )
}

export function loadDeprecationNotices(outputFile: string): Map<string, string> {
  if (!fs.existsSync(outputFile)) return new Map()
  return parseDeprecationNotices(fs.readFileSync(outputFile, 'utf-8'))
}

export function parseDeprecationNotices(content: string): Map<string, string> {
  return new Map(
    [...content.matchAll(DEPRECATED_EXPORT_PATTERN)].map((m) => [m[2]!, normalizeNotice(m[1]!)])
  )
}

function normalizeNotice(notice: string): string {
  return notice.replace(/\s+/g, ' ').trim()
}

function expectedNotices(named: NamedModel[]): Map<string, string> {
  return new Map(
    named
      .filter((m) => m.deprecation && !m.isCompanionOnly)
      .map((m) => [m.name, normalizeNotice(noticeText(m.deprecation!))])
  )
}

function noticeText(notice: DeprecationNotice): string {
  return deprecationDoc(notice)
    .replace(/^\/\*\* @deprecated /, '')
    .replace(/ \*\/\n$/, '')
}

export function changedDeprecationNotices(
  named: NamedModel[],
  current: ReadonlyMap<string, string>
): string[] {
  const expected = expectedNotices(named)
  const names = new Set([...expected.keys(), ...current.keys()])
  return [...names].filter((name) => expected.get(name) !== current.get(name)).sort()
}

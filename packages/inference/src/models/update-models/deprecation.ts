import fs from 'bare-fs'
import { deprecationDoc, nameCatalogModels } from './codegen'
import { groupCompanionSets } from './companions'
import { keepNewestCoremlBuilds } from './coreml-builds'
import { groupShardedModels } from './shards'
import type { CurrentModel, DeprecationNotice, ProcessedModel } from './types'

export const DEPRECATION_WINDOW_DAYS = 90
const MS_PER_DAY = 24 * 60 * 60 * 1000
const DEPRECATED_EXPORT_PATTERN =
  /\/\*\* @deprecated ([\s\S]*?) \*\/\s*export const (\w+) = \{\s*name:/g

type NamedModel = ProcessedModel & { name: string }

interface RetentionContext {
  publishedNameByPath: ReadonlyMap<string, string>
  activeNames: ReadonlySet<string>
  activeExports: readonly NamedModel[]
  windowStart: number
}

export function keepPublishedDeprecated(
  registryRows: ProcessedModel[],
  activeCatalog: ProcessedModel[],
  published: readonly CurrentModel[],
  now: Date
): ProcessedModel[] {
  const namedActive = nameCatalogModels(activeCatalog)
  const context: RetentionContext = {
    publishedNameByPath: new Map(published.map((m) => [m.registryPath, m.name])),
    activeNames: new Set(namedActive.map((m) => m.name)),
    activeExports: namedActive.filter((m) => !m.isCompanionOnly),
    windowStart: now.getTime() - DEPRECATION_WINDOW_DAYS * MS_PER_DAY
  }
  const grouped = groupCompanionSets(groupShardedModels(keepNewestCoremlBuilds(registryRows)))
  const candidates = grouped.filter((m) => m.deprecated && !m.isCompanionOnly)
  const retained = publishedCandidates(candidates, context).flatMap((m) => retain(m, context))
  return [...retained, ...deprecatedCompanionsOf(retained, grouped, activeCatalog)]
}

function publishedCandidates(
  candidates: ProcessedModel[],
  context: RetentionContext
): ProcessedModel[] {
  const published = candidates.filter((m) => isStillPublished(m, context))
  assertDeprecationDates(published)
  return published
}

function isStillPublished(model: ProcessedModel, context: RetentionContext): boolean {
  const name = context.publishedNameByPath.get(model.registryPath)
  return name !== undefined && !context.activeNames.has(name)
}

function assertDeprecationDates(models: ProcessedModel[]): void {
  const undated = models.filter((m) => Number.isNaN(Date.parse(m.deprecatedAt ?? '')))
  if (undated.length === 0) return
  throw new Error(
    'Deprecated models with a published constant need a valid deprecatedAt to time their ' +
      `deprecation window:\n  ${undated.map((m) => m.registryPath).join('\n  ')}\n` +
      'Set deprecatedAt in the registry and regenerate.'
  )
}

function retain(model: ProcessedModel, context: RetentionContext): ProcessedModel[] {
  if (Date.parse(model.deprecatedAt!) < context.windowStart) return []
  const name = context.publishedNameByPath.get(model.registryPath)!
  return [{ ...model, name, deprecation: deprecationNotice(model, context.activeExports) }]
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

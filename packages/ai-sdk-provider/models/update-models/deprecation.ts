import { nameCatalogModels } from './codegen.ts'
import { groupCompanionSets } from './companions.ts'
import { groupShardedModels } from './shards.ts'
import type { CurrentModel, DeprecationNotice, ProcessedModel } from './types.ts'

export const DEPRECATION_WINDOW_DAYS = 90
const MS_PER_DAY = 24 * 60 * 60 * 1000

type NamedModel = ProcessedModel & { name: string }

interface RetentionContext {
  publishedNameByPath: ReadonlyMap<string, string>
  activeNames: ReadonlySet<string>
  activeExports: readonly NamedModel[]
  windowStart: number
}

export function keepPublishedDeprecated(
  deprecatedRows: ProcessedModel[],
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
  const grouped = groupCompanionSets(groupShardedModels(deprecatedRows))
  const retained = grouped.filter((m) => !m.isCompanionOnly).flatMap((m) => retain(m, context))
  return [...retained, ...companionsOf(retained, grouped)]
}

function retain(model: ProcessedModel, context: RetentionContext): ProcessedModel[] {
  const name = context.publishedNameByPath.get(model.registryPath)
  if (name === undefined || context.activeNames.has(name)) return []
  if (!isWithinWindow(model.deprecatedAt, context.windowStart)) return []
  return [{ ...model, name, deprecation: deprecationNotice(model, context.activeExports) }]
}

function isWithinWindow(deprecatedAt: string | undefined, windowStart: number): boolean {
  const deprecatedTime = Date.parse(deprecatedAt ?? '')
  return Number.isNaN(deprecatedTime) || deprecatedTime >= windowStart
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

function companionsOf(retained: ProcessedModel[], grouped: ProcessedModel[]): ProcessedModel[] {
  const referenced = new Set(
    retained.flatMap((m) => (m.companionSet?.files ?? []).map((f) => f.registryPath))
  )
  return grouped.filter((m) => m.isCompanionOnly && referenced.has(m.registryPath))
}

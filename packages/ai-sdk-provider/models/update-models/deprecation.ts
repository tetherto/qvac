import fs from 'fs'
import { deprecationDoc, nameActiveExports, nameCatalogModels } from './codegen.ts'
import type { DeprecationNotice, ProcessedModel, PublishedExport } from './types.ts'

const DEPRECATED_EXPORT_PATTERN =
  /\/\*\* @deprecated ([\s\S]*?) \*\/\s*export const (\w+): ModelConstant<[^>]*>\s*=\s*allModels\[/g

type NamedModel = ProcessedModel & { name: string }

const S3_URL_PREFIX = 's3://'
const HF_URL_PREFIX = 'https://huggingface.co/'
const S3_SOURCE = 's3'
const HF_SOURCE = 'hf'

export function keepPublishedDeprecated(
  entries: ProcessedModel[],
  activeCatalog: ProcessedModel[],
  published: readonly PublishedExport[]
): ProcessedModel[] {
  const publishedNameByLocation = new Map(published.map((m) => [locationOf(m), m.name]))
  const candidates = entries
    .filter((m) => m.deprecated && !m.isCompanionOnly)
    .flatMap((m) => withPublishedName(m, publishedNameByLocation))
  const retained = withoutTakenOver(candidates, activeCatalog)
  const noticed = withDeprecationNotices(retained, activeCatalog)
  return [...noticed, ...deprecatedCompanionsOf(noticed, entries, activeCatalog)]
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
  publishedNameByLocation: ReadonlyMap<string, string>
): ProcessedModel[] {
  const name = publishedNameByLocation.get(locationOf(model))
  return name === undefined ? [] : [{ ...model, name, deprecation: {} }]
}

function locationOf(model: { registrySource: string; registryPath: string }): string {
  return `${model.registrySource}:${model.registryPath}`
}

function withDeprecationNotices(
  retained: ProcessedModel[],
  activeCatalog: ProcessedModel[]
): ProcessedModel[] {
  const exported = nameCatalogModels([...activeCatalog, ...retained]).filter(
    (m) => !m.isCompanionOnly
  )
  return retained.map((m) => ({ ...m, deprecation: deprecationNotice(m, exported) }))
}

function deprecationNotice(
  model: ProcessedModel,
  exported: readonly NamedModel[]
): DeprecationNotice {
  const replacement = findReplacement(model.replacedBy, exported)
  return {
    ...(replacement ? { replacement: replacement.name } : {}),
    ...(model.deprecationReason ? { reason: model.deprecationReason } : {})
  }
}

function findReplacement(
  replacedBy: string | undefined,
  exported: readonly NamedModel[]
): NamedModel | undefined {
  const location = replacedBy ? registryLocationOf(replacedBy) : undefined
  if (!location) return undefined
  return exported.find(
    (m) => m.registrySource === location.source && m.registryPath === location.path
  )
}

function registryLocationOf(sourceUrl: string): { source: string; path: string } | undefined {
  const url = sourceUrl.trim()
  if (url.startsWith(S3_URL_PREFIX)) {
    return { source: S3_SOURCE, path: s3KeyOf(url.slice(S3_URL_PREFIX.length)) }
  }
  if (url.startsWith(HF_URL_PREFIX)) {
    return { source: HF_SOURCE, path: decodedPath(urlPathOf(url.slice(HF_URL_PREFIX.length))) }
  }
  return undefined
}

function s3KeyOf(bucketAndKey: string): string {
  return stripLeadingSlashes(urlPathOf(bucketAndKey.slice(bucketAndKey.indexOf('/') + 1)))
}

function urlPathOf(value: string): string {
  return stripLeadingSlashes(value.split(/[?#]/)[0]!)
}

function stripLeadingSlashes(value: string): string {
  return value.replace(/^\/+/, '')
}

function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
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

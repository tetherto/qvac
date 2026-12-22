import fs from 'fs'

import type { CurrentModel, ProcessedModel, PublishedExport } from './types.ts'
import { getCommitHash } from './utils.ts'

const REGISTRY_SOURCE_PATTERN = /registrySource:\s*(['"`])([^'"`]+)\1/

export function loadCurrentModels(outputFile: string): CurrentModel[] {
  try {
    if (!fs.existsSync(outputFile)) {
      return []
    }

    const content = fs.readFileSync(outputFile, 'utf-8')
    const modelsMatch = content.match(/export const allModels = \[([\s\S]*?)\] as const/)

    if (!modelsMatch?.[1]) {
      return []
    }

    const modelsArrayContent = modelsMatch[1]
    const currentModels: CurrentModel[] = []

    const modelRegex =
      /\{[^}]+name:\s*(['"`])([^'"`]+)\1[^}]+(?:registryPath|hyperbeeKey):\s*(['"`])([^'"`]+)\3[^}]+\}/g
    let match

    while ((match = modelRegex.exec(modelsArrayContent)) !== null) {
      if (match[2] && match[4]) {
        currentModels.push({
          name: match[2],
          registryPath: match[4],
          ...registrySourceOf(match[0])
        })
      }
    }

    return currentModels
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.warn('⚠️  Could not load current models:', message)
    return []
  }
}

function registrySourceOf(entry: string): { registrySource?: string } {
  const source = entry.match(REGISTRY_SOURCE_PATTERN)?.[2]
  return source ? { registrySource: source } : {}
}

export function loadPublishedExports(outputFile: string): PublishedExport[] {
  const names = loadPublishedNames(outputFile)
  return loadCurrentModels(outputFile).filter(
    (m): m is PublishedExport => names.has(m.name) && m.registrySource !== undefined
  )
}

export function compareModels(
  remoteModels: ProcessedModel[],
  currentModels: CurrentModel[]
): { added: ProcessedModel[]; removed: CurrentModel[] } {
  const currentPaths = new Set(currentModels.map((m) => m.registryPath))
  const remotePaths = new Set(remoteModels.map((m) => m.registryPath))

  const added = remoteModels.filter((m) => !currentPaths.has(m.registryPath))
  const removed = currentModels.filter((m) => !remotePaths.has(m.registryPath))

  return { added, removed }
}

type NamedModel = ProcessedModel & { name: string }

// Picks the added entries out of the named catalog, so history lists them
// under the names the generated file gives them.
export function assignNames(named: NamedModel[], added: ProcessedModel[]): NamedModel[] {
  const key = (m: ProcessedModel) => `${m.registrySource}:${m.registryPath}`
  const addedKeys = new Set(added.map(key))
  return named.filter((m) => addedKeys.has(key(m)))
}

// The names the catalog exports as model constants, without the compatibility
// aliases (those copy an `allModels` entry under their old name).
export function loadPublishedNames(outputFile: string): Set<string> {
  if (!fs.existsSync(outputFile)) return new Set()
  const content = fs.readFileSync(outputFile, 'utf-8')
  return new Set(
    [...content.matchAll(/^export const (\w+): ModelConstant<[^>]+> =\s*allModels\[/gm)].map(
      (m) => m[1]!
    )
  )
}

// A published name must keep loading the same model, and a model must keep
// its published name. A name may follow its file to a new revision or storage
// location, which keeps the filename, but it must never pass to a different
// file. A file that stays in the catalog under a new name must keep its old
// one as a compatibility alias of the new name: names can change when another
// file joins or leaves a clash, and that must not drop a constant apps use.
export function assertNamesKeepTheirFiles(
  named: NamedModel[],
  current: CurrentModel[],
  published: ReadonlySet<string>,
  aliases: Readonly<Record<string, string>>
): void {
  const previous = new Map(current.map((m) => [m.name, m.registryPath]))
  const nameByPath = new Map(named.map((m) => [m.registryPath, m.name]))
  const filename = (registryPath: string) => registryPath.split('/').pop()

  const moved = named.flatMap((m) => {
    const before = previous.get(m.name)
    if (before === undefined || filename(before) === filename(m.registryPath)) return []
    return [`${m.name}: ${before} -> ${m.registryPath}`]
  })
  const dropped = current.flatMap(({ name, registryPath }) => {
    const now = nameByPath.get(registryPath)
    if (!published.has(name) || now === undefined || now === name || aliases[name] === now) {
      return []
    }
    return [`${name}: renamed to ${now}`]
  })

  const problems = [
    ...(moved.length > 0 ? [`Published names would load a different file:`, ...moved] : []),
    ...(dropped.length > 0 ? [`Published names would disappear:`, ...dropped] : [])
  ]
  if (problems.length > 0) {
    throw new Error(
      `${problems.join('\n  ')}\n` +
        'Keep each name on its file: give the new file another name, or keep the old name ' +
        'as an alias of the new one in update-models/codegen.ts.'
    )
  }
}

export function separateUpdates(
  added: (ProcessedModel & { name: string })[],
  removed: CurrentModel[]
): {
  added: (ProcessedModel & { name: string })[]
  updated: (ProcessedModel & { name: string })[]
  removed: CurrentModel[]
} {
  const removedNames = new Set(removed.map((m) => m.name))
  const addedNames = new Set(added.map((m) => m.name))
  const updatedNames = new Set([...addedNames].filter((name) => removedNames.has(name)))

  return {
    added: added.filter((m) => !updatedNames.has(m.name)),
    updated: added.filter((m) => updatedNames.has(m.name)),
    removed: removed.filter((m) => !updatedNames.has(m.name))
  }
}

export function createHistoryFile(
  added: (ProcessedModel & { name: string })[],
  removed: CurrentModel[],
  currentModels: CurrentModel[],
  historyDir: string
): string | null {
  if (added.length === 0 && removed.length === 0) {
    return null
  }

  const { added: trulyAdded, updated, removed: trulyRemoved } = separateUpdates(added, removed)

  if (!fs.existsSync(historyDir)) {
    fs.mkdirSync(historyDir, { recursive: true })
  }

  const shortHash = getCommitHash(true)
  const fullHash = getCommitHash(false)
  const timestamp = new Date().toISOString()
  const filename = `${shortHash}.txt`
  const filepath = `${historyDir}/${filename}`

  let content = `commit=${fullHash}\n`
  content += `timestamp=${timestamp}\n`
  content += `previous_count=${currentModels.length}\n`
  content += `new_count=${currentModels.length + trulyAdded.length - trulyRemoved.length}\n`
  content += `\n`

  if (trulyAdded.length > 0) {
    content += `[added]\n`
    trulyAdded.forEach((m) => {
      content += `${m.name}\n`
    })
    content += `\n`
  }

  if (updated.length > 0) {
    content += `[updated]\n`
    updated.forEach((m) => {
      content += `${m.name}\n`
    })
    content += `\n`
  }

  if (trulyRemoved.length > 0) {
    content += `[removed]\n`
    trulyRemoved.forEach((m) => {
      content += `${m.name}\n`
    })
    content += `\n`
  }

  fs.writeFileSync(filepath, content)
  return filepath
}

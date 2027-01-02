/**
 * The reference of a documentation line, when the line is materialized.
 *
 * A line has one when its package has an API and its pages follow the contract.
 * A line from before the contract keeps the page that it was published with.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import type { VersionsFile } from '../../src/lib/versions-file'
import { buildReference } from './build'
import { generatedType, hasReference, missingSurfaces, readInput, type PackageSurface } from './load'
import { FOLDER, publish } from './publish'

export interface ReferenceOptions {
  /** Where the surfaces are. By default, where `npm run docs:surface` writes them. */
  surfaces?: string
}

interface Line {
  software: VersionsFile
  slug: string
  version: string
  folder: string
  source: { kind: 'commit' | 'tree' }
}

interface Target {
  websiteRoot: string
  snapshot: string
  /** The folder of the line under `content/docs`. */
  pages: string
}

/** The page types that the pages of a folder say that they have. */
function pageTypes(dir: string): Set<string> {
  const found = new Set<string>()
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf-8' })) {
    if (!file.endsWith('.mdx')) continue
    const type = /^---\n[\s\S]*?^pageType:\s*["']?([\w-]+)/m.exec(readFileSync(path.join(dir, file), 'utf-8').split(/\n---\n/)[0])
    if (type) found.add(type[1])
  }
  return found
}

/** What a preview shows before its surfaces are built. A published line never has it. */
function placeholder(pages: string, pageType: string, command: string): void {
  const dir = path.join(pages, FOLDER)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'index.mdx'),
    `---\ntitle: "API reference"\nsidebarTitle: "API"\nicon: "BookA"\ndescription: "Not built in this preview."\npageType: ${JSON.stringify(pageType)}\n---\n\nThis preview has no API reference, because the public surface of the package was not built. To build it:\n\n\`\`\`bash\n${command}\n\`\`\`\n`,
  )
}

/** Writes the reference of a line. Returns what it did, or nothing for a line that has none. */
export function referenceFor(line: Line, target: Target, options: ReferenceOptions): string | undefined {
  const name = path.basename(line.slug)
  const item: PackageSurface = { name, package: line.software.package, entries: (line.software.surface ?? []) as unknown as PackageSurface['entries'] }
  if (!hasReference(item)) return undefined
  const { name: pageType, limits } = generatedType()
  const types = pageTypes(target.pages)
  // No type at all: the line is from before the contract. This type: its page was written in the line.
  if (types.size === 0 || types.has(pageType)) return undefined

  const label = `${line.slug} ${line.version}`
  const surfaces = options.surfaces ?? path.join(target.websiteRoot, '.surface')
  const missing = missingSurfaces(item, surfaces)
  const command = `npm run docs:surface -- --package ${name}`
  if (missing.length > 0) {
    if (line.source.kind !== 'tree') throw new Error(`${label}: the API reference cannot be built, because there is no ${missing.join(', ')}. Run: ${command}`)
    placeholder(target.pages, pageType, command)
    return `${label}: no API reference, because its surface is not built. Run: ${command}`
  }

  const current = line.folder.startsWith('(')
  const reference = buildReference(readInput(item, { surfaces, version: line.version, base: `/${line.slug}${current ? '' : `/${line.version}`}/${FOLDER}`, limits }))
  const { pages, cards } = publish(reference, { pages: target.pages, snapshot: target.snapshot, website: target.websiteRoot, pageType })
  return `${label}: API reference with ${pages} pages and ${cards} cards`
}

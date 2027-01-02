/**
 * The references of a documentation line, when the line is materialized.
 *
 * A line has one for each interface of its package that has a model, when its
 * pages follow the contract.
 * A line from before the contract keeps the page that it was published with.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { UNBUILT } from '../../src/lib/remark-line-links'
import type { VersionsFile } from '../../src/lib/versions-file'
import { DATA, writeReference } from './files'
import { modelsOf, type ReferenceModel } from './interfaces'
import { forwardsTo, generatedType, missingSurfaces, readBuilt, type PackageSurface } from './load'
import { startsOf } from './starts'

export interface ReferenceOptions {
  /** Where the surfaces are. By default, where `npm run docs:surface` writes them. */
  surfaces?: string
  /** The values of every collection: one can say that it runs the commands of another. */
  collections?: readonly Pick<VersionsFile, 'package' | 'forwards'>[]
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
function placeholder(pages: string, { interface: folder, title, sidebarTitle, icon }: ReferenceModel, pageType: string, command: string): void {
  const dir = path.join(pages, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, UNBUILT), '')
  writeFileSync(
    path.join(dir, 'index.mdx'),
    `---\ntitle: ${JSON.stringify(title)}\nsidebarTitle: ${JSON.stringify(sidebarTitle)}\nicon: ${JSON.stringify(icon)}\ndescription: "Not built in this preview."\npageType: ${JSON.stringify(pageType)}\n---\n\nThis preview has no ${title}, because the public surface of the package was not built. To build it:\n\n\`\`\`bash\n${command}\n\`\`\`\n`,
  )
}

/** Writes the references of a line. Returns what it did, or nothing for a line that has none. */
export function referenceFor(line: Line, target: Target, options: ReferenceOptions): string | undefined {
  const name = path.basename(line.slug)
  const item: PackageSurface = { name, package: line.software.package, entries: (line.software.surface ?? []) as unknown as PackageSurface['entries'] }
  const models = modelsOf(item)
  if (models.length === 0) return undefined
  const types = pageTypes(target.pages)
  // No type at all: the line is from before the contract.
  if (types.size === 0) return undefined

  const label = `${line.slug} ${line.version}`
  const surfaces = options.surfaces ?? path.join(target.websiteRoot, '.surface')
  const command = `npm run docs:surface -- --package ${name}`
  const forwards = forwardsTo(item.package, options.collections ?? [])
  const done = models.flatMap((model) => {
    const { name: pageType } = generatedType(model.interface)
    // Its page was written in the line.
    if (types.has(pageType)) return []
    const missing = missingSurfaces(item, surfaces, model.interface)
    if (missing.length > 0) {
      if (line.source.kind !== 'tree') throw new Error(`${label}: the ${model.title} cannot be built, because there is no ${missing.join(', ')}. Run: ${command}`)
      placeholder(target.pages, model, pageType, command)
      return [`${label}: no ${model.title}, because its surface is not built. Run: ${command}`]
    }
    const current = line.folder.startsWith('(')
    const base = `/${line.slug}${current ? '' : `/${line.version}`}/${model.interface}`
    const files = model.build(item, { surfaces, version: line.version, base, forwards })
    writeReference(files, { ...target, website: target.websiteRoot, folder: model.interface, pageType })
    return [`${label}: ${model.title} with ${files.pages.length} pages and ${files.cards.size} cards`]
  })
  if (done.length === 0) return undefined
  const file = path.join(target.snapshot, DATA, 'starts.json')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(startsOf(readBuilt(item, surfaces), forwards), null, 2)}\n`)
  return done.join('\n')
}

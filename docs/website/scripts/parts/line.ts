/**
 * The parts of a page that come from the code, when a line is materialized:
 * each tag `<FromSource entry="..." />` is replaced with the Markdown of what
 * that entry of `surface` read. The website, its Markdown files and its search
 * then read one page, and nothing of this is committed.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import Slugger from 'github-slugger'
import type { VersionsFile } from '../../src/lib/versions-file'
import type { ReferenceView } from '../../src/lib/reference-view'
import { SOURCE_TAG } from '../contract/rules'
import { parsePage } from '../contract/sections'
import { DATA } from '../reference/files'
import { target as targetOf, type Entry } from '../surface/adapters/adapter'
import type { Surface } from '../surface/ir'
import { listPart } from './list'
import { optionsPart, type Anchor, type ChoicePages, type Context, type Part } from './options'

export interface PartsOptions {
  /** Where the surfaces are. By default, where `npm run docs:surface` writes them. */
  surfaces?: string
}

interface Line {
  software: VersionsFile
  slug: string
  version: string
  source: { kind: 'commit' | 'tree' }
}

interface Target {
  websiteRoot: string
  snapshot: string
  /** The folder of the line under `content/docs`. */
  pages: string
}

const files = (dir: string, extension: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf-8' }).filter((file) => file.endsWith(extension)).sort() : [])

/** The pages of the generated reference that describe one value of a choice, as the options of a type of model. */
export function choicePages(snapshot: string, slug: string): ChoicePages[] {
  const found = new Map<string, Map<string, { title: string; href: string }>>()
  const dir = path.join(snapshot, DATA)
  // Each reference has a folder, which is also its address: `api/pages/load-model.json`.
  for (const file of files(dir, '.json')) {
    const [folder, kind, ...page] = file.split(path.sep)
    if (kind !== 'pages') continue
    const view = JSON.parse(readFileSync(path.join(dir, file), 'utf-8')) as ReferenceView
    for (const { value } of view.kind === 'symbol' ? view.entries : []) {
      if (!value) continue
      const key = `${value.name} ${value.by}`
      const pages = found.get(key) ?? new Map<string, { title: string; href: string }>()
      found.set(key, pages)
      const values = value.values.map((text) => String(JSON.parse(text)))
      const address = page.join('/').replace(/\.json$/, '')
      const title = `\`${value.name}\` of \`${values.find((text) => text === path.posix.basename(address)) ?? values[0]}\``
      for (const text of values) if (!pages.has(text)) pages.set(text, { title, href: `/${slug}/${folder}/${address}` })
    }
  }
  return [...found.values()]
}

/**
 * The anchors of the generated headings. They come after the ones above them. A
 * heading written below keeps the anchor that links use, and the generated one
 * says another.
 */
function anchorsFor(id: string, above: Slugger, below: ReadonlySet<string>): (heading: string) => Anchor {
  const written = new Slugger()
  return (heading) => {
    const next = new Slugger()
    next.occurrences = { ...above.occurrences }
    if (below.has(next.slug(heading))) return { id: written.slug(`${id}-${heading}`), written: true }
    return { id: above.slug(heading), written: false }
  }
}

/** The Markdown of an entry. A list has only values, and a file of options has a type. */
export function partOf(entry: Entry, surface: Surface, context: Context): Part {
  const { name } = targetOf(entry.entry)
  const root = surface.symbols.find((symbol) => symbol.exported && symbol.kind === 'type' && symbol.name === name)
  if (root) return optionsPart(surface, root, context)
  if (surface.symbols.every(({ kind }) => kind === 'const')) return { text: listPart(surface), undescribed: [], conflicts: [] }
  throw new Error(`the entry "${entry.id}" is neither a type with options nor a list`)
}

const notice = (text: string, command: string) => `<Callout type="warn">\n${text} To build it:\n\n\`\`\`bash\n${command}\n\`\`\`\n</Callout>`

/** Replaces the tags of the pages of a line. Returns what it did, or nothing for a line with no tag. */
export function partsFor(line: Line, target: Target, options: PartsOptions): string | undefined {
  const label = `${line.slug} ${line.version}`
  const name = path.basename(line.slug)
  const entries = (line.software.surface ?? []) as unknown as Entry[]
  const surfaces = options.surfaces ?? path.join(target.websiteRoot, '.surface')
  const command = `npm run docs:surface -- --package ${name}`
  const done: string[] = []
  const report: string[] = []
  let choices: ChoicePages[] | undefined

  for (const file of files(target.pages, '.mdx')) {
    const full = path.join(target.pages, file)
    const source = readFileSync(full, 'utf-8')
    if (!source.includes(`<${SOURCE_TAG}`)) continue
    const { tags, sections } = parsePage(source)
    const slugger = new Slugger()
    let read = 0
    let at = 0
    let page = ''
    for (const tag of tags.filter((item) => item.name === SOURCE_TAG)) {
      // The anchors of the generated headings come after the ones above them.
      for (; read < sections.length && sections[read].line < tag.line; read++) slugger.slug(sections[read].heading)
      const below = new Set(sections.slice(read).map(({ anchor }) => anchor))
      const id = tag.attributes.entry
      const entry = entries.find((item) => item.id === id)
      const surface = path.join(surfaces, name, `${id}.json`)
      const problem = !tag.block
        ? `the tag ${SOURCE_TAG} is inside a sentence`
        : !entry
          ? `the package declares no entry "${id ?? ''}" in its surface`
          : !existsSync(surface)
            ? `the surface of the entry "${id}" was not built`
            : undefined
      let text: string
      if (problem) {
        if (line.source.kind !== 'tree') throw new Error(`${label}: ${file} cannot be built, because ${problem}. Run: ${command}`)
        report.push(`${file}: ${problem}. Run: ${command}`)
        text = tag.block ? notice(`This preview does not have this part, because ${problem}.`, command) : ''
      } else {
        choices ??= choicePages(target.snapshot, line.slug)
        const part = partOf(entry as Entry, JSON.parse(readFileSync(surface, 'utf-8')) as Surface, { depth: tag.depth + 1, anchor: anchorsFor(String(id), slugger, below), choices })
        text = part.text
        done.push(String(id))
        if (part.undescribed.length > 0) report.push(`${id}: ${part.undescribed.length} with no description: ${part.undescribed.join(', ')}`)
        report.push(...part.conflicts.map((conflict) => `${id}: ${conflict}`))
      }
      const indent = /[^\S\n]*$/.exec(source.slice(0, tag.start))?.[0] ?? ''
      page += source.slice(at, tag.start) + text.replace(/\n(?=.)/g, `\n${indent}`)
      at = tag.end
    }
    if (at > 0) writeFileSync(full, page + source.slice(at))
  }
  if (done.length === 0 && report.length === 0) return undefined
  return [`${label}: ${done.length} parts from the code${done.length > 0 ? ` (${done.join(', ')})` : ''}`, ...report.map((text) => `  ${text}`)].join('\n')
}

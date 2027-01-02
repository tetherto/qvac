/**
 * The files of a reference, whatever it is of. Each interface has a model that
 * makes them. Where they go, and how the website finds them, is the same for
 * all of them.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import type { GeneratedReference } from '../../src/lib/generated-reference'
import type { ReferenceView } from '../../src/lib/reference-view'

/** Where the data and the cards are, in the snapshot of a line: a folder for each reference. */
export const DATA = '.reference'

export interface ReferencePage {
  /** The path inside the reference: `index`, `load-model`. */
  slug: string
  front: Record<string, unknown>
  view: ReferenceView
}

export interface ReferenceFiles {
  about: GeneratedReference
  pages: ReferencePage[]
  /** The `meta.json` of each folder, by its path inside the reference. */
  folders: Map<string, Record<string, unknown>>
  /** The Markdown files, by their path inside the reference, without the extension. */
  cards: Map<string, string>
  /** What a person corrects in the code. `limit` cuts the long lists. */
  report: (limit?: number) => string
}

interface Target {
  /** The folder of the line under `content/docs`. */
  pages: string
  /** The snapshot of the line. */
  snapshot: string
  website: string
  /** The folder of the reference in the line, which is also its address. */
  folder: string
  /** The name of the page type in the contract. */
  pageType: string
}

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

export function writeReference(files: ReferenceFiles, target: Target): void {
  const dir = path.join(target.pages, target.folder)
  const data = path.join(target.snapshot, DATA, target.folder)
  for (const old of [dir, data]) rmSync(old, { recursive: true, force: true })
  for (const { slug, front, view } of files.pages) {
    const file = path.join(data, 'pages', `${slug}.json`)
    write(file, JSON.stringify(view))
    const fields = { ...front, pageType: target.pageType, reference: path.relative(target.website, path.join(data, 'cards', `${slug}.md`)) }
    // A value of JSON is a value of YAML.
    write(
      path.join(dir, `${slug}.mdx`),
      `---\n${Object.entries(fields).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join('\n')}\n---\n\n<Reference data=${JSON.stringify(path.relative(target.website, file))} />\n`,
    )
  }
  for (const [folder, meta] of files.folders) write(path.join(dir, folder, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
  for (const [file, text] of files.cards) write(path.join(data, 'cards', `${file}.md`), text)
  write(path.join(data, 'reference.json'), `${JSON.stringify(files.about, null, 2)}\n`)
}

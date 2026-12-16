#!/usr/bin/env bun
/**
 * Copies the images of every line this build renders to their stable URL,
 * before `next build`.
 *
 * Usage: bun run scripts/copy-line-images.ts
 *
 * An image of a versioned page lives beside the page's source and is
 * referenced relatively; `src/lib/remark-line-images.ts` rewrites the
 * reference to the image's path inside the line, which mirrors the source
 * layout: `content/docs/sdk/v0.25/guide/diagram.png` is served at
 * `/sdk/v0.25/guide/diagram.png`. This puts each file under `public/` at that
 * path, where Next copies it into `out/`, inside the line's object. The
 * copies are build output: `public/` ignores them, and every run starts by
 * removing the previous run's.
 *
 * Only the lines this build target renders are copied (see
 * `src/lib/build-target.ts`), so a shell carries no line's images.
 */
import * as fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { BUILD_TARGET, rendersLine } from '../src/lib/build-target'
import { DOCUMENTED_SOFTWARE, PREVIEW } from '../src/lib/versions'

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..')
const CONTENT = path.join(WEBSITE_ROOT, 'content', 'docs')
const PUBLIC = path.join(WEBSITE_ROOT, 'public')
/** Where this script records what it copied, so the next run removes exactly that. */
const MANIFEST = path.join(PUBLIC, '.line-images.json')

export const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|svg|webp|avif)$/i

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await filesUnder(entryPath)))
    else if (entry.isFile() && IMAGE_EXTENSIONS.test(entry.name)) found.push(entryPath)
  }
  return found
}

/** The line folders this build renders, relative to `content/docs`. */
function renderedLineFolders(): string[] {
  return DOCUMENTED_SOFTWARE.flatMap((software) =>
    [...software.versions.map((line) => line.version), PREVIEW]
      .filter((version) => rendersLine(software.path, version, BUILD_TARGET))
      .map((version) => `${software.path.slice(1)}/${version}`),
  ).filter((folder) => existsSync(path.join(CONTENT, folder)))
}

async function main(): Promise<void> {
  const previous: string[] = JSON.parse(await fs.readFile(MANIFEST, 'utf-8').catch(() => '[]'))
  for (const relative of previous) await fs.rm(path.join(PUBLIC, relative), { force: true })

  const copied: string[] = []
  for (const folder of renderedLineFolders()) {
    for (const file of await filesUnder(path.join(CONTENT, folder))) {
      const relative = path.relative(CONTENT, file)
      const target = path.join(PUBLIC, relative)
      if (existsSync(target) && !previous.includes(relative)) {
        throw new Error(`public/${relative} exists and was not copied by this script: it would shadow a line's image`)
      }
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.copyFile(file, target)
      copied.push(relative.split(path.sep).join('/'))
    }
  }
  await fs.writeFile(MANIFEST, JSON.stringify(copied, null, 2) + '\n')
  console.log(`Copied ${copied.length} line image(s) to their stable URLs`)
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(error.message)
    process.exit(1)
  })
}

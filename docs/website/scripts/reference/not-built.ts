/**
 * The previews of a built site that have no API reference, because the public
 * surface of their package was not built. Their pages still link to the pages
 * of the reference, so the checks of the links leave those links out. A
 * published line always has its reference: its links are always checked.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { FOLDER } from './publish'

/** How the page that stands in for the reference starts. */
export const NOT_BUILT = 'This preview has no API reference, because the public surface of the package was not built.'

/** The URL of each reference that was not built: `/<collection>/<line>/api`. */
export function notBuiltReferences(out: string): string[] {
  const found: string[] = []
  for (const collection of readdirSync(out, { withFileTypes: true })) {
    if (!collection.isDirectory()) continue
    for (const line of readdirSync(path.join(out, collection.name), { withFileTypes: true })) {
      if (!line.isDirectory()) continue
      const page = path.join(out, collection.name, line.name, `${FOLDER}.md`)
      if (!existsSync(page)) continue
      if (readFileSync(page, 'utf-8').split('\n').some((text) => text.startsWith(NOT_BUILT))) found.push(`/${collection.name}/${line.name}/${FOLDER}`)
    }
  }
  return found
}

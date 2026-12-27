/**
 * The currency marker a page states in its own title, and the release a line's
 * sidebar links to.
 *
 * A page that names its series says whether that series is current —
 * `API Summary — v0.25.x (latest)` — and the SDK's `reference/meta.json`
 * links its `Release Notes` entry to that minor's GitHub release. Both are
 * properties of the line the page belongs to, so they move when the current
 * line changes: the line that stops being current loses the marker, and a new
 * minor's development line names its own release.
 */
import { existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const MARKER = / \(latest\)/

/** `title: … (latest)` without the marker, or `null` when the title carries none. */
export function withoutCurrencyMarker(source: string): string | null {
  const title = /^title:.*$/m.exec(source)
  if (!title || !MARKER.test(title[0])) return null
  return source.replace(title[0], title[0].replace(MARKER, ''))
}

/** Every `.mdx` under `dir`, recursively. */
async function pagesUnder(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const found = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return pagesUnder(full)
      return entry.name.endsWith('.mdx') ? [full] : []
    }),
  )
  return found.flat()
}

/**
 * Removes the currency marker from every page title of a line that is no
 * longer current. A line whose pages name no series is valid and left as is.
 * Returns the pages it rewrote.
 */
export async function dropCurrencyMarkers(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const touched: string[] = []
  for (const page of await pagesUnder(dir)) {
    const rewritten = withoutCurrencyMarker(await fs.readFile(page, 'utf-8'))
    if (rewritten === null) continue
    await fs.writeFile(page, rewritten)
    touched.push(page)
  }
  return touched
}

/**
 * Points a `reference/meta.json` release-notes entry at the GitHub release of
 * `line`'s first version (`sdk-v0.26.0` for `v0.26`), or returns `null` when
 * the file carries no such entry, which is every software but the SDK.
 */
export function retargetReleaseNotes(source: string, tagPrefix: string, line: string): string | null {
  const escaped = tagPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const entry = new RegExp(`(/releases/tag/)${escaped}-v[0-9]+\\.[0-9]+\\.0(\\))`)
  if (!entry.test(source)) return null
  return source.replace(entry, `$1${tagPrefix}-${line}.0$2`)
}

#!/usr/bin/env bun
/**
 * Expand the documentation-line markers of the exported `_redirects`.
 *
 * Usage (after `next build`): bun run scripts/write-line-redirects.ts
 *
 * `next build` copies `public/_redirects` into `out/` as it is, markers
 * included. This rewrites `out/_redirects` with the rules every published and
 * retired line needs, and the aliases of every versioned collection,
 * generated from the versions files (`src/lib/line-redirects.ts`).
 * `public/_redirects` is never modified.
 *
 * With `DOCS_OBJECTS_ORIGIN` set — the object store this site proxies to —
 * every line with an object id is proxied to it. Without it, lines are served
 * from files in this build, which only a preview build (`--preview`) may do:
 * a deployed shell holds no line, so it fails.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { aliasRules, expandLineRedirects, retiredRules } from '../src/lib/line-redirects'
import { DOCUMENTED_SOFTWARE } from '../src/lib/versions'

const OUT_REDIRECTS = path.join(import.meta.dirname, '..', 'out', '_redirects')

const source = await fs.readFile(OUT_REDIRECTS, 'utf-8').catch(() => {
  console.error(`No ${OUT_REDIRECTS}. Run \`next build\` first.`)
  process.exit(1)
})
const origin = process.env.DOCS_OBJECTS_ORIGIN?.trim() || undefined
// A deployed shell holds no published line, so without the store every line
// rule would point at a file this build lacks. Only a preview build, which
// nobody deploys, may go without it.
if (!origin && process.env.DOCS_INCLUDE_PREVIEW !== 'true') {
  console.error('DOCS_OBJECTS_ORIGIN is not set: a deployed shell proxies its published lines to the object store')
  process.exit(1)
}
if (origin && !/^https:\/\/[^/]+/.test(origin)) {
  console.error(`DOCS_OBJECTS_ORIGIN must be an https URL, got '${origin}'`)
  process.exit(1)
}
await fs.writeFile(OUT_REDIRECTS, expandLineRedirects(source, DOCUMENTED_SOFTWARE, origin))
const lines = DOCUMENTED_SOFTWARE.flatMap((software) => software.versions)
const proxied = origin ? lines.filter((line) => line.object).length : 0
console.log(
  `Wrote ${lines.length} published line(s) (${proxied} proxied to their objects), ` +
    `${retiredRules().length / 3} retired line(s) and ${aliasRules().length / 5} collection alias set(s) to out/_redirects`,
)

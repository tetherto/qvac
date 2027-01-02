#!/usr/bin/env bun
/**
 * Expand the documentation-line markers of the exported `_redirects`.
 *
 * Usage (after `next build`): bun run scripts/write-line-redirects.ts
 *
 * `next build` copies `public/_redirects` into `out/` as it is, markers
 * included. This rewrites `out/_redirects` with the rules every published and
 * retired line needs, generated from the versions files
 * (`src/lib/line-redirects.ts`). It also keeps, of the rules that depend on a
 * page, the ones that are true for this build. `public/_redirects` is never modified.
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { existsSync } from 'node:fs'
import { expandBuiltRules, expandLineRedirects, publishedRules, retiredRules } from '../src/lib/line-redirects'

const OUT_REDIRECTS = path.join(import.meta.dirname, '..', 'out', '_redirects')

const source = await fs.readFile(OUT_REDIRECTS, 'utf-8').catch(() => {
  console.error(`No ${OUT_REDIRECTS}. Run \`next build\` first.`)
  process.exit(1)
})
const isBuilt = (url: string) => existsSync(path.join(path.dirname(OUT_REDIRECTS), url, 'index.html'))
await fs.writeFile(OUT_REDIRECTS, expandBuiltRules(expandLineRedirects(source), isBuilt))
console.log(
  `Wrote ${publishedRules().length / 3} published and ${retiredRules().length / 3} retired line(s) to out/_redirects`,
)

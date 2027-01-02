#!/usr/bin/env bun
/**
 * Checks the links of the built site with `@vahor/next-broken-links`.
 *
 * It leaves out the links to the past lines, and the links to the reference of
 * a preview that was built without one (`scripts/reference/not-built.ts`).
 *
 * Usage (after `npm run build`):
 *   bun run scripts/check-links.ts
 */
import { spawnSync } from 'node:child_process'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { notBuiltReferences } from './reference/not-built'

const website = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const missing = notBuiltReferences(path.join(website, 'out'))
for (const url of missing) console.log(`… the links to the pages of ${url} are not checked: the reference is not built`)

const ignored = ['/**/v[0-9]*', ...missing.map((url) => `${url}/*/**`)]
const args = ignored.flatMap((pattern) => ['--ignore', pattern])
const { status } = spawnSync('npx', ['@vahor/next-broken-links', ...args], { cwd: website, stdio: 'inherit' })
process.exit(status ?? 1)

#!/usr/bin/env node
/**
 * Write the shared resource table and the platform policy out as JSON for clients that
 * cannot read TS.
 *
 * `catalog/resource-table.ts` and `catalog/platform-policy.ts` are the sources:
 * they are typed, and the JS consumers apply them directly. The JSON beside each is a
 * build product a non-JS client reads, and a build product that is edited by hand is a
 * second source of truth that drifts -- the exact failure this migration exists to
 * remove. So both are generated here, from the one source, on every build.
 *
 * `--check` fails instead of writing, for a gate that wants to know the committed copies
 * are current without touching the tree.
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
// `pathToFileURL`, not a bare path: Node's ESM loader rejects an absolute
// Windows path because `C:\...` reads as a URL scheme it does not know, and
// the whole `build` fails there before a single test runs.
const load = (relative) => import(pathToFileURL(resolve(here, relative)).href)

// The committed table must not depend on a local-only model.
delete process.env['QVAC_E2E_GLIMMER_MODEL']

const { RESOURCE_TABLE } = await load('../dist/catalog/resource-table.js')
const { PLATFORM_POLICY } = await load('../dist/catalog/platform-policy.js')

// Both artifacts, same rule: one typed source, one generated copy a non-JS client reads.
const artifacts = [
  {
    out: resolve(here, '../catalog/resources/resource-table.json'),
    source: 'catalog/resource-table.ts',
    rendered: `${JSON.stringify(RESOURCE_TABLE, null, 2)}\n`,
    describe: () => `${Object.keys(RESOURCE_TABLE).length} resource keys`
  },
  {
    out: resolve(here, '../catalog/resources/platform-policy.json'),
    source: 'catalog/platform-policy.ts',
    rendered: `${JSON.stringify(PLATFORM_POLICY, null, 2)}\n`,
    describe: () => `${Object.keys(PLATFORM_POLICY).length} platform policies`
  }
]

for (const artifact of artifacts) {
  if (process.argv.includes('--check')) {
    const current = existsSync(artifact.out) ? readFileSync(artifact.out, 'utf8') : ''
    if (current !== artifact.rendered) {
      console.error(`❌ ${artifact.out} is stale.\n   Run: npm run emit:resource-table`)
      process.exit(1)
    }
    console.log(`✅ ${artifact.out.split('/').pop()} matches ${artifact.source}`)
  } else {
    mkdirSync(dirname(artifact.out), { recursive: true })
    writeFileSync(artifact.out, artifact.rendered)
    console.log(`✅ wrote ${artifact.describe()} to ${artifact.out}`)
  }
}

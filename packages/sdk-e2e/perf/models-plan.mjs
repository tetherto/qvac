// Plans the models the probe loads for .github/actions/sdk-e2e-model-cache, from the candidate arm's SDK.
// Usage: node perf/models-plan.mjs --cache-root <models dir, from the workspace> --out plan.json [--dir perf-out]
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import {
  planEntries,
  shortHash
} from '../../../.github/actions/sdk-e2e-model-cache/src/entries.mjs'

const MODELS = ['LLAMA_3_2_1B_INST_Q4_0', 'QWEN3_4B_Q4_K_M', 'GTE_LARGE_FP16']
const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: 'perf-out' },
    'cache-root': { type: 'string' },
    out: { type: 'string' }
  }
})
const arm = join(resolve(args.dir), 'candidate')
const sdk = await import(
  pathToFileURL(createRequire(join(arm, 'package.json')).resolve('@qvac/sdk')).href
)
// The subpath export is import-only, so it is loaded by path.
const { getModelCacheLayout } = await import(
  pathToFileURL(join(arm, 'node_modules/@qvac/inference/dist/model-cache-layout.js')).href
)
// A model the version's registry lacks is left out: the probe skips it too.
const layouts = MODELS.filter((name) => sdk[name]).flatMap((name) => {
  const { registrySource, registryPath } = sdk[name]
  const item = sdk.models.find(
    (m) => m.registrySource === registrySource && m.registryPath === registryPath
  )
  return item ? [{ name, layout: getModelCacheLayout(item, process.platform, shortHash) }] : []
})
const cacheRoot = args['cache-root']
writeFileSync(
  args.out,
  JSON.stringify({
    version: 1,
    cacheRoot,
    entries: planEntries(cacheRoot, layouts),
    unresolved: []
  })
)

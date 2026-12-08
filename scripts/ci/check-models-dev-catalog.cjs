'use strict'

// Compares the friendly model ids published in @qvac/ai-sdk-provider with the QVAC provider on models.dev. The two
// lists are maintained by hand in separate repositories, and an id on one side only either fails to resolve or
// never reaches the model picker.

const { createRequire } = require('node:module')
const { dirname, join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')

const MODELS_DEV_URL = 'https://models.dev/api.json'
const PROVIDER_ID = 'qvac'
const FETCH_ATTEMPTS = 3
const FETCH_TIMEOUT_MS = 30_000
const FETCH_RETRY_DELAY_MS = 5_000

function compareCatalogIds (catalogIds, modelsDevIds) {
  const published = new Set(modelsDevIds)
  const catalog = new Set(catalogIds)
  return {
    missingFromModelsDev: [...catalog].filter((id) => !published.has(id)).sort(),
    missingFromCatalog: [...published].filter((id) => !catalog.has(id)).sort()
  }
}

function formatDrift ({ missingFromModelsDev, missingFromCatalog }) {
  const lines = []
  if (missingFromModelsDev.length) {
    lines.push(`In @qvac/ai-sdk-provider but not on models.dev: ${missingFromModelsDev.join(', ')}`)
  }
  if (missingFromCatalog.length) {
    lines.push(`On models.dev but not in @qvac/ai-sdk-provider: ${missingFromCatalog.join(', ')}`)
  }
  return lines
}

// Resolved from the working directory, so the check reads the package a user would install there. The `./models`
// entry is import-only, so it is located through the manifest instead of `require.resolve`.
async function readCatalogIds (cwd) {
  const requireFromCwd = createRequire(`${cwd}/package.json`)
  const manifestPath = requireFromCwd.resolve('@qvac/ai-sdk-provider/package.json')
  const entry = requireFromCwd(manifestPath).exports?.['./models']?.import
  if (typeof entry !== 'string') throw new Error('@qvac/ai-sdk-provider has no "./models" import entry')
  const { qvacCatalog } = await import(pathToFileURL(join(dirname(manifestPath), entry)).href)
  if (!Array.isArray(qvacCatalog) || !qvacCatalog.length) {
    throw new Error('@qvac/ai-sdk-provider/models exports no qvacCatalog entries')
  }
  return qvacCatalog.map((model) => model.id)
}

// Retried, so one slow or failed response does not fail a run that never compared the lists.
async function fetchJson (url) {
  let lastError
  for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(FETCH_RETRY_DELAY_MS)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`answered ${response.status}`)
      return await response.json()
    } catch (err) {
      lastError = err
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(`${url} could not be read in ${FETCH_ATTEMPTS} attempts: ${reason}`)
}

async function readModelsDevIds (url) {
  const provider = (await fetchJson(url))[PROVIDER_ID]
  if (!provider || typeof provider.models !== 'object' || provider.models === null) {
    throw new Error(`${url} has no "${PROVIDER_ID}" provider`)
  }
  return Object.keys(provider.models)
}

async function main () {
  const catalogIds = await readCatalogIds(process.cwd())
  const modelsDevIds = await readModelsDevIds(MODELS_DEV_URL)
  const drift = formatDrift(compareCatalogIds(catalogIds, modelsDevIds))
  if (drift.length) {
    // A pull request changes neither published list, so its run annotates a difference without failing on it.
    if (process.env.MODELS_DEV_REPORT_ONLY === '1') {
      for (const line of drift) console.log(`::warning title=models.dev catalog::${line}`)
      return
    }
    for (const line of drift) console.error(line)
    process.exit(1)
  }
  console.log(`models.dev lists the same ${catalogIds.length} QVAC model ids as @qvac/ai-sdk-provider`)
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}

module.exports = { compareCatalogIds, formatDrift }

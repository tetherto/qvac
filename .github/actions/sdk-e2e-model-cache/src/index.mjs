import * as cache from '@actions/cache'
import * as core from '@actions/core'
import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  cacheKey,
  cachePaths,
  firstChecksumMismatch,
  isComplete,
  mapWithConcurrency,
  unplannedPaths,
  validatePlan
} from './entries.mjs'

// A13: only main saves. workflow_run and pull_request_target PR builds also run on refs/heads/main, hence the event check.
const TRUSTED_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch', 'merge_group'])
const CONCURRENCY = 4

// A seed waits for a parallel save to finalize; a test leg looks once.
const SEED_LOOKUP_ATTEMPTS = 3
const LOOKUP_DELAY_MS = 20_000

const label = (entry) => entry.models.join(',')
const message = (error) => (error instanceof Error ? error.message : String(error))
const gigabytes = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`

async function exists(entry, attempts = 1) {
  const [paths, key] = [cachePaths(entry), cacheKey(entry)]
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(LOOKUP_DELAY_MS)
    if (await cache.restoreCache(paths, key, [], { lookupOnly: true }, true)) return true
  }
  return false
}

async function restoreEntry(entry, lookupOnly) {
  if (lookupOnly) return exists(entry)
  const key = cacheKey(entry)
  if (!(await cache.restoreCache(cachePaths(entry), key, [], {}, true))) return false
  if (!isComplete(entry)) {
    core.warning(`Restored ${label(entry)} is incomplete; if this repeats: gh cache delete ${key}`)
    return false
  }
  // A test leg restores after pull request code ran on the runner.
  const mismatch = await firstChecksumMismatch(entry)
  if (!mismatch) return true
  core.warning(`Restored ${mismatch} fails its registry checksum; if this repeats: gh cache delete ${key}`)
  for (const file of entry.files) fs.rmSync(file.path, { force: true })
  return false
}

async function restore(plan, lookupOnly) {
  const started = Date.now()
  const hits = await mapWithConcurrency(plan.entries, CONCURRENCY, (entry) =>
    restoreEntry(entry, lookupOnly).catch((error) => {
      core.warning(`Restore of ${label(entry)} failed: ${message(error)}`)
      return false
    })
  )
  const restored = plan.entries.filter((_, index) => hits[index])
  const toDownload = [
    ...plan.entries.filter((_, index) => !hits[index]).flatMap((entry) => entry.models),
    ...plan.unresolved
  ]
  const bytes = restored.reduce((sum, entry) => sum + entry.size, 0)
  core.info(
    `📦 ${restored.length}/${plan.entries.length} model(s) ${lookupOnly ? 'present' : 'restored'} ` +
      `(${gigabytes(bytes)}) in ${Math.round((Date.now() - started) / 1000)}s; ` +
      `${toDownload.length} to download`
  )
  for (const name of toDownload) core.info(`   to download: ${name}`)

  core.setOutput('hits', String(restored.length))
  core.setOutput('complete', String(toDownload.length === 0))
  core.setOutput('missing-models', JSON.stringify(toDownload))
}

async function saveEntry(entry, lookupAttempts) {
  if (await exists(entry)) return 'present'
  if (!isComplete(entry)) {
    core.warning(`Not saving ${label(entry)}: not on disk at ${entry.path}`)
    return 'skipped'
  }
  const mismatch = await firstChecksumMismatch(entry)
  if (mismatch) {
    core.warning(`Not saving ${label(entry)}: ${mismatch} does not match its registry checksum`)
    return 'skipped'
  }
  // On cache service v1, saveCache returns an id even when the upload fails.
  const id = await cache.saveCache(cachePaths(entry), cacheKey(entry), {}, true)
  if (await exists(entry, lookupAttempts)) return id === -1 ? 'present' : 'saved'
  core.warning(`Save of ${label(entry)} under ${cacheKey(entry)} did not create an entry`)
  return 'failed'
}

async function save(plan, failOnError) {
  const event = process.env.GITHUB_EVENT_NAME ?? ''
  const ref = process.env.GITHUB_REF ?? ''
  if (!TRUSTED_EVENTS.has(event) || ref !== 'refs/heads/main') {
    core.warning(`Not saving model cache entries from a ${event || 'unknown'} run on ${ref}`)
    return
  }
  const outcomes = await mapWithConcurrency(plan.entries, CONCURRENCY, (entry) =>
    saveEntry(entry, failOnError ? SEED_LOOKUP_ATTEMPTS : 1).catch((error) => {
      core.warning(`Save of ${label(entry)} failed: ${message(error)}`)
      return 'failed'
    })
  )
  const count = (outcome) => outcomes.filter((value) => value === outcome).length
  core.info(
    `💾 saved ${count('saved')}, already cached ${count('present')}, ` +
      `not saved ${count('skipped')}, failed ${count('failed')}`
  )

  const drift = unplannedPaths(plan)
  if (drift.length > 0) {
    core.warning(
      `The SDK cache holds ${drift.length} item(s) no plan entry covers, so they are downloaded ` +
        'on every run. packages/inference/src/utils/cache/layout.ts may no longer match the ' +
        `loader: ${drift.slice(0, 20).join(', ')}${drift.length > 20 ? ', ...' : ''}`
    )
  }

  const unsaved = count('skipped') + count('failed')
  if (failOnError && unsaved > 0) {
    core.setFailed(`${unsaved} model cache entr(ies) could not be saved`)
  }
}

async function main() {
  const mode = core.getInput('mode', { required: true })
  const planPath = core.getInput('plan', { required: true })
  let plan
  try {
    plan = validatePlan(JSON.parse(fs.readFileSync(planPath, 'utf8')))
  } catch (error) {
    throw new Error(`${planPath}: ${message(error)}`)
  }

  if (mode === 'restore') await restore(plan, core.getBooleanInput('lookup-only'))
  else if (mode === 'save') await save(plan, core.getBooleanInput('fail-on-save-error'))
  else throw new Error(`mode must be restore or save, got "${mode}"`)
}

// A request that timed out leaves its socket open, which would keep Node running after main().
main()
  .catch((error) => core.setFailed(message(error)))
  .finally(() => process.stdout.write('', () => process.exit()))

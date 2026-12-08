#!/usr/bin/env node
'use strict'

// Runs `npm run test:benchmark:rtf` once per entry in
// QVAC_AUDIOGEN_GGML_BENCHMARK_MATRIX_JSON. The entry schema and the
// partial-failure contract are documented in benchmarks/RTF-BENCHMARKS.md.

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { npmCommand } = require('./npm-cli')
const { buildArtifactFileName, sanitizeTag } = require('../test/utils/benchmark-report')
const { ditVariants } = require('../models.js')

const ENV_PREFIX = 'QVAC_AUDIOGEN_GGML_BENCHMARK'
const BENCHMARK_SCRIPT = 'test:benchmark:rtf'
const ARTIFACT_PREFIX = 'rtf-benchmark'

const DEFAULT_DIT_VARIANT = 'turbo-q4'

// ACE-Step renders are minutes long, and the sft variant runs a ~50-step
// schedule on top of that, so the watchdog is deliberately generous. It exists
// only to stop a wedged entry from blocking the matrix forever, because
// spawnSync has no built-in timeout.
const DEFAULT_ENTRY_TIMEOUT_MS = 45 * 60 * 1000

const DEFAULT_MATRIX = [{ ditVariant: DEFAULT_DIT_VARIANT, useGPU: false, backendHint: 'cpu' }]

// Forwarded so a report can be traced back to a workflow run / commit / actor.
const CORRELATION_KEYS = [
  'GITHUB_RUN_ID',
  'GITHUB_RUN_ATTEMPT',
  'GITHUB_SHA',
  'GITHUB_REF_NAME',
  'GITHUB_ACTOR',
  'GITHUB_WORKFLOW',
  'GITHUB_JOB',
  'GITHUB_SERVER_URL',
  'GITHUB_REPOSITORY'
]

// Optional per-entry overrides: matrix key -> env var suffix.
const OPTIONAL_SETTINGS = {
  numWarmup: 'WARMUP_RUNS',
  numRuns: 'RUNS',
  durationS: 'DURATION_S',
  inferenceSteps: 'INFERENCE_STEPS',
  shift: 'SHIFT',
  numThreads: 'NUM_THREADS',
  rtfUpperBound: 'RTF_UPPER_BOUND'
}

function envKey(suffix) {
  return `${ENV_PREFIX}_${suffix}`
}

function getEntryTimeoutMs() {
  const parsed = Number.parseInt(process.env[envKey('ENTRY_TIMEOUT_MS')] || '', 10)
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  return DEFAULT_ENTRY_TIMEOUT_MS
}

function getSpawnOptions(pkgDir, env) {
  return {
    cwd: pkgDir,
    env,
    stdio: 'inherit',
    timeout: getEntryTimeoutMs(),
    killSignal: 'SIGTERM'
  }
}

function parseMatrixConfig() {
  const raw = process.env[envKey('MATRIX_JSON')]
  if (!raw) return DEFAULT_MATRIX

  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${envKey('MATRIX_JSON')} must be a non-empty JSON array`)
  }
  return parsed
}

function normalizeBoolean(value) {
  return value === true || value === 'true' || value === '1'
}

function buildLabel(entry, index) {
  if (entry.label) return String(entry.label)
  const variant = entry.ditVariant || DEFAULT_DIT_VARIANT
  const gpuTag = normalizeBoolean(entry.useGPU) ? 'gpu' : 'cpu'
  return `${index + 1}-${variant}-${gpuTag}`
}

// An entry field wins; otherwise the ambient env value passes through so a
// workflow can set a matrix-wide default without repeating it per entry.
function inherited(entry, entryKey, suffix) {
  if (entry[entryKey] !== undefined) return String(entry[entryKey])
  return process.env[envKey(suffix)] || ''
}

function applyOptionalSettings(env, entry) {
  for (const [entryKey, suffix] of Object.entries(OPTIONAL_SETTINGS)) {
    if (entry[entryKey] !== undefined) env[envKey(suffix)] = String(entry[entryKey])
  }
}

function applyCorrelation(env) {
  for (const key of CORRELATION_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
}

function buildEnv(entry, index) {
  const env = {
    ...process.env,
    [envKey('DIT_VARIANT')]: String(entry.ditVariant || DEFAULT_DIT_VARIANT),
    [envKey('USE_GPU')]: normalizeBoolean(entry.useGPU) ? 'true' : 'false',
    [envKey('LABEL')]: buildLabel(entry, index),
    [envKey('BACKEND')]: inherited(entry, 'backendHint', 'BACKEND'),
    [envKey('DEVICE')]: inherited(entry, 'deviceLabel', 'DEVICE'),
    [envKey('RUNNER')]: inherited(entry, 'runnerLabel', 'RUNNER')
  }

  applyOptionalSettings(env, entry)
  applyCorrelation(env)
  return env
}

function logEntryHeader(env, index, matrixLen) {
  console.log('')
  console.log('='.repeat(70))
  console.log(`Running benchmark entry ${index + 1}/${matrixLen}`)
  console.log(`  ditVariant: ${env[envKey('DIT_VARIANT')]}`)
  console.log(`  useGPU:     ${env[envKey('USE_GPU')]}`)
  console.log(`  backend:    ${env[envKey('BACKEND')] || 'default'}`)
  console.log(`  label:      ${env[envKey('LABEL')]}`)
  console.log('='.repeat(70))
}

function timedOutError(env, index, elapsedMs, reason) {
  return new Error(
    `Benchmark entry ${index + 1} (${env[envKey('LABEL')]}) ${reason} after ${elapsedMs}ms ` +
      `(watchdog timeout ${getEntryTimeoutMs()}ms). ` +
      `Set ${envKey('ENTRY_TIMEOUT_MS')} to override.`
  )
}

function assertEntrySucceeded(result, env, index, elapsedMs) {
  if (result.error && result.error.code === 'ETIMEDOUT') {
    throw timedOutError(env, index, elapsedMs, 'exceeded its watchdog timeout')
  }
  if (result.error) throw result.error
  if (result.signal === 'SIGTERM') {
    throw timedOutError(env, index, elapsedMs, 'was killed by SIGTERM')
  }
  if (result.status !== 0) {
    throw new Error(
      `Benchmark entry ${index + 1} (${env[envKey('LABEL')]}) exited with status ${result.status}`
    )
  }
}

function resultsDir(pkgDir) {
  return path.join(pkgDir, 'benchmarks', 'results')
}

// The variant the benchmark will run, checked against the same list it
// checks: the variant names the result file this runner deletes.
function checkedDitVariant(env, index) {
  const variant = env[envKey('DIT_VARIANT')].toLowerCase()
  const valid = ditVariants()
  if (!valid.includes(variant)) {
    throw new Error(
      `Benchmark entry ${index + 1} (${env[envKey('LABEL')]}) has an invalid ditVariant ` +
        `${JSON.stringify(variant)}. Valid: ${valid.join(', ')}`
    )
  }
  return variant
}

// The file test/utils/benchmark-runner.js writes for this entry.
function resultPathFor(pkgDir, env, index, platformArch = `${process.platform}-${process.arch}`) {
  const settings = {
    ditVariant: checkedDitVariant(env, index),
    useGPU: env[envKey('USE_GPU')] === 'true',
    label: sanitizeTag(env[envKey('LABEL')])
  }
  const dir = resultsDir(pkgDir)
  const resultPath = path.join(dir, buildArtifactFileName(ARTIFACT_PREFIX, platformArch, settings))
  if (path.dirname(resultPath) !== dir) {
    throw new Error(
      `Benchmark entry ${index + 1} (${env[envKey('LABEL')]}) resolves outside ${dir}: ${resultPath}`
    )
  }
  return resultPath
}

// Resolves every entry before any runs: an entry whose variant is invalid
// fails on its own, and two entries that would write the same result file
// (same variant, GPU setting and sanitized label) fail the sweep before it
// starts, since the second entry's cleanup would delete the first's result.
function planMatrix(pkgDir, matrix) {
  const plan = matrix.map((entry, index) => {
    const env = buildEnv(entry, index)
    try {
      return { entry, env, resultPath: resultPathFor(pkgDir, env, index) }
    } catch (err) {
      return { entry, env, error: err }
    }
  })

  const byPath = new Map()
  plan.forEach((item, index) => {
    if (!item.resultPath) return
    const indexes = byPath.get(item.resultPath) || []
    indexes.push(index + 1)
    byPath.set(item.resultPath, indexes)
  })
  const duplicates = [...byPath].filter(([, indexes]) => indexes.length > 1)
  if (duplicates.length > 0) {
    const lines = duplicates.map(
      ([resultPath, indexes]) => `  entries ${indexes.join(', ')} -> ${path.basename(resultPath)}`
    )
    throw new Error(
      'Matrix entries share a result file; give each a distinct label:\n' + lines.join('\n')
    )
  }
  return plan
}

function assertEntryWroteResult(resultPath, env, index) {
  if (fs.existsSync(resultPath)) return
  throw new Error(
    `Benchmark entry ${index + 1} (${env[envKey('LABEL')]}) passed but wrote no ` +
      `result file at ${resultPath}`
  )
}

function runEntry(pkgDir, planned, index, matrixLen) {
  const { env, resultPath, error } = planned
  logEntryHeader(env, index, matrixLen)
  if (error) throw error

  // A result left by an earlier sweep must not pass for this one's.
  fs.rmSync(resultPath, { force: true })

  const startedAt = Date.now()
  const [command, args] = npmCommand(['run', BENCHMARK_SCRIPT])
  const result = spawnSync(command, args, getSpawnOptions(pkgDir, env))
  assertEntrySucceeded(result, env, index, Date.now() - startedAt)
  assertEntryWroteResult(resultPath, env, index)
}

function runMatrix(pkgDir, plan) {
  const failures = []
  for (let i = 0; i < plan.length; i++) {
    try {
      runEntry(pkgDir, plan[i], i, plan.length)
    } catch (err) {
      console.error(`\n[matrix-runner] entry ${i + 1} failed: ${err.message}\n`)
      failures.push({ index: i + 1, entry: plan[i].entry, message: err.message })
    }
  }
  return failures
}

function reportFailures(matrixLen, failures) {
  console.log('')
  console.log(`Completed ${matrixLen - failures.length}/${matrixLen} benchmark configuration(s).`)
  if (failures.length === 0) return
  console.log(`${failures.length} failure(s):`)
  for (const failure of failures) {
    console.log(`  - entry ${failure.index}: ${failure.message}`)
  }
}

// Every entry runs, so the passing entries' results are on disk for the
// artifact upload, and any failed entry then fails the sweep.
function main() {
  const pkgDir = path.resolve(__dirname, '..')
  const matrix = parseMatrixConfig()
  let plan
  try {
    plan = planMatrix(pkgDir, matrix)
  } catch (err) {
    console.error(`[matrix-runner] ${err.message}`)
    return 1
  }
  const failures = runMatrix(pkgDir, plan)
  reportFailures(matrix.length, failures)
  return failures.length === 0 ? 0 : 1
}

if (require.main === module) {
  process.exitCode = main()
}

module.exports = {
  DEFAULT_DIT_VARIANT,
  DEFAULT_MATRIX,
  parseMatrixConfig,
  normalizeBoolean,
  buildLabel,
  buildEnv,
  getEntryTimeoutMs
}

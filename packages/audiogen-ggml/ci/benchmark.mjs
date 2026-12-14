#!/usr/bin/env node
// audiogen's RTF benchmark, as main's desktop test workflow ran it after the tests: a named set from ci/benchmark-matrix.json
// as QVAC_AUDIOGEN_GGML_BENCHMARK_MATRIX_JSON with main's warmup, runs and duration and the job's runner label, then
// scripts/run-rtf-benchmark-matrix.js into benchmarks/results. It fails when any configuration fails or when this
// invocation wrote no result; the results it did write stay on disk for the artifact upload.
//
//   node ci/benchmark.mjs --matrix <set> [--set NAME=value]...

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { environment, run } from './integration.mjs'

const PKG = fileURLToPath(new URL('..', import.meta.url))
const argv = process.argv.slice(2)
const at = argv.indexOf('--matrix')
const sets = JSON.parse(readFileSync(join(PKG, 'ci/benchmark-matrix.json'), 'utf8'))
const matrix = at < 0 ? undefined : sets[argv[at + 1]]
if (!matrix) throw new Error(`--matrix takes one of ${Object.keys(sets).join(', ')}`)
const label = process.env.CI_RUNNER_LABEL
const env = {
  ...(label && {
    QVAC_AUDIOGEN_GGML_BENCHMARK_DEVICE: label,
    QVAC_AUDIOGEN_GGML_BENCHMARK_RUNNER: label
  }),
  ...environment(argv.filter((_, i) => i !== at && i !== at + 1)),
  QVAC_AUDIOGEN_GGML_BENCHMARK_MATRIX_JSON: JSON.stringify(matrix),
  QVAC_AUDIOGEN_GGML_BENCHMARK_WARMUP_RUNS: '1',
  QVAC_AUDIOGEN_GGML_BENCHMARK_RUNS: '3',
  QVAC_AUDIOGEN_GGML_BENCHMARK_DURATION_S: '15'
}
// Whole seconds, so a filesystem that stores coarse modification times still
// counts a result written in the first second.
const startedAt = Math.floor(Date.now() / 1000) * 1000
const status = run('node', ['scripts/run-rtf-benchmark-matrix.js'], env)
const dir = join(PKG, 'benchmarks/results')
const files = existsSync(dir)
  ? readdirSync(dir).filter(
      (f) => /^rtf-benchmark-.*\.json$/.test(f) && statSync(join(dir, f)).mtimeMs >= startedAt
    )
  : []
if (!files.length)
  console.log(
    '::error title=No RTF benchmark output::this run wrote no benchmarks/results/rtf-benchmark-*.json'
  )
else console.log(`RTF benchmark produced ${files.length} result file(s)`)
if (status !== 0)
  console.log(
    '::error title=RTF benchmark configuration failed::one or more benchmark configurations failed; see the log above'
  )
process.exit(status === 0 && files.length ? 0 : 1)

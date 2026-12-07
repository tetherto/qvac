'use strict'

// A benchmark matrix run must fail when any configuration it attempted
// produced no result, while still running every configuration so the ones
// that work write (and upload) their reports.

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  runMatrix,
  snapshotReports,
  reportsWrittenSince,
  SkipEntryError
} = require('../run-rtf-benchmark-matrix.js')

const RUNNER = path.join(__dirname, '..', 'run-rtf-benchmark-matrix.js')

function tempResultsDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-rtf-results-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('runMatrix runs every entry and reports failures and skips', () => {
  const ran = []
  const { failures, skips } = runMatrix([{ id: 'a' }, { id: 'b' }, { id: 'c' }], (entry) => {
    ran.push(entry.id)
    if (entry.id === 'a') throw new Error('backend exploded')
    if (entry.id === 'b') throw new SkipEntryError('Core ML lanes run on darwin only')
  })
  assert.deepEqual(ran, ['a', 'b', 'c'], 'a failure does not stop the remaining entries')
  assert.deepEqual(failures, [{ index: 1, message: 'backend exploded' }])
  assert.deepEqual(skips, [{ index: 2, message: 'Core ML lanes run on darwin only' }])
})

test('reportsWrittenSince counts new and rewritten reports only', (t) => {
  const dir = tempResultsDir(t)
  const old = path.join(dir, 'rtf-benchmark-linux-old.json')
  const rewritten = path.join(dir, 'rtf-benchmark-linux-rewritten.json')
  fs.writeFileSync(old, '{}')
  fs.writeFileSync(rewritten, '{}')
  fs.writeFileSync(path.join(dir, 'unrelated.json'), '{}')
  const past = new Date(Date.now() - 60_000)
  fs.utimesSync(old, past, past)
  fs.utimesSync(rewritten, past, past)

  const before = snapshotReports(dir)
  assert.deepEqual([...before.keys()].sort(), [
    'rtf-benchmark-linux-old.json',
    'rtf-benchmark-linux-rewritten.json'
  ])
  assert.deepEqual(reportsWrittenSince(before, dir), [], 'nothing written yet')

  fs.writeFileSync(rewritten, '{"rtf":0.1}')
  fs.writeFileSync(path.join(dir, 'rtf-benchmark-linux-new.json'), '{}')
  assert.deepEqual(reportsWrittenSince(before, dir).sort(), [
    'rtf-benchmark-linux-new.json',
    'rtf-benchmark-linux-rewritten.json'
  ])
})

test('snapshotReports of a missing results directory is empty', () => {
  assert.equal(snapshotReports(path.join(os.tmpdir(), 'asr-rtf-results-absent')).size, 0)
})

test('the runner exits non-zero when a configuration fails', () => {
  // An unknown engine fails its entry before any benchmark is spawned.
  const result = spawnSync(process.execPath, [RUNNER], {
    env: {
      ...process.env,
      QVAC_ASR_GGML_BENCHMARK_MATRIX_JSON: JSON.stringify([{ engine: 'not-an-engine' }])
    },
    encoding: 'utf8'
  })
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stdout, /1 failure\(s\)/)
})

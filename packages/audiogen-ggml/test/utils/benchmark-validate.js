'use strict'

const { backendIdToName } = require('./benchmark-report')

// Silence floors, as in test/integration/gpu-smoke.test.js: a real render
// measures rms ~0.08-0.14 and a peak near the 0.9 the addon normalizes to, and
// a miscomputing kernel tends to produce an all-zero or near-zero buffer.
const MIN_PEAK = 0.1
const MIN_RMS = 0.005

// The LM quantizes the request into whole audio codes, so a render lands near
// the requested length rather than on it (6 s -> ~5.6 s).
const MIN_DURATION_RATIO = 0.5
const MAX_DURATION_RATIO = 1.5

class BenchmarkResultError extends Error {
  constructor(failures) {
    super(`benchmark result is not usable: ${failures.join('; ')}`)
    this.name = 'BenchmarkResultError'
    this.failures = failures
  }
}

function isPositiveFinite(value) {
  return Number.isFinite(value) && value > 0
}

function checkRunCount(settings, runs) {
  const expected = settings.numRuns
  const actual = runs.length
  return {
    ok: actual === expected,
    message: `completed ${expected} measured run(s), got ${actual}`
  }
}

function checkMeanRtf(summary) {
  const mean = summary.rtf && summary.rtf.mean
  return {
    ok: isPositiveFinite(mean),
    message: `mean RTF is positive and finite, got ${mean}`
  }
}

function checkRenderedAudio(runs) {
  const silent = runs.filter((run) => !isPositiveFinite(run.sampleCount)).length
  return {
    ok: silent === 0,
    message: `every run rendered audio, ${silent} run(s) rendered none`
  }
}

function checkAudioEnergy(runs) {
  const quiet = runs.filter((run) => !(run.peak > MIN_PEAK && run.rms > MIN_RMS)).length
  return {
    ok: quiet === 0,
    message:
      `every run's audio carries energy (peak > ${MIN_PEAK}, rms > ${MIN_RMS}), ` +
      `${quiet} run(s) were silent`
  }
}

// A requested duration of 0 lets the LM pick the length, so only a positive
// request bounds the render.
function checkRenderedDuration(settings, runs) {
  const requestedMs = settings.durationS * 1000
  if (!isPositiveFinite(requestedMs)) return null
  const minMs = requestedMs * MIN_DURATION_RATIO
  const maxMs = requestedMs * MAX_DURATION_RATIO
  const off = runs.filter((run) => !(run.audioDurationMs >= minMs && run.audioDurationMs <= maxMs))
  return {
    ok: off.length === 0,
    message:
      `every run rendered ${minMs}-${maxMs} ms of the requested ${requestedMs} ms, ` +
      `${off.length} run(s) did not`
  }
}

// The backend a row asked for: the CPU without useGPU, the hinted backend with
// one, or any GPU when the row names none.
function expectedBackend(settings) {
  if (!settings.useGPU) return 'cpu'
  return String(settings.backendHint || '').toLowerCase()
}

// Every run must report the backend it executed on and match the request: a
// GPU row that fell back to the CPU, or ran on another GPU backend, measured
// something else.
function checkBackend(settings, runs) {
  const expected = expectedBackend(settings)
  const observed = runs.map((run) => backendIdToName(run.backendId))
  const matches = (name) => (expected ? name === expected : name !== '' && name !== 'cpu')
  const wrong = observed.filter((name) => !matches(name)).length
  const seen = [...new Set(observed.map((name) => name || 'unreported'))].join(', ')
  return {
    ok: wrong === 0,
    message:
      `every run executed on ${expected || 'a GPU backend'}, ` +
      `${wrong} run(s) did not (observed: ${seen || 'none'})`
  }
}

function checkPeakMemory(summary) {
  const peak = summary.memory && summary.memory.peakRssMb
  return {
    ok: isPositiveFinite(peak),
    message: `peak RSS is positive, got ${peak}`
  }
}

function checkMemoryOrdering(summary) {
  const memory = summary.memory || {}
  return {
    ok: memory.peakRssMb >= memory.avgRssMb,
    message: `peak RSS ${memory.peakRssMb} is at least average RSS ${memory.avgRssMb}`
  }
}

function checkUpperBound(settings, summary) {
  const bound = settings.rtfUpperBound
  if (bound === null || bound === undefined) return null
  const mean = summary.rtf && summary.rtf.mean
  return {
    ok: isPositiveFinite(mean) && mean <= bound,
    message: `mean RTF ${mean} is within the ${bound} upper bound`
  }
}

// Ordered so the most fundamental failure is reported first.
function evaluateBenchmarkResult({ settings, summary, runs }) {
  return [
    checkRunCount(settings, runs),
    checkMeanRtf(summary),
    checkRenderedAudio(runs),
    checkAudioEnergy(runs),
    checkRenderedDuration(settings, runs),
    checkBackend(settings, runs),
    checkPeakMemory(summary),
    checkMemoryOrdering(summary),
    checkUpperBound(settings, summary)
  ].filter(Boolean)
}

function failedChecks(checks) {
  return checks.filter((check) => !check.ok).map((check) => check.message)
}

// Both harnesses call this before emitting anything, so an unusable measurement
// never reaches an artifact, a log record or a green mobile test.
function assertBenchmarkResult(input) {
  const failures = failedChecks(evaluateBenchmarkResult(input))
  if (failures.length > 0) throw new BenchmarkResultError(failures)
}

module.exports = {
  MIN_PEAK,
  MIN_RMS,
  BenchmarkResultError,
  expectedBackend,
  evaluateBenchmarkResult,
  failedChecks,
  assertBenchmarkResult
}

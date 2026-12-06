'use strict'

const test = require('brittle')
const {
  BenchmarkResultError,
  evaluateBenchmarkResult,
  expectedBackend,
  failedChecks,
  assertBenchmarkResult
} = require('../utils/benchmark-validate')

// backendId codes, as AudiogenStats reports them.
const CPU = 0
const METAL = 1
const CUDA = 2
const VULKAN = 3

// One measured run of a 15 s CPU request that rendered real audio.
function goodRun(overrides = {}) {
  return {
    sampleCount: 1382400,
    peak: 0.9,
    rms: 0.11,
    audioDurationMs: 14400,
    backendId: CPU,
    ...overrides
  }
}

function validInput(overrides = {}) {
  return {
    settings: {
      numRuns: 2,
      durationS: 15,
      useGPU: false,
      rtfUpperBound: null,
      ...(overrides.settings || {})
    },
    summary: {
      rtf: { mean: 0.8 },
      memory: { avgRssMb: 900, peakRssMb: 1200 },
      ...(overrides.summary || {})
    },
    runs: overrides.runs || [goodRun(), goodRun()]
  }
}

test('a healthy result passes every check', (t) => {
  const checks = evaluateBenchmarkResult(validInput())
  t.is(failedChecks(checks).length, 0, 'no failures')
  t.execution(() => assertBenchmarkResult(validInput()), 'does not throw')
})

test('a short run count fails', (t) => {
  const input = validInput({ runs: [goodRun()] })
  t.is(failedChecks(evaluateBenchmarkResult(input)).length, 1, 'one failure')
  t.exception(() => assertBenchmarkResult(input), /completed 2 measured run\(s\), got 1/)
})

test('a non-positive or non-finite mean RTF fails', (t) => {
  for (const mean of [0, -1, NaN, null, undefined]) {
    const input = validInput({ summary: { rtf: { mean } } })
    t.exception(
      () => assertBenchmarkResult(input),
      /mean RTF is positive and finite/,
      `mean=${mean}`
    )
  }
})

test('a run that rendered no audio fails', (t) => {
  const input = validInput({ runs: [goodRun(), goodRun({ sampleCount: 0 })] })
  t.exception(() => assertBenchmarkResult(input), /1 run\(s\) rendered none/)
})

test('non-positive peak RSS fails', (t) => {
  const input = validInput({
    summary: { rtf: { mean: 0.8 }, memory: { avgRssMb: 0, peakRssMb: 0 } }
  })
  t.exception(() => assertBenchmarkResult(input), /peak RSS is positive/)
})

test('peak RSS below average RSS fails', (t) => {
  const input = validInput({
    summary: { rtf: { mean: 0.8 }, memory: { avgRssMb: 1500, peakRssMb: 1200 } }
  })
  t.exception(() => assertBenchmarkResult(input), /at least average RSS/)
})

test('the upper bound is only checked when set', (t) => {
  const unset = validInput({ settings: { rtfUpperBound: null } })
  t.is(evaluateBenchmarkResult(unset).length, 8, 'bound check omitted when unset')

  const set = validInput({ settings: { rtfUpperBound: 2 } })
  t.is(evaluateBenchmarkResult(set).length, 9, 'bound check present when set')
})

test('exceeding the upper bound fails', (t) => {
  const input = validInput({
    settings: { rtfUpperBound: 0.5 },
    summary: { rtf: { mean: 3.25 }, memory: { avgRssMb: 900, peakRssMb: 1200 } }
  })
  t.exception(() => assertBenchmarkResult(input), /mean RTF 3.25 is within the 0.5 upper bound/)
})

test('meeting the upper bound exactly passes', (t) => {
  const input = validInput({
    settings: { rtfUpperBound: 0.8 },
    summary: { rtf: { mean: 0.8 }, memory: { avgRssMb: 900, peakRssMb: 1200 } }
  })
  t.execution(() => assertBenchmarkResult(input), 'boundary is inclusive')
})

test('the error collects every failure', (t) => {
  const input = validInput({
    settings: { numRuns: 3, rtfUpperBound: 0.1 },
    summary: { rtf: { mean: 5 }, memory: { avgRssMb: 900, peakRssMb: 0 } },
    runs: [goodRun({ sampleCount: 0, peak: 0, rms: 0, audioDurationMs: 0 })]
  })
  try {
    assertBenchmarkResult(input)
    t.fail('should have thrown')
  } catch (err) {
    t.ok(err instanceof BenchmarkResultError, 'is a BenchmarkResultError')
    t.is(err.failures.length, 7, 'reports all seven failures')
  }
})

test('one silent sample on the CPU for a GPU request fails every audio check', (t) => {
  const input = validInput({
    settings: { numRuns: 1, useGPU: true, backendHint: 'vulkan' },
    runs: [goodRun({ sampleCount: 1, peak: 0, rms: 0, audioDurationMs: 0.01, backendId: CPU })]
  })
  const failures = failedChecks(evaluateBenchmarkResult(input))
  t.ok(
    failures.some((f) => /1 run\(s\) were silent/.test(f)),
    'silent audio fails'
  )
  t.ok(
    failures.some((f) => /7500-22500 ms of the requested 15000 ms/.test(f)),
    'length fails'
  )
  t.ok(failures.some((f) => /executed on vulkan, 1 run\(s\) did not \(observed: cpu\)/.test(f)))
})

test('a quiet run fails the energy check', (t) => {
  for (const run of [goodRun({ peak: 0.05 }), goodRun({ rms: 0.001 }), goodRun({ peak: NaN })]) {
    const input = validInput({ runs: [goodRun(), run] })
    t.exception(() => assertBenchmarkResult(input), /1 run\(s\) were silent/)
  }
})

test('a truncated or runaway render fails the length check', (t) => {
  for (const audioDurationMs of [7499, 22501, undefined]) {
    const input = validInput({ runs: [goodRun(), goodRun({ audioDurationMs })] })
    t.exception(
      () => assertBenchmarkResult(input),
      /1 run\(s\) did not/,
      `audioDurationMs=${audioDurationMs}`
    )
  }
  const edges = validInput({
    runs: [goodRun({ audioDurationMs: 7500 }), goodRun({ audioDurationMs: 22500 })]
  })
  t.execution(() => assertBenchmarkResult(edges), 'the bounds are inclusive')
})

test('a duration left to the LM is not bounded', (t) => {
  const input = validInput({
    settings: { durationS: 0 },
    runs: [goodRun({ audioDurationMs: 120000 }), goodRun({ audioDurationMs: 120000 })]
  })
  t.execution(() => assertBenchmarkResult(input))
})

test('a run must execute on the backend its row requested', (t) => {
  const gpu = (backendHint, backendId) =>
    validInput({
      settings: { useGPU: true, backendHint },
      runs: [goodRun({ backendId: VULKAN }), goodRun({ backendId })]
    })
  t.execution(() => assertBenchmarkResult(gpu('vulkan', VULKAN)), 'vulkan on vulkan')
  t.exception(() => assertBenchmarkResult(gpu('vulkan', CUDA)), /observed: vulkan, cuda/)
  t.exception(() => assertBenchmarkResult(gpu('vulkan', CPU)), /observed: vulkan, cpu/)
  t.exception(() => assertBenchmarkResult(gpu('vulkan', null)), /observed: vulkan, unreported/)

  const anyGpu = (backendId) =>
    validInput({
      settings: { useGPU: true },
      runs: [goodRun({ backendId: METAL }), goodRun({ backendId })]
    })
  t.execution(() => assertBenchmarkResult(anyGpu(METAL)), 'any GPU without a hint')
  t.exception(() => assertBenchmarkResult(anyGpu(CPU)), /executed on a GPU backend/)

  const cpu = validInput({ runs: [goodRun(), goodRun({ backendId: METAL })] })
  t.exception(() => assertBenchmarkResult(cpu), /executed on cpu, 1 run\(s\) did not/)
})

test('expectedBackend reads the row', (t) => {
  t.is(expectedBackend({ useGPU: false, backendHint: 'vulkan' }), 'cpu')
  t.is(expectedBackend({ useGPU: true, backendHint: 'Vulkan' }), 'vulkan')
  t.is(expectedBackend({ useGPU: true, backendHint: '' }), '')
})

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const groups = require('../../test/mobile/test-groups.json')
const integrationAutoPath = path.resolve(__dirname, '../../test/mobile/integration.auto.cjs')

const EXPECTED_GROUPS = [
  'chatterbox',
  'chatterbox-mtl',
  'supertonic',
  'supertonic-mtl',
  'supertonic3',
  'parler',
  'lavasr',
  'cosyvoice3',
  'cross-model-compatibility'
]

const EXPECTED_ASSIGNMENTS = {
  chatterbox: ['runAddonTest', 'runChatterboxKvCacheGpuTest', 'runChatterboxSpeedTest'],
  'chatterbox-mtl': ['runChatterboxMtlTest'],
  supertonic: ['runSupertonicTest', 'runFitTest'],
  'supertonic-mtl': ['runSupertonicMtlTest'],
  supertonic3: ['runSupertonic3QuantTest'],
  parler: ['runParlerTest'],
  lavasr: ['runLavasrEnhancerTest'],
  cosyvoice3: ['runCosyvoice3LavasrTest', 'runCosyvoice3Test'],
  'cross-model-compatibility': [
    'runMultipleRunsTest',
    'runGpuSmokeTest',
    'runOutputSampleRateTest',
    'runVoiceControlsTest',
    // Fit validation runs without the desktop-only inference model fixtures.
    'runMossFitTest',
    'runMossSfxFitTest',
    // Model-free: native option parsing and the Pocket fitter's validation.
    'runNativeOptionsTest'
  ]
}

const EXCLUDED_RUNNERS = [
  'runParlerWerTest',
  'runRtfBenchmarkTest',
  'runStreamingBenchmarkTest',
  // Desktop-scoped engines/features whose models are not in the mobile
  // manifest: Audio8 (surfaced when integration.auto.cjs was regenerated -
  // the checked-in file predated audio8.test.js), MOSS (an 8B backbone),
  // MOSS-SoundEffect (a desktop diffusion model), MOSS-Speech (a 9B model) and
  // CosyVoice3 cloning (the s3tok/campplus add-on GGUFs ship for desktop only).
  // Pocket uses a standalone worklet and local converted bundles.
  'runPocketIntegrationTest',
  'runAudio8Test',
  'runAudio8StreamingTest',
  'runMossTest',
  'runMossSfxTest',
  'runMossSpeechTest',
  'runCosyvoice3CloneTest',
  'runFabricControlsTest'
]

function sorted(values) {
  return [...values].sort()
}

function platformRunners(platform) {
  return Object.values(groups[platform]).flat()
}

function duplicateRunners(runners) {
  return runners.filter((runner, index) => runners.indexOf(runner) !== index)
}

function generatedRunners() {
  const content = fs.readFileSync(integrationAutoPath, 'utf8')
  return Array.from(
    content.matchAll(/^async function (run[A-Za-z0-9]+)\s*\(/gm),
    (match) => match[1]
  )
}

function generatedFunctionalRunners() {
  return generatedRunners().filter((runner) => !EXCLUDED_RUNNERS.includes(runner))
}

test('functional mobile groups have the approved model-family shards', () => {
  assert.deepEqual(Object.keys(groups.ios), EXPECTED_GROUPS)
  assert.deepEqual(Object.keys(groups.android), EXPECTED_GROUPS)
  assert.deepEqual(groups.ios, EXPECTED_ASSIGNMENTS)
  assert.deepEqual(groups.android, EXPECTED_ASSIGNMENTS)
})

test('every intended functional runner appears exactly once per platform', () => {
  const iosRunners = platformRunners('ios')
  const androidRunners = platformRunners('android')
  const expectedRunners = generatedFunctionalRunners()

  assert.deepEqual(sorted(iosRunners), sorted(expectedRunners))
  assert.deepEqual(sorted(androidRunners), sorted(expectedRunners))
  assert.deepEqual(duplicateRunners(iosRunners), [])
  assert.deepEqual(duplicateRunners(androidRunners), [])
})

test('test-groups.json lists every approved exclusion with its reason', () => {
  assert.deepEqual(sorted(Object.keys(groups.excluded)), sorted(EXCLUDED_RUNNERS))
  for (const [runner, reason] of Object.entries(groups.excluded)) {
    assert.ok(typeof reason === 'string' && reason.length > 0, `${runner} needs a reason`)
  }
})

test('excluded and benchmark runners do not enter functional shards', () => {
  const functionalRunners = platformRunners('ios').concat(platformRunners('android'))

  assert.deepEqual(
    sorted(generatedRunners().filter((runner) => EXCLUDED_RUNNERS.includes(runner))),
    sorted(EXCLUDED_RUNNERS)
  )
  assert.deepEqual(
    functionalRunners.filter((runner) => EXCLUDED_RUNNERS.includes(runner)),
    []
  )
})

// The mobile harness concatenates these files into backend/backend.cjs.
// Parent-relative requires would then resolve outside the packaged addon.
test('mobile runner sources can be relocated into the harness backend', () => {
  const mobileDir = path.dirname(integrationAutoPath)
  for (const name of fs.readdirSync(mobileDir).filter((name) => name.endsWith('.cjs'))) {
    const source = fs.readFileSync(path.join(mobileDir, name), 'utf8')
    assert.doesNotMatch(source, /require\s*\(\s*['"]\.\.\//, name)
  }
})

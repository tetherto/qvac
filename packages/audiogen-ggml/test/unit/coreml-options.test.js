'use strict'

const test = require('brittle')
const { AudioGen, ERR_CODES, QvacErrorAudioGen, assessFit } = require('../../index.js')
const { resolveCoremlOptions } = require('../../lib/coreml.js')

const CACHE_DIR = '/cache/coreml'

function acestep(config = {}) {
  return new AudioGen({ files: { modelDir: '/models/acestep' }, config })
}

function minimax(config = {}) {
  return new AudioGen({ engine: 'minimax', files: { modelDir: '/models/minimax' }, config })
}

function coremlOf(config) {
  return acestep(config)._configuration.coreml
}

function invalidInput(t, fn, pattern) {
  try {
    fn()
    t.fail('expected an invalid-input error')
  } catch (error) {
    t.ok(error instanceof QvacErrorAudioGen, 'a QvacErrorAudioGen')
    t.is(error.code, ERR_CODES.INVALID_INPUT)
    t.ok(pattern.test(error.message), `${error.message} matches ${pattern}`)
  }
}

test('without useCoreML the decoder generates nothing and a prebuilt sidecar is waited for', (t) => {
  t.alike(coremlOf({}), { generate: 'never', wait: 'call' })
  t.alike(coremlOf({ useCoreML: false }), { generate: 'never', wait: 'call' })
  t.alike(
    coremlOf({ coremlCacheDir: CACHE_DIR }),
    { generate: 'never', wait: 'call', cacheDir: CACHE_DIR },
    'a cache directory alone keeps the warm hints of a prebuilt sidecar'
  )
  t.alike(
    coremlOf({ coreml: { wait: 'none', use: 'require' } }),
    { generate: 'never', wait: 'none', use: 'require' },
    'explicit coreml fields win'
  )
})

test('useCoreML generates into coremlCacheDir in the background', (t) => {
  t.alike(coremlOf({ useCoreML: true, coremlCacheDir: CACHE_DIR }), {
    generate: 'background',
    cacheDir: CACHE_DIR
  })
  t.alike(
    coremlOf({ useCoreML: true, coremlCacheDir: CACHE_DIR, coreml: { generate: 'never' } }),
    { generate: 'never', cacheDir: CACHE_DIR },
    'coreml.generate never keeps prebuilt sidecars only'
  )
})

test('every advanced coreml field reaches the native configuration', (t) => {
  const coreml = {
    use: 'require',
    generate: 'background',
    wait: 'construct',
    prewarm: 'all',
    computeUnits: 'cpu_and_ane',
    strictWaitMs: 0,
    memoryBudgetBytes: 8 * 1024 * 1024 * 1024,
    memoryDegrade: true
  }
  t.alike(coremlOf({ useCoreML: true, coremlCacheDir: CACHE_DIR, coreml }), {
    ...coreml,
    cacheDir: CACHE_DIR
  })
  for (const use of ['auto', 'off', 'require']) {
    t.is(coremlOf({ coreml: { use } }).use, use)
  }
  for (const wait of ['none', 'construct', 'call']) {
    t.is(coremlOf({ coreml: { wait } }).wait, wait)
  }
  for (const prewarm of ['none', 'minimal', 'predicted', 'all']) {
    t.is(coremlOf({ coreml: { prewarm } }).prewarm, prewarm)
  }
  for (const computeUnits of ['all', 'cpu_and_ane', 'cpu_and_gpu', 'cpu_only']) {
    t.is(coremlOf({ coreml: { computeUnits } }).computeUnits, computeUnits)
  }
})

test('contradictory or incomplete Core ML options are rejected before loading', (t) => {
  invalidInput(t, () => acestep({ useCoreML: true }), /useCoreML requires coremlCacheDir/)
  invalidInput(
    t,
    () => acestep({ useCoreML: true, coremlCacheDir: CACHE_DIR, coreml: { use: 'off' } }),
    /contradicts useCoreML/
  )
  invalidInput(
    t,
    () => acestep({ coreml: { generate: 'background' } }),
    /'background' requires useCoreML: true/
  )
  invalidInput(
    t,
    () =>
      acestep({ useCoreML: false, coremlCacheDir: CACHE_DIR, coreml: { generate: 'background' } }),
    /'background' requires useCoreML: true/
  )
  invalidInput(
    t,
    () => acestep({ coreml: { memoryDegrade: true } }),
    /memoryDegrade requires coreml.memoryBudgetBytes/
  )
})

test('Core ML option types and ranges are validated', (t) => {
  const cases = [
    [{ useCoreML: 'yes' }, /useCoreML must be a boolean/],
    [{ useCoreML: 1 }, /useCoreML must be a boolean/],
    [{ coremlCacheDir: '' }, /coremlCacheDir must be a non-empty string/],
    [{ coremlCacheDir: '/cache/\0coreml' }, /coremlCacheDir must be a non-empty string/],
    [{ coremlCacheDir: 7 }, /coremlCacheDir must be a non-empty string/],
    [{ coreml: null }, /coreml must be an object/],
    [{ coreml: 'all' }, /coreml must be an object/],
    [{ coreml: [] }, /coreml must be an object/],
    [{ coreml: { units: 'all' } }, /coreml.units is not a Core ML option/],
    [{ coreml: { use: 'automatic' } }, /coreml.use must be one of auto, off, require/],
    [{ coreml: { generate: 'always' } }, /coreml.generate must be one of never, background/],
    [{ coreml: { wait: 'forever' } }, /coreml.wait must be one of none, construct, call/],
    [{ coreml: { prewarm: 'some' } }, /coreml.prewarm must be one of/],
    [{ coreml: { computeUnits: 'CPU_AND_NE' } }, /coreml.computeUnits must be one of/],
    [{ coreml: { strictWaitMs: -1 } }, /coreml.strictWaitMs must be a safe integer of at least 0/],
    [{ coreml: { strictWaitMs: 1.5 } }, /coreml.strictWaitMs must be a safe integer/],
    [{ coreml: { strictWaitMs: '10' } }, /coreml.strictWaitMs must be a safe integer/],
    [
      { coreml: { memoryBudgetBytes: 0 } },
      /coreml.memoryBudgetBytes must be a safe integer of at least 1/
    ],
    [{ coreml: { memoryBudgetBytes: 2 ** 53 } }, /coreml.memoryBudgetBytes must be a safe integer/],
    [
      { coreml: { memoryBudgetBytes: 1, memoryDegrade: 'yes' } },
      /coreml.memoryDegrade must be a boolean/
    ]
  ]
  for (const [config, pattern] of cases) {
    invalidInput(t, () => acestep(config), pattern)
  }
})

test('MiniMax keeps its own Core ML keys and rejects the ACE-Step ones', (t) => {
  for (const config of [
    { useCoreML: true, coremlCacheDir: CACHE_DIR },
    { useCoreML: false },
    { coremlCacheDir: CACHE_DIR },
    { coreml: {} }
  ]) {
    invalidInput(t, () => minimax(config), /are ACE-Step options/)
  }
  const configuration = minimax({
    coremlConditionerPath: '/models/conditioner.mlmodelc'
  })._configuration
  t.is(configuration.coreml, undefined, 'MiniMax sends no ACE-Step Core ML object')
  t.is(configuration.coremlConditionerPath, '/models/conditioner.mlmodelc')
})

test('the load forwards the resolved options to the native configuration', async (t) => {
  const gen = acestep({ useCoreML: true, coremlCacheDir: CACHE_DIR, coreml: { wait: 'none' } })
  let received
  gen._createAddon = (configuration) => {
    received = configuration
    return { activate: () => Promise.resolve(), destroyInstance: () => Promise.resolve() }
  }
  t.teardown(() => gen.destroy())
  await gen.load()
  t.alike(received.coreml, { generate: 'background', wait: 'none', cacheDir: CACHE_DIR })
})

test('run stats carry the VAE backend and the pending flag of that run', async (t) => {
  let native = { vaeBackend: 'coreml-all', coremlPending: false }
  const gen = acestep()
  gen.addon = {
    runJob() {
      gen._addonOutputCallback(
        null,
        null,
        { outputArray: new Int16Array([1, 2]), sampleRate: 48000, channels: 2, ...native },
        null
      )
      gen._addonOutputCallback(null, null, { totalTimeMs: 1 }, null)
      return Promise.resolve(true)
    },
    cancel: () => Promise.resolve(),
    destroyInstance: () => Promise.resolve()
  }

  const first = await (await gen.run('synth pop')).await()
  t.is(first.vaeBackend, 'coreml-all')
  t.is(first.coremlPending, false)

  native = { vaeBackend: 'ggml', coremlPending: true }
  const second = await (await gen.run('synth pop')).await()
  t.is(second.vaeBackend, 'ggml')
  t.is(second.coremlPending, true, 'a decode that fell back while the sidecar loaded')

  native = {}
  const third = await (await gen.run('synth pop')).await()
  t.is(third.vaeBackend, undefined, 'no stale backend from the previous run')
  t.is(third.coremlPending, undefined)
})

test('getCoremlStatus and getCoremlConstruction parse the native JSON', async (t) => {
  const status = {
    schema: 1,
    engine: 'acestep',
    cache_dir: CACHE_DIR,
    generation: { supported: true, reason: null },
    stages: []
  }
  const construction = {
    group: 'construction',
    success: true,
    nothing_to_prepare: true,
    slots: [],
    skipped_route_none: []
  }
  let loaded = true
  const gen = acestep()
  gen.addon = {
    coremlStatus: () => Promise.resolve(loaded ? JSON.stringify(status) : ''),
    coremlConstruction: () => Promise.resolve(loaded ? JSON.stringify(construction) : ''),
    cancel: () => Promise.resolve(),
    destroyInstance: () => Promise.resolve()
  }
  t.alike(await gen.getCoremlStatus(), status)
  t.alike(await gen.getCoremlConstruction(), construction)
  loaded = false
  t.is(await gen.getCoremlStatus(), null, 'no engine: null')
  t.is(await gen.getCoremlConstruction(), null)

  await gen.unload()
  await t.exception(() => gen.getCoremlStatus(), /not loaded/i, 'nothing loaded: rejects')

  const mm = minimax()
  t.is(await mm.getCoremlStatus(), null, 'MiniMax has no ACE-Step Core ML status')
  t.is(await mm.getCoremlConstruction(), null)
})

test('assessFit rejects invalid or misplaced Core ML keys before projecting', async (t) => {
  const error = await assessFit({ modelsDir: '/models/acestep', useCoreML: true }).catch((e) => e)
  t.ok(error instanceof QvacErrorAudioGen, 'a QvacErrorAudioGen')
  t.is(error.code, ERR_CODES.INVALID_INPUT)
  await t.exception(
    () => assessFit({ modelsDir: '/models/acestep', useCoreML: true }),
    /assessFit: useCoreML requires coremlCacheDir/
  )
  await t.exception(
    () => assessFit({ modelsDir: '/models/acestep', coreml: { wait: 'never' } }),
    /assessFit: coreml.wait must be one of/
  )
  await t.exception(
    () => assessFit({ engine: 'minimax', modelsDir: '/models/minimax', useCoreML: false }),
    /assessFit: useCoreML, coremlCacheDir, coreml are ACE-Step options/
  )
})

test('resolveCoremlOptions is the one resolution a load and its fit share', (t) => {
  t.alike(resolveCoremlOptions({}), { generate: 'never', wait: 'call' })
  t.alike(resolveCoremlOptions({ useCoreML: true, coremlCacheDir: CACHE_DIR }), {
    generate: 'background',
    cacheDir: CACHE_DIR
  })
  t.exception.all(() => resolveCoremlOptions({ useCoreML: true }), TypeError)
})

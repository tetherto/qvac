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

// The resolved keys the native configuration carries.
const NATIVE_KEYS = [
  'coremlUse',
  'coremlGenerate',
  'coremlWait',
  'coremlPrewarm',
  'coremlCache',
  'coremlComputeUnits',
  'coremlStrictWaitMs',
  'coremlMemoryBudgetBytes',
  'coremlMemoryDegrade'
]

function pickNative(configuration) {
  const picked = {}
  for (const key of NATIVE_KEYS) {
    if (configuration[key] !== undefined) picked[key] = configuration[key]
  }
  return picked
}

function coremlOf(config) {
  return pickNative(acestep(config)._configuration)
}

function invalidInput(t, fn, pattern, label = `matches ${pattern}`) {
  try {
    fn()
    t.fail(`expected an invalid-input error: ${label}`)
  } catch (error) {
    t.ok(error instanceof QvacErrorAudioGen, 'a QvacErrorAudioGen')
    t.is(error.code, ERR_CODES.INVALID_INPUT)
    t.ok(pattern.test(error.message), `${label}: ${error.message}`)
  }
}

test('unset coreml generates nothing and a prebuilt sidecar is waited for', (t) => {
  t.alike(coremlOf({}), { coremlGenerate: 'never', coremlWait: 'call' })
  t.alike(
    coremlOf({ coremlCache: CACHE_DIR }),
    { coremlGenerate: 'never', coremlWait: 'call', coremlCache: CACHE_DIR },
    'a cache directory alone keeps the warm hints of a prebuilt sidecar'
  )
  t.alike(
    coremlOf({ coremlWait: 'none', coremlUse: 'require' }),
    { coremlGenerate: 'never', coremlWait: 'none', coremlUse: 'require' },
    'explicit keys win'
  )
})

test('coreml: true generates into coremlCache in the background', (t) => {
  t.alike(coremlOf({ coreml: true, coremlCache: CACHE_DIR }), {
    coremlGenerate: 'background',
    coremlCache: CACHE_DIR
  })
  t.alike(
    coremlOf({ coreml: true }),
    { coremlGenerate: 'background' },
    'without coremlCache the engine falls back to QVAC_COREML_CACHE_DIR'
  )
  t.alike(
    coremlOf({ coreml: true, coremlCache: CACHE_DIR, coremlGenerate: 'never' }),
    { coremlGenerate: 'never', coremlCache: CACHE_DIR },
    'coremlGenerate never keeps prebuilt sidecars only'
  )
})

test('coreml: false is ggml only and sends nothing else', (t) => {
  const offOnly = { coremlUse: 'off', coremlGenerate: 'never' }
  t.alike(coremlOf({ coreml: false }), offOnly)
  t.alike(
    coremlOf({ coreml: false, coremlCache: CACHE_DIR }),
    offOnly,
    'the cache directory is not sent, so nothing is written there'
  )
  t.alike(
    coremlOf({
      coreml: false,
      coremlUse: 'off',
      coremlGenerate: 'never',
      coremlWait: 'call',
      coremlPrewarm: 'all',
      coremlComputeUnits: 'cpu_only',
      coremlStrictWaitMs: 5,
      coremlMemoryBudgetBytes: 1024,
      coremlMemoryDegrade: false
    }),
    offOnly,
    'agreeing keys are accepted and dropped'
  )
  invalidInput(
    t,
    () => acestep({ coreml: false, coremlComputeUnits: 'CPU_AND_NE' }),
    /coremlComputeUnits must be one of/,
    'the dropped keys are still validated'
  )
})

test('every advanced key reaches the native configuration', (t) => {
  const advanced = {
    coremlUse: 'require',
    coremlGenerate: 'background',
    coremlWait: 'construct',
    coremlPrewarm: 'all',
    coremlComputeUnits: 'cpu_and_ane',
    coremlStrictWaitMs: 0,
    coremlMemoryBudgetBytes: 8 * 1024 * 1024 * 1024,
    coremlMemoryDegrade: true
  }
  t.alike(coremlOf({ coreml: true, coremlCache: CACHE_DIR, ...advanced }), {
    ...advanced,
    coremlCache: CACHE_DIR
  })
  for (const coremlUse of ['auto', 'off', 'require']) {
    t.is(coremlOf({ coremlUse }).coremlUse, coremlUse)
  }
  for (const coremlWait of ['none', 'construct', 'call']) {
    t.is(coremlOf({ coremlWait }).coremlWait, coremlWait)
  }
  for (const coremlPrewarm of ['none', 'minimal', 'predicted', 'all']) {
    t.is(coremlOf({ coremlPrewarm }).coremlPrewarm, coremlPrewarm)
  }
  for (const coremlComputeUnits of ['all', 'cpu_and_ane', 'cpu_and_gpu', 'cpu_only']) {
    t.is(coremlOf({ coremlComputeUnits }).coremlComputeUnits, coremlComputeUnits)
  }
  t.is(acestep({ coreml: true })._configuration.coreml, undefined, 'the switch is resolved in JS')
})

test('contradictory or incomplete Core ML options are rejected before loading', (t) => {
  invalidInput(t, () => acestep({ coreml: true, coremlUse: 'off' }), /contradicts coreml: true/)
  invalidInput(
    t,
    () => acestep({ coremlGenerate: 'background' }),
    /'background' requires coreml: true/
  )
  invalidInput(
    t,
    () => acestep({ coreml: false, coremlUse: 'require' }),
    /coreml: false conflicts with coremlUse 'require'/
  )
  invalidInput(
    t,
    () => acestep({ coreml: false, coremlUse: 'auto' }),
    /coreml: false conflicts with coremlUse 'auto'/
  )
  invalidInput(
    t,
    () => acestep({ coreml: false, coremlGenerate: 'background' }),
    /coreml: false conflicts with coremlGenerate 'background'/
  )
  invalidInput(
    t,
    () => acestep({ coremlMemoryDegrade: true }),
    /coremlMemoryDegrade requires coremlMemoryBudgetBytes/
  )
})

test('Core ML option types and ranges are validated', (t) => {
  const cases = [
    [{ coreml: 'yes' }, /coreml must be a boolean/],
    [{ coreml: 1 }, /coreml must be a boolean/],
    [{ coreml: null }, /coreml must be a boolean/],
    [{ coreml: { coremlWait: 'call' } }, /coreml must be a boolean; the advanced options are flat/],
    [{ coremlCache: '' }, /coremlCache must be a non-empty string/],
    [{ coremlCache: '/cache/\0coreml' }, /coremlCache must be a non-empty string/],
    [{ coremlCache: 7 }, /coremlCache must be a non-empty string/],
    [{ coremlCacheDir: CACHE_DIR }, /coremlCacheDir is not a Core ML option/],
    [{ coremlUnits: 'all' }, /coremlUnits is not a Core ML option/],
    [{ coremlUse: 'automatic' }, /coremlUse must be one of auto, off, require/],
    [{ coremlGenerate: 'always' }, /coremlGenerate must be one of never, background/],
    [{ coremlWait: 'forever' }, /coremlWait must be one of none, construct, call/],
    [{ coremlPrewarm: 'some' }, /coremlPrewarm must be one of/],
    [{ coremlComputeUnits: 'CPU_AND_NE' }, /coremlComputeUnits must be one of all, cpu_and_ane/],
    [{ coremlStrictWaitMs: -1 }, /coremlStrictWaitMs must be a safe integer of at least 0/],
    [{ coremlStrictWaitMs: 1.5 }, /coremlStrictWaitMs must be a safe integer/],
    [{ coremlStrictWaitMs: '10' }, /coremlStrictWaitMs must be a safe integer/],
    [
      { coremlMemoryBudgetBytes: 0 },
      /coremlMemoryBudgetBytes must be a safe integer of at least 1/
    ],
    [{ coremlMemoryBudgetBytes: 2 ** 53 }, /coremlMemoryBudgetBytes must be a safe integer/],
    [
      { coremlMemoryBudgetBytes: 1, coremlMemoryDegrade: 'yes' },
      /coremlMemoryDegrade must be a boolean/
    ]
  ]
  for (const [config, pattern] of cases) {
    invalidInput(t, () => acestep(config), pattern)
  }
})

test('ACE-Step rejects the MiniMax-only Core ML keys', (t) => {
  for (const config of [
    { coremlProfileDir: '/models/coreml' },
    { coremlConditionerPath: '/models/conditioner.mlmodelc' }
  ]) {
    invalidInput(t, () => acestep(config), /are MiniMax-only options/)
  }
})

test('MiniMax keeps its own Core ML keys and rejects the ACE-Step ones', (t) => {
  for (const [config, key] of [
    [{ coreml: true, coremlCache: CACHE_DIR }, 'coreml'],
    [{ coreml: false }, 'coreml'],
    [{ coremlCache: CACHE_DIR }, 'coremlCache'],
    [{ coremlWait: 'call' }, 'coremlWait'],
    [{ coremlMemoryBudgetBytes: 1024 }, 'coremlMemoryBudgetBytes']
  ]) {
    invalidInput(t, () => minimax(config), new RegExp(`${key} is an ACE-Step option`))
  }
  const configuration = minimax({
    coremlConditionerPath: '/models/conditioner.mlmodelc'
  })._configuration
  t.alike(pickNative(configuration), {}, 'MiniMax sends no ACE-Step Core ML keys')
  t.is(configuration.coremlConditionerPath, '/models/conditioner.mlmodelc')
  invalidInput(
    t,
    () => minimax({ coremlProfileDir: '/models/coreml', coremlComputeUnits: 'cpu_only' }),
    /CPU_ONLY, CPU_AND_GPU, CPU_AND_NE or ALL/,
    'MiniMax keeps its own coremlComputeUnits values'
  )
})

test('the load forwards the resolved options to the native configuration', async (t) => {
  const gen = acestep({ coreml: true, coremlCache: CACHE_DIR, coremlWait: 'none' })
  let received
  gen._createAddon = (configuration) => {
    received = configuration
    return { activate: () => Promise.resolve(), destroyInstance: () => Promise.resolve() }
  }
  t.teardown(() => gen.destroy())
  await gen.load()
  t.alike(pickNative(received), {
    coremlGenerate: 'background',
    coremlWait: 'none',
    coremlCache: CACHE_DIR
  })
  t.is(received.coreml, undefined)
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

test('Core ML getters called in the same turn as load() wait for it', async (t) => {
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
  let releaseActivate
  const activation = new Promise((resolve) => {
    releaseActivate = resolve
  })
  let markCreated
  const created = new Promise((resolve) => {
    markCreated = resolve
  })
  let activated = false
  const gen = acestep()
  gen._createAddon = () => {
    markCreated()
    return {
      activate: () =>
        activation.then(() => {
          activated = true
        }),
      // An engine that has not finished activating has no status yet.
      coremlStatus: () => Promise.resolve(activated ? JSON.stringify(status) : ''),
      coremlConstruction: () => Promise.resolve(activated ? JSON.stringify(construction) : ''),
      cancel: () => Promise.resolve(),
      destroyInstance: () => Promise.resolve()
    }
  }
  t.teardown(() => gen.destroy())

  const loading = gen.load()
  const reads = Promise.all([gen.getCoremlStatus(), gen.getCoremlConstruction()])
  reads.catch(() => {})
  await created
  releaseActivate()
  await loading
  const [readStatus, readConstruction] = await reads
  t.alike(readStatus, status, 'status read after the load finished')
  t.alike(readConstruction, construction, 'construction read after the load finished')
})

test('Core ML getters waiting on a failed load reject as not loaded', async (t) => {
  const gen = acestep()
  gen._createAddon = () => ({
    activate: () => Promise.reject(new Error('activation failed')),
    destroyInstance: () => Promise.resolve()
  })
  t.teardown(() => gen.destroy())

  const loading = gen.load()
  const statusRead = gen.getCoremlStatus()
  const constructionRead = gen.getCoremlConstruction()
  await t.exception(loading, /activation failed/, 'load() reports its own failure')
  await t.exception(statusRead, /not loaded/i)
  await t.exception(constructionRead, /not loaded/i)
})

test('a load() repeated during a run does not hold the Core ML getters', async (t) => {
  const status = { schema: 1, engine: 'acestep', stages: [] }
  const gen = acestep()
  gen.addon = {
    // Admitted and never finished: the run holds the queue until unload().
    runJob: () => Promise.resolve(true),
    coremlStatus: () => Promise.resolve(JSON.stringify(status)),
    coremlConstruction: () => Promise.resolve(''),
    cancel: () => Promise.resolve(),
    destroyInstance: () => Promise.resolve()
  }
  const response = await gen.run('synth pop')
  const settled = response.await().catch((error) => error)
  const reloading = gen.load().catch((error) => error)

  t.alike(await gen.getCoremlStatus(), status, 'status while the run is active')
  t.is(await gen.getCoremlConstruction(), null)

  await gen.unload()
  t.is((await settled).code, ERR_CODES.MODEL_UNLOADED)
  t.is((await reloading).code, ERR_CODES.NOT_LOADED, 'the queued no-op load sees the unload')
})

const TIMED_OUT = 'timed out'

// Resolves with TIMED_OUT when `promise` has not settled within `ms`.
async function within(promise, ms = 1000) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, ms, TIMED_OUT)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

test('Core ML getters do not wait for a run queued between two loads', async (t) => {
  const status = { schema: 1, engine: 'acestep', stages: [] }
  const construction = { group: 'construction', success: true, slots: [] }
  const gen = acestep()
  gen._createAddon = () => ({
    activate: () => Promise.resolve(),
    // Admitted and never finished: the run holds the queue until unload().
    runJob: () => Promise.resolve(true),
    coremlStatus: () => Promise.resolve(JSON.stringify(status)),
    coremlConstruction: () => Promise.resolve(JSON.stringify(construction)),
    cancel: () => Promise.resolve(),
    destroyInstance: () => Promise.resolve()
  })

  const loading = gen.load()
  const running = gen.run('music')
  const reloading = gen.load().catch((error) => error)
  const reads = Promise.all([gen.getCoremlStatus(), gen.getCoremlConstruction()])
  reads.catch(() => {})

  await loading
  const response = await running
  const settled = response.await().catch((error) => error)
  t.alike(
    await within(reads),
    [status, construction],
    'reads issued before the run resolve once the engine is loaded'
  )
  t.alike(await within(gen.getCoremlStatus()), status, 'status while the run is active')

  await gen.unload()
  t.is((await settled).code, ERR_CODES.MODEL_UNLOADED)
  t.is((await reloading).code, ERR_CODES.NOT_LOADED, 'the queued no-op load sees the unload')
})

test('Core ML getters wait for a queued load that retries a failed one', async (t) => {
  const status = { schema: 1, engine: 'acestep', stages: [] }
  let attempts = 0
  const gen = acestep()
  gen._createAddon = () => {
    const attempt = ++attempts
    return {
      activate: () =>
        attempt === 1 ? Promise.reject(new Error('activation failed')) : Promise.resolve(),
      coremlStatus: () => Promise.resolve(JSON.stringify(status)),
      cancel: () => Promise.resolve(),
      destroyInstance: () => Promise.resolve()
    }
  }
  t.teardown(() => gen.destroy())

  const failing = gen.load().catch((error) => error)
  const retrying = gen.load()
  const statusRead = gen.getCoremlStatus()
  t.ok(/activation failed/.test((await failing).message), 'the first load fails')
  await retrying
  t.alike(await statusRead, status, 'status read after the retry loaded the engine')
})

test('assessFit rejects invalid or misplaced Core ML keys before projecting', async (t) => {
  const error = await assessFit({ modelsDir: '/models/acestep', coreml: 'yes' }).catch((e) => e)
  t.ok(error instanceof QvacErrorAudioGen, 'a QvacErrorAudioGen')
  t.is(error.code, ERR_CODES.INVALID_INPUT)
  await t.exception(
    () => assessFit({ modelsDir: '/models/acestep', coreml: false, coremlUse: 'require' }),
    /assessFit: coreml: false conflicts with coremlUse 'require'/
  )
  await t.exception(
    () => assessFit({ modelsDir: '/models/acestep', coremlWait: 'never' }),
    /assessFit: coremlWait must be one of/
  )
  await t.exception(
    () => assessFit({ engine: 'minimax', modelsDir: '/models/minimax', coreml: false }),
    /assessFit: coreml is an ACE-Step option/
  )
})

test('resolveCoremlOptions is the one resolution a load and its fit share', (t) => {
  t.alike(resolveCoremlOptions({}), { coremlGenerate: 'never', coremlWait: 'call' })
  t.alike(resolveCoremlOptions({ coreml: true, coremlCache: CACHE_DIR }), {
    coremlGenerate: 'background',
    coremlCache: CACHE_DIR
  })
  t.alike(resolveCoremlOptions({ coreml: false, coremlCache: CACHE_DIR }), {
    coremlUse: 'off',
    coremlGenerate: 'never'
  })
  t.exception.all(() => resolveCoremlOptions({ coreml: true, coremlUse: 'off' }), TypeError)
})

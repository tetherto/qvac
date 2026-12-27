'use strict'

const test = require('brittle')
const process = require('bare-process')
const TTSGgml = require('../../index.js')
const { TTSInterface } = require('../../tts.js')
const MockedBinding = require('../mock/MockedBinding.js')
const { resolveEngineSetup } = require('../../lib/setup.js')
const { buildNativeParams } = require('../../lib/engineParams.js')
const { applyReloadableConfig } = require('../../lib/reload.js')
const { nativeFitRequest } = require('../../lib/fit.js')
const { SentenceStreamer } = require('../../lib/sentenceStream.js')
const { PocketLifecycle } = require('../../lib/pocketLifecycle.js')

global.process = process

const FILES = {
  mossSoundEffect: './moss-sfx.gguf',
  mossSpeechModel: './moss-speech.gguf',
  mossSpeechCodec: './moss-codec.gguf',
  pocketFlowModel: './flow.gguf',
  pocketMimiModel: './mimi.gguf',
  pocketFrontend: './frontend.json',
  pocketVoice: './voice.gguf',
  qwen3TtsModel: './qwen3-tts.gguf',
  qwen3TtsCodec: './qwen3-tts-codec.gguf'
}

// A loaded Pocket instance behind fake addons, for PocketLifecycle.reload().
function pocketHost() {
  const addon = {
    activate: async () => {},
    cancel: async () => {},
    destroyInstance: async () => {},
    runJob: async () => {}
  }
  const host = {
    setup: resolveEngineSetup({ engine: 'pocket', files: { modelDir: '/models/pocket' } }),
    state: { configLoaded: true, weightsLoaded: true, destroyed: false },
    addon,
    logger: () => ({ error: () => {} }),
    optionalAddon: () => host.addon,
    setAddon: (next) => {
      host.addon = next
    },
    createAddon: () => ({ ...addon }),
    unloadModel: async () => {
      host.addon = null
    },
    activeJob: () => null,
    failStream: () => {}
  }
  return host
}

const CORE_ML_ENGINES = [
  'chatterbox',
  'supertonic',
  'parler',
  'cosyvoice3',
  'audio8',
  'moss-sfx',
  'moss-speech'
]

// Not on tts-cpp's shared Core ML runtime.
const NO_CORE_ML_ENGINES = ['pocket', 'moss', 'qwen3-tts']

const NATIVE_KEYS = [
  'coremlCache',
  'coremlUse',
  'coremlGenerate',
  'coremlWait',
  'coremlComputeUnits',
  'coremlPrewarm',
  'coremlStrictWaitMs',
  'coremlMemoryBudgetBytes'
]

function pickNative(params) {
  const native = {}
  for (const key of NATIVE_KEYS) {
    if (params[key] !== undefined) native[key] = params[key]
  }
  return native
}

function nativeCoreml(fields, engine = 'supertonic') {
  return pickNative(buildNativeParams(resolveEngineSetup({ engine, files: FILES, ...fields })))
}

test('coreml options: coreml true turns background generation on with the cache dir', (t) => {
  t.alike(nativeCoreml({ coreml: true, coremlCache: '/cache' }), {
    coremlGenerate: 'background',
    coremlCache: '/cache'
  })
  t.alike(
    nativeCoreml({ coreml: true, coremlCache: '/cache', coremlGenerate: 'background' }),
    { coremlGenerate: 'background', coremlCache: '/cache' },
    'an explicit background agrees with coreml: true'
  )
  t.alike(
    nativeCoreml({ coreml: true }),
    { coremlGenerate: 'background' },
    'without coremlCache the engine falls back to QVAC_COREML_CACHE_DIR'
  )
  t.absent(nativeCoreml({ coreml: true }).coremlUse, 'use stays auto, so a prebuilt sidecar loads')
})

test('coreml options: coreml unset keeps generation off and prebuilt sidecars on', (t) => {
  t.alike(nativeCoreml({}), { coremlGenerate: 'never' })
  t.alike(nativeCoreml({ coremlCache: '/cache' }), {
    coremlGenerate: 'never',
    coremlCache: '/cache'
  })
  t.alike(
    nativeCoreml({ coremlGenerate: 'background' }),
    { coremlGenerate: 'background' },
    'unset coreml lets an explicit coremlGenerate through (env cache dir)'
  )
  t.absent(nativeCoreml({}).coremlUse, 'use stays unset, so a prebuilt sidecar still loads')
})

test('coreml options: coreml false is ggml only and leaves the cache alone', (t) => {
  t.alike(nativeCoreml({ coreml: false }), { coremlUse: 'off', coremlGenerate: 'never' })
  t.alike(
    nativeCoreml({ coreml: false, coremlCache: '/cache' }),
    { coremlUse: 'off', coremlGenerate: 'never' },
    'the cache directory is not passed on'
  )
  t.alike(
    nativeCoreml({ coreml: false, coremlUse: 'off', coremlGenerate: 'never' }),
    { coremlUse: 'off', coremlGenerate: 'never' },
    'explicit keys that agree are accepted'
  )
  t.alike(
    nativeCoreml({
      coreml: false,
      coremlWait: 'call',
      coremlPrewarm: 'all',
      coremlComputeUnits: 'cpu_only',
      coremlStrictWaitMs: 5,
      coremlMemoryBudgetBytes: 1024
    }),
    { coremlUse: 'off', coremlGenerate: 'never' },
    'the other keys are not sent'
  )
  t.exception(
    () => nativeCoreml({ coreml: false, coremlWait: 'forever' }),
    /coremlWait must be one of/,
    'but they are still validated'
  )
  t.alike(
    nativeCoreml({ coreml: false, coremlStrict: false, coremlDecoder: false }, 'parler'),
    { coremlUse: 'off', coremlGenerate: 'never' },
    "Parler's switches agree when they permit ggml"
  )
})

test('coreml options: every runtime key reaches the native config unchanged', (t) => {
  const keys = {
    coremlUse: 'require',
    coremlWait: 'construct',
    coremlComputeUnits: 'cpu_and_ane',
    coremlPrewarm: 'all',
    coremlStrictWaitMs: 0,
    coremlMemoryBudgetBytes: 1
  }
  t.alike(nativeCoreml(keys), { ...keys, coremlGenerate: 'never' })
  t.alike(
    nativeCoreml({ coremlStrictWaitMs: Number.MAX_SAFE_INTEGER }).coremlStrictWaitMs,
    Number.MAX_SAFE_INTEGER
  )
  t.is(
    nativeCoreml({ coremlComputeUnits: 'cpu_only' }, 'chatterbox').coremlComputeUnits,
    'cpu_only',
    'coremlComputeUnits is no longer Parler-only'
  )
})

test('coreml options: invalid values and contradictions reject at construction', (t) => {
  const cases = [
    [{ coreml: 'yes' }, /coreml must be a boolean$/],
    [{ coreml: null }, /coreml must be a boolean/],
    [{ coreml: { wait: 'call' } }, /coreml must be a boolean; the advanced options are flat keys/],
    [{ coremlCache: '' }, /coremlCache must be a non-empty string/],
    [{ coremlCache: 7 }, /coremlCache must be a non-empty string/],
    [
      { coreml: true, coremlGenerate: 'never' },
      /coreml: true conflicts with coremlGenerate 'never'/
    ],
    [{ coreml: true, coremlUse: 'off' }, /coreml: true conflicts with coremlUse 'off'/],
    [
      { coreml: false, coremlGenerate: 'background' },
      /coreml: false conflicts with coremlGenerate 'background'/
    ],
    [{ coreml: false, coremlUse: 'require' }, /coreml: false conflicts with coremlUse 'require'/],
    [{ coreml: false, coremlUse: 'auto' }, /coreml: false conflicts with coremlUse 'auto'/],
    [{ coremlUse: 'on' }, /coremlUse must be one of auto, off, require/],
    [{ coremlGenerate: 'always' }, /coremlGenerate must be one of/],
    [{ coremlWait: 'forever' }, /coremlWait must be one of/],
    [{ coremlPrewarm: 'some' }, /coremlPrewarm must be one of/],
    [{ coremlComputeUnits: 'ane' }, /coremlComputeUnits must be one of/],
    [{ coremlStrictWaitMs: -1 }, /coremlStrictWaitMs must be an integer of at least 0/],
    [{ coremlStrictWaitMs: 1.5 }, /coremlStrictWaitMs must be an integer/],
    [{ coremlStrictWaitMs: '10' }, /coremlStrictWaitMs must be an integer/],
    [{ coremlMemoryBudgetBytes: 0 }, /coremlMemoryBudgetBytes must be an integer of at least 1/],
    [{ coremlMemoryBudgetBytes: 2 ** 60 }, /coremlMemoryBudgetBytes must be an integer/],
    [{ coremlCacheDir: '/cache' }, /coremlCacheDir is not a Core ML option/],
    [{ coremlWaitMs: 10 }, /coremlWaitMs is not a Core ML option \(coreml, coremlCache,/]
  ]
  for (const [fields, error] of cases) {
    t.exception(
      () => resolveEngineSetup({ engine: 'chatterbox', ...fields }),
      error,
      JSON.stringify(fields)
    )
  }
})

test('coreml options: engines on the shared runtime take them; the others reject each key', (t) => {
  for (const engine of CORE_ML_ENGINES) {
    t.alike(
      nativeCoreml({ coreml: true, coremlCache: '/cache' }, engine),
      { coremlGenerate: 'background', coremlCache: '/cache' },
      engine
    )
    t.alike(
      nativeCoreml({ coreml: false }, engine),
      { coremlUse: 'off', coremlGenerate: 'never' },
      engine + ' off'
    )
  }
  for (const engine of NO_CORE_ML_ENGINES) {
    for (const fields of [
      { coreml: false },
      { coremlCache: '/cache' },
      { coremlUse: 'off' },
      { coremlComputeUnits: 'all' },
      { coremlMemoryBudgetBytes: 1 }
    ]) {
      t.exception(
        () => resolveEngineSetup({ engine, files: FILES, ...fields }),
        /not supported|does not support/,
        engine + ' ' + Object.keys(fields)[0]
      )
    }
    const setup = resolveEngineSetup({ engine, files: FILES })
    t.alike(pickNative(buildNativeParams(setup)), {}, engine + ' params carry no Core ML keys')
    for (const fields of [{ coreml: true }, { coremlComputeUnits: 'all' }]) {
      t.exception(
        () => applyReloadableConfig(setup, fields),
        /not supported|does not support/,
        engine + ' reload ' + Object.keys(fields)[0]
      )
    }
  }
  t.exception(
    () => resolveEngineSetup({ engine: 'moss', files: FILES, coreml: true, coremlCache: '/c' }),
    /coreml, coremlCache are not supported by the moss engine/
  )
})

test('coreml options: a misspelled coreml* key is rejected on every engine and entry point', async (t) => {
  const misspelled = /coremlUsee is not a Core ML option/
  for (const engine of [...CORE_ML_ENGINES, ...NO_CORE_ML_ENGINES]) {
    t.exception(
      () => resolveEngineSetup({ engine, files: FILES, coremlUsee: 'auto' }),
      misspelled,
      engine + ' constructor'
    )
    if (engine === 'pocket') continue
    const setup = resolveEngineSetup({ engine, files: FILES })
    t.exception(
      () => applyReloadableConfig(setup, { coremlUsee: 'auto' }),
      misspelled,
      engine + ' reload'
    )
  }
  const pocket = new PocketLifecycle(pocketHost())
  await t.exception(pocket.reload({ coremlUsee: 'auto' }), misspelled, 'pocket reload')
  for (const request of [
    {
      engineType: 'pocket',
      pocketFlowModelPath: 'f',
      pocketMimiModelPath: 'm',
      pocketFrontendPath: 'p',
      text: 'x'
    },
    { engineType: 'moss', mossBackbonePath: 'b', mossCodecDecoderPath: 'd', text: 'x' },
    { engineType: 'supertonic', supertonicModelPath: './s.gguf' }
  ]) {
    t.exception(
      () => nativeFitRequest({ ...request, coremlUsee: 'auto' }),
      misspelled,
      request.engineType + ' assessFit'
    )
  }
})

test('coreml options: Parler coremlStrict aliases coremlUse require and must agree', (t) => {
  t.alike(nativeCoreml({ coremlComputeUnits: 'cpu_and_gpu', coremlStrict: true }, 'parler'), {
    coremlComputeUnits: 'cpu_and_gpu',
    coremlUse: 'require',
    coremlGenerate: 'never'
  })
  t.is(nativeCoreml({ coremlStrict: false }, 'parler').coremlUse, 'auto')
  t.is(
    nativeCoreml({ coremlStrict: false, coremlUse: 'off' }, 'parler').coremlUse,
    'off',
    'false permits fallback, so it agrees with off'
  )
  t.alike(
    nativeCoreml({ coremlStrict: true, coremlUse: 'require' }, 'parler'),
    { coremlUse: 'require', coremlGenerate: 'never' },
    'an alias that agrees is accepted'
  )
  const params = buildNativeParams(
    resolveEngineSetup({ engine: 'parler', coremlStrict: true, coremlComputeUnits: 'cpu_only' })
  )
  t.is(params.coremlStrict, true, 'the legacy key still reaches the decoder sidecar')
  t.is(params.coremlComputeUnits, 'cpu_only')
  const cases = [
    [{ coremlStrict: true, coremlUse: 'off' }, /coremlStrict: true conflicts with coremlUse 'off'/],
    [
      { coremlStrict: false, coremlUse: 'require' },
      /coremlStrict: false conflicts with coremlUse 'require'/
    ],
    [{ coreml: false, coremlStrict: true }, /coreml: false conflicts with coremlStrict: true/],
    [{ coreml: false, coremlDecoder: true }, /coreml: false conflicts with coremlDecoder: true/]
  ]
  for (const [fields, error] of cases) {
    t.exception(
      () => resolveEngineSetup({ engine: 'parler', ...fields }),
      error,
      JSON.stringify(fields)
    )
  }
  t.exception(
    () => resolveEngineSetup({ engine: 'chatterbox', coremlStrict: true }),
    /parler\/qwen3-tts-only/,
    'coremlStrict stays Parler and Qwen3-TTS only'
  )
})

test('coreml options: reload replaces each given key and rolls back a rejected one', (t) => {
  const setup = resolveEngineSetup({
    engine: 'supertonic',
    coreml: true,
    coremlCache: '/cache',
    coremlPrewarm: 'all',
    coremlWait: 'construct'
  })
  const before = pickNative(buildNativeParams(setup))
  t.alike(before, {
    coremlPrewarm: 'all',
    coremlWait: 'construct',
    coremlGenerate: 'background',
    coremlCache: '/cache'
  })

  const replaced = applyReloadableConfig(setup, { coremlPrewarm: 'minimal' })
  t.alike(pickNative(replaced), {
    coremlPrewarm: 'minimal',
    coremlWait: 'construct',
    coremlGenerate: 'background',
    coremlCache: '/cache'
  })
  const off = applyReloadableConfig(setup, { coreml: false })
  t.alike(pickNative(off), { coremlUse: 'off', coremlGenerate: 'never' })

  const kept = pickNative(buildNativeParams(setup))
  t.exception(
    () => applyReloadableConfig(setup, { coreml: true, coremlGenerate: 'never' }),
    /conflicts/
  )
  t.exception(
    () => applyReloadableConfig(setup, { coremlCacheDir: '/cache' }),
    /reload: coremlCacheDir is not a Core ML option/
  )
  t.alike(
    pickNative(buildNativeParams(setup)),
    kept,
    'a rejected reload restores the Core ML settings'
  )
})

function stubbedModel(binding, onParams) {
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf'
    },
    config: { language: 'en' },
    coreml: true,
    coremlCache: '/cache'
  })
  model._createAddon = (configurationParams, outputCb) => {
    if (onParams) onParams(configurationParams)
    return new TTSInterface(binding, configurationParams, outputCb)
  }
  return model
}

test('coreml options: load hands the resolved keys to createInstance', async (t) => {
  let params = null
  const model = stubbedModel(new MockedBinding(), (p) => {
    params = p
  })
  await model.load()
  t.alike(pickNative(params), { coremlGenerate: 'background', coremlCache: '/cache' })
  t.absent(params.coreml, 'the switch stays out of the native config')
  await model.destroy()
})

test('coreml options: per-call options are rejected on every entry point', async (t) => {
  const model = stubbedModel(new MockedBinding())
  await model.load()
  for (const fields of [
    { coreml: true },
    { coremlCache: '/c' },
    { coremlWait: 'call' },
    { coremlComputeUnits: 'all' }
  ]) {
    const key = Object.keys(fields)[0]
    await t.exception(model.run({ input: 'Hello.', ...fields }), /not per call/, 'run ' + key)
    await t.exception(model.runStream('Hello.', fields), /not per call/, 'runStream ' + key)
    await t.exception(model.runStreaming(['Hello.'], fields), /not per call/, 'runStreaming ' + key)
  }
  await model.destroy()
})

test('coreml status: null before load and for a build without Core ML, parsed JSON otherwise', async (t) => {
  const binding = new MockedBinding()
  const model = stubbedModel(binding)
  t.is(await model.getCoremlStatus(), null, 'no instance yet')
  await model.load()
  t.is(await model.getCoremlStatus(), null, 'an empty object means no Core ML in this build')
  binding.coremlStatusJson = null
  t.is(await model.getCoremlStatus(), null, 'an engine without status reports null')
  binding.coremlStatusJson = JSON.stringify({
    schema: 1,
    engine: 'chatterbox',
    stages: [{ stage: 's3gen', state: 'ready', label: 'coreml-ane' }]
  })
  const status = await model.getCoremlStatus()
  t.is(status.schema, 1)
  t.is(status.stages[0].label, 'coreml-ane')
  await model.destroy()
})

test('coreml prewarm: validates its arguments and forwards scope and wait', async (t) => {
  const binding = new MockedBinding()
  const model = stubbedModel(binding)
  await t.exception(model.coremlPrewarm('minimal'), /not loaded|load/i, 'needs a loaded model')
  await model.load()
  await t.exception(
    model.coremlPrewarm('some'),
    /scope must be one of none, minimal, predicted, all/
  )
  await t.exception(model.coremlPrewarm('all', 'yes'), /wait must be a boolean/)
  t.is(await model.coremlPrewarm(), null, 'defaults; an empty result is null')
  binding.coremlPrewarmJson = JSON.stringify({
    group: 'prewarm',
    success: true,
    nothing_to_prepare: false
  })
  const result = await model.coremlPrewarm('all', true)
  t.is(result.group, 'prewarm')
  t.is(result.success, true)
  t.alike(
    binding.coremlCalls.filter((call) => call[0] === 'prewarm'),
    [
      ['prewarm', 'minimal', false],
      ['prewarm', 'all', true]
    ]
  )
  await model.destroy()
})

test('coreml prewarm: rejected while a synthesis is running', async (t) => {
  const binding = new MockedBinding({ jobDelayMs: 30 })
  const model = stubbedModel(binding)
  await model.load()
  const response = await model.run({ input: 'Hello there.' })
  await t.exception(model.coremlPrewarm('all'), /a synthesis is running/)
  await response.await()
  t.is(await model.coremlPrewarm('all'), null, 'accepted once the synthesis ended')
  await model.destroy()
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// Like the native binding: destroyInstance() stops a waiting prewarm, and the
// prewarm's worker, which owns the model until it returns, settles it later.
class WaitingPrewarmBinding extends MockedBinding {
  coremlPrewarm(handle, scope, wait) {
    if (handle !== this._handle) throw new Error('Invalid handle')
    this.pendingPrewarm = deferred()
    return this.pendingPrewarm.promise
  }

  destroyInstance(handle) {
    super.destroyInstance(handle)
    const pending = this.pendingPrewarm
    this.pendingPrewarm = null
    if (!pending) return
    setTimeout(
      () => pending.reject(new Error('coremlPrewarm: stopped because the model was unloaded')),
      20
    )
  }
}

test('coreml prewarm: unload, reload and destroy return once a waiting prewarm has stopped', async (t) => {
  const model = stubbedModel(new WaitingPrewarmBinding())
  await model.load()
  for (const teardown of ['unload', 'reload', 'destroy']) {
    if (teardown === 'reload') await model.load()
    let settled = false
    const prewarm = model.coremlPrewarm('all', true).then(
      () => null,
      (err) => err
    )
    void prewarm.then(() => {
      settled = true
    })
    if (teardown === 'reload') await model.reload({ coremlWait: 'none' })
    else await model[teardown]()
    t.ok(settled, `the prewarm settled before ${teardown}() resolved`)
    const err = await prewarm
    t.is(err && err.code, TTSGgml.ERR_CODES.FAILED_TO_GET_STATUS, teardown + ' error code')
    t.ok(err && /model was unloaded/.test(err.message), teardown + ' reports the teardown')
  }
})

class DeferredActivateBinding extends MockedBinding {
  activate(handle) {
    super.activate(handle)
    this.activation = deferred()
    return this.activation.promise
  }
}

test('coreml prewarm: refused while the model loads, and after its instance is released', async (t) => {
  const binding = new DeferredActivateBinding()
  const model = stubbedModel(binding)
  const loading = model.load()
  await tick()
  await t.exception(model.coremlPrewarm('all'), /still loading/, 'refused during load()')
  t.is(await model.getCoremlStatus(), null, 'no status during load()')
  binding.activation.resolve()
  await loading
  const addon = model.addon
  await model.unload()
  await t.exception(addon.coremlPrewarm('all', false), /not loaded/, 'a released instance refuses')
  t.absent(
    (binding.coremlCalls || []).some((call) => call[0] === 'prewarm'),
    'nothing reached the native binding'
  )
})

function recordingHost() {
  const host = {
    ended: [],
    startJob() {
      return {}
    },
    dispatchJob() {
      return Promise.resolve(true)
    },
    endJob(stats) {
      host.ended.push(stats)
    },
    failJob() {},
    countsFrames() {
      return false
    }
  }
  return host
}

test('sentence stream: backend labels merge into mixed and coremlPending keeps any 1', async (t) => {
  const host = recordingHost()
  const streamer = new SentenceStreamer(host)
  streamer.streamChunks(['One.', 'Two.', 'Three.'])
  await tick()
  streamer.onStats({
    totalTime: 1,
    dacBackend: 'ggml',
    decoderBackend: 'ggml',
    hiftBackend: 'coreml-ane',
    coremlPending: 1
  })
  await tick()
  streamer.onStats({
    totalTime: 1,
    dacBackend: 'coreml-ane',
    decoderBackend: 'ggml',
    hiftBackend: 'ggml',
    coremlPending: 0
  })
  await tick()
  streamer.onStats({ totalTime: 1, dacBackend: 'coreml-ane', codecBackend: 'coreml-gpu' })
  await tick()
  const stats = host.ended[0]
  t.is(stats.dacBackend, 'mixed', 'sentences on different backends report mixed')
  t.is(stats.decoderBackend, 'ggml', 'a label every sentence agreed on is kept')
  t.is(stats.codecBackend, 'coreml-gpu', 'a label one sentence reported is kept')
  t.is(stats.hiftBackend, 'mixed', 'every stage label merges the same way')
  t.is(stats.coremlPending, 1, 'a pending sentence marks the stream pending')
  t.absent(stats.s3genBackend, 'unreported labels stay absent')
})

test('sentence stream: a mixed sentence keeps the stream mixed', async (t) => {
  const host = recordingHost()
  const streamer = new SentenceStreamer(host)
  streamer.streamChunks(['One.', 'Two.'])
  await tick()
  streamer.onStats({ totalTime: 1, s3genBackend: 'mixed', coremlPending: 0 })
  await tick()
  streamer.onStats({ totalTime: 1, s3genBackend: 'mixed', coremlPending: 0 })
  await tick()
  t.is(host.ended[0].s3genBackend, 'mixed')
  t.is(host.ended[0].coremlPending, 0)
})

test('assessFit: Core ML keys resolve into the native request as a load would', (t) => {
  const request = {
    engineType: 'parler',
    parlerModelPath: './parler.gguf',
    coreml: true,
    coremlCache: '/cache',
    coremlStrict: true,
    coremlMemoryBudgetBytes: 1024
  }
  const native = nativeFitRequest(request)
  t.alike(pickNative(native), {
    coremlMemoryBudgetBytes: 1024,
    coremlUse: 'require',
    coremlGenerate: 'background',
    coremlCache: '/cache'
  })
  t.absent(native.coreml, 'the switch stays out of the native request')
  t.is(native.coremlStrict, true, 'Parler aliases still reach its config builder')
  t.is(request.coremlUse, undefined, 'the caller request is not modified')
  t.alike(
    pickNative(nativeFitRequest({ engineType: 'supertonic', supertonicModelPath: './s.gguf' })),
    { coremlGenerate: 'never' }
  )
  t.alike(
    pickNative(
      nativeFitRequest({ engineType: 'supertonic', supertonicModelPath: './s.gguf', coreml: false })
    ),
    { coremlUse: 'off', coremlGenerate: 'never' }
  )
  t.exception(
    () =>
      nativeFitRequest({
        engineType: 'audio8',
        audio8LmPath: 'a',
        audio8CodecDecoderPath: 'b',
        coreml: false,
        coremlUse: 'require'
      }),
    /assessFit: coreml: false conflicts with coremlUse 'require'/
  )
  t.exception(
    () =>
      nativeFitRequest({
        engineType: 'supertonic',
        supertonicModelPath: './s.gguf',
        coremlWaitMs: 10
      }),
    /assessFit: coremlWaitMs is not a Core ML option/
  )
  const pocket = {
    engineType: 'pocket',
    pocketFlowModelPath: 'f',
    pocketMimiModelPath: 'm',
    pocketFrontendPath: 'p',
    text: 'x'
  }
  t.alike(pickNative(nativeFitRequest(pocket)), {})
  t.exception(
    () => nativeFitRequest({ ...pocket, coreml: true }),
    /coreml is not supported by the pocket engine/
  )
  const moss = { engineType: 'moss', mossBackbonePath: 'b', mossCodecDecoderPath: 'd', text: 'x' }
  t.alike(pickNative(nativeFitRequest(moss)), {})
  t.exception(
    () => nativeFitRequest({ ...moss, coremlUse: 'off' }),
    /coremlUse is not supported by the moss engine/
  )
})

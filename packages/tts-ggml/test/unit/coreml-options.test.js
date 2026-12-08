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

global.process = process

const FILES = {
  mossSoundEffect: './moss-sfx.gguf',
  mossSpeechModel: './moss-speech.gguf',
  mossSpeechCodec: './moss-codec.gguf',
  pocketFlowModel: './flow.gguf',
  pocketMimiModel: './mimi.gguf',
  pocketFrontend: './frontend.json',
  pocketVoice: './voice.gguf'
}

const CORE_ML_ENGINES = [
  'chatterbox',
  'supertonic',
  'parler',
  'cosyvoice3',
  'audio8',
  'moss',
  'moss-sfx',
  'moss-speech'
]

function nativeCoreml(fields, engine = 'supertonic') {
  return buildNativeParams(resolveEngineSetup({ engine, files: FILES, ...fields })).coreml
}

test('coreml options: useCoreML true turns background generation on with the cache dir', (t) => {
  t.alike(nativeCoreml({ useCoreML: true, coremlCacheDir: '/cache' }), {
    generate: 'background',
    cacheDir: '/cache'
  })
  t.alike(
    nativeCoreml({ useCoreML: true, coremlCacheDir: '/cache', coreml: { generate: 'background' } }),
    { generate: 'background', cacheDir: '/cache' },
    'an explicit background agrees with useCoreML'
  )
})

test('coreml options: useCoreML unset or false keeps generation off and prebuilt sidecars on', (t) => {
  t.alike(nativeCoreml({}), { generate: 'never' })
  t.alike(nativeCoreml({ useCoreML: false }), { generate: 'never' })
  t.alike(nativeCoreml({ coremlCacheDir: '/cache' }), { generate: 'never', cacheDir: '/cache' })
  t.alike(
    nativeCoreml({ coreml: { generate: 'background' } }),
    { generate: 'background' },
    'unset useCoreML lets an explicit coreml.generate through (env cache dir)'
  )
  t.absent(nativeCoreml({}).use, 'use stays unset, so a prebuilt sidecar still loads')
})

test('coreml options: every runtime field reaches the native object unchanged', (t) => {
  const coreml = {
    use: 'require',
    wait: 'construct',
    computeUnits: 'cpu_and_ane',
    prewarm: 'all',
    strictWaitMs: 0,
    memoryBudgetBytes: 1
  }
  t.alike(nativeCoreml({ coreml }), { ...coreml, generate: 'never' })
  t.alike(
    nativeCoreml({ coreml: { strictWaitMs: Number.MAX_SAFE_INTEGER } }).strictWaitMs,
    Number.MAX_SAFE_INTEGER
  )
})

test('coreml options: invalid values and contradictions reject at construction', (t) => {
  const cases = [
    [{ useCoreML: true }, /useCoreML requires coremlCacheDir/],
    [{ useCoreML: 'yes' }, /useCoreML must be a boolean/],
    [{ coremlCacheDir: '' }, /coremlCacheDir must be a non-empty string/],
    [{ coremlCacheDir: 7 }, /coremlCacheDir must be a non-empty string/],
    [
      { useCoreML: true, coremlCacheDir: '/c', coreml: { generate: 'never' } },
      /conflicts with coreml.generate/
    ],
    [
      { useCoreML: true, coremlCacheDir: '/c', coreml: { use: 'off' } },
      /conflicts with coreml.use/
    ],
    [{ useCoreML: false, coreml: { generate: 'background' } }, /conflicts with coreml.generate/],
    [{ coreml: null }, /coreml must be an object/],
    [{ coreml: [] }, /coreml must be an object/],
    [{ coreml: 'auto' }, /coreml must be an object/],
    [{ coreml: { use: 'on' } }, /coreml.use must be one of auto, off, require/],
    [{ coreml: { generate: 'always' } }, /coreml.generate must be one of/],
    [{ coreml: { wait: 'forever' } }, /coreml.wait must be one of/],
    [{ coreml: { prewarm: 'some' } }, /coreml.prewarm must be one of/],
    [{ coreml: { computeUnits: 'ane' } }, /coreml.computeUnits must be one of/],
    [{ coreml: { strictWaitMs: -1 } }, /coreml.strictWaitMs must be an integer of at least 0/],
    [{ coreml: { strictWaitMs: 1.5 } }, /coreml.strictWaitMs must be an integer/],
    [{ coreml: { strictWaitMs: '10' } }, /coreml.strictWaitMs must be an integer/],
    [
      { coreml: { memoryBudgetBytes: 0 } },
      /coreml.memoryBudgetBytes must be an integer of at least 1/
    ],
    [{ coreml: { memoryBudgetBytes: 2 ** 60 } }, /coreml.memoryBudgetBytes must be an integer/],
    [{ coreml: { cacheDir: '/c' } }, /coreml.cacheDir is not an option; use coremlCacheDir/],
    [{ coreml: { strict: true } }, /coreml.strict is not an option/]
  ]
  for (const [fields, error] of cases) {
    t.exception(
      () => resolveEngineSetup({ engine: 'chatterbox', ...fields }),
      error,
      JSON.stringify(fields)
    )
  }
})

test('coreml options: every engine but Pocket takes them; Pocket rejects each key', (t) => {
  for (const engine of CORE_ML_ENGINES) {
    t.alike(
      nativeCoreml({ useCoreML: true, coremlCacheDir: '/cache' }, engine),
      { generate: 'background', cacheDir: '/cache' },
      engine
    )
  }
  for (const fields of [{ useCoreML: false }, { coremlCacheDir: '/cache' }, { coreml: {} }]) {
    t.exception(
      () => resolveEngineSetup({ engine: 'pocket', files: FILES, ...fields }),
      /not supported|does not support/,
      'pocket ' + Object.keys(fields)[0]
    )
  }
  const pocket = buildNativeParams(resolveEngineSetup({ engine: 'pocket', files: FILES }))
  t.is(Object.hasOwn(pocket, 'coreml'), false, 'Pocket params carry no coreml object')
})

test('coreml options: Parler aliases fold into the coreml object and must agree with it', (t) => {
  t.alike(nativeCoreml({ coremlComputeUnits: 'cpu_and_gpu', coremlStrict: true }, 'parler'), {
    computeUnits: 'cpu_and_gpu',
    use: 'require',
    generate: 'never'
  })
  t.is(nativeCoreml({ coremlStrict: false }, 'parler').use, 'auto')
  t.alike(
    nativeCoreml(
      {
        coremlStrict: true,
        coreml: { use: 'require', computeUnits: 'all' },
        coremlComputeUnits: 'all'
      },
      'parler'
    ),
    { use: 'require', computeUnits: 'all', generate: 'never' },
    'aliases that agree are accepted'
  )
  const params = buildNativeParams(
    resolveEngineSetup({ engine: 'parler', coremlStrict: true, coremlComputeUnits: 'cpu_only' })
  )
  t.is(params.coremlStrict, true, 'the legacy key still reaches the decoder sidecar')
  t.is(params.coremlComputeUnits, 'cpu_only')
  t.exception(
    () => resolveEngineSetup({ engine: 'parler', coremlStrict: true, coreml: { use: 'off' } }),
    /coremlStrict conflicts with coreml.use/
  )
  t.exception(
    () =>
      resolveEngineSetup({
        engine: 'parler',
        coremlComputeUnits: 'cpu_only',
        coreml: { computeUnits: 'all' }
      }),
    /coremlComputeUnits conflicts with coreml.computeUnits/
  )
})

test('coreml options: reload replaces each given key and rolls back a rejected one', (t) => {
  const setup = resolveEngineSetup({
    engine: 'supertonic',
    useCoreML: true,
    coremlCacheDir: '/cache',
    coreml: { prewarm: 'all', wait: 'construct' }
  })
  const before = buildNativeParams(setup).coreml
  t.alike(before, { prewarm: 'all', wait: 'construct', generate: 'background', cacheDir: '/cache' })

  const replaced = applyReloadableConfig(setup, { coreml: { prewarm: 'minimal' } })
  t.alike(
    replaced.coreml,
    { prewarm: 'minimal', generate: 'background', cacheDir: '/cache' },
    'coreml is replaced as a whole'
  )
  const off = applyReloadableConfig(setup, { useCoreML: false })
  t.alike(off.coreml, { prewarm: 'minimal', generate: 'never', cacheDir: '/cache' })

  const kept = buildNativeParams(setup).coreml
  t.exception(
    () => applyReloadableConfig(setup, { useCoreML: true, coreml: { generate: 'never' } }),
    /conflicts/
  )
  t.alike(buildNativeParams(setup).coreml, kept, 'a rejected reload restores the Core ML settings')
})

function stubbedModel(binding, onParams) {
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf'
    },
    config: { language: 'en' },
    useCoreML: true,
    coremlCacheDir: '/cache'
  })
  model._createAddon = (configurationParams, outputCb) => {
    if (onParams) onParams(configurationParams)
    return new TTSInterface(binding, configurationParams, outputCb)
  }
  return model
}

test('coreml options: load hands the native coreml object to createInstance', async (t) => {
  let params = null
  const model = stubbedModel(new MockedBinding(), (p) => {
    params = p
  })
  await model.load()
  t.alike(params.coreml, { generate: 'background', cacheDir: '/cache' })
  t.absent(params.useCoreML, 'the JS-only keys stay out of the native config')
  t.absent(params.coremlCacheDir)
  await model.destroy()
})

test('coreml options: per-call options are rejected on every entry point', async (t) => {
  const model = stubbedModel(new MockedBinding())
  await model.load()
  for (const fields of [{ useCoreML: true }, { coremlCacheDir: '/c' }, { coreml: {} }]) {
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
  streamer.onStats({ totalTime: 1, dacBackend: 'ggml', decoderBackend: 'ggml', coremlPending: 1 })
  await tick()
  streamer.onStats({
    totalTime: 1,
    dacBackend: 'coreml-ane',
    decoderBackend: 'ggml',
    coremlPending: 0
  })
  await tick()
  streamer.onStats({ totalTime: 1, dacBackend: 'coreml-ane', codecBackend: 'coreml-gpu' })
  await tick()
  const stats = host.ended[0]
  t.is(stats.dacBackend, 'mixed', 'sentences on different backends report mixed')
  t.is(stats.decoderBackend, 'ggml', 'a label every sentence agreed on is kept')
  t.is(stats.codecBackend, 'coreml-gpu', 'a label one sentence reported is kept')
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

test('assessFit: Core ML fields resolve into the native coreml object as a load would', (t) => {
  const request = {
    engineType: 'parler',
    parlerModelPath: './parler.gguf',
    useCoreML: true,
    coremlCacheDir: '/cache',
    coremlStrict: true,
    coreml: { memoryBudgetBytes: 1024 }
  }
  const native = nativeFitRequest(request)
  t.alike(native.coreml, {
    memoryBudgetBytes: 1024,
    use: 'require',
    generate: 'background',
    cacheDir: '/cache'
  })
  t.absent(native.useCoreML)
  t.absent(native.coremlCacheDir)
  t.is(native.coremlStrict, true, 'Parler aliases still reach its config builder')
  t.is(request.useCoreML, true, 'the caller request is not modified')
  t.alike(nativeFitRequest({ engineType: 'supertonic', supertonicModelPath: './s.gguf' }).coreml, {
    generate: 'never'
  })
  t.exception(
    () =>
      nativeFitRequest({
        engineType: 'audio8',
        audio8LmPath: 'a',
        audio8CodecDecoderPath: 'b',
        useCoreML: true
      }),
    /assessFit: useCoreML requires coremlCacheDir/
  )
  const pocket = {
    engineType: 'pocket',
    pocketFlowModelPath: 'f',
    pocketMimiModelPath: 'm',
    pocketFrontendPath: 'p',
    text: 'x'
  }
  t.absent(nativeFitRequest(pocket).coreml)
  t.exception(() => nativeFitRequest({ ...pocket, coreml: {} }), /not supported by pocket/)
})

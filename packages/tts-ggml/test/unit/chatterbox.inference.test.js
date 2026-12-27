'use strict'

const test = require('brittle')
const TTSGgml = require('../../index.js')
const { TTSInterface } = require('../../tts.js')
const MockedBinding = require('../mock/MockedBinding.js')
const process = require('bare-process')

global.process = process

function createMockedModel({
  onOutput = () => {},
  binding = undefined,
  exclusiveRun = false
} = {}) {
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf'
    },
    config: { language: 'en' },
    opts: { stats: true },
    exclusiveRun
  })

  model._createAddon = (configurationParams, outputCb) => {
    const _binding = binding || new MockedBinding()
    const addon = new TTSInterface(_binding, configurationParams, outputCb)
    if (_binding.setBaseInferenceCallback) {
      _binding.setBaseInferenceCallback(onOutput)
    }
    return addon
  }
  return model
}

async function waitWithTimeout(promise, timeoutMs, message) {
  let timeoutId
  const timeoutPromise = new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    clearTimeout(timeoutId)
  }
}

test('Chatterbox: run returns audio output and stats', async (t) => {
  const events = []
  const callbackArity = []
  const model = createMockedModel({
    onOutput: function (addon, event, data, error) {
      callbackArity.push(arguments.length)
      events.push({ event, data, error })
    }
  })
  await model.load()

  const response = await model.run({ type: 'text', input: 'Hello world' })
  const outputs = []
  await response.onUpdate((data) => outputs.push(data)).await()

  t.ok(outputs.length > 0, 'Response should emit at least one update')
  t.ok(
    outputs.some((d) => d.outputArray),
    'Response should contain outputArray payload'
  )
  t.ok(
    outputs.every((d) => d.outputArray instanceof Int16Array),
    'Response outputArray should be an Int16Array'
  )
  t.ok(response.stats.totalSamples > 0, 'Response stats should include total samples')
  t.ok(events.length > 0, 'Raw addon callback should have been called')
  t.ok(
    callbackArity.every((length) => length === 4),
    'Native callbacks should not include a native jobId argument'
  )
  await model.unload()
})

test('Chatterbox: exclusiveRun does not deadlock run()', async (t) => {
  const model = createMockedModel({ exclusiveRun: true })
  await model.load()

  const response = await waitWithTimeout(
    model.run({ type: 'text', input: 'Hello with exclusive run' }),
    1000,
    'run() timed out under exclusiveRun'
  )

  await waitWithTimeout(response.await(), 1000, 'response.await() timed out under exclusiveRun')

  t.ok(response.stats.totalSamples > 0, 'Exclusive run should still produce runtime stats')
  await model.unload()
})

test('Chatterbox: reload reloads configuration', async (t) => {
  const model = createMockedModel()
  await model.load()

  const before = await model.run({ type: 'text', input: 'hello' })
  await before.await()

  await model.reload({ language: 'en' })
  const after = await model.run({ type: 'text', input: 'hello again' })
  await after.await()

  t.ok(after.stats.audioDurationMs > 0, 'Reloaded model should still produce stats')
  await model.unload()
})

test('Chatterbox: reload rejects an invalid output sample rate', async (t) => {
  const model = createMockedModel()
  await model.load()

  await t.exception(
    model.reload({ outputSampleRate: 7999 }),
    /outputSampleRate must be between 8000 and 192000/
  )
  await model.unload()
})

test('Chatterbox: exclusiveRun does not deadlock reload() or unload()', async (t) => {
  const model = createMockedModel({ exclusiveRun: true })
  await model.load()

  await waitWithTimeout(
    model.reload({ language: 'en' }),
    1000,
    'reload() timed out under exclusiveRun'
  )

  const response = await waitWithTimeout(
    model.run({ type: 'text', input: 'after reload' }),
    1000,
    'run() after reload timed out under exclusiveRun'
  )
  await waitWithTimeout(
    response.await(),
    1000,
    'response.await() after reload timed out under exclusiveRun'
  )

  await waitWithTimeout(model.unload(), 1000, 'unload() timed out under exclusiveRun')
  t.pass('exclusiveRun operations complete without deadlock')
})

test('Chatterbox: reload during in-flight job does not stay busy', async (t) => {
  const binding = new MockedBinding({ jobDelayMs: 100 })
  const model = createMockedModel({ binding })
  await model.load()

  const inFlight = await model.run({ type: 'text', input: 'hello before reload' })
  await model.reload({ language: 'en' })

  let rejected = false
  try {
    await inFlight.await()
  } catch (error) {
    rejected = true
    t.ok(String(error.message).includes('reloaded'), 'In-flight job should fail on reload')
  }
  t.ok(rejected, 'Reload should reject the in-flight response')

  // Let stale callbacks from the destroyed addon drain before submitting a new job.
  await new Promise((resolve) => setTimeout(resolve, 150))

  const afterReload = await model.run({ type: 'text', input: 'hello after reload' })
  await afterReload.await()
  t.ok(afterReload.stats.totalSamples > 0, 'Model should accept and complete jobs after reload')

  await model.unload()
})

test('Chatterbox: static methods return expected values', async (t) => {
  const modelKey = TTSGgml.getModelKey({})
  t.is(modelKey, 'tts-ggml', 'getModelKey should return "tts-ggml"')
  t.ok(TTSGgml.inferenceManagerConfig, 'inferenceManagerConfig should exist')
  t.is(
    TTSGgml.inferenceManagerConfig.noAdditionalDownload,
    true,
    'noAdditionalDownload should be true'
  )
})

test('Chatterbox: modelDir fills in the two GGUF paths', async (t) => {
  const path = require('bare-path')
  const model = new TTSGgml({
    files: { modelDir: './models' }
  })
  t.is(
    model._setup.paths.t3ModelPath,
    path.join('./models', 'chatterbox-t3-turbo.gguf'),
    'modelDir derives T3 GGUF path'
  )
  t.is(
    model._setup.paths.s3genModelPath,
    path.join('./models', 'chatterbox-s3gen.gguf'),
    'modelDir derives S3Gen GGUF path'
  )
})

test('Chatterbox: explicit t3Model / s3genModel override modelDir defaults', async (t) => {
  const model = new TTSGgml({
    files: {
      modelDir: './models',
      t3Model: '/abs/custom-t3.gguf',
      s3genModel: '/abs/custom-s3gen.gguf'
    }
  })
  t.is(model._setup.paths.t3ModelPath, '/abs/custom-t3.gguf', 'explicit t3Model wins over modelDir')
  t.is(
    model._setup.paths.s3genModelPath,
    '/abs/custom-s3gen.gguf',
    'explicit s3genModel wins over modelDir'
  )
})

test('Chatterbox: cancel propagates as job failure', async (t) => {
  const model = createMockedModel()
  await model.load()

  const response = await model.run({ type: 'text', input: 'cancel me' })
  await response.cancel()

  let failed = false
  try {
    await response.await()
  } catch (error) {
    failed = true
    t.ok(String(error.message).includes('cancel'), 'Cancelled response should reject')
  }

  t.ok(failed, 'Cancelled response should fail')
  await model.unload()
})

test('Chatterbox: nCtx forwards to ttsParams; omitted when unset', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }

  const capped = new TTSGgml({ files, config: { language: 'en' }, nCtx: 1024 })
  t.is(capped._buildTtsParams().nCtx, 1024, 'explicit nCtx forwarded to the addon')

  const uncapped = new TTSGgml({ files, config: { language: 'en' }, nCtx: 0 })
  t.is(
    uncapped._buildTtsParams().nCtx,
    0,
    'nCtx=0 (full GGUF context escape hatch) forwarded as-is'
  )

  const defaulted = new TTSGgml({ files, config: { language: 'en' } })
  t.absent(
    defaulted._buildTtsParams().nCtx,
    'nCtx omitted when unset so the addon applies its 2048 default'
  )
})

test('Chatterbox: kvCacheType forwards to ttsParams; omitted when unset', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }

  const explicit = new TTSGgml({ files, config: { language: 'en' }, kvCacheType: 'f32' })
  t.is(explicit._buildTtsParams().kvCacheType, 'f32', 'explicit kvCacheType forwarded to the addon')

  const defaulted = new TTSGgml({ files, config: { language: 'en' } })
  t.absent(
    defaulted._buildTtsParams().kvCacheType,
    'kvCacheType omitted when unset so the addon applies its f16 default'
  )
})

test('Chatterbox: enhancer GGUF path forwards lavasrEnhancerPath (no enhance flag)', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }

  const enhanced = new TTSGgml({
    files: { ...files, lavasrEnhancer: '/abs/enh.gguf' },
    config: { language: 'en' }
  })
  const params = enhanced._buildTtsParams()
  t.is(params.engineType, TTSGgml.ENGINE_CHATTERBOX, 'routes to chatterbox')
  t.is(params.lavasrEnhancerPath, '/abs/enh.gguf', 'enhancer GGUF path forwarded')
  t.absent(params.enhance, 'no separate enhance flag is forwarded')

  const plain = new TTSGgml({ files, config: { language: 'en' } })
  t.absent(plain._buildTtsParams().lavasrEnhancerPath, 'no enhancer params when absent')
})

test('Chatterbox: unknown enhancer.type is rejected at construction', (t) => {
  t.exception(
    () =>
      new TTSGgml({
        files: {
          t3Model: './models/chatterbox-t3-turbo.gguf',
          s3genModel: './models/chatterbox-s3gen.gguf',
          lavasrEnhancer: '/abs/enh.gguf'
        },
        config: { language: 'en' },
        enhancer: { type: 'nope' }
      }),
    /unknown enhancer\.type/,
    'a typo in enhancer.type throws instead of silently disabling enhancement'
  )
})

test('Chatterbox: enhancer + streamChunkTokens forwards both (streaming enhancement)', (t) => {
  // Previously rejected; the addon now enhances each native-streaming chunk via
  // a sliding-window StreamingEnhancer, so both knobs must reach the addon.
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf',
      lavasrEnhancer: '/abs/enh.gguf'
    },
    streamChunkTokens: 25,
    config: { language: 'en' }
  })
  const params = model._buildTtsParams()
  t.is(params.streamChunkTokens, 25, 'streamChunkTokens forwarded')
  t.is(params.lavasrEnhancerPath, '/abs/enh.gguf', 'enhancer path forwarded alongside streaming')
})

// === LavaSR denoiser param forwarding ===
// The denoiser mirrors the enhancer: enabled purely by the presence of a GGUF
// path, runs before the enhancer. The tts-cpp UL-UNAS forward is implemented in
// qvac-fabric-speech.cpp PR #78; these tests exercise the JS wiring (path
// forwarding + validation) without loading a model.

test('Chatterbox: files.lavasrDenoiser forwards lavasrDenoiserPath', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }
  const denoised = new TTSGgml({
    files: { ...files, lavasrDenoiser: '/abs/den.gguf' },
    config: { language: 'en' }
  })
  const params = denoised._buildTtsParams()
  t.is(params.engineType, TTSGgml.ENGINE_CHATTERBOX, 'routes to chatterbox')
  t.is(params.lavasrDenoiserPath, '/abs/den.gguf', 'denoiser GGUF path forwarded')

  const plain = new TTSGgml({ files, config: { language: 'en' } })
  t.absent(plain._buildTtsParams().lavasrDenoiserPath, 'no denoiser params when absent')
})

test('Chatterbox: denoiserPath via denoiser block forwards the path', (t) => {
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf'
    },
    config: { language: 'en' },
    denoiser: { type: 'lavasr', denoiserPath: '/abs/den.gguf' }
  })
  t.is(model._buildTtsParams().lavasrDenoiserPath, '/abs/den.gguf')
})

test('Chatterbox: unknown denoiser.type is rejected at construction', (t) => {
  t.exception(
    () =>
      new TTSGgml({
        files: {
          t3Model: './models/chatterbox-t3-turbo.gguf',
          s3genModel: './models/chatterbox-s3gen.gguf',
          lavasrDenoiser: '/abs/den.gguf'
        },
        config: { language: 'en' },
        denoiser: { type: 'nope' }
      }),
    /unknown denoiser\.type/,
    'a typo in denoiser.type throws instead of silently disabling denoising'
  )
})

test('Chatterbox: denoiser + streamChunkTokens is rejected (streaming denoise is a follow-up)', (t) => {
  t.exception(
    () =>
      new TTSGgml({
        files: {
          t3Model: './models/chatterbox-t3-turbo.gguf',
          s3genModel: './models/chatterbox-s3gen.gguf',
          lavasrDenoiser: '/abs/den.gguf'
        },
        streamChunkTokens: 25,
        config: { language: 'en' }
      }),
    /denoiser is not yet supported with native chunk streaming/,
    'denoiser + native chunk streaming throws (unlike the enhancer, which supports it)'
  )
})

test('Chatterbox: denoiser + streamChunkTokens 0 is accepted (0 means no streaming)', (t) => {
  t.execution(
    () =>
      new TTSGgml({
        files: {
          t3Model: './models/chatterbox-t3-turbo.gguf',
          s3genModel: './models/chatterbox-s3gen.gguf',
          lavasrDenoiser: '/abs/den.gguf'
        },
        streamChunkTokens: 0,
        streamFirstChunkTokens: 0,
        config: { language: 'en' }
      }),
    'an explicit 0 requests batch synthesis, so the denoiser stays allowed'
  )
})

test('Chatterbox: denoiser + streamFirstChunkTokens alone is accepted (batch)', (t) => {
  // The addon starts native chunk streaming on streamChunkTokens > 0 alone, so
  // a first-chunk size without it is still batch synthesis and must not cost
  // the caller the denoiser.
  t.execution(
    () =>
      new TTSGgml({
        files: {
          t3Model: './models/chatterbox-t3-turbo.gguf',
          s3genModel: './models/chatterbox-s3gen.gguf',
          lavasrDenoiser: '/abs/den.gguf'
        },
        streamFirstChunkTokens: 20,
        config: { language: 'en' }
      }),
    'streamFirstChunkTokens on its own does not start streaming'
  )
})

test('Chatterbox: denoiser and enhancer forward both paths (denoise before enhance)', (t) => {
  const model = new TTSGgml({
    files: {
      t3Model: './models/chatterbox-t3-turbo.gguf',
      s3genModel: './models/chatterbox-s3gen.gguf',
      lavasrEnhancer: '/abs/enh.gguf',
      lavasrDenoiser: '/abs/den.gguf'
    },
    config: { language: 'en' }
  })
  const params = model._buildTtsParams()
  t.is(params.lavasrEnhancerPath, '/abs/enh.gguf', 'enhancer path forwarded')
  t.is(params.lavasrDenoiserPath, '/abs/den.gguf', 'denoiser path forwarded alongside enhancer')
})

test('Chatterbox: outputSampleRate forwards to ttsParams; omitted when unset', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }

  const withRate = new TTSGgml({ files, config: { language: 'en', outputSampleRate: 22050 } })
  t.is(
    withRate._buildTtsParams().outputSampleRate,
    22050,
    'outputSampleRate forwarded to native params'
  )

  const noRate = new TTSGgml({ files, config: { language: 'en' } })
  t.absent(noRate._buildTtsParams().outputSampleRate, 'no outputSampleRate when unset')
})

test('Chatterbox: cfgRate forwards to ttsParams; omitted when unset', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }

  const override = new TTSGgml({ files, config: { language: 'en' }, cfgRate: 0.7 })
  t.is(override._buildTtsParams().cfgRate, 0.7, 'explicit cfgRate forwarded to the addon')

  const disabled = new TTSGgml({ files, config: { language: 'en' }, cfgRate: 0 })
  t.is(
    disabled._buildTtsParams().cfgRate,
    0,
    'cfgRate=0 (disable CFG) forwarded as-is, not treated as unset'
  )

  const defaulted = new TTSGgml({ files, config: { language: 'en' } })
  t.absent(
    defaulted._buildTtsParams().cfgRate,
    "cfgRate omitted when unset so the engine keeps the model's baked rate"
  )
})

test('Chatterbox: fabric length / split / CFM / sampling knobs forward to ttsParams', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }
  const knobs = {
    nPredict: 2500,
    maxSentenceChars: 180,
    crossfadeMs: 0,
    batchCfmSteps: 7,
    streamLeftContextTokens: 50,
    temperature: 0,
    topK: 0,
    topP: 0.9,
    repeatPenalty: 1,
    exaggeration: 0.8,
    cfgWeight: 0,
    minP: 0.05
  }
  const params = new TTSGgml({ files, config: { language: 'en' }, ...knobs })._buildTtsParams()
  for (const [knob, value] of Object.entries(knobs)) {
    t.is(params[knob], value, `${knob} forwarded as-is (zero is not treated as unset)`)
  }

  const defaults = new TTSGgml({ files, config: { language: 'en' } })._buildTtsParams()
  for (const knob of Object.keys(knobs)) {
    t.absent(defaults[knob], `${knob} omitted when unset (engine default)`)
  }
})

test('Chatterbox: cfmSteps stays the streaming count; batchCfmSteps is separate', (t) => {
  const files = {
    t3Model: './models/chatterbox-t3-turbo.gguf',
    s3genModel: './models/chatterbox-s3gen.gguf'
  }
  const params = new TTSGgml({
    files,
    config: { language: 'en' },
    streamChunkTokens: 25,
    cfmSteps: 1
  })._buildTtsParams()
  t.is(params.cfmSteps, 1)
  t.absent(params.batchCfmSteps, 'cfmSteps does not leak into the batch count')
})

test('Chatterbox: maxFrames is still rejected (its length cap is nPredict)', (t) => {
  t.exception(
    () =>
      new TTSGgml({
        files: {
          t3Model: './models/chatterbox-t3-turbo.gguf',
          s3genModel: './models/chatterbox-s3gen.gguf'
        },
        maxFrames: 100
      }),
    /maxFrames are parler\/audio8\/qwen3-tts-only/
  )
})

test('Chatterbox: chatterbox-only knobs are rejected on other engines', (t) => {
  for (const [knob, value, owners] of [
    ['nPredict', 100, /chatterbox-only/],
    ['maxSentenceChars', 180, /chatterbox-only/],
    ['crossfadeMs', 30, /chatterbox-only/],
    ['batchCfmSteps', 2, /chatterbox-only/],
    ['repeatPenalty', 1.2, /chatterbox\/qwen3-tts-only/],
    ['exaggeration', 0.5, /chatterbox-only/],
    ['cfgWeight', 0.5, /chatterbox-only/],
    ['minP', 0.05, /chatterbox-only/]
  ]) {
    t.exception(
      () =>
        new TTSGgml({
          engine: TTSGgml.ENGINE_SUPERTONIC,
          files: { supertonicModel: './models/supertonic.gguf' },
          [knob]: value
        }),
      owners,
      `${knob} on supertonic throws`
    )
  }
  t.exception(
    () =>
      new TTSGgml({
        engine: TTSGgml.ENGINE_SUPERTONIC,
        files: { supertonicModel: './models/supertonic.gguf' },
        temperature: 0.5
      }),
    /parler\/audio8\/qwen3-tts-only/,
    'temperature is still rejected on engines that do not sample'
  )
})

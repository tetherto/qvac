'use strict'

const test = require('brittle')
const ASRGgml = require('../../index.js')
const ParakeetMockedBinding = require('../mocks/ParakeetMockedBinding.js')
const { MODEL_PATH, getDriver, getAddon } = require('../mocks/createModel.js')
const { ParakeetInterface } = require('../../engines/parakeet/parakeet.js')
const { transitionCb, wait } = require('../mocks/utils.js')

const process = require('bare-process')
global.process = process

const SAMPLE_RATE = 16000
const SEGMENTS = [
  { text: 'Hola, ¿qué tal?', start: 0.5, end: 1.8, speaker: 'S01', speakerId: 0, toAppend: true },
  { text: 'Muy bien, gracias.', start: 2.1, end: 3.4, speaker: 'S02', speakerId: 1, toAppend: true }
]

class MossBinding extends ParakeetMockedBinding {
  constructor() {
    super()
    this.jobs = []
  }

  createInstance(interfaceType, configurationParams, outputCb, stateCb = null) {
    this.configurationParams = configurationParams
    return super.createInstance(
      interfaceType,
      { ...configurationParams, engineType: 'parakeet' },
      outputCb,
      stateCb
    )
  }

  runJob(handle, data) {
    if (handle !== this._handle) throw new Error('Invalid handle')
    this.jobs.push(data)
    process.nextTick(() => {
      this._callCallbacks('Output', SEGMENTS, null)
      this._callCallbacks(
        'RuntimeStats',
        { totalTime: 0.4, audioDurationMs: 3400, segments: 2, generatedTokens: 40 },
        null
      )
    })
    return true
  }
}

class ProgressBinding extends MossBinding {
  runJob(handle, data) {
    if (data.emitProgress) {
      process.nextTick(() =>
        this._callCallbacks(
          'NativeProgress',
          {
            type: 'progress',
            generatedTokens: 1,
            maxNewTokens: 32
          },
          null
        )
      )
    }
    return super.runJob(handle, data)
  }
}

function createMossModel({
  binding = new MossBinding(),
  mossTranscribeConfig = {},
  options = {}
} = {}) {
  const model = new ASRGgml({
    files: { model: MODEL_PATH },
    config: { engine: 'moss-transcribe', mossTranscribeConfig },
    ...options
  })
  const driver = getDriver(model)
  driver._createAddon = (configurationParams) =>
    new ParakeetInterface(
      binding,
      configurationParams,
      driver._outputCallback.bind(driver),
      transitionCb
    )
  return { model, binding }
}

function speech(seconds = 1) {
  return new Float32Array(seconds * SAMPLE_RATE).fill(0.1)
}

async function transcribe(model, options) {
  const response = await model.run(speech(), options)
  const segments = []
  await response
    .onUpdate((output) => {
      if (Array.isArray(output)) segments.push(...output)
    })
    .await()
  return segments
}

test('MOSS-Transcribe: the explicit engine builds the moss driver and native config', async (t) => {
  const { model, binding } = createMossModel({
    mossTranscribeConfig: { maxThreads: 6, useGPU: true, backendsDir: '/opt/backends' }
  })
  t.is(getDriver(model).engineType, ASRGgml.ENGINE_MOSS_TRANSCRIBE)
  await model.load()
  t.is(binding.configurationParams.engineType, 'moss-transcribe')
  t.is(binding.configurationParams.modelPath, MODEL_PATH)
  t.is(binding.configurationParams.maxThreads, 6)
  t.is(binding.configurationParams.useGPU, true)
  t.is(binding.configurationParams.backendsDir, '/opt/backends')
  await model.destroy()
})

test('MOSS-Transcribe: backend defaults preserve CPU and GPU auto selection', async (t) => {
  for (const useGPU of [false, true]) {
    const { model, binding } = createMossModel({ mossTranscribeConfig: { useGPU } })
    await model.load()
    t.is(binding.configurationParams.backend, 'auto')
    t.is(binding.configurationParams.useGPU, useGPU)
    await model.destroy()
  }
})

test('MOSS-Transcribe: explicit backend reaches the binding with either GPU flag', async (t) => {
  for (const backend of ['cpu', 'cuda', 'vulkan', 'CUDA1', 'Vulkan0']) {
    for (const useGPU of [false, true]) {
      const { model, binding } = createMossModel({ mossTranscribeConfig: { backend, useGPU } })
      await model.load()
      t.is(binding.configurationParams.backend, backend)
      t.is(binding.configurationParams.useGPU, useGPU)
      await model.destroy()
    }
  }
})

test('MOSS-Transcribe: invalid backend types are rejected before native creation', (t) => {
  for (const backend of [null, true, 1, {}, []]) {
    t.exception(
      () => createMossModel({ mossTranscribeConfig: { backend } }),
      /backend must be a string/
    )
  }
})

test('MOSS-Transcribe: the engine alias and config.engine both select it', (t) => {
  const aliased = new ASRGgml({ files: { model: MODEL_PATH }, engine: 'moss-transcribe' })
  t.is(getDriver(aliased).engineType, 'moss-transcribe')
})

test('MOSS-Transcribe: unknown config keys are rejected', (t) => {
  t.exception(
    () =>
      new ASRGgml({
        files: { model: MODEL_PATH },
        config: { engine: 'moss-transcribe', mossTranscribeConfig: { language: 'es' } }
      }),
    /language is not a valid parameter for mossTranscribeConfig/
  )
})

test('MOSS-Transcribe: segments carry the speaker label and id', async (t) => {
  const { model } = createMossModel()
  await model.load()
  const segments = await transcribe(model)
  t.is(segments.length, 2)
  t.is(segments[0].speaker, 'S01')
  t.is(segments[0].speakerId, 0)
  t.is(segments[1].speaker, 'S02')
  t.is(segments[1].start, 2.1)
  await model.destroy()
})

test('MOSS-Transcribe: a plain run sends only the audio', async (t) => {
  const { model, binding } = createMossModel()
  await model.load()
  await transcribe(model)
  t.is(binding.jobs.length, 1)
  t.is(binding.jobs[0].type, 'audio')
  t.ok(binding.jobs[0].input instanceof Float32Array, 'audio travels as Float32Array')
  t.absent(binding.jobs[0].hotwords, 'no hotwords unless asked for')
  await model.destroy()
})

test('MOSS-Transcribe: hotwords and maxNewTokens reach the native job', async (t) => {
  const { model, binding } = createMossModel()
  await model.load()
  await transcribe(model, { hotwords: ['QVAC', 'vcpkg', 'Parakeet'], maxNewTokens: 512 })
  t.alike(binding.jobs[0].hotwords, ['QVAC', 'vcpkg', 'Parakeet'])
  t.is(binding.jobs[0].maxNewTokens, 512)
  await model.destroy()
})

test('MOSS-Transcribe: a custom prompt reaches the native job', async (t) => {
  const { model, binding } = createMossModel()
  await model.load()
  await transcribe(model, { prompt: 'Transcribe the audio.' })
  t.is(binding.jobs[0].prompt, 'Transcribe the audio.')
  await model.destroy()
})

test('MOSS-Transcribe: null run options mean the model defaults', async (t) => {
  const { model, binding } = createMossModel()
  await model.load()
  await transcribe(model, null)
  t.absent(binding.jobs[0].hotwords, 'no hotwords sent')
  await model.destroy()
})

test('MOSS-Transcribe: malformed run options are rejected before queueing', async (t) => {
  const { model, binding } = createMossModel()
  await model.load()
  const cases = [
    [{ hotwords: 'QVAC' }, /hotwords must be an array/],
    [{ hotwords: [''] }, /non-empty strings/],
    [{ hotwords: ['x'.repeat(65)] }, /at most 64 UTF-8 bytes/],
    [{ hotwords: ['技'.repeat(22)] }, /at most 64 UTF-8 bytes/],
    [{ hotwords: Array.from({ length: 65 }, (_, i) => `w${i}`) }, /up to 64/],
    [{ prompt: 7 }, /prompt must be a string/],
    [{ prompt: 'x', hotwords: ['QVAC'] }, /cannot be combined with hotwords/],
    [{ prompt: '技'.repeat(2731) }, /at most 8192 UTF-8 bytes/],
    [{ maxNewTokens: -1 }, /maxNewTokens must be an integer in \[0, 2147483647\]/],
    [{ maxNewTokens: 1.5 }, /maxNewTokens must be an integer/],
    [{ maxNewTokens: 2 ** 32 + 10 }, /maxNewTokens must be an integer/],
    [{ language: 'es' }, /language is not a valid moss-transcribe run option/]
  ]
  for (const [options, pattern] of cases) {
    await t.exception(model.run(speech(), options), pattern)
  }
  t.is(binding.jobs.length, 0, 'no job queued')
  await model.destroy()
})

test('MOSS-Transcribe: streaming and reload are not supported', async (t) => {
  const { model } = createMossModel()
  await model.load()
  await t.exception(model.runStreaming(speech()), /moss-transcribe transcribes whole recordings/)
  await t.exception(model.reload({}))
  await model.destroy()
})

test('MOSS-Transcribe: run options on the parakeet engine are rejected', async (t) => {
  const model = new ASRGgml({ files: { model: MODEL_PATH }, config: { engine: 'parakeet' } })
  const driver = getDriver(model)
  driver._createAddon = (configurationParams) =>
    new ParakeetInterface(
      new ParakeetMockedBinding(),
      configurationParams,
      driver._outputCallback.bind(driver),
      transitionCb
    )
  await model.load()
  await t.exception(
    model.run(speech(), { hotwords: ['QVAC'] }),
    /run options are moss-transcribe only \(engine is parakeet\)/
  )
  t.ok(getAddon(model), 'the parakeet instance stays usable')
  await model.destroy()
})

test('MOSS progress is per-call and separate from transcript output', async (t) => {
  const { model, binding } = createMossModel({ binding: new ProgressBinding() })
  await model.load()
  const updates = []
  const first = await transcribe(model, { onProgress: (p) => updates.push(p), maxNewTokens: 32 })
  t.alike(first, SEGMENTS)
  t.alike(updates, [{ type: 'progress', generatedTokens: 1, maxNewTokens: 32 }])
  t.is(binding.jobs[0].emitProgress, true)
  t.absent(binding.jobs[0].onProgress)
  await transcribe(model)
  t.is(updates.length, 1)
  t.absent(binding.jobs[1].emitProgress)
  await model.destroy()
})

test('MOSS rejects an invalid progress callback before queueing', async (t) => {
  const { model, binding } = createMossModel()
  await model.load()
  await t.exception(model.run(speech(), { onProgress: true }), /onProgress must be a function/)
  t.is(binding.jobs.length, 0)
  await model.destroy()
})

test('MOSS progress callback errors fail the job and allow a later request', async (t) => {
  const { model } = createMossModel({ binding: new ProgressBinding() })
  await model.load()
  const response = await model.run(speech(), {
    onProgress() {
      throw new Error('consumer callback failed')
    }
  })
  await t.exception(response.await(), /consumer callback failed/)
  const next = await transcribe(model)
  t.alike(next, SEGMENTS)
  await model.destroy()
})

test('MOSS: a run started while a progress-callback cancel is pending completes after it', async (t) => {
  const binding = new ProgressBinding()
  const { model } = createMossModel({ binding, options: { exclusiveRun: false } })
  await model.load()

  // Hold the native cancel the throwing callback starts.
  let releaseCancel
  const cancelGate = new Promise((resolve) => {
    releaseCancel = resolve
  })
  let cancels = 0
  const cancel = binding.cancel.bind(binding)
  binding.cancel = async (handle) => {
    cancels++
    await cancelGate
    return cancel(handle)
  }

  const first = await model.run(speech(), {
    onProgress() {
      throw new Error('consumer callback failed')
    }
  })
  const firstSettled = first.await().then(
    () => 'resolved',
    (error) => error.message
  )
  await wait(5)
  t.is(cancels, 1, 'the callback error started a native cancel')

  const replacement = transcribe(model)
  await wait(5)
  t.is(binding.jobs.length, 1, 'the replacement waits for the pending cancel')

  releaseCancel()
  t.is(
    await firstSettled,
    'consumer callback failed',
    'the first request fails with its callback error'
  )
  t.alike(await replacement, SEGMENTS, 'the replacement completes')
  t.is(binding.jobs.length, 2, 'the replacement reached native after the cancel')

  await model.destroy()
})

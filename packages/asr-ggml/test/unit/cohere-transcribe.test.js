'use strict'

const test = require('brittle')
const ASRGgml = require('../../index.js')
const ParakeetMockedBinding = require('../mocks/ParakeetMockedBinding.js')
const { MODEL_PATH, getDriver } = require('../mocks/createModel.js')
const { ParakeetInterface } = require('../../engines/parakeet/parakeet.js')
const { transitionCb } = require('../mocks/utils.js')

const process = require('bare-process')
global.process = process

const FILES = { model: MODEL_PATH, encoder: MODEL_PATH }
const SEGMENTS = [
  { text: 'Guten Morgen.', start: 0, end: 30.4, toAppend: true },
  { text: 'Auf Wiedersehen.', start: 30.4, end: 41, toAppend: true }
]
const STATS = { totalTime: 0.4, audioDurationMs: 41000, segments: 2, generatedTokens: 12 }

class CohereBinding extends ParakeetMockedBinding {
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
    this.jobs.push(data)
    process.nextTick(() => {
      this._callCallbacks('Output', SEGMENTS, null)
      this._callCallbacks('RuntimeStats', STATS, null)
    })
    return true
  }
}

function createCohereModel(cohereTranscribeConfig = {}, files = FILES) {
  const binding = new CohereBinding()
  const model = new ASRGgml({
    files,
    config: { engine: 'cohere-transcribe', cohereTranscribeConfig }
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

async function transcribe(model, options) {
  const response = await model.run(new Float32Array(16000).fill(0.1), options)
  const segments = []
  await response.onUpdate((output) => segments.push(...output)).await()
  return { segments, stats: response.stats }
}

test('Cohere Transcribe: both files and the defaults reach the native config', async (t) => {
  const { model, binding } = createCohereModel()
  t.is(model.getEngineType(), ASRGgml.ENGINE_COHERE_TRANSCRIBE)
  await model.load()
  t.alike(binding.configurationParams, {
    engineType: 'cohere-transcribe',
    modelPath: MODEL_PATH,
    encoderPath: MODEL_PATH,
    maxThreads: 0,
    useGPU: false,
    backend: 'auto'
  })
  await model.destroy()
})

test('Cohere Transcribe: threads and backend are forwarded', async (t) => {
  const { model, binding } = createCohereModel({ maxThreads: 6, useGPU: true, backend: 'CUDA1' })
  await model.load()
  t.is(binding.configurationParams.maxThreads, 6)
  t.is(binding.configurationParams.useGPU, true)
  t.is(binding.configurationParams.backend, 'CUDA1')
  await model.destroy()
})

test('Cohere Transcribe: the audio encoder file is required', (t) => {
  t.exception(
    () => createCohereModel({}, { model: MODEL_PATH }),
    /files\.encoder is required for the cohere-transcribe engine/
  )
  t.exception(
    () => createCohereModel({}, { model: MODEL_PATH, encoder: '/nonexistent/mmproj.gguf' }),
    /\/nonexistent\/mmproj\.gguf/
  )
})

test('Cohere Transcribe: invalid load-time config is rejected', (t) => {
  t.exception(
    () => createCohereModel({ language: 'en' }),
    /language is not a valid parameter for cohereTranscribeConfig/
  )
  t.exception(() => createCohereModel({ backend: 1 }), /backend must be a string/)
  for (const maxThreads of [-1, 1.5, '4']) {
    t.exception(
      () => createCohereModel({ maxThreads }),
      /maxThreads must be a non-negative integer/
    )
  }
})

test('Cohere Transcribe: segments and stats reach the caller', async (t) => {
  const { model } = createCohereModel()
  await model.load()
  const { segments, stats } = await transcribe(model)
  t.alike(segments, SEGMENTS)
  t.is(stats.generatedTokens, STATS.generatedTokens)
  await model.destroy()
})

test('Cohere Transcribe: language and clean apply to one request', async (t) => {
  const { model, binding } = createCohereModel()
  await model.load()
  await transcribe(model, { language: 'de', clean: true })
  await transcribe(model, { language: undefined })
  t.is(binding.jobs[0].language, 'de')
  t.is(binding.jobs[0].clean, true)
  t.absent('language' in binding.jobs[1])
  t.absent('clean' in binding.jobs[1])
  await model.destroy()
})

test('Cohere Transcribe: invalid run options are rejected before any audio is sent', async (t) => {
  const { model, binding } = createCohereModel()
  await model.load()
  await t.exception(model.run(new Float32Array(16), { language: 'ru' }), /language must be one of/)
  await t.exception(model.run(new Float32Array(16), { clean: 'yes' }), /clean must be a boolean/)
  await t.exception(
    model.run(new Float32Array(16), { hotwords: ['QVAC'] }),
    /hotwords is not a valid cohere-transcribe run option/
  )
  t.is(binding.jobs.length, 0)
  await model.destroy()
})

test('Cohere Transcribe: streaming and reload are not supported', async (t) => {
  const { model } = createCohereModel()
  await model.load()
  await t.exception(
    model.runStreaming(new Float32Array(16)),
    /cohere-transcribe transcribes whole recordings; use run\(\)/
  )
  await t.exception(model.reload(), /reload on the cohere-transcribe engine/)
  await model.destroy()
})

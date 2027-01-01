'use strict'

// binding.browser.js for the Parakeet engine over a fake engine, driven
// through ASRGgml and ParakeetInterface as the browser build is. The
// WebAssembly build itself is checked in Chrome (docs/browser.md).
const test = require('brittle')
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { MODEL_PATH, GGUF_FIXTURE_PATH, createParakeetModel } = require('../mocks/createModel.js')
const { wait } = require('../mocks/utils.js')
const { FakeFile, fakeEngines: createFakeEngines } = require('../mocks/browserEngine.js')

const WEBGPU_INFO = {
  backendDevice: 'GPU',
  backendId: 5,
  backendName: 'WebGPU',
  backendDescription: 'WebGPU',
  encoderBackend: 'WebGPU',
  encoderOnCoreml: false,
  modelType: 'tdt',
  supportsCacheAwareStreaming: false
}
const STATS = { totalTime: 30, audioDurationMs: 1000, totalSamples: 16000, backendId: 5 }
const TRANSCRIPT = {
  text: 'hello',
  toAppend: true,
  start: 0,
  end: 1,
  id: 0,
  isEndOfTurn: false,
  startsWord: true
}
const DIARIZER_PATH = GGUF_FIXTURE_PATH

function mountFile(path, name) {
  const files = (globalThis[MOUNTED_FILES_KEY] ??= new Map())
  files.set(path, new FakeFile(name, 1))
}

function mountModels() {
  mountFile(MODEL_PATH, 'parakeet-tdt.gguf')
  mountFile(DIARIZER_PATH, 'sortformer.gguf')
}

async function defaultRun(options, [native, jobId]) {
  await wait(5)
  options.qvacEmit(native, jobId, 'Output', JSON.stringify([TRANSCRIPT]))
  options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
  return 0
}

// Polls the cancel flag as ParakeetModel does through its hook, then fails
// the job the way it does.
async function cancellableRun(options, [native, jobId], engine) {
  while (!options.qvacCancelled(native, jobId)) await wait(2)
  engine.sawCancel = true
  const error = { error: 'Job cancelled', code: '[ Addon :: InternalError ]' }
  options.qvacEmit(native, jobId, 'Error', JSON.stringify(error))
  engine.result = JSON.stringify(error)
  return -1
}

function fakeEngines(run = defaultRun, backendInfo = WEBGPU_INFO) {
  return createFakeEngines(binding, { run, backendInfo })
}

function parakeetModel(parakeetConfig = {}) {
  mountModels()
  return createParakeetModel({ binding, parakeetConfig }).model
}

async function collect(response) {
  const outputs = []
  for await (const output of response.iterate()) outputs.push(output)
  return outputs
}

function calls(engine, name) {
  return engine.calls.filter(([call]) => call === name)
}

function createConfig(engine) {
  return JSON.parse(calls(engine, 'qvac_web_create')[0][1])
}

test('a Parakeet model loads, runs and reports the engine backend', async (t) => {
  const engines = fakeEngines()
  const model = parakeetModel({ useGPU: true })
  t.alike(model.getBackendInfo(), null, 'no backend before load')
  await model.load()
  const [engine] = engines
  t.ok(calls(engine, 'qvac_web_activate').length === 1, 'load() waits for the engine to load')
  t.alike(model.getBackendInfo(), WEBGPU_INFO, 'backend info comes from the loaded engine')

  const config = createConfig(engine)
  t.is(config.engineType, 'parakeet')
  t.is(config.useGPU, true)
  t.is(config.modelPath, `${[...engine.mounts][0]}/parakeet-tdt.gguf`, 'the mounted model')
  t.absent('path' in config)

  const response = await model.run(new Float32Array([0.25, -0.5, 1]))
  t.alike((await collect(response)).flat(), [TRANSCRIPT])
  const [run] = calls(engine, 'qvac_web_run_parakeet')
  t.is(run[3], 0, 'no speaker probabilities unless asked for')
  t.alike(
    new Float32Array(Uint8Array.from(engine.staged.flatMap((chunk) => [...chunk])).buffer),
    new Float32Array([0.25, -0.5, 1]),
    'the samples reach the engine as float32'
  )
  const stages = calls(engine, 'qvac_web_stage_floats')
  t.ok(stages.length > 0, 'staged straight into the float vector the model runs on')
  t.ok(
    stages.every((stage) => stage[5] === 3),
    'every chunk names the full sample count, so the vector is reserved once'
  )
  t.is(calls(engine, 'qvac_web_stage_audio').length, 0)
  await model.destroy()
  t.is(engine.mounts.size, 0, 'destroy unmounts the model')
})

test('runJob stages exactly the Float32Array view, copied when the job starts', async (t) => {
  const engines = fakeEngines()
  mountModels()
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH },
    () => {}
  )
  await binding.activate(handle)
  const backing = new Float32Array([9, 1, 2, 3, 9])
  const view = backing.subarray(1, 4)
  const events = []
  handle.outputCb = (_owner, event) => events.push(event)
  t.ok(binding.runJob(handle, { type: 'audio', input: view }))
  view[0] = 7
  await handle.job.done
  const [engine] = engines
  t.alike(new Float32Array(engine.staged[0].buffer), new Float32Array([1, 2, 3]))
  t.alike(events, ['Output', 'JobEnded'])
  await binding.destroyInstance(handle)
})

test('runJob rejects input the Bare binding rejects', async (t) => {
  fakeEngines()
  mountModels()
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH },
    () => {}
  )
  await binding.activate(handle)
  t.exception.all(
    () => binding.runJob(handle, { type: 'audio', input: new Uint8Array(8) }),
    /Audio input must be a Float32Array/
  )
  t.exception.all(
    () =>
      binding.runJob(handle, {
        type: 'audio',
        input: new Float32Array(4),
        includeSpeakerProbabilities: 'yes'
      }),
    /includeSpeakerProbabilities to be of type boolean/
  )
  t.absent(handle.job, 'no job was started')
  t.ok(
    binding.runJob(handle, {
      type: 'audio',
      input: new Float32Array(4),
      includeSpeakerProbabilities: null
    })
  )
  await handle.job.done
  await binding.destroyInstance(handle)
})

test('speaker probabilities reach the caller as a Float32Array', async (t) => {
  const values = new Float32Array([0.1, 0.9, 0.8, 0.2])
  const engines = fakeEngines(async (options, [native, jobId, includeProbabilities]) => {
    await wait(5)
    const transcript = {
      ...TRANSCRIPT,
      text: 'Speaker 0: 0.00 - 0.16',
      speakerSegments: [{ speakerId: 0, start: 0, end: 0.16 }]
    }
    if (includeProbabilities) {
      options.qvacValues(native, jobId, values)
      transcript.speakerProbabilities = {
        values: null,
        frames: 2,
        speakers: 2,
        frameStrideSeconds: 0.08
      }
    }
    options.qvacEmit(native, jobId, 'Output', JSON.stringify([transcript]))
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    return 0
  })
  const model = parakeetModel()
  await model.load()
  const [output] = (
    await collect(await model.run(new Float32Array(4), { includeSpeakerProbabilities: true }))
  ).flat()
  t.is(calls(engines[0], 'qvac_web_run_parakeet')[0][3], 1, 'asked of the engine')
  t.ok(output.speakerProbabilities.values instanceof Float32Array)
  t.alike(output.speakerProbabilities, { values, frames: 2, speakers: 2, frameStrideSeconds: 0.08 })
  t.alike(output.speakerSegments, [{ speakerId: 0, start: 0, end: 0.16 }])
  const [plain] = (await collect(await model.run(new Float32Array(4)))).flat()
  t.absent('speakerProbabilities' in plain)
  await model.destroy()
})

test('VAD and end-of-turn events of a chunked run reach the caller', async (t) => {
  const vad = {
    type: 'vad',
    speaking: true,
    score: 0.2,
    timestamp: 0.5,
    chunkIndex: 0,
    source: 'energy'
  }
  const turn = {
    type: 'endOfTurn',
    source: 'model-eou',
    timestamp: 1,
    chunkIndex: 1,
    confidence: 0.9
  }
  fakeEngines(async (options, [native, jobId]) => {
    await wait(5)
    options.qvacEmit(native, jobId, 'Output', JSON.stringify(vad))
    options.qvacEmit(native, jobId, 'Output', JSON.stringify([TRANSCRIPT]))
    options.qvacEmit(native, jobId, 'Output', JSON.stringify(turn))
    options.qvacEmit(native, jobId, 'Output', '[]')
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    return 0
  })
  const model = parakeetModel({ streaming: true, streamingEnergyVad: true })
  await model.load()
  const outputs = await collect(await model.run(new Float32Array(4)))
  t.alike(outputs, [vad, [TRANSCRIPT], turn])
  await model.destroy()
})

function fail(engine, message, code = '[ Addon :: InvalidArgument ]') {
  engine.result = JSON.stringify({ error: message, code })
  return -1
}

test('a failed load rejects load() and releases the model file', async (t) => {
  const engines = createFakeEngines(binding, {
    run: defaultRun,
    backendInfo: WEBGPU_INFO,
    answer: (name, _args, engine) =>
      name === 'qvac_web_activate' ? fail(engine, 'no GGUF available') : undefined
  })
  const model = parakeetModel()
  await t.exception(() => model.load(), /no GGUF available/)
  const [engine] = engines
  t.is(engine.mounts.size, 0, 'nothing stays mounted')
  t.is(calls(engine, 'qvac_web_destroy').length, 1, 'the native model is released')
})

test('speaker attribution mounts both models and releases them together', async (t) => {
  const engines = fakeEngines()
  const model = parakeetModel({
    speakerAttribution: { modelPath: DIARIZER_PATH, minSegmentMs: 200 }
  })
  await model.load()
  const [engine] = engines
  const config = createConfig(engine)
  const mounted = [...engine.mounts]
  t.is(mounted.length, 2)
  t.is(config.modelPath, `${mounted[0]}/parakeet-tdt.gguf`)
  t.alike(config.speakerAttribution, {
    modelPath: `${mounted[1]}/sortformer.gguf`,
    minSegmentMs: 200
  })
  await model.destroy()
  t.is(engine.mounts.size, 0)
})

test('a speaker attribution model that fails to mount leaves nothing mounted', async (t) => {
  const engines = fakeEngines()
  const model = parakeetModel({ speakerAttribution: { modelPath: '/models/missing.gguf' } })
  await t.exception.all(() => model.load())
  const [engine] = engines
  t.ok(calls(engine, 'mount').length === 1, 'the ASR model was mounted first')
  t.is(engine.mounts.size, 0, 'and released')
  t.is(calls(engine, 'qvac_web_create').length, 0, 'the engine never saw the config')
})

test('a speaker attribution load that fails releases both models', async (t) => {
  const engines = createFakeEngines(binding, {
    run: defaultRun,
    backendInfo: WEBGPU_INFO,
    answer: (name, _args, engine) =>
      name === 'qvac_web_activate'
        ? fail(engine, 'speakerAttribution.modelPath must identify a diarization model')
        : undefined
  })
  const model = parakeetModel({ speakerAttribution: { modelPath: DIARIZER_PATH } })
  await t.exception(() => model.load(), /must identify a diarization model/)
  t.is(engines[0].mounts.size, 0)
})

test('cancel stops a running job and the model runs again, 20 times', async (t) => {
  let cancelling = true
  const engines = fakeEngines((options, args, engine) =>
    cancelling ? cancellableRun(options, args, engine) : defaultRun(options, args)
  )
  const model = parakeetModel()
  await model.load()
  for (let i = 0; i < 20; i++) {
    cancelling = true
    const response = await model.run(new Float32Array(16))
    await wait(3)
    await model.cancel()
    await t.exception(() => response.await(), /cancel/i)
    t.ok(engines[0].sawCancel, 'the engine saw the cancel')
    engines[0].sawCancel = false
    cancelling = false
    t.alike((await collect(await model.run(new Float32Array(16)))).flat(), [TRANSCRIPT])
  }
  await model.destroy()
})

test('an engine error fails the job with its message', async (t) => {
  fakeEngines((options, [native, jobId], engine) => {
    const error = {
      error: 'Inference error: engine exploded',
      code: '[ Parakeet :: InferenceFailed ]'
    }
    options.qvacEmit(native, jobId, 'Error', JSON.stringify(error))
    engine.result = JSON.stringify(error)
    return -1
  })
  const model = parakeetModel()
  await model.load()
  const response = await model.run(new Float32Array(16))
  await t.exception(() => response.await(), /engine exploded/)
  await model.destroy()
})

test('reload of a Parakeet handle is rejected at once, as natively', async (t) => {
  const engines = fakeEngines()
  mountModels()
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH },
    () => {}
  )
  const reload = () => binding.reload(handle, { engineType: 'parakeet', modelPath: DIARIZER_PATH })
  for (const state of ['before load', 'after load']) {
    let error = null
    try {
      reload()
    } catch (thrown) {
      error = thrown
    }
    t.is(error?.code, '[ Parakeet :: ReloadNotSupported ]', state)
    t.is(
      error?.message,
      'reload is not supported for the parakeet engine; destroy and recreate the instance'
    )
    if (state === 'before load') await binding.activate(handle)
  }
  const [engine] = engines
  t.is(calls(engine, 'qvac_web_reload').length, 0, 'the engine is not entered')
  t.is(calls(engine, 'mount').length, 1, 'nothing new mounted')
  await binding.destroyInstance(handle)
})

test('engine and model path keys are read as native reads them', (t) => {
  fakeEngines()
  mountModels()
  const create = (params) => binding.createInstance({}, params, () => {})
  t.is(create({ engineType: null, modelPath: MODEL_PATH }).engineType, 'parakeet', 'null is unset')
  t.is(create({ engineType: '', contextParams: { model: MODEL_PATH } }).engineType, 'whisper')
  const rejects = [
    [{ engineType: 5, modelPath: MODEL_PATH }, 'engineType'],
    [{ engineType: 'parakeet', modelPath: MODEL_PATH, path: 5 }, 'path'],
    [{ engineType: 'parakeet', modelPath: 5, path: MODEL_PATH }, 'modelPath'],
    [{ modelPath: 5, contextParams: { model: MODEL_PATH } }, 'modelPath']
  ]
  for (const [params, name] of rejects) {
    let error = null
    try {
      create(params)
    } catch (thrown) {
      error = thrown
    }
    t.is(error?.message, `Expected property ${name} to be of type string`, JSON.stringify(params))
    t.is(error?.code, '[ General :: InvalidArgument ]')
  }
})

test('ASRGgml reload of a Parakeet model loads the new configuration', async (t) => {
  const engines = fakeEngines()
  const model = parakeetModel({ language: 'en' })
  await model.load()
  await model.reload({ parakeetConfig: { language: 'de' } })
  const creates = engines.flatMap((engine) => calls(engine, 'qvac_web_create'))
  t.alike(
    creates.map(([, config]) => JSON.parse(config).language),
    ['en', 'de']
  )
  t.alike((await collect(await model.run(new Float32Array(16)))).flat(), [TRANSCRIPT])
  await model.destroy()
  t.ok(
    engines.every((engine) => engine.mounts.size === 0),
    'nothing left mounted'
  )
})

test('live Parakeet streaming is not part of this build', async (t) => {
  fakeEngines()
  mountModels()
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH },
    () => {}
  )
  await binding.activate(handle)
  for (const call of [
    () => binding.startStreaming(handle, {}),
    () => binding.appendStreamingAudio(handle, { type: 'audio', input: new Float32Array(4) }),
    () => binding.endStreaming(handle)
  ]) {
    t.exception(call, /Live Parakeet streaming is not supported in the browser build/)
  }
  await binding.destroyInstance(handle)
})

test('getBackendInfo before load reports the native Parakeet defaults', (t) => {
  mountModels()
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH },
    () => {}
  )
  t.alike(binding.getBackendInfo(handle), {
    backendDevice: 'CPU',
    backendId: 0,
    backendName: 'CPU',
    backendDescription: '',
    encoderBackend: 'CPU',
    encoderOnCoreml: false,
    modelType: '',
    supportsCacheAwareStreaming: false
  })
})

const UNKNOWN = {
  status: 'unknown',
  devices: [],
  stats: {},
  reason: 'backend-memory-unavailable'
}

function fitRequests(engine) {
  return calls(engine, 'qvac_web_fit').map(([, request]) => JSON.parse(request))
}

test('assessFit runs the Parakeet fitter on the mounted model and reports unknown', async (t) => {
  const engines = fakeEngines()
  mountModels()
  t.alike(await binding.assessFit({ modelPath: MODEL_PATH }), UNKNOWN, 'Parakeet is the default')
  t.alike(
    await binding.assessFit({
      engine: 'parakeet',
      modelPath: MODEL_PATH,
      gpuLayers: 99,
      audioSeconds: 60,
      backend: 'webgpu',
      backendsDir: '/ignored',
      speakerCount: 'ignored'
    }),
    UNKNOWN
  )
  const [first, second] = engines.flatMap(fitRequests)
  t.is(first.engine, 'parakeet')
  t.ok(first.modelPath.endsWith('/parakeet-tdt.gguf'), 'the mounted model')
  t.alike(
    { ...second, modelPath: undefined },
    { engine: 'parakeet', backend: 'webgpu', audioSeconds: 60, gpuLayers: 99, modelPath: undefined }
  )
  t.ok(
    engines.every((engine) => engine.mounts.size === 0),
    'the fits leave nothing mounted'
  )
})

test('assessFit rejects what the native request parser rejects', async (t) => {
  const engines = fakeEngines()
  mountModels()
  const rejects = [
    [
      { modelPath: MODEL_PATH, audioSeconds: -1 },
      /assessFit: audioSeconds must be a non-negative count/
    ],
    [
      { modelPath: MODEL_PATH, gpuLayers: NaN },
      /assessFit: gpuLayers must be a non-negative count/
    ],
    [
      { modelPath: MODEL_PATH, marginBytes: Infinity },
      /assessFit: marginBytes must be a non-negative count/
    ],
    [{ modelPath: MODEL_PATH, threads: '4' }, /Expected property threads to be of type number/],
    [{ modelPath: MODEL_PATH, backend: 5 }, /Expected property backend to be of type string/],
    [{ modelPath: 7 }, /Expected property modelPath to be of type string/],
    [{ engine: 'canary', modelPath: MODEL_PATH }, /Unknown fit engine: canary/],
    [
      { engine: 'whisper', modelPath: MODEL_PATH, flashAttn: 1 },
      /Expected property flashAttn to be of type boolean/
    ],
    [
      { engine: 'whisper', modelPath: MODEL_PATH, decoders: -2 },
      /assessFit: decoders must be a non-negative count/
    ]
  ]
  for (const [request, message] of rejects) {
    const error = await binding.assessFit(request).catch((error) => error)
    t.ok(message.test(error.message), error.message)
    t.is(error.code, '[ General :: InvalidArgument ]')
  }
  await t.exception.all(() => binding.assessFit({ modelPath: 'tdt.gguf' }), /absolute OPFS path/)
  t.is(engines.length, 0, 'a refused request never reaches the engine')
})

test('assessFit rejects a model the fitter cannot read, as natively', async (t) => {
  const reasons = [
    ['model-unreadable', '[ General :: InvalidArgument ]'],
    ['invalid-arguments', '[ General :: InvalidArgument ]'],
    ['no-backend-device', '[ General :: InternalError ]']
  ]
  for (const [reason, code] of reasons) {
    createFakeEngines(binding, {
      run: defaultRun,
      backendInfo: WEBGPU_INFO,
      answer: (name, _args, engine) => {
        if (name !== 'qvac_web_fit') return undefined
        engine.result = JSON.stringify({ sized: false, reason })
        return 0
      }
    })
    mountModels()
    const error = await binding.assessFit({ modelPath: MODEL_PATH }).catch((error) => error)
    t.is(error.message, `assessFit: ${reason}`)
    t.is(error.code, code)
  }
  createFakeEngines(binding, {
    run: defaultRun,
    backendInfo: WEBGPU_INFO,
    answer: (name, _args, engine) => {
      if (name !== 'qvac_web_fit') return undefined
      engine.result = JSON.stringify({ sized: false, reason: 'measurement-failed' })
      return 0
    }
  })
  t.alike(await binding.assessFit({ modelPath: MODEL_PATH }), {
    ...UNKNOWN,
    reason: 'measurement-failed'
  })
})

// A fitter that checks its arguments before it opens the model, as the
// native fitters do: audioSeconds first, then whether the model can be read.
function orderedFitter() {
  const fits = []
  const engines = createFakeEngines(binding, {
    run: defaultRun,
    backendInfo: WEBGPU_INFO,
    answer: (name, args, engine) => {
      if (name !== 'qvac_web_fit') return undefined
      const request = JSON.parse(args[0])
      fits.push(request)
      const reason =
        request.modelPath === '' || request.audioSeconds === 0
          ? 'invalid-arguments'
          : request.modelPath.includes('/unreadable-')
            ? 'model-unreadable'
            : 'fits'
      engine.result = JSON.stringify({ sized: reason === 'fits', reason })
      return 0
    }
  })
  return { engines, fits }
}

test('assessFit lets the fitter reject in native order when the model is not there', async (t) => {
  const { engines, fits } = orderedFitter()
  const reject = (request) => binding.assessFit(request).catch((error) => error)

  const missing = await reject({ modelPath: '/models/missing.gguf' })
  t.is(missing.message, 'assessFit: model-unreadable')
  t.is(missing.code, '[ General :: InvalidArgument ]')
  t.not(fits.at(-1).modelPath, '/models/missing.gguf', 'the fitter gets a path that does not exist')

  const both = await reject({ modelPath: '/models/missing.gguf', audioSeconds: 0 })
  t.is(both.message, 'assessFit: invalid-arguments', 'the argument check comes first, as natively')

  const empty = await reject({ modelPath: '' })
  t.is(empty.message, 'assessFit: invalid-arguments', "an empty path is the fitter's to reject")
  t.is(empty.code, '[ General :: InvalidArgument ]')
  t.is(fits.at(-1).modelPath, '')
  t.is(engines.at(-1).mounts.size, 0, 'nothing stays mounted')
})

test('assessFit shares the engine with a loaded model and releases one it started', async (t) => {
  const engines = fakeEngines()
  mountModels()
  await binding.assessFit({ modelPath: MODEL_PATH })
  await binding.assessFit({ modelPath: MODEL_PATH })
  t.is(engines.length, 2, 'with no model loaded, each fit starts and releases an engine')
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH },
    () => {}
  )
  await binding.activate(handle)
  await binding.assessFit({ modelPath: MODEL_PATH })
  t.is(engines.length, 3, 'a fit while a model is loaded uses its engine')
  t.is(calls(engines[2], 'qvac_web_fit').length, 1)
  t.alike((await collectJob(handle)).events, ['Output', 'JobEnded'], 'the model still runs')
  await binding.destroyInstance(handle)
})

async function collectJob(handle) {
  const events = []
  handle.outputCb = (_owner, event) => events.push(event)
  binding.runJob(handle, { type: 'audio', input: new Float32Array(4) })
  await handle.job.done
  return { events }
}

test('the engine is inferred from a top-level model path, as natively', async (t) => {
  const engines = fakeEngines()
  mountModels()
  const handle = binding.createInstance({}, { modelPath: MODEL_PATH }, () => {})
  t.is(handle.engineType, 'parakeet')
  await binding.activate(handle)
  t.is(createConfig(engines[0]).engineType, 'parakeet')
  await binding.destroyInstance(handle)
  t.is(
    binding.createInstance({}, { contextParams: { model: MODEL_PATH } }, () => {}).engineType,
    'whisper'
  )
})

test('the config keeps what JSON would lose and path wins over modelPath', async (t) => {
  const engines = fakeEngines()
  mountModels()
  const handle = binding.createInstance(
    {},
    {
      engineType: 'parakeet',
      modelPath: '/models/unused.gguf',
      path: DIARIZER_PATH,
      seed: undefined,
      diarizationThreshold: NaN,
      prewarmAudioSeconds: Infinity
    },
    () => {}
  )
  await binding.activate(handle)
  const [engine] = engines
  const config = createConfig(engine)
  t.is(config.modelPath, `${[...engine.mounts][0]}/sortformer.gguf`)
  t.absent('path' in config)
  t.alike(config.seed, { $undefined: true })
  t.alike(config.diarizationThreshold, { $number: 'NaN' })
  t.alike(config.prewarmAudioSeconds, { $number: 'Infinity' })
  await binding.destroyInstance(handle)
})

test('overlapping destroyInstance calls release the handle once', async (t) => {
  const { ParakeetInterface } = require('../../engines/parakeet/parakeet.js')
  const { WhisperInterface } = require('../../engines/whisper/whisper.js')
  for (const [Interface, config] of [
    [ParakeetInterface, {}],
    [WhisperInterface, { whisperConfig: {}, contextParams: {}, miscConfig: {} }]
  ]) {
    const released = []
    const live = new Set()
    const fake = {
      createInstance: () => {
        const handle = {}
        live.add(handle)
        return handle
      },
      async destroyInstance(handle) {
        await wait(2)
        // Native throws for a handle it already released.
        if (!live.delete(handle)) throw new Error('Invalid handle')
        released.push(handle)
      }
    }
    const addon = new Interface(fake, config, () => {}, null)
    const results = await Promise.allSettled([addon.destroyInstance(), addon.destroyInstance()])
    t.alike(
      results.map((result) => result.status),
      ['fulfilled', 'fulfilled'],
      Interface.name
    )
    t.is(released.length, 1)
    await addon.destroyInstance()
    t.is(released.length, 1, 'a later call has nothing left to release')
  }
})

test('a job does not keep its audio in JavaScript while the engine runs it', async (t) => {
  const { spawnSync } = require('bare-subprocess')
  const path = require('bare-path')
  const probe = path.join(__dirname, '..', 'mocks', 'audio-retention-probe.js')
  for (const mode of ['parakeet', 'whisper']) {
    const result = spawnSync(Bare.argv[0], ['--expose-gc', probe, mode], { timeout: 30000 })
    const output = result.stdout.toString().trim().split('\n').at(-1)
    t.alike(
      JSON.parse(output),
      { mode, event: 'JobEnded', alive: false, inputAlive: false },
      `${mode}: the staged audio and the caller's input are collectable during the run`
    )
  }
})

// The browser engine reads the Parakeet config in C++ of its own
// (parseParakeetConfig), mirroring JSAdapter::buildParakeetConfig. A key added
// natively and not mirrored would be ignored silently in the browser.
test('the browser engine reads every Parakeet config key the Bare binding reads', (t) => {
  const fs = require('bare-fs')
  const path = require('bare-path')
  const root = path.join(__dirname, '..', '..', 'addon', 'src', 'js-interface')
  const body = (file, start) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    const from = text.indexOf(start)
    const to = text.indexOf('\n}\n', from)
    t.ok(from >= 0 && to > from, `${start} is in ${file}`)
    return text.slice(from, to)
  }
  // Every one-word string literal in each reader, counted: the keys it reads,
  // however it reads them, once per level it reads them at (a key read both at
  // the top level and in the nested `config` object counts twice).
  const keys = (text) => [...text.matchAll(/"(\w+)"/g)].map((match) => match[1]).sort()
  const native = keys(
    body('JSAdapter.cpp', 'JSAdapter::buildParakeetConfig') +
      body('JSAdapter.cpp', 'void readInnerModelParams(')
  )
  const web = keys(body('web/binding.cpp', 'parseParakeetConfig('))
  t.ok(native.length > 30, 'the native reader was found')
  t.alike(web, native)
})

test('cleanMode reaches the engine at load and in assessFit, as natively', async (t) => {
  const engines = fakeEngines()
  mountModels()
  const handle = binding.createInstance(
    {},
    { engineType: 'parakeet', modelPath: MODEL_PATH, cleanMode: true },
    () => {}
  )
  await binding.activate(handle)
  const [engine] = engines
  t.is(createConfig(engine).cleanMode, true, 'the load config carries cleanMode')
  await binding.assessFit({ modelPath: MODEL_PATH, cleanMode: true, audioSeconds: 10 })
  const fit = JSON.parse(calls(engine, 'qvac_web_fit').at(-1)[1])
  t.is(fit.cleanMode, true, 'the fit request carries cleanMode')
  const error = await binding
    .assessFit({ modelPath: MODEL_PATH, cleanMode: 'yes' })
    .catch((err) => err)
  t.is(error?.message, 'Expected property cleanMode to be of type boolean')
  await binding.destroyInstance(handle)
})

test('assessFit checks cleanMode before marginBytes, as natively', async (t) => {
  fakeEngines()
  mountModels()
  const error = await binding
    .assessFit({ modelPath: MODEL_PATH, cleanMode: 'x', marginBytes: -1 })
    .catch((err) => err)
  t.is(error?.message, 'Expected property cleanMode to be of type boolean')
})

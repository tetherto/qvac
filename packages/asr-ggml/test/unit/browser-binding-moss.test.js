'use strict'

// binding.browser.js for the MOSS-Transcribe engine over a fake engine, driven
// through ASRGgml, the MOSS driver and ParakeetInterface as the browser build
// is. The WebAssembly build itself is checked in Chrome (docs/browser.md).
const test = require('brittle')
const ASRGgml = require('../../index.js')
const binding = require('../../binding.browser.js')
const { ParakeetInterface } = require('../../engines/parakeet/parakeet.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { MODEL_PATH, getDriver } = require('../mocks/createModel.js')
const { transitionCb, wait } = require('../mocks/utils.js')
const { FakeFile, fakeEngines: createFakeEngines } = require('../mocks/browserEngine.js')

const WEBGPU_INFO = {
  backendDevice: 'GPU',
  backendId: 5,
  backendName: 'WebGPU',
  backendDescription: 'WebGPU',
  encoderBackend: 'WebGPU',
  encoderOnCoreml: false,
  modelType: 'moss-transcribe'
}
const SEGMENTS = [
  { text: ' Hola.', toAppend: true, start: 0.5, end: 1.8, id: 0, speaker: 'S01', speakerId: 0 },
  { text: ' Muy bien.', toAppend: true, start: 2.1, end: 3.4, id: 1, speaker: 'S02', speakerId: 1 }
]
const STATS = { totalTime: 0.4, audioDurationMs: 1000, segments: 2, generatedTokens: 3 }
// The event name the Bare binding gives a progress event: the C++ type name.
const PROGRESS_EVENT = 'N4qvac7asrggml4moss19MossTranscribeModel8ProgressE'

function progress(generatedTokens) {
  return JSON.stringify({ type: 'progress', generatedTokens, maxNewTokens: 3 })
}

// Decodes three tokens as MossTranscribeModel does: before each one and once
// more when the engine returns, it polls the cancel flag (whether or not
// progress was asked for); a set flag fails the job with the native error.
function mossRun({ tokenMs = 2 } = {}) {
  return async (options, [native, jobId, request], engine) => {
    engine.requests ??= []
    engine.requests.push(JSON.parse(request))
    engine.running = jobId
    const { emitProgress } = JSON.parse(request)
    const cancelled = () => {
      if (!options.qvacCancelled(native, jobId)) return false
      engine.sawCancel = true
      const error = { error: 'transcription cancelled', code: '[ Parakeet :: InferenceFailed ]' }
      options.qvacEmit(native, jobId, 'Error', JSON.stringify(error))
      engine.result = JSON.stringify(error)
      return true
    }
    for (let token = 1; token <= 3; token++) {
      await wait(tokenMs)
      if (cancelled()) return -1
      if (emitProgress) options.qvacEmit(native, jobId, PROGRESS_EVENT, progress(token))
    }
    if (cancelled()) return -1
    options.qvacEmit(native, jobId, 'Output', JSON.stringify(SEGMENTS))
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    return 0
  }
}

function fakeEngines(run = mossRun()) {
  return createFakeEngines(binding, { run, backendInfo: WEBGPU_INFO })
}

function mountModel() {
  const files = (globalThis[MOUNTED_FILES_KEY] ??= new Map())
  files.set(MODEL_PATH, new FakeFile('moss-transcribe-diarize-q8_0.gguf', 1))
}

function mossModel(mossTranscribeConfig = { useGPU: true }) {
  mountModel()
  const model = new ASRGgml({
    files: { model: MODEL_PATH },
    config: { engine: 'moss-transcribe', mossTranscribeConfig }
  })
  const driver = getDriver(model)
  driver._createAddon = (configurationParams) =>
    new ParakeetInterface(
      binding,
      configurationParams,
      driver._outputCallback.bind(driver),
      transitionCb
    )
  return model
}

function speech(samples = 16000) {
  return new Float32Array(samples).map((_, i) => (i % 100) / 100)
}

async function transcribe(model, options, audio = speech()) {
  const response = await model.run(audio, options)
  const segments = []
  await response
    .onUpdate((output) => {
      if (Array.isArray(output)) segments.push(...output)
    })
    .await()
  return { segments, stats: response.stats }
}

function handleOf(model) {
  return getDriver(model).addon._handle
}

function staged(engine) {
  return new Float32Array(engine.staged.at(-1).buffer)
}

test('MOSS-Transcribe loads, runs with hotwords and reports its backend', async (t) => {
  const engines = fakeEngines()
  const model = mossModel({ useGPU: true, maxThreads: 4, backend: 'auto' })
  await model.load()
  const [engine] = engines
  const create = engine.calls.find(([name]) => name === 'qvac_web_create')
  const config = JSON.parse(create[1])
  t.is(config.engineType, 'moss-transcribe')
  t.is(config.useGPU, true)
  t.is(config.maxThreads, 4, 'sent as given; the engine runs one thread')
  t.ok(config.modelPath.startsWith('/qvac-files/'), 'the model is mounted')
  t.alike(model.getBackendInfo(), WEBGPU_INFO)
  const audio = speech()
  const { segments, stats } = await transcribe(model, { hotwords: ['Lucía', 'QVAC'] }, audio)
  t.alike(segments, SEGMENTS)
  t.is(stats.generatedTokens, 3)
  t.alike(engine.requests.at(-1), { hotwords: ['Lucía', 'QVAC'] })
  t.alike(staged(engine), audio, 'the samples reach the engine unchanged')
  const prompted = await transcribe(model, { prompt: 'Transcribe.', maxNewTokens: 64 })
  t.alike(prompted.segments, SEGMENTS)
  t.alike(engine.requests.at(-1), { prompt: 'Transcribe.', maxNewTokens: 64 })
  await model.destroy()
})

test('a MOSS run copies the exact view it is given', async (t) => {
  const engines = fakeEngines()
  const model = mossModel()
  await model.load()
  const [engine] = engines
  const backing = speech(32000)
  const view = backing.subarray(8000, 24000)
  await transcribe(model, {}, view)
  t.alike(staged(engine), view)
  t.is(staged(engine).length, 16000)
  await model.destroy()
})

test("the binding copies a MOSS job's samples when runJob is called", async (t) => {
  const engines = fakeEngines()
  const model = mossModel()
  await model.load()
  const [engine] = engines
  const handle = handleOf(model)
  const backing = speech(32000)
  const view = backing.subarray(8000, 24000)
  const expected = view.slice()
  t.ok(binding.runJob(handle, { type: 'audio', input: view }))
  // The job runs later; the caller may reuse its buffer at once.
  backing.fill(-1)
  await handle.job.done
  t.is(staged(engine).length, 16000, 'only the view')
  t.alike(staged(engine), expected, 'the samples as they were at runJob')
  await model.destroy()
})

test('progress reaches onProgress only when asked for', async (t) => {
  const engines = fakeEngines()
  const model = mossModel()
  await model.load()
  const [engine] = engines
  const seen = []
  const { segments } = await transcribe(model, { onProgress: (p) => seen.push(p) })
  t.alike(segments, SEGMENTS)
  t.alike(seen, [
    { type: 'progress', generatedTokens: 1, maxNewTokens: 3 },
    { type: 'progress', generatedTokens: 2, maxNewTokens: 3 },
    { type: 'progress', generatedTokens: 3, maxNewTokens: 3 }
  ])
  t.is(engine.requests.at(-1).emitProgress, true)
  await transcribe(model)
  t.absent(engine.requests.at(-1).emitProgress, 'no progress without onProgress')
  await model.destroy()
})

test('a throwing onProgress fails its run with its own error, 20 times', async (t) => {
  const engines = fakeEngines(mossRun({ tokenMs: 5 }))
  const model = mossModel()
  await model.load()
  const [engine] = engines
  for (let round = 0; round < 20; round++) {
    engine.sawCancel = false
    const thrown = new Error(`callback broke ${round}`)
    const response = await model.run(speech(), {
      onProgress: () => {
        throw thrown
      }
    })
    const error = await response.await().then(
      () => null,
      (e) => e
    )
    t.is(error, thrown, 'the callback error itself')
    t.ok(engine.sawCancel, 'the engine saw the cancel')
    const { segments } = await transcribe(model)
    t.alike(segments, SEGMENTS, 'the next run transcribes')
  }
  await model.destroy()
})

test('a user cancel overlapping a throwing onProgress keeps its error and the model runs again, in both orders', async (t) => {
  const engines = fakeEngines(mossRun({ tokenMs: 20 }))
  const model = mossModel()
  await model.load()
  const [engine] = engines
  for (const order of ['cancel then throw', 'throw then cancel']) {
    for (let round = 0; round < 10; round++) {
      engine.sawCancel = false
      const thrown = new Error(`callback broke ${round}`)
      let userCancel = null
      const response = await model.run(speech(), {
        onProgress: () => {
          if (order === 'cancel then throw') userCancel ??= model.cancel()
          else setTimeout(() => (userCancel ??= model.cancel()), 0)
          throw thrown
        }
      })
      const error = await response.await().then(
        () => null,
        (e) => e
      )
      t.is(error, thrown, `${order}: the callback error itself`)
      await wait(5)
      await userCancel
      t.pass(`${order}: the user cancel resolves`)
      const next = await Promise.race([
        transcribe(model).then(({ segments }) => segments),
        wait(3000).then(() => 'hung')
      ])
      t.alike(next, SEGMENTS, `${order}: the next run transcribes`)
    }
  }
  await model.destroy()
})

test('two overlapping cancels of a MOSS run both resolve, and the model runs again', async (t) => {
  fakeEngines(mossRun({ tokenMs: 20 }))
  const model = mossModel()
  await model.load()
  const response = await model.run(speech())
  const settled = response.await().then(
    () => 'resolved',
    (e) => e.message
  )
  await wait(30)
  const both = await Promise.race([
    Promise.all([model.cancel(), model.cancel()]).then(() => 'resolved'),
    wait(3000).then(() => 'hung')
  ])
  t.is(both, 'resolved')
  t.is(await settled, 'Job cancelled')
  const { segments } = await transcribe(model)
  t.alike(segments, SEGMENTS)
  await model.destroy()
})

test('cancel during a MOSS decode fails the run with Job cancelled, as natively, and the model runs again, 20 times', async (t) => {
  const engines = fakeEngines(mossRun({ tokenMs: 10 }))
  const model = mossModel()
  await model.load()
  const [engine] = engines
  for (let round = 0; round < 20; round++) {
    engine.sawCancel = false
    engine.running = null
    const response = await model.run(speech())
    const outputs = []
    const settled = response
      .onUpdate((output) => outputs.push(output))
      .await()
      .then(
        () => null,
        (e) => e
      )
    // Lands while the engine decodes: before, between or after its tokens.
    while (engine.running === null) await wait(1)
    await wait((round % 3) * 10)
    await model.cancel()
    const error = await settled
    t.ok(engine.sawCancel)
    t.is(error?.message, 'Job cancelled', 'as natively')
    t.is(error?.code, 24019)
    t.is(outputs.filter(Array.isArray).length, 0, 'no transcript delivered')
    const { segments } = await transcribe(model)
    t.alike(segments, SEGMENTS)
  }
  await model.destroy()
})

test('a cancel the engine sees only after its last token still fails the run', async (t) => {
  // The engine returns without another token poll (an immediate end of
  // sequence): only the check after it returned can see the cancel.
  let release
  fakeEngines(async (options, [native, jobId], engine) => {
    await new Promise((resolve) => {
      release = resolve
    })
    if (options.qvacCancelled(native, jobId)) {
      engine.sawCancel = true
      const error = { error: 'transcription cancelled', code: '[ Parakeet :: InferenceFailed ]' }
      options.qvacEmit(native, jobId, 'Error', JSON.stringify(error))
      engine.result = JSON.stringify(error)
      return -1
    }
    options.qvacEmit(native, jobId, 'Output', JSON.stringify(SEGMENTS))
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    return 0
  })
  const model = mossModel()
  await model.load()
  const response = await model.run(speech())
  const outputs = []
  const settled = response
    .onUpdate((output) => outputs.push(output))
    .await()
    .then(
      () => null,
      (e) => e
    )
  await wait(5)
  const cancelling = model.cancel()
  await wait(5)
  release()
  await cancelling
  const error = await settled
  t.is(error?.message, 'Job cancelled')
  t.is(error?.code, 24019)
  t.is(outputs.length, 0)
  const next = model.run(speech())
  await wait(5)
  release()
  const done = await next
  await done.await()
  await model.destroy()
})

test('a MOSS request is read as the Bare binding reads it', async (t) => {
  const engines = fakeEngines()
  const model = mossModel()
  await model.load()
  const [engine] = engines
  const handle = handleOf(model)
  const run = (fields) => binding.runJob(handle, { type: 'audio', input: speech(16), ...fields })
  const cases = [
    [{ prompt: 1 }, /Expected property prompt to be of type string/],
    [{ hotwords: 'Lucía' }, /hotwords must be an array of strings/],
    [{ hotwords: ['Lucía', 2] }, /hotwords must contain only strings/],
    // eslint-disable-next-line no-sparse-arrays
    [{ hotwords: ['Lucía', , 'QVAC'] }, /hotwords must contain only strings/],
    [{ maxNewTokens: '8' }, /Expected property maxNewTokens to be of type number/],
    [{ emitProgress: 1 }, /Expected property emitProgress to be of type boolean/]
  ]
  for (const [fields, error] of cases) {
    t.exception.all(() => run(fields), error, JSON.stringify(fields))
    t.absent(handle.job, 'nothing is queued')
  }
  t.exception.all(
    () => binding.runJob(handle, { type: 'audio', input: new Uint8Array(4) }),
    /Audio input must be a Float32Array/
  )
  t.ok(run({ maxNewTokens: NaN, hotwords: null, prompt: undefined }))
  await handle.job.done
  t.alike(engine.requests.at(-1), { maxNewTokens: 0 }, 'NaN reads as 0, as an int32')
  t.ok(run({ maxNewTokens: 2 ** 32 + 5 }))
  await handle.job.done
  t.alike(engine.requests.at(-1), { maxNewTokens: 5 })
  await model.destroy()
})

test('MOSS reload and streaming are rejected as natively', async (t) => {
  fakeEngines()
  const model = mossModel()
  await model.load()
  const handle = handleOf(model)
  let reloadError
  try {
    binding.reload(handle, {})
  } catch (error) {
    reloadError = error
  }
  t.is(reloadError?.code, '[ Parakeet :: ReloadNotSupported ]')
  t.is(
    reloadError?.message,
    'reload is not supported for the moss-transcribe engine; destroy and recreate the instance'
  )
  t.exception.all(
    () => binding.startStreaming(handle, { jobId: 1 }),
    /the moss-transcribe engine transcribes whole recordings and does not stream; use run\(\)/
  )
  const { segments } = await transcribe(model)
  t.alike(segments, SEGMENTS, 'the model still runs')
  await model.destroy()
})

test('MOSS backend info before load is the native default', async (t) => {
  mountModel()
  const handle = binding.createInstance(
    {},
    { engineType: 'moss-transcribe', modelPath: MODEL_PATH },
    () => {}
  )
  t.alike(binding.getBackendInfo(handle), {
    backendDevice: 'CPU',
    backendId: 0,
    backendName: 'CPU',
    backendDescription: '',
    encoderBackend: 'CPU',
    encoderOnCoreml: false,
    modelType: 'moss-transcribe'
  })
})

test('a MOSS config keeps undefined and non-finite values for the engine', async (t) => {
  const engines = fakeEngines()
  mountModel()
  const handle = binding.createInstance(
    {},
    { engineType: 'moss-transcribe', modelPath: MODEL_PATH, useGPU: undefined, maxThreads: NaN },
    () => {}
  )
  await binding.activate(handle)
  const [engine] = engines
  const config = JSON.parse(engine.calls.find(([name]) => name === 'qvac_web_create')[1])
  t.alike(config.useGPU, { $undefined: true })
  t.alike(config.maxThreads, { $number: 'NaN' })
  await binding.destroyInstance(handle)
})

test('MOSS assessFit validates as parseMossTranscribeFit does', async (t) => {
  const engines = fakeEngines()
  mountModel()
  const fit = (fields) =>
    binding.assessFit({ engine: 'moss-transcribe', modelPath: MODEL_PATH, ...fields })
  const required = /assessFit: modelPath and positive audioSeconds are required for moss-transcribe/
  const cases = [
    [{}, required],
    [{ audioSeconds: 0 }, required],
    [{ modelPath: '', audioSeconds: 30 }, required],
    [{ audioSeconds: -1 }, /assessFit: invalid audioSeconds/],
    [{ audioSeconds: Infinity }, /assessFit: invalid audioSeconds/],
    [{ audioSeconds: '30' }, /Expected property audioSeconds to be of type number/],
    [{ audioSeconds: 30, threads: 1.5 }, /assessFit: invalid threads/],
    [{ audioSeconds: 30, gpuLayers: 2 ** 31 }, /assessFit: invalid gpuLayers/],
    [{ audioSeconds: 30, backend: 5 }, /Expected property backend to be of type string/],
    [{ audioSeconds: 30, maxNewTokens: -1 }, /assessFit: invalid maxNewTokens/],
    [{ audioSeconds: 30, hotwords: 'x' }, /hotwords must be an array of strings/],
    [{ audioSeconds: 30, prompt: 3 }, /Expected property prompt to be of type string/],
    [{ audioSeconds: 30, marginBytes: -5 }, /assessFit: invalid marginBytes/]
  ]
  for (const [fields, error] of cases) {
    await t.exception(() => fit(fields), error, JSON.stringify(fields))
  }
  const fitCalls = () =>
    engines.flatMap((engine) => engine.calls).filter(([name]) => name === 'qvac_web_fit')
  t.is(fitCalls().length, 0, 'none reach the engine')
  t.alike(await fit({ audioSeconds: 30, gpuLayers: 99, hotwords: ['Lucía'], maxNewTokens: 8 }), {
    status: 'unknown',
    devices: [],
    stats: {},
    reason: 'backend-memory-unavailable'
  })
  const sent = JSON.parse(fitCalls()[0][1])
  t.is(sent.engine, 'moss-transcribe')
  t.ok(sent.modelPath.startsWith('/qvac-files/'))
  t.is(sent.audioSeconds, 30)
  t.is(sent.threads, 0)
  t.is(sent.gpuLayers, 99)
  t.alike(sent.call, { hotwords: ['Lucía'], maxNewTokens: 8 })
  t.is(sent.marginBytes, 256 * 1024 * 1024, 'the native default margin')
})

test('MOSS strings reach the engine as the Bare binding converts them', async (t) => {
  const engines = fakeEngines()
  mountModel()
  const handle = binding.createInstance(
    {},
    { engineType: 'moss-transcribe', modelPath: MODEL_PATH, backend: 'a\ud800' },
    () => {}
  )
  await binding.activate(handle)
  const [engine] = engines
  const config = JSON.parse(engine.calls.find(([name]) => name === 'qvac_web_create')[1])
  t.is(config.backend, 'a�', 'a lone surrogate becomes U+FFFD')
  t.ok(
    binding.runJob(handle, {
      type: 'audio',
      input: speech(16),
      prompt: 'b\udc00',
      hotwords: ['c\ud800d']
    })
  )
  await handle.job.done
  t.alike(engine.requests.at(-1), { prompt: 'b�', hotwords: ['c�d'] })
  await binding.assessFit({
    engine: 'moss-transcribe',
    modelPath: MODEL_PATH,
    audioSeconds: 30,
    hotwords: ['e\ud800']
  })
  const fit = JSON.parse(engine.calls.find(([name]) => name === 'qvac_web_fit')[1])
  t.alike(fit.call.hotwords, ['e�'])
  await binding.destroyInstance(handle)
})

test('strings are made well-formed without String.prototype.toWellFormed too', async (t) => {
  const engines = fakeEngines()
  mountModel()
  const original = String.prototype.toWellFormed
  const input = 'a\ud800 \udc00b \ud83d\ude00 \ud800\ud800\udc00 z\ud800'
  delete String.prototype.toWellFormed
  try {
    const handle = binding.createInstance(
      {},
      {
        engineType: 'moss-transcribe',
        modelPath: MODEL_PATH,
        backend: input
      },
      () => {}
    )
    await binding.activate(handle)
    const config = JSON.parse(engines[0].calls.find(([name]) => name === 'qvac_web_create')[1])
    t.is(
      config.backend,
      'a\ufffd \ufffdb \ud83d\ude00 \ufffd\ud800\udc00 z\ufffd',
      'lone surrogates become U+FFFD and pairs stay, as toWellFormed() does'
    )
    t.is(config.backend, original.call(input), 'the same result as toWellFormed()')
    await binding.destroyInstance(handle)
  } finally {
    String.prototype.toWellFormed = original // eslint-disable-line no-extend-native
  }
})

test('MOSS assessFit checks every field it reads and forwards the backend', async (t) => {
  const engines = fakeEngines()
  mountModel()
  const fit = (fields) =>
    binding.assessFit({
      engine: 'moss-transcribe',
      modelPath: MODEL_PATH,
      audioSeconds: 30,
      ...fields
    })
  await t.exception(
    () => fit({ backendsDir: 5 }),
    /Expected property backendsDir to be of type string/
  )
  await t.exception(() => fit({ threads: 2 ** 31 }), /assessFit: invalid threads/)
  await t.execution(fit({ threads: 2 ** 31 - 1, backend: 'webgpu' }), 'the largest native int')
  const sent = JSON.parse(
    engines.flatMap((engine) => engine.calls).find(([name]) => name === 'qvac_web_fit')[1]
  )
  t.is(sent.threads, 2 ** 31 - 1, 'the largest native int is accepted')
  t.is(sent.backend, 'webgpu', 'the backend is forwarded, though the engine measures on the CPU')
})

test('a MOSS model path that is not a string is rejected as natively', async (t) => {
  t.exception.all(
    () => binding.createInstance({}, { engineType: 'moss-transcribe', modelPath: 5 }, () => {}),
    /Expected property modelPath to be of type string/
  )
})

test('progress the engine reports after a cancel is not delivered', async (t) => {
  let resume
  fakeEngines(async (options, [native, jobId]) => {
    await new Promise((resolve) => {
      resume = resolve
    })
    options.qvacEmit(native, jobId, PROGRESS_EVENT, progress(1))
    const error = { error: 'transcription cancelled', code: '[ Parakeet :: InferenceFailed ]' }
    options.qvacEmit(native, jobId, 'Error', JSON.stringify(error))
    return -1
  })
  mountModel()
  const events = []
  const handle = binding.createInstance(
    {},
    { engineType: 'moss-transcribe', modelPath: MODEL_PATH },
    (_owner, event) => events.push(event)
  )
  await binding.activate(handle)
  t.ok(binding.runJob(handle, { type: 'audio', input: speech(16), emitProgress: true }))
  await wait(5)
  const cancelling = binding.cancel(handle)
  resume()
  await cancelling
  t.alike(events, ['Error'], 'only the terminal event')
  await binding.destroyInstance(handle)
})

'use strict'

// binding.browser.js over a fake engine, driven through ASRGgml and
// WhisperInterface as the browser build is. The WebAssembly build itself is
// checked in Chrome (docs/browser.md).
const test = require('brittle')
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { MODEL_PATH, createWhisperModel } = require('../mocks/createModel.js')
const { wait } = require('../mocks/utils.js')

const WEBGPU_INFO = {
  backendDevice: 'GPU',
  backendId: 5,
  backendName: 'WebGPU',
  backendDescription: 'WebGPU',
  encoderBackend: 'WebGPU',
  encoderOnCoreml: false,
  modelType: 'whisper',
  gpuMemTotalMb: -1,
  gpuMemFreeMb: -1
}
const STATS = { totalTime: 0.3, audioDurationMs: 1000, totalSamples: 16000, backendId: 5 }
const SEGMENT = { text: ' hello', toAppend: false, start: 0, end: 1, id: 0, noSpeechProb: 0.01 }

class FakeFile {
  constructor(name, size) {
    this.name = name
    this.size = size
  }

  slice() {
    return new FakeFile(this.name, 0)
  }
}

function mountModelFile() {
  const files = (globalThis[MOUNTED_FILES_KEY] ??= new Map())
  files.set(MODEL_PATH, new FakeFile('ggml-tiny.bin', 1))
}

// One fake engine per load. `run(options, args, engine)` answers qvac_web_run;
// the default emits one segment and the stats, as the engine does.
// `intercept(name, args, engine)` may answer a call first; undefined passes it on.
function fakeEngines(run = defaultRun, intercept = () => undefined) {
  const engines = []
  binding._setEngineFactoryForTest((options) => {
    const engine = {
      options,
      calls: [],
      staged: [],
      mounts: new Set(),
      result: '{}',
      nextNative: 7,
      FS: {
        filesystems: { WORKERFS: { stream_ops: { read: () => 0 } } },
        mkdirTree() {},
        mount: (_fs, { files }, mountpoint) => {
          engine.mounts.add(mountpoint)
          engine.calls.push(['mount', mountpoint, files.map((file) => file.name)])
        },
        unmount: (mountpoint) => {
          engine.mounts.delete(mountpoint)
          engine.calls.push(['unmount', mountpoint])
        },
        rmdir() {}
      },
      ccall(name, _returnType, _types, args = []) {
        engine.calls.push([name, ...args])
        const intercepted = intercept(name, args, engine)
        if (intercepted !== undefined) return intercepted
        // Unique per model, as the engine's handles are.
        if (name === 'qvac_web_create') return engine.nextNative++
        if (name === 'qvac_web_result') return engine.result
        if (name === 'qvac_web_backend_info') {
          engine.result = JSON.stringify(WEBGPU_INFO)
          return 0
        }
        if (name === 'qvac_web_stage_audio') {
          engine.staged.push(Uint8Array.from(args[2]))
          return 0
        }
        if (name === 'qvac_web_run') return run(options, args, engine)
        return 0
      }
    }
    engines.push(engine)
    return engine
  })
  return engines
}

async function defaultRun(options, [native, jobId]) {
  await wait(5)
  options.qvacEmit(native, jobId, 'Output', JSON.stringify(SEGMENT))
  options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
  return 0
}

// Runs until the job is cancelled, then fails the way WhisperModel does.
async function cancellableRun(options, [native, jobId], engine) {
  options.qvacEmit(native, jobId, 'Output', JSON.stringify(SEGMENT))
  while (!options.qvacCancelled(native, jobId)) await wait(2)
  engine.sawCancel = true
  options.qvacEmit(native, jobId, 'Error', JSON.stringify({ error: 'Job cancelled' }))
  engine.result = JSON.stringify({ error: 'Job cancelled', code: 'INTERNAL_ERROR' })
  return -1
}

function whisperModel(config = {}) {
  mountModelFile()
  return createWhisperModel({
    binding,
    files: { model: MODEL_PATH },
    config: { whisperConfig: { language: 'en' }, ...config }
  }).model
}

async function collect(response) {
  const outputs = []
  for await (const output of response.iterate()) outputs.push(output)
  return outputs
}

test('load mounts the model read-only and creates the engine with its mounted path', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel({ contextParams: { use_gpu: true } })
  await model.load()

  const [created] = engines
  const mount = created.calls.find(([name]) => name === 'mount')
  t.alike(mount[2], ['ggml-tiny.bin'], 'mounts the model file')
  const config = JSON.parse(created.calls.find(([name]) => name === 'qvac_web_create')[1])
  t.is(config.contextParams.model, `${mount[1]}/ggml-tiny.bin`, 'engine opens the mounted path')
  t.is(config.contextParams.use_gpu, true, 'context params reach the engine')
  t.is(config.whisperConfig.language, 'en', 'whisper params reach the engine')
  t.ok(
    created.calls.some(([name]) => name === 'qvac_web_activate'),
    'model is activated'
  )
  t.alike(model.getBackendInfo(), WEBGPU_INFO, 'backend info comes from the loaded engine')
  await model.destroy()
})

test('a transcription streams segments and ends with the engine stats', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  const audio = new Float32Array(300_000).map((_, i) => Math.sin(i))
  const response = await model.run(audio)
  const outputs = await collect(response)

  t.alike(outputs.flat(), [SEGMENT], 'segment delivered as the engine emitted it')
  t.is(response.stats.backendId, 5, 'stats from JobEnded')
  const [engine] = engines
  const run = engine.calls.find(([name]) => name === 'qvac_web_run')
  t.is(run[3], 'f32le', 'audio format passed through')
  t.ok(engine.staged.length > 1, 'audio staged in several chunks')
  t.ok(
    engine.staged.every((chunk) => chunk.byteLength <= 1024 * 1024),
    'no chunk exceeds 1 MiB'
  )
  const staged = new Uint8Array(engine.staged.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of engine.staged) {
    staged.set(chunk, offset)
    offset += chunk.byteLength
  }
  t.alike(new Float32Array(staged.buffer), audio, 'staged bytes are the exact samples')
  await model.destroy()
})

test('an engine error fails the transcription with its message', async (t) => {
  fakeEngines(async (options, [native, jobId], engine) => {
    await wait(2)
    options.qvacEmit(native, jobId, 'Error', JSON.stringify({ error: 'Failed to process audio' }))
    engine.result = JSON.stringify({ error: 'Failed to process audio', code: 'INTERNAL_ERROR' })
    return -1
  })
  const model = whisperModel()
  await model.load()
  const response = await model.run(new Float32Array(16))
  await t.exception(() => response.await(), /Failed to process audio/)
  await model.destroy()
})

test('addon.cancel() mid-run fails the job before it resolves, and the next run works', async (t) => {
  let cancelling = true
  const engines = fakeEngines((options, args, engine) =>
    cancelling ? cancellableRun(options, args, engine) : defaultRun(options, args)
  )
  const model = whisperModel()
  await model.load()
  const response = await model.run(new Float32Array(16))
  const settled = response.await().then(
    () => 'resolved',
    (error) => error.message
  )
  await wait(10)
  let failedBeforeCancelResolved = false
  void settled.then(() => (failedBeforeCancelResolved = true))
  await model.addon.cancel()
  await Promise.resolve()
  t.ok(engines[0].sawCancel, 'the engine saw the cancel flag')
  t.ok(failedBeforeCancelResolved, 'the job settled before cancel() resolved')
  t.is(await settled, 'Job cancelled')

  cancelling = false
  const next = await model.run(new Float32Array(16))
  t.alike((await collect(next)).flat(), [SEGMENT], 'a new run completes after cancel')
  await model.destroy()
})

test('cancel racing natural completion delivers exactly one terminal event', async (t) => {
  fakeEngines()
  const events = []
  const handle = binding.createInstance(
    {},
    { engineType: 'whisper', contextParams: { model: MODEL_PATH } },
    (_owner, event) => events.push(event)
  )
  mountModelFile()
  await binding.activate(handle)
  t.ok(binding.runJob(handle, { type: 'audio', input: new Uint8Array(8), audio_format: 'f32le' }))
  await wait(8)
  await binding.cancel(handle)
  await wait(20)
  const terminals = events.filter((event) => event !== 'Output')
  t.is(terminals.length, 1, 'one terminal event')
  await binding.destroyInstance(handle)
})

test('runJob refuses a second job while one is running', async (t) => {
  fakeEngines()
  mountModelFile()
  const handle = binding.createInstance(
    {},
    { engineType: 'whisper', contextParams: { model: MODEL_PATH } },
    () => {}
  )
  await binding.activate(handle)
  t.is(binding.runJob(handle, { type: 'audio', input: new Uint8Array(8) }), true)
  t.is(binding.runJob(handle, { type: 'audio', input: new Uint8Array(8) }), false)
  t.exception(
    () => binding.runJob(handle, { type: 'video', input: new Uint8Array(8) }),
    /Unknown input type: video/
  )
  await binding.cancel(handle)
  await binding.destroyInstance(handle)
})

test('reload keeps the mounted model path and does not recreate the engine model', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  await model.reload({ whisperConfig: { language: 'en', initial_prompt: 'Kennedy' } })

  const [engine] = engines
  const mounts = engine.calls.filter(([name]) => name === 'mount')
  t.is(mounts.length, 1, 'model mounted once')
  t.is(engine.calls.filter(([name]) => name === 'qvac_web_create').length, 1, 'created once')
  const reload = JSON.parse(engine.calls.find(([name]) => name === 'qvac_web_reload')[2])
  t.is(reload.contextParams.model, `${mounts[0][1]}/ggml-tiny.bin`, 'same engine path on reload')
  t.is(reload.whisperConfig.initial_prompt, 'Kennedy', 'new whisper params reach the engine')
  t.is(
    engine.calls.filter(([name]) => name === 'qvac_web_activate').length,
    2,
    'activated again after reload'
  )
  await model.destroy()
})

test('unload releases the model and the next load starts a fresh engine', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  await model.unload()
  t.ok(
    engines[0].calls.some(([name]) => name === 'qvac_web_destroy'),
    'native model destroyed'
  )
  t.is(engines[0].mounts.size, 0, 'model unmounted')
  await model.load()
  t.is(engines.length, 2, 'fresh engine for the next load')
  await model.destroy()
})

test('a WebAssembly trap retires the engine for every model on it', async (t) => {
  let trap = true
  const engines = fakeEngines((options, args) =>
    trap ? Promise.reject(new WebAssembly.RuntimeError('unreachable')) : defaultRun(options, args)
  )
  const model = whisperModel()
  const other = whisperModel()
  await model.load()
  await other.load()
  t.is(engines.length, 1, 'both models share one engine')
  const response = await model.run(new Float32Array(16))
  await t.exception(() => response.await(), /engine terminated/)
  trap = false
  await t.exception(
    async () => (await other.run(new Float32Array(16))).await(),
    /must be loaded again/,
    'the other model on the dead engine is unusable'
  )
  await t.exception(
    async () => (await model.run(new Float32Array(16))).await(),
    /must be loaded again/,
    'the trapped model is unusable until it is loaded again'
  )
  await model.unload()
  await other.unload()
  await model.load()
  t.is(engines.length, 2, 'the next load gets a fresh engine')
  const next = await model.run(new Float32Array(16))
  t.alike((await collect(next)).flat(), [SEGMENT])
  await model.destroy()
  await other.destroy()
})

test('an engine that dies after JobEnded fails the job, not succeeds it', async (t) => {
  fakeEngines(async (options, [native, jobId]) => {
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    throw new WebAssembly.RuntimeError('unreachable')
  })
  const model = whisperModel()
  await model.load()
  const response = await model.run(new Float32Array(16))
  await t.exception(() => response.await(), /engine terminated/)
  await model.destroy()
})

test('a trap while a model is created retires the engine its other models share', async (t) => {
  let trap = false
  const engines = fakeEngines(defaultRun, (name) => {
    if (name === 'qvac_web_create' && trap) throw new WebAssembly.RuntimeError('oom')
    return undefined
  })
  const loaded = whisperModel()
  await loaded.load()
  const model = whisperModel()
  trap = true
  await t.exception(() => model.load(), /oom/)
  trap = false
  await t.exception(
    async () => (await loaded.run(new Float32Array(16))).await(),
    /must be loaded again/,
    'the model already on the dead engine is unusable'
  )
  await model.load()
  t.is(engines.length, 2, 'the load after the trap starts a fresh engine')
  await model.destroy()
  await loaded.destroy()
})

test('an engine call that suspends while called synchronously retires the engine', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  const [engine] = engines
  const ccall = engine.ccall
  engine.ccall = (name, ...rest) =>
    name === 'qvac_web_backend_info' ? Promise.resolve(0) : ccall(name, ...rest)
  await model.reload({ whisperConfig: { language: 'en' } }).catch(() => {})
  await t.exception(
    async () => (await model.run(new Float32Array(16))).await(),
    /must be loaded again/
  )
  await model.unload()
  await model.load()
  t.is(engines.length, 2, 'the next load gets a fresh engine')
  await model.destroy()
})

test('cancelling a job queued behind another model returns without waiting for it', async (t) => {
  const engines = fakeEngines(async (options, [native, jobId]) => {
    await wait(300)
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    return 0
  })
  const busy = whisperModel()
  const queued = whisperModel()
  await busy.load()
  await queued.load()
  const first = await busy.run(new Float32Array(16))
  const second = await queued.run(new Float32Array(16))
  const settled = second.await().then(
    () => 'resolved',
    (error) => error.message
  )
  await wait(20)
  const started = Date.now()
  await queued.addon.cancel()
  t.ok(Date.now() - started < 150, 'cancel() resolved before the other job ended')
  t.is(await settled, 'Job cancelled')
  await first.await()
  await wait(50)
  const queuedNative = queued._driver.addon._handle.native
  t.is(
    engines[0].calls.filter(([name, native]) => name === 'qvac_web_run' && native === queuedNative)
      .length,
    0,
    'the cancelled job never reaches the engine'
  )
  const next = await queued.run(new Float32Array(16))
  await next.await()
  t.pass('the cancelled model runs again')
  await busy.destroy()
  await queued.destroy()
})

test('output emitted after a cancel is dropped', async (t) => {
  fakeEngines(async (options, [native, jobId]) => {
    while (!options.qvacCancelled(native, jobId)) await wait(2)
    options.qvacEmit(native, jobId, 'Output', JSON.stringify(SEGMENT))
    options.qvacEmit(native, jobId, 'Error', JSON.stringify({ error: 'Job cancelled' }))
    return 0
  })
  mountModelFile()
  const events = []
  const handle = binding.createInstance(
    {},
    { engineType: 'whisper', contextParams: { model: MODEL_PATH } },
    (_owner, event) => events.push(event)
  )
  await binding.activate(handle)
  t.ok(binding.runJob(handle, { type: 'audio', input: new Uint8Array(8) }))
  await wait(10)
  await binding.cancel(handle)
  t.alike(events, ['Error'], 'only the terminal event arrives')
  await binding.destroyInstance(handle)
})

test('a staging failure fails the job and the same model runs again', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  const [engine] = engines
  const ccall = engine.ccall
  let stagedChunks = 0
  let failSecondChunk = true
  engine.ccall = (name, ...rest) => {
    if (name === 'qvac_web_stage_audio' && failSecondChunk && ++stagedChunks === 2) {
      engine.result = JSON.stringify({ error: 'std::bad_alloc', code: 'INTERNAL_ERROR' })
      return -1
    }
    return ccall(name, ...rest)
  }
  const large = await model.run(new Float32Array(600_000))
  await t.exception(() => large.await(), /bad_alloc/)
  t.ok(!engine.calls.some(([name]) => name === 'qvac_web_run'), 'the engine never runs the job')
  failSecondChunk = false
  const next = await model.run(new Float32Array(16))
  t.alike((await collect(next)).flat(), [SEGMENT], 'the same model transcribes again')
  await model.destroy()
})

test('audio is checked when the job is submitted, as natively', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  const response = await model.run(new Float32Array([0, NaN]))
  const error = await response.await().then(
    () => null,
    (err) => err
  )
  t.is(error?.code, 6003, 'FAILED_TO_APPEND, as natively')
  t.is(error?.cause?.code, '[ Whisper :: NonFiniteSample ]')
  t.is(error?.cause?.message, 'Encountered non-finite f32 sample')

  const handle = model._driver.addon._handle
  const reject = (input, audioFormat, pattern, code) => {
    const err = (() => {
      try {
        binding.runJob(handle, { type: 'audio', input, audio_format: audioFormat })
      } catch (e) {
        return e
      }
    })()
    t.ok(pattern.test(err?.message), err?.message)
    t.is(err?.code, code)
  }
  reject(
    new Uint8Array(3),
    's16le',
    /s16le buffer length must be a multiple of 2/,
    '[ Whisper :: MisalignedBuffer ]'
  )
  reject(
    new Uint8Array(6),
    'f32le',
    /f32le buffer length must be a multiple of 4/,
    '[ Whisper :: MisalignedBuffer ]'
  )
  reject(
    new Uint8Array(4),
    'mp3',
    /Unsupported audio_format: mp3/,
    '[ Whisper :: UnsupportedAudioFormat ]'
  )
  t.ok(binding.runJob(handle, { type: 'audio', input: new Uint8Array(8) }), 'a job is running')
  reject(
    new Uint8Array(3),
    's16le',
    /s16le buffer length must be a multiple of 2/,
    '[ Whisper :: MisalignedBuffer ]'
  )
  await binding.cancel(handle)
  t.ok(
    binding.runJob(handle, { type: 'audio', input: new Uint8Array(0), audio_format: 'mp3' }),
    'empty audio is accepted, as natively'
  )
  await binding.cancel(handle)
  t.ok(
    !engines[0].calls.some(([name, , , format]) => name === 'qvac_web_run' && format !== 'mp3'),
    'rejected audio never reaches the engine'
  )
  await model.destroy()
})

test('config types are checked when the config is read, as natively', async (t) => {
  fakeEngines()
  const model = whisperModel({ whisperConfig: { language: 'en', initial_prompt: null } })
  const loadError = await model.load().then(
    () => null,
    (err) => err
  )
  t.is(
    loadError?.message,
    'Invalid type for key: initial_prompt is not supported',
    'load() rejects as natively'
  )
  t.is(
    loadError?.code,
    '[ General :: InvalidArgument ]',
    'with the native error, not FAILED_TO_ACTIVATE'
  )

  const create =
    (whisperConfig, extra = {}) =>
    () =>
      binding.createInstance(
        {},
        { engineType: 'whisper', contextParams: { model: MODEL_PATH }, whisperConfig, ...extra },
        () => {}
      )
  for (const [config, key] of [
    [{ initial_prompt: null }, 'initial_prompt'],
    [{ language: undefined }, 'language'],
    [{ vadParams: { threshold: null } }, 'threshold']
  ]) {
    const err = (() => {
      try {
        create(config)()
      } catch (e) {
        return e
      }
    })()
    t.is(err?.message, `Invalid type for key: ${key} is not supported`)
    t.is(err?.code, '[ General :: InvalidArgument ]')
  }
  t.exception(create({}, { miscConfig: { flag: Symbol('x') } }), /Invalid type for key: flag/)
  t.exception(
    create({ temperature: NaN }),
    /temperature must be a finite number in the browser build, got NaN/
  )
  t.exception(create({ temperature: Infinity }), /temperature must be a finite number/)
  t.exception(
    create({}, { contextParams: { model: MODEL_PATH, main_gpu: NaN } }),
    /main-gpu must be a 32-bit integer registry index/,
    'a non-finite main-gpu gets the native main-gpu message'
  )
  t.exception(create({ main_gpu: true }), /main-gpu must be a 32-bit integer/)
  t.execution(
    create({ nested: { a: 1 }, list: [1], fn: () => {} }),
    'objects, arrays and functions are skipped'
  )
})

test('features outside the browser build are rejected', async (t) => {
  t.exception(
    () =>
      binding.createInstance(
        {},
        { engineType: 'parakeet', contextParams: { model: MODEL_PATH } },
        () => {}
      ),
    /parakeet engine is not supported in the browser build/
  )
  t.exception(
    () =>
      binding.createInstance(
        {},
        {
          engineType: 'whisper',
          contextParams: { model: MODEL_PATH },
          whisperConfig: { vad: true }
        },
        () => {}
      ),
    /VAD/
  )
  t.exception.all(
    () =>
      binding.createInstance(
        {},
        { engineType: 'whisper', contextParams: { model: 'm.bin' } },
        () => {}
      ),
    /absolute OPFS path/
  )
  t.exception(() => binding.startStreaming(), /Streaming transcription is not supported/)
  await t.exception(() => binding.assessFit({ modelPath: MODEL_PATH }), /parakeet engine/)
  t.alike(await binding.assessFit({ engine: 'whisper', modelPath: MODEL_PATH }), {
    status: 'unknown',
    devices: [],
    stats: {},
    reason: 'backend-memory-unavailable'
  })
})

test('getBackendInfo never calls into the engine', async (t) => {
  const engines = fakeEngines()
  mountModelFile()
  const handle = binding.createInstance(
    {},
    { engineType: 'whisper', contextParams: { model: MODEL_PATH } },
    () => {}
  )
  t.is(binding.getBackendInfo(handle).backendName, 'CPU', 'CPU default before load')
  await binding.activate(handle)
  const before = engines[0].calls.length
  t.is(binding.getBackendInfo(handle).backendName, 'WebGPU')
  t.is(engines[0].calls.length, before, 'no engine call')
  await binding.destroyInstance(handle)
})

test('a listener that throws does not stop the job', async (t) => {
  fakeEngines(async (options, [native, jobId]) => {
    await wait(2)
    options.qvacEmit(native, jobId, 'Output', JSON.stringify(SEGMENT))
    options.qvacEmit(native, jobId, 'Output', JSON.stringify({ ...SEGMENT, id: 1 }))
    options.qvacEmit(native, jobId, 'JobEnded', JSON.stringify(STATS))
    return 0
  })
  mountModelFile()
  const events = []
  let ended
  const terminal = new Promise((resolve) => (ended = resolve))
  const handle = binding.createInstance(
    {},
    { engineType: 'whisper', contextParams: { model: MODEL_PATH } },
    (_owner, event, data) => {
      events.push(event)
      if (event !== 'Output') ended()
      if (event === 'Output' && data.id === 0) throw new Error('listener failed')
    }
  )
  await binding.activate(handle)
  t.ok(binding.runJob(handle, { type: 'audio', input: new Uint8Array(8) }))
  await terminal
  t.alike(events, ['Output', 'Output', 'JobEnded'], 'later output and the end still arrive')
  await binding.destroyInstance(handle)
})

test('a reload to a model that fails to mount keeps the loaded model', async (t) => {
  const engines = fakeEngines()
  const model = whisperModel()
  await model.load()
  const [engine] = engines
  const firstMount = engine.calls.find(([name]) => name === 'mount')[1]

  const handle = model._driver.addon._handle
  const missing = { engineType: 'whisper', contextParams: { model: '/models/missing.bin' } }
  globalThis.navigator = {
    storage: {
      getDirectory: () =>
        Promise.resolve({ getDirectoryHandle: () => Promise.reject(new Error('missing')) })
    }
  }
  try {
    await t.exception(() => binding.reload(handle, missing), /missing/)
  } finally {
    delete globalThis.navigator
  }
  t.ok(engine.mounts.has(firstMount), 'the loaded model stays mounted')

  await model.reload({ whisperConfig: { language: 'en' } })
  const reloads = engine.calls.filter(([name]) => name === 'qvac_web_reload')
  const config = JSON.parse(reloads[reloads.length - 1][2])
  t.is(config.contextParams.model, `${firstMount}/ggml-tiny.bin`, 'reload uses the mounted model')
  t.ok(engine.mounts.has(firstMount))
  await model.destroy()
})

test('audio input must be bytes', async (t) => {
  fakeEngines()
  mountModelFile()
  const handle = binding.createInstance(
    {},
    { engineType: 'whisper', contextParams: { model: MODEL_PATH } },
    () => {}
  )
  await binding.activate(handle)
  t.exception.all(
    () => binding.runJob(handle, { type: 'audio', input: [1, 2] }),
    /Audio input must be a Uint8Array/
  )
  await binding.destroyInstance(handle)
})

test('a failed load releases its model, and a retry and destroy leave nothing behind', async (t) => {
  const engines = fakeEngines()
  const anchor = whisperModel()
  await anchor.load()
  const [engine] = engines
  const ccall = engine.ccall
  let nextNative = 7
  let failActivate = false
  const live = new Set([nextNative])
  engine.ccall = (name, returnType, types, args = []) => {
    if (name === 'qvac_web_create') {
      live.add(++nextNative)
      return nextNative
    }
    if (name === 'qvac_web_destroy') live.delete(args[0])
    if (name === 'qvac_web_activate' && failActivate) {
      engine.result = JSON.stringify({ error: 'load failed' })
      return -1
    }
    return ccall(name, returnType, types, args)
  }

  const model = whisperModel()
  failActivate = true
  await t.exception(() => model.load(), /load failed/, 'the activation error is reported')
  t.is(engine.mounts.size, 1, 'the failed load released its mount')
  t.is(live.size, 1, 'the failed load released its native model')

  failActivate = false
  await model.load()
  await model.destroy()
  t.is(engine.mounts.size, 1, 'only the loaded model stays mounted')
  t.is(live.size, 1, 'only the loaded native model stays')
  await anchor.destroy()
  t.is(engine.mounts.size, 0)
  t.is(live.size, 0)
})

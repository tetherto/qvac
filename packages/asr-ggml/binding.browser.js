// Browser counterpart of binding.js for the Whisper engine: the WhisperBinding
// surface src/engines/whisper/whisper.ts drives, backed by the WebAssembly
// build in prebuilds/web. Bundlers pick it through the "browser" field in
// package.json. It must run inside a Dedicated Worker.
//
// Scope: Whisper transcription of whole recordings, with or without VAD, and
// VAD streaming sessions. Parakeet and MOSS-Transcribe are not part of the
// browser build.
// The model and VAD model paths are absolute OPFS paths or mounted-file paths;
// each is mounted read-only into the engine without being copied into
// WebAssembly memory.
'use strict'

const LOG_PRIORITY = { ERROR: 0, WARNING: 1, INFO: 2, DEBUG: 3 }
const AUDIO_STAGE_CHUNK_BYTES = 1024 * 1024
const SAMPLE_RATE = 16000
const DEFAULT_MAX_SPEECH_DURATION_S = 30
const INT32_MAX = 2147483647
const createEngine = require('./browser/create-engine.js')
const { isFatalWasmError } = require('./browser/fatal-error.js')
const { mountModelFiles, parseModelPath, unmountModelFiles } = require('./browser/model-files.js')
const retryableModule = require('./browser/retryable-module.js')

let logCallback = null
// The engine runs one call at a time (Asyncify allows a single suspended
// call), so every native call goes through this chain in order.
let queue = Promise.resolve()
let mountCount = 0
let currentEngine = null

function log(line, fallback) {
  const match = /^\[(ERROR|WARNING|INFO|DEBUG)\]: ?([\s\S]*)$/.exec(line)
  const priority = match ? LOG_PRIORITY[match[1]] : fallback
  const message = match ? match[2] : line
  if (logCallback && message.trim() !== '') logCallback(priority, message)
}

const loadEngine = retryableModule(async () => {
  const engine = { module: null, handles: new Set(), instances: new Map(), failure: null }
  engine.module = await createEngine({
    print: (line) => log(line, LOG_PRIORITY.INFO),
    printErr: (line) => log(line, LOG_PRIORITY.WARNING),
    qvacEmit: (native, jobId, event, payload) => emit(engine, native, jobId, event, payload),
    qvacCancelled: (native, jobId) => activeJob(engine, native, jobId)?.cancelled === true
  })
  currentEngine = engine
  return engine
})

function enqueue(task) {
  const result = queue.then(task)
  queue = result.catch(() => {})
  return result
}

function nextMacrotask() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function activeJob(engine, native, jobId) {
  const job = engine.instances.get(native)?.job
  return job && job.id === jobId ? job : null
}

function emit(engine, native, jobId, event, payload) {
  const handle = engine.instances.get(native)
  const job = activeJob(engine, native, jobId)
  if (!job) return 1
  if (event === 'Output') {
    if (job.cancelled) return 1
    try {
      handle.outputCb(handle.owner, 'Output', JSON.parse(payload), undefined)
    } catch (error) {
      // As on the native binding, a listener that throws is logged and the job
      // keeps running.
      log(`Output delivery failed: ${error?.message ?? error}`, LOG_PRIORITY.ERROR)
    }
  } else if (event === 'JobEnded') {
    job.terminal ??= { event, data: JSON.parse(payload), error: undefined }
  } else if (event === 'Error') {
    job.terminal ??= { event, data: undefined, error: engineError(payload).message }
  }
  return job.cancelled ? 1 : 0
}

function engineError(payload) {
  let parsed
  try {
    parsed = JSON.parse(payload)
  } catch {
    return new Error(payload)
  }
  const error = new Error(parsed.error)
  if (parsed.code) error.code = parsed.code
  return error
}

function check(module, status) {
  if (status < 0) {
    const error = engineError(module.ccall('qvac_web_result', 'string'))
    error.status = status
    throw error
  }
  return status
}

// qvac_web_reload's status when the engine stored the new config (and its file
// paths) before the model reload failed.
const RELOAD_FAILED_AFTER_APPLY = -2

// A dead engine outranks anything an unfinished job recorded before it died,
// including a JobEnded: the model is gone, so the job must not succeed.
function poison(engine, error) {
  if (!engine.failure) {
    engine.failure = new Error(
      'The WebAssembly engine terminated and this model must be loaded again'
    )
    engine.failure.cause = error
    for (const handle of engine.handles) {
      handle.failure = engine.failure
      if (handle.job && !handle.job.delivered && !handle.job.finished) {
        handle.job.terminal = { event: 'Error', data: undefined, error: engine.failure.message }
      }
    }
    engine.instances.clear()
  }
  retire(engine)
  // A stream waiting for audio has no task queued that would see the failure,
  // so every open stream on the engine ends here, once, after the engine is
  // marked dead: its listeners cannot call back into it.
  for (const handle of engine.handles) {
    const job = handle.job
    if (job?.stream && !job.finished) {
      job.terminal ??= { event: 'Error', data: undefined, error: engine.failure.message }
      job.deliver()
    }
  }
}

function retire(engine) {
  if (currentEngine === engine) {
    currentEngine = null
    loadEngine.reset()
  }
}

function usableEngine(handle) {
  if (handle.failure) throw handle.failure
  if (!handle.engine || !handle.native) throw new Error('Model is not loaded')
  return handle.engine
}

async function call(handle, name, types, args, prepare) {
  const engine = usableEngine(handle)
  const { module } = engine
  try {
    if (prepare) prepare(module)
    const status = await module.ccall(name, 'number', types, args, { async: true })
    // Retired while this call was suspended: its result is gone with the engine.
    if (engine.failure) throw engine.failure
    return check(module, status)
  } catch (error) {
    if (isFatalWasmError(error)) poison(engine, error)
    throw error
  }
}

// Only for exports that never suspend. Under Asyncify a suspended sync ccall
// returns a Promise while the engine is still running, so treat that as fatal.
function callSync(handle, name, types, args) {
  const engine = usableEngine(handle)
  const { module } = engine
  try {
    const status = module.ccall(name, 'number', types, args)
    if (typeof status?.then === 'function') {
      status.then(null, () => {})
      const error = new Error(`${name} suspended in a synchronous engine call`)
      poison(engine, error)
      throw error
    }
    return check(module, status)
  } catch (error) {
    if (isFatalWasmError(error)) poison(engine, error)
    throw error
  }
}

function unsupported(feature) {
  return new Error(`${feature} is not supported in the browser build`)
}

function nativeError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

const INVALID_ARGUMENT = '[ General :: InvalidArgument ]'

// JSAdapter::loadMap's type rules, applied where the Bare binding applies them:
// synchronously, when the config is read. Objects, arrays and functions are
// skipped; null, undefined and other types are rejected.
function checkConfigTypes(params) {
  const whisperConfig = params?.whisperConfig
  const sections = [
    whisperConfig,
    whisperConfig?.vadParams,
    params?.miscConfig,
    params?.contextParams
  ]
  for (const section of sections) {
    if (typeof section !== 'object' || section === null) continue
    for (const key of Object.keys(section)) {
      const type = typeof section[key]
      const mainGpu = key === 'main-gpu' || key === 'main_gpu'
      // A non-finite main-gpu gets the main-gpu message: natively it fails the
      // same parse later, at load.
      if (mainGpu && (type === 'number' ? !Number.isFinite(section[key]) : type !== 'string')) {
        throw nativeError(
          INVALID_ARGUMENT,
          "main-gpu must be a 32-bit integer registry index, 'dedicated', or 'integrated'"
        )
      }
      // JSON cannot carry NaN or Infinity to the engine, which would read null.
      if (type === 'number' && !Number.isFinite(section[key])) {
        throw nativeError(
          INVALID_ARGUMENT,
          `${key} must be a finite number in the browser build, got ${section[key]}`
        )
      }
      if (['boolean', 'number', 'string', 'function'].includes(type)) continue
      if (type === 'object' && section[key] !== null) continue
      throw nativeError(INVALID_ARGUMENT, `Invalid type for key: ${key} is not supported`)
    }
  }
}

// WhisperModel::preprocessAudioData's checks, applied where the Bare binding
// applies them: in runJob, before the job is accepted.
function checkAudio(bytes, audioFormat) {
  if (bytes.byteLength === 0) return
  if (audioFormat === 'f32le' || audioFormat === 'decoded') {
    if (bytes.byteLength % 4 !== 0) {
      throw nativeError(
        '[ Whisper :: MisalignedBuffer ]',
        'f32le buffer length must be a multiple of 4'
      )
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let offset = 0; offset < bytes.byteLength; offset += 4) {
      if (!Number.isFinite(view.getFloat32(offset, true))) {
        throw nativeError('[ Whisper :: NonFiniteSample ]', 'Encountered non-finite f32 sample')
      }
    }
  } else if (audioFormat === 's16le') {
    if (bytes.byteLength % 2 !== 0) {
      throw nativeError(
        '[ Whisper :: MisalignedBuffer ]',
        's16le buffer length must be a multiple of 2'
      )
    }
  } else {
    throw nativeError(
      '[ Whisper :: UnsupportedAudioFormat ]',
      `Unsupported audio_format: ${audioFormat}`
    )
  }
}

// Rejects what the browser build does not ship before the engine starts.
function checkParams(params) {
  if (params?.engineType !== undefined && params.engineType !== 'whisper') {
    throw unsupported(`The ${params.engineType} engine`)
  }
  checkConfigTypes(params)
  parseModelPath(params?.contextParams?.model)
  const vadModel = params?.whisperConfig?.vad_model_path
  if (vadModel !== undefined) parseModelPath(vadModel)
}

// The engine parses this like the Bare binding reads the config object. JSON
// drops `undefined`, which the Bare binding rejects, so it is kept as a marker.
function encodeConfig(params, files) {
  const config = { ...params, contextParams: { ...params.contextParams, model: files.model } }
  if (files.vad) config.whisperConfig = { ...params.whisperConfig, vad_model_path: files.vad }
  return JSON.stringify(config, (key, value) =>
    value === undefined && key !== '' ? { $undefined: true } : value
  )
}

// Mounts each file the engine opens (the model, and the VAD model when set)
// once per source path, so a reload with the same files keeps the engine paths
// the loaded context was created with. Mounting is staged: commit() swaps the
// new files in and releases the ones they replace; abort() and a mount that
// fails release this call's new mounts, leaving the loaded files in place.
async function mountFiles(module, handle, params) {
  const sources = { model: params.contextParams.model, vad: params.whisperConfig?.vad_model_path }
  const next = {}
  const added = []
  const abort = () => releaseSlots(module, added)
  try {
    for (const [role, path] of Object.entries(sources)) {
      const slot = handle.files[role]
      if (path === undefined) continue
      if (slot && slot.source === path) {
        next[role] = slot
        continue
      }
      const mounts = []
      const mounted = await mountModelFiles(
        module,
        mounts,
        `/qvac-files/${++mountCount}`,
        path
      ).catch((error) => {
        // Name the file that failed, as the native errors do; OPFS reports a
        // bare NotFoundError.
        if (isFatalWasmError(error)) throw error
        const label = role === 'vad' ? 'VAD model' : 'Model'
        throw new Error(`${label} file not found: ${path} (${error?.message ?? error})`, {
          cause: error
        })
      })
      next[role] = { source: path, path: mounted, mounts }
      added.push(next[role])
    }
  } catch (error) {
    try {
      abort()
    } catch {}
    throw error
  }
  return {
    paths: { model: next.model?.path, vad: next.vad?.path },
    commit() {
      const replaced = Object.values(handle.files).filter(
        (slot) => !Object.values(next).includes(slot)
      )
      handle.files = next
      releaseSlots(module, replaced)
    },
    abort
  }
}

// Unmounts every slot even when one fails, then throws the first error (a
// fatal Wasm error wins).
function releaseSlots(module, slots) {
  let firstError = null
  for (const slot of slots) {
    try {
      unmountModelFiles(module, slot.mounts)
    } catch (error) {
      if (!firstError || isFatalWasmError(error)) firstError = error
    }
  }
  if (firstError) throw firstError
}

function unmountFiles(module, handle) {
  const slots = Object.values(handle.files)
  handle.files = {}
  releaseSlots(module, slots)
}

function readBackendInfo(handle) {
  callSync(handle, 'qvac_web_backend_info', ['number'], [handle.native])
  return JSON.parse(handle.engine.module.ccall('qvac_web_result', 'string'))
}

function stageAudio(module, handle, jobId, bytes) {
  // ccall's `array` conversion uses the 8 MiB Wasm stack, so audio is staged
  // in bounded chunks.
  for (let start = 0; start < bytes.byteLength; start += AUDIO_STAGE_CHUNK_BYTES) {
    const chunk = bytes.subarray(start, Math.min(start + AUDIO_STAGE_CHUNK_BYTES, bytes.byteLength))
    check(
      module,
      module.ccall(
        'qvac_web_stage_audio',
        'number',
        ['number', 'number', 'array', 'number'],
        [handle.native, jobId, chunk, chunk.byteLength]
      )
    )
  }
}

const DEFAULT_BACKEND_INFO = Object.freeze({
  backendDevice: 'CPU',
  backendId: 0,
  backendName: 'CPU',
  backendDescription: '',
  encoderBackend: 'CPU',
  encoderOnCoreml: false,
  modelType: 'whisper',
  gpuMemTotalMb: -1,
  gpuMemFreeMb: -1
})

function createInstance(owner, configurationParams, outputCb) {
  checkParams(configurationParams)
  return {
    owner,
    outputCb,
    params: configurationParams,
    native: 0,
    engine: null,
    failure: null,
    files: {},
    backendInfo: null,
    job: null,
    nextJobId: 1
  }
}

function activate(handle) {
  return enqueue(async () => {
    if (handle.native) {
      // Activation after reload(): the engine reloads only what changed.
      await call(handle, 'qvac_web_activate', ['number'], [handle.native])
      handle.backendInfo = readBackendInfo(handle)
      return
    }
    const engine = await loadEngine()
    handle.engine = engine
    engine.handles.add(handle)
    const { module } = engine
    try {
      const files = await mountFiles(module, handle, handle.params)
      files.commit()
      handle.native = check(
        module,
        module.ccall(
          'qvac_web_create',
          'number',
          ['string'],
          [encodeConfig(handle.params, files.paths)]
        )
      )
      engine.instances.set(handle.native, handle)
      await call(handle, 'qvac_web_activate', ['number'], [handle.native])
      handle.backendInfo = readBackendInfo(handle)
    } catch (error) {
      if (isFatalWasmError(error)) poison(engine, error)
      // A failed first activation leaves nothing behind: the caller may
      // replace this handle without destroying it. The activation error wins.
      await release(handle).catch(() => {})
      throw error
    }
  })
}

// The engine already holds the new files, so a failure to unmount the replaced
// ones does not fail the reload; a fatal one retires the engine and fails it.
function commitReplacedFiles(engine, files) {
  try {
    files.commit()
  } catch (error) {
    if (!isFatalWasmError(error)) return
    poison(engine, error)
    throw error
  }
}

function reload(handle, configurationParams) {
  checkParams(configurationParams)
  return enqueue(async () => {
    const engine = usableEngine(handle)
    const files = await mountFiles(engine.module, handle, configurationParams)
    try {
      await call(
        handle,
        'qvac_web_reload',
        ['number', 'string'],
        [handle.native, encodeConfig(configurationParams, files.paths)]
      )
    } catch (error) {
      // Keep mounted exactly the files the engine now holds.
      if (error.status !== RELOAD_FAILED_AFTER_APPLY) {
        try {
          files.abort()
        } catch {}
        throw error
      }
      handle.params = configurationParams
      commitReplacedFiles(engine, files)
      throw error
    }
    handle.params = configurationParams
    commitReplacedFiles(engine, files)
  })
}

// Starts one job and returns at once, like the Bare binding: its events arrive
// later through outputCb. Returns false while another job is running.
function runJob(handle, data) {
  if (data?.type !== 'audio') throw new Error(`Unknown input type: ${data?.type}`)
  usableEngine(handle)
  if (!(data.input instanceof Uint8Array)) throw new TypeError('Audio input must be a Uint8Array')
  const audioFormat = data.audio_format ?? 's16le'
  checkAudio(data.input, audioFormat)
  if (handle.job) return false
  const job = {
    id: handle.nextJobId++,
    // Dropped once staged (or once the job ends), so the JS heap does not hold
    // the recording through inference.
    audio: data.input,
    cancelled: false,
    started: false,
    delivered: false,
    terminal: null,
    done: null
  }
  handle.job = job
  job.done = enqueue(async () => {
    // The caller registers the job after runJob returns.
    await nextMacrotask()
    if (job.cancelled) return
    job.started = true
    try {
      await call(
        handle,
        'qvac_web_run',
        ['number', 'number', 'string'],
        [handle.native, job.id, audioFormat],
        (module) => {
          const audio = job.audio
          job.audio = null
          stageAudio(module, handle, job.id, audio)
        }
      )
    } catch (error) {
      // The engine reported its own Error event; any other failure is new.
      job.terminal ??= { event: 'Error', data: undefined, error: error.message }
    }
  }).finally(() => deliver(handle, job))
  return true
}

// Delivered before cancel() resolves: as on the Bare binding, a job cancelled
// mid-run fails with "Job cancelled" while it is still active.
function deliver(handle, job) {
  if (job.delivered) return
  job.delivered = true
  job.audio = null
  if (handle.job === job) handle.job = null
  const terminal = job.terminal ?? { event: 'Error', data: undefined, error: 'Job cancelled' }
  try {
    handle.outputCb(handle.owner, terminal.event, terminal.data, terminal.error)
  } catch {}
}

// Stops the running job or streaming session and resolves once the engine is
// done with it. A batch job still waiting behind another model's work ends at
// once; its queued task then does nothing.
async function cancel(handle) {
  const job = handle.job
  if (!job) return
  job.cancelled = true
  if (job.stream && !job.starting) {
    // The session has not reached the engine yet (it waits behind another
    // model's call): it ends now, and its queued tasks do nothing.
    job.deliver()
    return
  }
  if (job.stream) {
    finishStream(handle, job)
  } else if (!job.started) {
    deliver(handle, job)
    return
  }
  await job.done.catch(() => {})
}

// Releases the native model, its mounts and the handle's engine slot. Runs on
// the engine queue: from destroyInstance(), or inside a failed activation.
async function release(handle) {
  const { engine, native } = handle
  handle.backendInfo = null
  if (!engine) return
  try {
    if (native && !handle.failure) {
      await call(handle, 'qvac_web_destroy', ['number'], [native])
    }
    engine.instances.delete(native)
    if (!engine.failure) unmountFiles(engine.module, handle)
  } catch (error) {
    if (isFatalWasmError(error)) poison(engine, error)
    throw error
  } finally {
    handle.native = 0
    engine.instances.delete(native)
    engine.handles.delete(handle)
    // Release the engine and its memory; the next load starts a fresh one.
    if (engine.handles.size === 0) retire(engine)
    handle.engine = null
    handle.files = {}
  }
}

async function destroyInstance(handle) {
  await cancel(handle)
  return enqueue(() => release(handle))
}

// WebGPU reports no device memory, so the projection is unknown. Engines the
// browser build does not ship are rejected.
function assessFit(request) {
  return Promise.resolve().then(() => {
    if (request?.engine !== 'whisper') {
      throw unsupported(`The ${request?.engine ?? 'parakeet'} engine`)
    }
    parseModelPath(request.modelPath)
    // A null, undefined or empty VAD path means no VAD model, as in the native
    // assessFit.
    const vadModelPath = request.vadModelPath
    if (vadModelPath !== undefined && vadModelPath !== null && vadModelPath !== '') {
      parseModelPath(request.vadModelPath)
    }
    return { status: 'unknown', devices: [], stats: {}, reason: 'backend-memory-unavailable' }
  })
}

// Mirrors StreamingProcessor::Config::maxSpeechSamples: the backlog a
// streaming session keeps, in samples.
function maxSpeechSamples(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error('maxSpeechDurationS must be a finite number greater than 0')
  }
  const samples = seconds * SAMPLE_RATE
  if (samples < 1) throw new Error('maxSpeechDurationS is shorter than one audio sample')
  if (samples > INT32_MAX) throw new Error('maxSpeechDurationS exceeds the streaming buffer limit')
  return Math.trunc(samples)
}

// Mirrors WhisperModel::preprocessAudioData, so a chunk the engine would
// reject is rejected when it is appended, as natively. Every sample is
// checked, but only the last `keep` are kept, in storage of their own.
// Returns them with the chunk's sample count.
function decodeSamples(bytes, audioFormat, keep) {
  if (bytes.byteLength === 0) return { samples: new Float32Array(0), count: 0 }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let read
  let count
  if (audioFormat === 'f32le' || audioFormat === 'decoded') {
    if (bytes.byteLength % 4 !== 0) throw new Error('f32le buffer length must be a multiple of 4')
    count = bytes.byteLength / 4
    read = (i) => view.getFloat32(i * 4, true)
    for (let i = 0; i < count; i++) {
      if (!Number.isFinite(read(i))) throw new Error('Encountered non-finite f32 sample')
    }
  } else if (audioFormat === 's16le') {
    if (bytes.byteLength % 2 !== 0) throw new Error('s16le buffer length must be a multiple of 2')
    count = bytes.byteLength / 2
    read = (i) => view.getInt16(i * 2, true) / 32768
  } else {
    throw new Error(`Unsupported audio_format: ${audioFormat}`)
  }
  const samples = new Float32Array(Math.min(count, keep))
  const first = count - samples.length
  for (let i = 0; i < samples.length; i++) samples[i] = read(first + i)
  return { samples, count }
}

function streamSession(handle) {
  const job = handle.job
  return job?.stream && !job.ended && !job.cancelled && !job.finished ? job : null
}

// Opens the session as the Bare binding does, but the engine work runs on the
// engine queue: the session starts, steps once per append and ends there, and
// its events arrive through outputCb. Appended audio waits in JavaScript,
// capped like the engine's own backlog, until the next step takes it.
function startStreaming(handle, config) {
  usableEngine(handle)
  const vadModelPath = config?.vadModelPath
  if (typeof vadModelPath !== 'string' || vadModelPath === '') {
    throw new Error('vadModelPath is required for streaming')
  }
  if (config.jobId === undefined) throw new Error('jobId is required for streaming')
  if (!(config.jobId >= 1)) throw new Error('jobId must be a positive integer')
  const cap =
    config.maxSpeechDurationS === undefined
      ? DEFAULT_MAX_SPEECH_DURATION_S * SAMPLE_RATE
      : maxSpeechSamples(config.maxSpeechDurationS)
  parseModelPath(vadModelPath)
  if (handle.job) throw new Error('Streaming session already active for this instance')

  let delivered
  const job = {
    id: Math.trunc(config.jobId),
    stream: true,
    cancelled: false,
    ended: false,
    finished: false,
    starting: false,
    started: false,
    stepQueued: false,
    finalQueued: false,
    terminal: null,
    // The backlog: a ring of up to `cap` samples, grown as audio arrives, so
    // appending and dropping the oldest audio never copy what stays queued.
    ring: new Float32Array(0),
    ringStart: 0,
    pendingSamples: 0,
    droppedSamples: 0,
    totalSamples: 0,
    cap,
    done: new Promise((resolve) => {
      delivered = resolve
    })
  }
  job.deliver = () => {
    if (job.finished) return
    job.finished = true
    if (handle.job === job) handle.job = null
    const terminal = job.terminal ?? { event: 'Error', data: undefined, error: 'Job cancelled' }
    try {
      handle.outputCb(handle.owner, terminal.event, terminal.data, terminal.error)
    } catch {}
    delivered()
  }
  handle.job = job
  streamTask(handle, job, async () => {
    if (job.cancelled) return
    job.starting = true
    const { module } = usableEngine(handle)
    const vad = handle.files.vad
    const mounts = []
    try {
      const mountedVad =
        vad && vad.source === vadModelPath
          ? vad.path
          : await mountModelFiles(module, mounts, `/qvac-files/${++mountCount}`, vadModelPath)
      await call(
        handle,
        'qvac_web_stream_start',
        ['number', 'string'],
        [handle.native, JSON.stringify(streamingConfig(config, mountedVad))]
      )
      job.started = true
    } finally {
      // The engine reads the whole VAD model when the session starts.
      if (mounts.length > 0) unmountModelFiles(module, mounts)
    }
    const { maxBufferSamples } = JSON.parse(module.ccall('qvac_web_result', 'string'))
    if (maxBufferSamples !== job.cap) {
      throw new Error(`Streaming backlog cap mismatch: ${maxBufferSamples} != ${job.cap}`)
    }
  })
}

// The session config for the engine, with vadRunIntervalMs as native reads it:
// null means absent, and a number not above 0 (NaN included) is ignored, so
// both are left out (JSON would turn a non-finite number into null, which the
// engine rejects). Any other value reaches the engine, which rejects it, as
// natively.
function streamingConfig(config, vadModelPath) {
  const out = { ...config, vadModelPath }
  const interval = out.vadRunIntervalMs
  if (
    interval === null ||
    (typeof interval === 'number' && !(Number.isFinite(interval) && interval > 0))
  ) {
    delete out.vadRunIntervalMs
  }
  return out
}

// Runs `task` for the session on the engine queue. A task that fails ends the
// session with its error; tasks queued after that do nothing.
function streamTask(handle, job, task) {
  return enqueue(async () => {
    if (job.finished) return
    try {
      await task()
    } catch (error) {
      // A step that fails ends the session in the engine with its Error
      // event; only a session the engine still holds is closed here.
      const engineEnded = job.terminal !== null
      job.terminal ??= { event: 'Error', data: undefined, error: error.message }
      if (job.started && !engineEnded) {
        await call(
          handle,
          'qvac_web_stream_cancel',
          ['number', 'number'],
          [handle.native, job.id]
        ).catch(() => {})
      }
      job.deliver()
    }
  })
}

// The first `count` queued samples, in order, in storage of their own.
function readRing(job, count) {
  const out = new Float32Array(count)
  const { ring, ringStart } = job
  const head = Math.min(count, ring.length - ringStart)
  out.set(ring.subarray(ringStart, ringStart + head), 0)
  if (head < count) out.set(ring.subarray(0, count - head), head)
  return out
}

// Queues `samples` (at most `cap` of them), dropping the oldest queued audio
// past the cap, as StreamingProcessor::appendAudio does.
function pushRing(job, samples) {
  const needed = job.pendingSamples + samples.length
  if (needed > job.ring.length && job.ring.length < job.cap) {
    const size = Math.min(job.cap, Math.max(needed, job.ring.length * 2))
    const grown = new Float32Array(size)
    grown.set(readRing(job, job.pendingSamples))
    job.ring = grown
    job.ringStart = 0
  }
  const excess = needed - job.cap
  if (excess > 0) {
    job.ringStart = (job.ringStart + excess) % job.ring.length
    job.pendingSamples -= excess
    job.droppedSamples += excess
  }
  const { ring } = job
  const write = (job.ringStart + job.pendingSamples) % ring.length
  const head = Math.min(samples.length, ring.length - write)
  ring.set(samples.subarray(0, head), write)
  if (head < samples.length) ring.set(samples.subarray(head), 0)
  job.pendingSamples += samples.length
}

// Hands the audio appended since the last step to the engine.
async function stepStream(handle, job, end) {
  // Dropped once staged, so the JS heap does not hold it through the step.
  let bytes = new Uint8Array(readRing(job, job.pendingSamples).buffer)
  const dropped = job.droppedSamples
  job.ringStart = 0
  job.pendingSamples = 0
  job.droppedSamples = 0
  await call(
    handle,
    'qvac_web_stream_step',
    ['number', 'number', 'number', 'number'],
    [handle.native, job.id, dropped, end ? 1 : 0],
    (module) => {
      const staged = bytes
      bytes = null
      stageAudio(module, handle, job.id, staged)
    }
  )
}

// Ends the session once: flushes it, or, once cancelled, drops what is left.
// The terminal event is delivered after the engine is done with the session.
function finishStream(handle, job) {
  if (job.finalQueued) return
  job.finalQueued = true
  // A failure here takes streamTask's error path, which also closes a
  // session the engine still holds.
  streamTask(handle, job, async () => {
    if (job.cancelled) {
      if (job.started) {
        await call(handle, 'qvac_web_stream_cancel', ['number', 'number'], [handle.native, job.id])
      }
    } else {
      await stepStream(handle, job, true)
    }
    job.deliver()
  })
}

// Returns false for an empty chunk and throws without an open session, as the
// Bare binding does.
function appendStreamingAudio(handle, data) {
  if (data?.type !== 'audio') throw new Error(`Unknown input type: ${data?.type}`)
  if (!(data.input instanceof Uint8Array)) throw new TypeError('Audio input must be a Uint8Array')
  const job = streamSession(handle)
  const { samples, count } = decodeSamples(data.input, data.audio_format || 's16le', job?.cap ?? 0)
  if (count === 0) return false
  if (!job) throw new Error('No active streaming session for this instance')
  // Audio past the cap is dropped oldest first and counted, so the engine
  // keeps it on the session clock. The ring bounds the memory held as well.
  job.totalSamples += count
  job.droppedSamples += count - samples.length
  pushRing(job, samples)
  if (!job.stepQueued) {
    job.stepQueued = true
    streamTask(handle, job, async () => {
      job.stepQueued = false
      if (job.cancelled || job.ended || !job.started) return
      await stepStream(handle, job, false)
    })
  }
  return true
}

// Closes the session and returns at once with the received audio's length,
// as the Bare binding's teardown object reports it. The engine flushes the
// rest on its queue, then the session ends with its JobEnded or Error event.
function endStreaming(handle) {
  const job = streamSession(handle)
  if (!job) return { cleaned: false, audioDurationMs: 0, totalSamples: 0 }
  job.ended = true
  finishStream(handle, job)
  return {
    cleaned: true,
    audioDurationMs: (job.totalSamples / SAMPLE_RATE) * 1000,
    totalSamples: job.totalSamples
  }
}

module.exports = {
  createInstance,
  activate,
  reload,
  runJob,
  cancel,
  destroyInstance,
  loadWeights: () => {},
  getBackendInfo: (handle) => handle.backendInfo ?? { ...DEFAULT_BACKEND_INFO },
  startStreaming,
  appendStreamingAudio,
  endStreaming,
  assessFit,
  setLogger: (callback) => {
    logCallback = callback
  },
  releaseLogger: () => {
    logCallback = null
  },
  _setEngineFactoryForTest: (factory) => {
    createEngine.setFactory(factory)
    currentEngine = null
    loadEngine.reset()
  }
}

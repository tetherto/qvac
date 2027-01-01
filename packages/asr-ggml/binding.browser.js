// Browser counterpart of binding.js for the Whisper engine: the WhisperBinding
// surface src/engines/whisper/whisper.ts drives, backed by the WebAssembly
// build in prebuilds/web. Bundlers pick it through the "browser" field in
// package.json. It must run inside a Dedicated Worker.
//
// Scope: one-shot Whisper transcription, with or without VAD. Parakeet,
// MOSS-Transcribe and streaming sessions are not part of the browser build.
// The model and VAD model paths are absolute OPFS paths or mounted-file paths;
// each is mounted read-only into the engine without being copied into
// WebAssembly memory.
'use strict'

const LOG_PRIORITY = { ERROR: 0, WARNING: 1, INFO: 2, DEBUG: 3 }
const AUDIO_STAGE_CHUNK_BYTES = 1024 * 1024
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
    job.terminal = { event, data: JSON.parse(payload), error: undefined }
  } else if (event === 'Error') {
    job.terminal = { event, data: undefined, error: engineError(payload).message }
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
      if (handle.job && !handle.job.delivered) {
        handle.job.terminal = { event: 'Error', data: undefined, error: engine.failure.message }
      }
    }
    engine.instances.clear()
  }
  retire(engine)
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

// Stops the job and resolves once it has ended. A job still waiting behind
// another model's work ends at once; its queued task then does nothing.
async function cancel(handle) {
  const job = handle.job
  if (!job) return
  job.cancelled = true
  if (!job.started) {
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

function streamingUnsupported() {
  throw unsupported('Streaming transcription')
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
  startStreaming: streamingUnsupported,
  appendStreamingAudio: streamingUnsupported,
  endStreaming: streamingUnsupported,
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

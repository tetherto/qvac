// Browser counterpart of binding.js for the Whisper, Parakeet and
// MOSS-Transcribe engines: the binding surfaces src/engines/whisper/whisper.ts
// and src/engines/parakeet/parakeet.ts drive, backed by the WebAssembly build in
// prebuilds/web. Bundlers pick it through the "browser" field in package.json.
// It must run inside a Dedicated Worker.
//
// Scope: Whisper transcription of whole recordings, with or without VAD, and
// VAD streaming sessions; Parakeet transcription, diarization and
// speaker-attributed transcription of whole recordings, and live Parakeet
// streaming sessions; MOSS-Transcribe-Diarize transcription of whole
// recordings.
// Model paths are absolute OPFS paths or mounted-file paths; each is mounted
// read-only into the engine without being copied into WebAssembly memory.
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
    qvacValues: (native, jobId, values) => activeJob(engine, native, jobId)?.values.push(values),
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
  if (event === 'JobEnded') {
    job.terminal ??= { event, data: JSON.parse(payload), error: undefined }
  } else if (event === 'Error') {
    job.terminal ??= { event, data: undefined, error: engineError(payload).message }
  } else {
    // Output, or another event under the name the Bare binding gives it
    // (MOSS-Transcribe progress).
    const data = JSON.parse(payload)
    // Speaker probabilities arrive ahead of their event, in order.
    for (const transcript of event === 'Output' && Array.isArray(data) ? data : []) {
      if (transcript.speakerProbabilities) {
        transcript.speakerProbabilities.values = job.values.shift()
      }
    }
    if (job.cancelled) return 1
    try {
      handle.outputCb(handle.owner, event, data, undefined)
    } catch (error) {
      // As on the native binding, a listener that throws is logged and the job
      // keeps running.
      log(`Output delivery failed: ${error?.message ?? error}`, LOG_PRIORITY.ERROR)
    }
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

const INVALID_ARGUMENT = '[ General :: InvalidArgument ]'
const INTERNAL_ERROR = '[ General :: InternalError ]'

// An error with the code the Bare binding's StatusError carries.
function invalidArgument(message, code = INVALID_ARGUMENT) {
  const error = new Error(message)
  error.code = code
  return error
}

// JSAdapter::loadMap's type rules for the Whisper config, applied where the
// Bare binding applies them: synchronously, when the config is read. Objects,
// arrays and functions are skipped; null, undefined and other types are
// rejected.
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
        throw invalidArgument(
          "main-gpu must be a 32-bit integer registry index, 'dedicated', or 'integrated'"
        )
      }
      // JSON cannot carry NaN or Infinity to the engine, which would read null.
      if (type === 'number' && !Number.isFinite(section[key])) {
        throw invalidArgument(
          `${key} must be a finite number in the browser build, got ${section[key]}`
        )
      }
      if (['boolean', 'number', 'string', 'function'].includes(type)) continue
      if (type === 'object' && section[key] !== null) continue
      throw invalidArgument(`Invalid type for key: ${key} is not supported`)
    }
  }
}

// WhisperModel::preprocessAudioData's checks, applied where the Bare binding
// applies them: in runJob, before the job is accepted.
function checkAudio(bytes, audioFormat) {
  if (bytes.byteLength === 0) return
  if (audioFormat === 'f32le' || audioFormat === 'decoded') {
    if (bytes.byteLength % 4 !== 0) {
      throw invalidArgument(
        'f32le buffer length must be a multiple of 4',
        '[ Whisper :: MisalignedBuffer ]'
      )
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let offset = 0; offset < bytes.byteLength; offset += 4) {
      if (!Number.isFinite(view.getFloat32(offset, true))) {
        throw invalidArgument('Encountered non-finite f32 sample', '[ Whisper :: NonFiniteSample ]')
      }
    }
  } else if (audioFormat === 's16le') {
    if (bytes.byteLength % 2 !== 0) {
      throw invalidArgument(
        's16le buffer length must be a multiple of 2',
        '[ Whisper :: MisalignedBuffer ]'
      )
    }
  } else {
    throw invalidArgument(
      `Unsupported audio_format: ${audioFormat}`,
      '[ Whisper :: UnsupportedAudioFormat ]'
    )
  }
}

// Reads one optional string as the Bare binding does: absent or null is
// unset, any other non-string is rejected.
function optionalString(object, name) {
  const value = object?.[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw invalidArgument(`Expected property ${name} to be of type string`)
  }
  return value
}

// The engine a configuration selects, resolved as JSAdapter::readEngineType
// does.
function engineOf(params) {
  const explicit = optionalString(params, 'engineType') ?? ''
  if (explicit === 'whisper' || explicit === 'parakeet' || explicit === 'moss-transcribe') {
    return explicit
  }
  if (explicit !== '') {
    throw invalidArgument(
      `engineType must be 'whisper', 'parakeet' or 'moss-transcribe' (got '${explicit}')`
    )
  }
  if (optionalString(params, 'modelPath')) return 'parakeet'
  return optionalString(params, 'path') ? 'parakeet' : 'whisper'
}

// The files a configuration has the engine open, by role. Parakeet reads
// `path` over `modelPath`, as the Bare binding does; both must be strings.
function fileSources(params, engine) {
  if (engine === 'whisper') {
    return { model: params?.contextParams?.model, vad: params?.whisperConfig?.vad_model_path }
  }
  if (engine === 'moss-transcribe') return { model: optionalString(params, 'modelPath') }
  const modelPath = optionalString(params, 'modelPath')
  const attribution = params.speakerAttribution
  return {
    model: optionalString(params, 'path') ?? modelPath,
    attribution: typeof attribution?.modelPath === 'string' ? attribution.modelPath : undefined
  }
}

// Rejects what the browser build does not ship before the engine starts.
function checkParams(params, engine) {
  if (engine === 'whisper') checkConfigTypes(params)
  const { model, ...others } = fileSources(params, engine)
  parseModelPath(model)
  for (const path of Object.values(others)) {
    if (path !== undefined) parseModelPath(path)
  }
}

// Strings reach the engine as the Bare binding converts them to UTF-8: a lone
// surrogate becomes U+FFFD. The engine's JSON parser would reject it. Object
// keys are not converted; nothing the API reads takes a surrogate key.
function wellFormed(value) {
  if (typeof value !== 'string') return value
  if (typeof value.toWellFormed === 'function') return value.toWellFormed()
  // Browsers before String.prototype.toWellFormed (Chrome 111, Firefox 119,
  // Safari 16.4).
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1]
        i++
        continue
      }
      out += '\ufffd'
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\ufffd'
    } else {
      out += value[i]
    }
  }
  return out
}

// JSON for the engine, keeping what JSON would lose as markers: `undefined`,
// which the Bare binding rejects, and non-finite numbers, which it reads.
function markedJson(value) {
  return JSON.stringify(value, (key, item) => {
    if (item === undefined && key !== '') return { $undefined: true }
    if (typeof item === 'number' && !Number.isFinite(item)) return { $number: String(item) }
    return wellFormed(item)
  })
}

// The engine parses this like the Bare binding reads the config object.
// Whisper reads only booleans, numbers and strings, so only `undefined` needs
// a marker there.
function encodeConfig(params, files, engine) {
  if (engine === 'parakeet') {
    const config = { ...params, engineType: 'parakeet', modelPath: files.model }
    delete config.path
    if (files.attribution) {
      config.speakerAttribution = { ...params.speakerAttribution, modelPath: files.attribution }
    }
    return markedJson(config)
  }
  if (engine === 'moss-transcribe') {
    return markedJson({ ...params, engineType: 'moss-transcribe', modelPath: files.model })
  }
  const config = { ...params, contextParams: { ...params.contextParams, model: files.model } }
  if (files.vad) config.whisperConfig = { ...params.whisperConfig, vad_model_path: files.vad }
  return JSON.stringify(config, (key, value) =>
    value === undefined && key !== '' ? { $undefined: true } : wellFormed(value)
  )
}

// Mounts each file the engine opens (the model, and the VAD or speaker
// attribution model when set) once per source path, so a reload with the same
// files keeps the engine paths the loaded context was created with. Mounting is
// staged: commit() swaps the new files in and releases the ones they replace;
// abort() and a mount that fails release this call's new mounts, leaving the
// loaded files in place.
async function mountFiles(module, handle, params) {
  const sources = fileSources(params, handle.engineType)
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
    paths: Object.fromEntries(Object.entries(next).map(([role, slot]) => [role, slot.path])),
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

// Float jobs (`floats`) are staged straight into the sample vector the model
// runs on, reserved at its full length up front.
function stageAudio(module, handle, jobId, bytes, floats = false) {
  // ccall's `array` conversion uses the 8 MiB Wasm stack, so audio is staged
  // in bounded chunks.
  for (let start = 0; start < bytes.byteLength; start += AUDIO_STAGE_CHUNK_BYTES) {
    const chunk = bytes.subarray(start, Math.min(start + AUDIO_STAGE_CHUNK_BYTES, bytes.byteLength))
    const status = floats
      ? module.ccall(
          'qvac_web_stage_floats',
          'number',
          ['number', 'number', 'array', 'number', 'number'],
          [handle.native, jobId, chunk, chunk.byteLength, bytes.byteLength / 4]
        )
      : module.ccall(
          'qvac_web_stage_audio',
          'number',
          ['number', 'number', 'array', 'number'],
          [handle.native, jobId, chunk, chunk.byteLength]
        )
    check(module, status)
  }
}

// What getBackendInfo reports before load, per engine, as natively.
const DEFAULT_BACKEND_INFO = Object.freeze({
  whisper: Object.freeze({
    backendDevice: 'CPU',
    backendId: 0,
    backendName: 'CPU',
    backendDescription: '',
    encoderBackend: 'CPU',
    encoderOnCoreml: false,
    modelType: 'whisper',
    gpuMemTotalMb: -1,
    gpuMemFreeMb: -1
  }),
  parakeet: Object.freeze({
    backendDevice: 'CPU',
    backendId: 0,
    backendName: 'CPU',
    backendDescription: '',
    encoderBackend: 'CPU',
    encoderOnCoreml: false,
    modelType: '',
    supportsCacheAwareStreaming: false
  }),
  'moss-transcribe': Object.freeze({
    backendDevice: 'CPU',
    backendId: 0,
    backendName: 'CPU',
    backendDescription: '',
    encoderBackend: 'CPU',
    encoderOnCoreml: false,
    modelType: 'moss-transcribe'
  })
})

function createInstance(owner, configurationParams, outputCb) {
  const engineType = engineOf(configurationParams)
  checkParams(configurationParams, engineType)
  return {
    owner,
    outputCb,
    engineType,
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
          [encodeConfig(handle.params, files.paths, handle.engineType)]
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
  if (handle.engineType !== 'whisper') {
    // As the Bare binding: at once, whatever the handle's state.
    throw invalidArgument(
      `reload is not supported for the ${handle.engineType} engine; destroy and recreate the instance`,
      '[ Parakeet :: ReloadNotSupported ]'
    )
  }
  // As natively, a Whisper reload reads the config as Whisper's.
  checkParams(configurationParams, 'whisper')
  return enqueue(async () => {
    const engine = usableEngine(handle)
    const files = await mountFiles(engine.module, handle, configurationParams)
    try {
      await call(
        handle,
        'qvac_web_reload',
        ['number', 'string'],
        [handle.native, encodeConfig(configurationParams, files.paths, 'whisper')]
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

// A MOSS-Transcribe job's request, read as JSAdapter::readMossTranscribeRequest
// reads it, with the same errors. maxNewTokens is read as an int32.
function mossRequest(data) {
  const request = {}
  const prompt = optionalString(data, 'prompt')
  if (prompt !== undefined) request.prompt = prompt
  const hotwords = data.hotwords
  if (hotwords !== undefined && hotwords !== null) {
    if (!Array.isArray(hotwords)) throw invalidArgument('hotwords must be an array of strings')
    for (let i = 0; i < hotwords.length; i++) {
      if (typeof hotwords[i] !== 'string') {
        throw invalidArgument('hotwords must contain only strings')
      }
    }
    request.hotwords = [...hotwords]
  }
  const maxNewTokens = fitField(data, 'maxNewTokens', 'number')
  if (maxNewTokens !== undefined) request.maxNewTokens = maxNewTokens | 0
  const emitProgress = fitField(data, 'emitProgress', 'boolean')
  if (emitProgress !== undefined) request.emitProgress = emitProgress
  return request
}

// The engine call that runs one job on the audio staged for it. Parakeet and
// MOSS-Transcribe read a Float32Array, copied here as the Bare binding copies
// it.
function jobRun(handle, data) {
  if (handle.engineType === 'moss-transcribe') {
    if (!(data.input instanceof Float32Array)) {
      throw new TypeError('Audio input must be a Float32Array')
    }
    const request = markedJson(mossRequest(data))
    const samples = data.input.slice()
    return {
      name: 'qvac_web_run_moss',
      types: ['number', 'number', 'string'],
      args: (id) => [handle.native, id, request],
      bytes: new Uint8Array(samples.buffer),
      floats: true
    }
  }
  if (handle.engineType === 'parakeet') {
    if (!(data.input instanceof Float32Array)) {
      throw new TypeError('Audio input must be a Float32Array')
    }
    const probabilities = data.includeSpeakerProbabilities
    if (
      probabilities !== undefined &&
      probabilities !== null &&
      typeof probabilities !== 'boolean'
    ) {
      throw new TypeError('Expected property includeSpeakerProbabilities to be of type boolean')
    }
    const samples = data.input.slice()
    return {
      name: 'qvac_web_run_parakeet',
      types: ['number', 'number', 'number'],
      args: (id) => [handle.native, id, probabilities === true ? 1 : 0],
      bytes: new Uint8Array(samples.buffer),
      floats: true
    }
  }
  if (!(data.input instanceof Uint8Array)) throw new TypeError('Audio input must be a Uint8Array')
  const audioFormat = data.audio_format ?? 's16le'
  checkAudio(data.input, audioFormat)
  return {
    name: 'qvac_web_run',
    types: ['number', 'number', 'string'],
    args: (id) => [handle.native, id, audioFormat],
    bytes: data.input
  }
}

// Starts one job and returns at once, like the Bare binding: its events arrive
// later through outputCb. Returns false while another job is running.
function runJob(handle, data) {
  if (data?.type !== 'audio') throw new Error(`Unknown input type: ${data?.type}`)
  usableEngine(handle)
  // Only the call fields are kept for the queued task: the audio lives on the
  // job alone, so dropping it there frees it once it is staged.
  const { name, types, args, floats, bytes } = jobRun(handle, data)
  if (handle.job) return false
  const job = {
    id: handle.nextJobId++,
    // Dropped once staged (or once the job ends), so the JS heap does not hold
    // the recording through inference.
    audio: bytes,
    cancelled: false,
    started: false,
    delivered: false,
    terminal: null,
    done: null,
    values: []
  }
  handle.job = job
  job.done = enqueue(async () => {
    // The caller registers the job after runJob returns.
    await nextMacrotask()
    if (job.cancelled) return
    job.started = true
    try {
      await call(handle, name, types, args(job.id), (module) => {
        const audio = job.audio
        job.audio = null
        stageAudio(module, handle, job.id, audio, floats)
      })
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

// Reads one optional request field as JsUtils' getOptionalProperty does.
function fitField(request, name, type) {
  const value = request[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== type) {
    throw invalidArgument(`Expected property ${name} to be of type ${type}`)
  }
  return value
}

// Mirrors readFitCount in addon/src/addon/AddonJs.hpp.
function fitCount(request, name) {
  const value = fitField(request, name, 'number')
  if (value !== undefined && !(Number.isFinite(value) && value >= 0)) {
    throw invalidArgument(`assessFit: ${name} must be a non-negative count`)
  }
  return value
}

// Mirrors readMossFitNumber in addon/src/addon/AddonJs.hpp.
function mossFitNumber(request, name, integer) {
  const value = fitField(request, name, 'number')
  if (
    value !== undefined &&
    (!Number.isFinite(value) ||
      value < 0 ||
      (integer && (Math.floor(value) !== value || value > INT32_MAX)))
  ) {
    throw invalidArgument(`assessFit: invalid ${name}`)
  }
  return value
}

const MOSS_FIT_MARGIN_BYTES = 256 * 1024 * 1024

// Mirrors parseMossTranscribeFit.
function parseMossFit(request, fit) {
  const seconds = mossFitNumber(request, 'audioSeconds', false) ?? 0
  if (request.modelPath === '' || seconds <= 0) {
    throw invalidArgument(
      'assessFit: modelPath and positive audioSeconds are required for moss-transcribe'
    )
  }
  fit.audioSeconds = seconds
  fit.threads = mossFitNumber(request, 'threads', true) ?? 0
  fit.gpuLayers = mossFitNumber(request, 'gpuLayers', true) ?? 0
  const backend = fitField(request, 'backend', 'string')
  if (backend !== undefined) fit.backend = backend
  fitField(request, 'backendsDir', 'string')
  mossFitNumber(request, 'maxNewTokens', true)
  fit.call = mossRequest(request)
  fit.marginBytes = mossFitNumber(request, 'marginBytes', false) ?? MOSS_FIT_MARGIN_BYTES
}

// Mirrors parseFitRequest, parseParakeetFit, parseWhisperFit and
// parseMossTranscribeFit: the fields the engine's fitter takes, validated in
// the same order.
function parseFitRequest(request) {
  if (request === null || typeof request !== 'object') {
    throw invalidArgument('Expected request to be of type object')
  }
  if (typeof request.modelPath !== 'string') {
    throw invalidArgument('Expected property modelPath to be of type string')
  }
  const engine = fitField(request, 'engine', 'string') ?? 'parakeet'
  if (engine !== 'whisper' && engine !== 'parakeet' && engine !== 'moss-transcribe') {
    throw invalidArgument(`Unknown fit engine: ${engine}`)
  }
  const fit = { engine }
  const set = (name, value) => {
    if (value !== undefined) fit[name] = value
  }
  if (engine === 'moss-transcribe') {
    parseMossFit(request, fit)
  } else if (engine === 'whisper') {
    fitField(request, 'backendsDir', 'string')
    set('vadModelPath', fitField(request, 'vadModelPath', 'string'))
    set('gpuLayers', fitCount(request, 'gpuLayers'))
    set('flashAttn', fitField(request, 'flashAttn', 'boolean'))
    for (const name of ['gpuDevice', 'decoders', 'audioSeconds', 'marginBytes']) {
      set(name, fitCount(request, name))
    }
  } else {
    set('backend', fitField(request, 'backend', 'string'))
    for (const name of [
      'audioSeconds',
      'gpuLayers',
      'threads',
      'longFormWindowFrames',
      'longFormContextFrames',
      'nemotronChunkMs'
    ]) {
      set(name, fitCount(request, name))
    }
    set('cleanMode', fitField(request, 'cleanMode', 'boolean'))
    set('marginBytes', fitCount(request, 'marginBytes'))
    fitField(request, 'backendsDir', 'string')
  }
  // An empty model path goes to the fitter, which rejects it as natively.
  if (request.modelPath !== '') parseModelPath(request.modelPath)
  // An empty VAD path means no VAD model, as in the native assessFit.
  if (fit.vadModelPath === '') delete fit.vadModelPath
  if (fit.vadModelPath !== undefined) parseModelPath(fit.vadModelPath)
  return { fit, modelPath: request.modelPath }
}

// The fitter's reasons for a load it cannot size, as in unsizedOrThrow.
const UNSIZED_REASONS = new Set([
  'coreml-memory-estimate-unavailable',
  'measurement-failed',
  'memory-capacity-unavailable',
  'backend-memory-unavailable'
])
const INVALID_REASONS = new Set([
  'invalid-arguments',
  'workload-too-large',
  'model-unreadable',
  'vad-model-unreadable'
])

// Runs the engine's own fitter, which reads only model metadata, on the
// mounted files. WebGPU reports no device memory, so a projection the fitter
// sizes is still unknown here; a request or model file it refuses rejects as
// natively. Engines the browser build does not ship are rejected.
function assessFit(request) {
  return Promise.resolve().then(() => {
    const { fit, modelPath } = parseFitRequest(request)
    return enqueue(async () => {
      const engine = await loadEngine()
      const { module } = engine
      const mounts = []
      try {
        // A file that cannot be mounted reaches the fitter as a path that does
        // not exist, so the fitter checks its arguments first and reports the
        // unreadable file in the same order as natively.
        const mount = async (path) => {
          if (path === '') return path
          try {
            return await mountModelFiles(module, mounts, `/qvac-files/${++mountCount}`, path)
          } catch (error) {
            if (isFatalWasmError(error)) throw error
            return `/qvac-files/unreadable-${++mountCount}`
          }
        }
        fit.modelPath = await mount(modelPath)
        if (fit.vadModelPath !== undefined) {
          fit.vadModelPath = await mount(fit.vadModelPath)
        }
        const status = await module.ccall('qvac_web_fit', 'number', ['string'], [markedJson(fit)], {
          async: true
        })
        if (engine.failure) throw engine.failure
        check(module, status)
        const { sized, reason } = JSON.parse(module.ccall('qvac_web_result', 'string'))
        if (sized || UNSIZED_REASONS.has(reason)) {
          return {
            status: 'unknown',
            devices: [],
            stats: {},
            reason: sized ? 'backend-memory-unavailable' : reason
          }
        }
        throw invalidArgument(
          `assessFit: ${reason}`,
          INVALID_REASONS.has(reason) ? INVALID_ARGUMENT : INTERNAL_ERROR
        )
      } catch (error) {
        if (isFatalWasmError(error)) poison(engine, error)
        throw error
      } finally {
        if (!engine.failure && mounts.length > 0) {
          try {
            unmountModelFiles(module, mounts)
          } catch (error) {
            if (isFatalWasmError(error)) poison(engine, error)
          }
        }
        // A fit leaves no model behind: an engine no model uses is released.
        if (engine.handles.size === 0) retire(engine)
      }
    })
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

// A streaming session's job: its audio waits here between engine steps, and
// deliver() ends it once with its terminal event.
function openStreamJob(handle, id, fields) {
  let delivered
  const job = {
    id,
    stream: true,
    cancelled: false,
    ended: false,
    finished: false,
    starting: false,
    started: false,
    stepQueued: false,
    finalQueued: false,
    terminal: null,
    pending: [],
    pendingSamples: 0,
    droppedSamples: 0,
    totalSamples: 0,
    ...fields,
    done: new Promise((resolve) => {
      delivered = resolve
    })
  }
  job.deliver = () => {
    if (job.finished) return
    job.finished = true
    if (handle.job === job) handle.job = null
    job.release?.()
    // A session whose start failed was reported by the rejected start.
    if (!job.startFailed) {
      const terminal = job.terminal ?? { event: 'Error', data: undefined, error: 'Job cancelled' }
      try {
        handle.outputCb(handle.owner, terminal.event, terminal.data, terminal.error)
      } catch {}
    }
    delivered()
  }
  handle.job = job
  return job
}

// Opens the session as the Bare binding does, but the engine work runs on the
// engine queue: the session starts, steps once per append and ends there, and
// its events arrive through outputCb. Appended audio waits in JavaScript,
// capped like the engine's own backlog, until the next step takes it.
function startStreaming(handle, config) {
  if (handle.engineType === 'moss-transcribe') {
    throw invalidArgument(
      'the moss-transcribe engine transcribes whole recordings and does not stream; use run()'
    )
  }
  if (handle.engineType === 'parakeet') return startParakeetStream(handle, config)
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

  const job = openStreamJob(handle, Math.trunc(config.jobId), {
    cap,
    // The backlog: a ring of up to `cap` samples, grown as audio arrives, so
    // appending and dropping the oldest audio never copy what stays queued.
    ring: new Float32Array(0),
    ringStart: 0
  })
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
        [
          handle.native,
          JSON.stringify(streamingConfig(config, mountedVad), (_key, value) => wellFormed(value))
        ]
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

// Audio a Parakeet session copies and queues for the engine: an append that
// does not fit waits until the engine has taken enough, so the producer
// cannot run further ahead, and nothing is dropped (natively the session
// queues without a bound). One engine step takes at most this much, so the
// module never holds more of the backlog.
const PARAKEET_QUEUED_SAMPLES = 30 * SAMPLE_RATE

// The session options as JSON for the engine, which reads them as the Bare
// binding does (applyStreamingOverrides). JSON loses `undefined` and
// non-finite numbers, so both are kept as markers.
function parakeetStreamOptions(config, jobId) {
  return markedJson({ ...config, jobId })
}

// Opens a Parakeet session. The engine starts it on the engine queue; the
// returned promise settles once it has, so a session the engine refuses
// rejects the start as natively, before any audio is sent.
function startParakeetStream(handle, config) {
  usableEngine(handle)
  if (config === null || typeof config !== 'object') {
    throw invalidArgument('Expected config to be of type object')
  }
  if (handle.job) throw new Error('Streaming session already active for this instance')
  let resolveStart
  let rejectStart
  const started = new Promise((resolve, reject) => {
    resolveStart = resolve
    rejectStart = reject
  })
  const job = openStreamJob(handle, handle.nextJobId++, { parakeet: true, unread: [] })
  // A session that ends before it starts (cancelled, or its engine died)
  // still settles the start; its terminal event reports why. Appends still
  // waiting settle too; their audio is not needed any more.
  job.release = () => {
    for (const append of job.unread.splice(0)) append.resolve?.(true)
    // An engine that dies before the session started fails the start itself,
    // as a refused start does, so runStreaming() rejects.
    if (!job.started && handle.failure) {
      job.startFailed = true
      rejectStart(handle.failure)
      return
    }
    resolveStart(true)
  }
  streamTask(handle, job, async () => {
    if (job.cancelled) return
    job.starting = true
    try {
      await call(
        handle,
        'qvac_web_stream_start',
        ['number', 'string'],
        [handle.native, parakeetStreamOptions(config, job.id)]
      )
    } catch (error) {
      job.startFailed = true
      rejectStart(error)
      throw error
    }
    job.started = true
    resolveStart(true)
  })
  return started
}

// Copies appended audio, oldest first, until the session queues
// PARAKEET_QUEUED_SAMPLES; an append settles once all of its audio is copied.
function fillParakeet(job) {
  while (job.unread.length > 0 && job.pendingSamples < PARAKEET_QUEUED_SAMPLES) {
    const append = job.unread[0]
    const count = Math.min(
      append.input.length - append.offset,
      PARAKEET_QUEUED_SAMPLES - job.pendingSamples
    )
    job.pending.push(append.input.slice(append.offset, append.offset + count))
    job.pendingSamples += count
    append.offset += count
    if (append.offset === append.input.length) {
      job.unread.shift()
      append.resolve?.(true)
    }
  }
}

// Hands the engine the queued audio, at most PARAKEET_QUEUED_SAMPLES. The
// engine feeds it one decode window at a time, checking for a cancel between
// windows. Returns whether this was the session's last step.
async function stepParakeet(handle, job, end) {
  // Dropped once staged, so the JS heap does not hold it through the step.
  let samples = new Float32Array(job.pendingSamples)
  let offset = 0
  for (const chunk of job.pending) {
    samples.set(chunk, offset)
    offset += chunk.length
  }
  job.pending = []
  job.pendingSamples = 0
  const last = end && job.unread.length === 0
  await call(
    handle,
    'qvac_web_stream_step',
    ['number', 'number', 'number', 'number'],
    [handle.native, job.id, 0, last ? 1 : 0],
    (module) => {
      const staged = new Uint8Array(samples.buffer)
      samples = null
      stageAudio(module, handle, job.id, staged, true)
    }
  )
  // Appends waiting for room continue now that the engine has taken this.
  fillParakeet(job)
  return last
}

function queueParakeetStep(handle, job) {
  if (job.stepQueued) return
  job.stepQueued = true
  streamTask(handle, job, async () => {
    job.stepQueued = false
    if (job.cancelled || job.ended || !job.started) return
    await stepParakeet(handle, job, false)
    // The engine ended the session (a feed failed): deliver its error now,
    // not when the source next sends audio. A cancelled session ends through
    // its own final task.
    if (job.terminal !== null && !job.cancelled) return job.deliver()
    if (job.pendingSamples > 0) queueParakeetStep(handle, job)
  })
}

// Feeds what is left, then flushes and ends the session; stops early once the
// engine has ended it (a cancel it saw, or a failure).
async function finishParakeet(handle, job) {
  while (job.terminal === null) {
    if (await stepParakeet(handle, job, true)) return
  }
}

// Copies the samples, as the Bare binding does, as far as the session has
// room. Returns true, or, when the rest must wait for the engine, a promise of
// true that settles once all of them are copied. The caller keeps the view
// unchanged until then, as the driver does by awaiting the append.
function appendParakeetAudio(handle, data) {
  if (data?.type !== 'audio') throw new Error(`Unknown input type: ${data?.type}`)
  if (!(data.input instanceof Float32Array)) {
    throw new TypeError('Audio input must be a Float32Array')
  }
  if (data.input.length === 0) return false
  const job = streamSession(handle)
  if (!job) throw new Error('No active streaming session for this instance')
  const append = { input: data.input, offset: 0 }
  job.totalSamples += data.input.length
  job.unread.push(append)
  fillParakeet(job)
  queueParakeetStep(handle, job)
  if (job.unread.at(-1) !== append) return true
  return new Promise((resolve) => {
    append.resolve = resolve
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
    } else if (job.parakeet) {
      await finishParakeet(handle, job)
    } else {
      await stepStream(handle, job, true)
    }
    job.deliver()
  })
}

// Returns false for an empty chunk and throws without an open session, as the
// Bare binding does.
function appendStreamingAudio(handle, data) {
  if (handle.engineType === 'parakeet') return appendParakeetAudio(handle, data)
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
  getBackendInfo: (handle) => handle.backendInfo ?? { ...DEFAULT_BACKEND_INFO[handle.engineType] },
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

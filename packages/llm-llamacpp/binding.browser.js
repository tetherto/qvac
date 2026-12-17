// Browser counterpart of binding.js: the same native surface (LlamaBinding in
// src/addon.ts) backed by the WebAssembly build in prebuilds/web. Bundlers
// pick it through the "browser" field in package.json. It must run inside a
// Dedicated Worker: one cooperative scheduler step runs at a time, then the
// binding returns to the worker event loop before driving the next step.
//
// Model inputs use absolute OPFS or mounted-file paths. Persistent output,
// cache, and checkpoint paths may be relative or absolute; both forms resolve
// beneath navigator.storage.getDirectory(). Model files are mounted read-only
// into the engine without being copied into WebAssembly memory.

const LOG_PRIORITY = { ERROR: 0, WARNING: 1, INFO: 2, DEBUG: 3 }
const MEDIA_STAGE_CHUNK_BYTES = 1024 * 1024
const { ensureMessageCacheDirectories } = require('./browser/cache-files.js')
const createEngine = require('./browser/create-engine.js')
const fileLifecycle = require('./browser/file-lifecycle.js')
const { isFatalWasmError } = fileLifecycle
const { absent, validateFitRequest } = require('./browser/fit.js')
const { checkLoadFiles, mountLoadFiles } = require('./browser/load-config.js')
const { mountModelFiles, unmountModelFiles } = require('./browser/model-files.js')
const { hasOpfs, pathParts } = require('./browser/persistent-files.js')
const retryableModule = require('./browser/retryable-module.js')
const { prepareRunData, stringify } = require('./browser/run-data.js')

let logCallback = null
// The engine runs one call at a time (Asyncify allows a single suspended
// call), so every native call goes through this chain in order.
let queue = Promise.resolve()
let queuedCalls = 0
let legacyActiveJobs = 0
let mountCount = 0
let pumpRunning = false
let pumpScheduled = false
let pumpCursor = 0
const engines = new Set()

function log(line, fallback) {
  const match = /^\[(ERROR|WARNING|INFO|DEBUG)\]: ?([\s\S]*)$/.exec(line)
  const priority = match ? LOG_PRIORITY[match[1]] : fallback
  const message = match ? match[2] : line
  if (logCallback && message.trim() !== '') logCallback(priority, message)
}

const loadEngine = retryableModule(async () => {
  const engine = {
    module: null,
    handles: new Set(),
    instances: new Map(),
    files: fileLifecycle.createEngineFiles(),
    failure: null
  }
  engine.module = await createEngine({
    print: (line) => log(line, LOG_PRIORITY.INFO),
    printErr: (line) => log(line, LOG_PRIORITY.WARNING),
    qvacEmit: (handle, jobId, event, payload) => emit(engine, handle, jobId, event, payload),
    qvacCancelled: (handle, jobId) => isCancelled(engine, handle, jobId),
    qvacCancelMode: (handle, jobId) => cancelMode(engine, handle, jobId),
    qvacPersistPath: (native, path) => {
      const handle = engine.instances.get(native)
      const job = handle?.jobs.get(handle.finetuneJobId)
      // The web glue turns a rejection into a plain failure, so a fatal error
      // retires the engine here even when the copy later succeeds on retry.
      return withEngine(engine, (module) =>
        fileLifecycle.checkpointWritten(module, handle?.files, job?.files, path)
      ).catch((error) => {
        log(`Checkpoint copy to OPFS failed: ${error?.message ?? error}`, LOG_PRIORITY.ERROR)
        throw error
      })
    }
  })
  engines.add(engine)
  currentEngine = engine
  return engine
})
let currentEngine = null

function enqueue(task) {
  queuedCalls++
  const result = queue.then(task)
  const settled = result.finally(() => queuedCalls--)
  queue = settled.catch(() => {})
  return settled
}

function serializeHandle(handle, task) {
  const result = handle.control.then(task)
  handle.control = result.catch(() => {})
  return result
}

function emit(engine, handle, jobId, event, payload) {
  const instance = engine.instances.get(handle)
  if (!instance) return 1
  const job = instance.jobs.get(jobId)
  if (!job) return 1
  if (event === 'Output' || event === 'BatchOutput' || event === 'Logprobs') {
    // A listener that threw has stopped the job; it gets no more output.
    if (job.callbackError) return 1
    if (job.held) {
      job.held.push(() => {
        if (!job.callbackError) deliverOutput(instance, jobId, job, event, payload, true)
      })
      return 0
    }
    deliverOutput(instance, jobId, job, event, payload)
  } else if (event === 'BatchResult') {
    job.terminals.push({ event, data: JSON.parse(payload), error: null })
  } else if (event === 'FinetuneProgress') {
    try {
      instance.outputCb(instance.owner, event, JSON.parse(payload), null, jobId)
    } catch (error) {
      job.callbackError = error
      job.cancelled = true
      job.cancelMode = 1
      job.discardPauseCheckpoint = true
    }
  } else if (event === 'JobEnded') {
    job.ended = true
    job.terminals.push({ event, data: JSON.parse(payload), error: null })
  } else if (event === 'Error') {
    job.ended = true
    job.terminals.push({ event, data: null, error: engineError(payload, instance) })
  }
  return job.cancelled ? 1 : 0
}

function deliverOutput(handle, jobId, job, event, payload, replayed = false) {
  try {
    if (event === 'Output') {
      handle.outputCb(handle.owner, 'Output', payload, null, jobId)
    } else if (event === 'Logprobs') {
      handle.outputCb(handle.owner, 'Logprobs', JSON.parse(payload), null, jobId)
    } else {
      // Match the native binding: streaming batch chunks route by their
      // per-prompt string id, while only terminal group events carry jobId.
      handle.outputCb(handle.owner, 'BatchOutput', JSON.parse(payload), null, undefined)
    }
  } catch (error) {
    job.callbackError = error
    if (replayed && handle.jobs.get(jobId) === job && !job.cancelled) {
      // Replayed output can no longer stop the engine through emit's return
      // value, so stop the job explicitly.
      void cancelJob(handle, jobId).catch(() => {})
    }
    job.cancelled = true
  }
}

// Native output reaches JavaScript as a macrotask, after run() has registered
// the job's response. A cooperative step can emit sooner, so a job's events
// wait until a macrotask after its admission has been handed back.
function releaseHeld(job) {
  setTimeout(() => {
    const held = job.held
    job.held = null
    for (const deliver of held) deliver()
  }, 0)
}

function isCancelled(engine, handle, jobId) {
  return engine.instances.get(handle)?.jobs.get(jobId)?.cancelled === true
}

function cancelMode(engine, handle, jobId) {
  return engine.instances.get(handle)?.jobs.get(jobId)?.cancelMode ?? 0
}

function deliverTerminals(handle, id, job) {
  const engineErrorTerminal = job.terminals.find((terminal) => terminal.event === 'Error')
  // A retirement decided at prepare wins over a listener error raised by
  // output replayed after it.
  const terminals =
    job.callbackError && !job.retired
      ? [{ event: 'Error', data: null, error: job.callbackError }]
      : engineErrorTerminal
        ? [engineErrorTerminal]
        : job.terminals.length > 0
          ? job.terminals
          : [{ event: 'Error', data: null, error: new Error('Job cancelled') }]
  for (const terminal of terminals) {
    try {
      handle.outputCb(handle.owner, terminal.event, terminal.data, terminal.error, id)
    } catch {}
  }
}

// Fabric reports a neutral category; this addon chooses the code. As on the
// native route, only invalid arguments carry one (the General code, since the
// shared engine raises them); cancellation, context-length and internal failures
// carry just the message.
const ENGINE_ERROR_CODES = {
  invalid_argument: '[ General :: InvalidArgument ]'
}

const CACHED_OVERFLOW =
  /^cached tokens (\d+) \((\d+) positions\) plus prompt tokens (\d+) \((\d+) positions\) exceed the max context tokens (\d+)$/
const PROMPT_OVERFLOW = /^prompt tokens (\d+) \((\d+) positions\), max context tokens (\d+)$/

// Which legacy guard reported the overflow. The text engine checks in its
// batch prefill; the multimodal one checks in its single-sequence prefill at
// parallel 1 and in the batch scheduler's otherwise.
function overflowWording(handle) {
  const params = handle?.params
  return {
    multimodal: Boolean(params?.projectionPath),
    batch: Number(params?.config?.parallel ?? 1) > 1
  }
}

// The SDK classifies this addon's context overflow, and reads its sizes, by the
// legacy engine's messages, so the engine's neutral detail keeps each guard's form.
function contextOverflowMessage(detail, { multimodal = false, batch = false } = {}) {
  const prefix = 'context overflow: '
  const text = detail.startsWith(prefix) ? detail.slice(prefix.length) : detail
  const spans = (positions, cells, ctx) =>
    `[MtmdLlm] context overflow at batch prefill step: prompt spans ${positions} positions / ${cells} KV cells, max context tokens ${ctx}\n`
  let match = CACHED_OVERFLOW.exec(text)
  if (match) {
    const [cached, cachedPos, tokens, positions, ctx] = match.slice(1).map(Number)
    if (!multimodal) {
      return `[TextLlm] context overflow at batch prefill step: cached tokens ${cached} plus prompt tokens ${tokens} exceed the max context tokens ${ctx}\n`
    }
    if (!batch) {
      return `[MtmdLlm] context overflow at prefill step: cached ${cachedPos} positions / ${cached} KV cells plus ${positions} positions / ${tokens} KV cells of prompt exceed the max context tokens ${ctx}\n`
    }
    return spans(cachedPos + positions, cached + tokens, ctx)
  }
  match = PROMPT_OVERFLOW.exec(text)
  if (match) {
    const [tokens, positions, ctx] = match.slice(1).map(Number)
    if (!multimodal) {
      return `[TextLlm] context overflow at batch prefill step: prompt tokens ${tokens}, max context tokens ${ctx}\n`
    }
    if (!batch) {
      return `[MtmdLlm] context overflow at prefill step (${tokens} tokens, ${positions} positions, max ${ctx})\n`
    }
    return spans(positions, tokens, ctx)
  }
  return `[TextLlm] context overflow at batch prefill step: ${text}\n`
}

function engineError(payload, handle) {
  let parsed
  try {
    parsed = JSON.parse(payload)
  } catch {
    return new Error(payload)
  }
  const error = new Error(
    parsed.category === 'context_length_exceeded'
      ? contextOverflowMessage(parsed.error, overflowWording(handle))
      : parsed.error
  )
  const code = parsed.code || ENGINE_ERROR_CODES[parsed.category]
  if (code) error.code = code
  return error
}

function check(module, status) {
  if (status < 0) {
    throw engineError(module.ccall('qvac_web_result', 'string'))
  }
  return status
}

function engineFailure(error) {
  const failure = new Error('The WebAssembly engine terminated and this model must be loaded again')
  failure.cause = error
  return failure
}

function poison(engine, error) {
  if (!engine.failure) {
    engine.failure = engineFailure(error)
    for (const handle of engine.handles) handle.failure = engine.failure
    engine.instances.clear()
  }
  retire(engine)
}

function retire(engine) {
  if (currentEngine === engine) {
    currentEngine = null
    loadEngine.reset()
  }
  if (engine.handles.size === 0) engines.delete(engine)
}

// Engine filesystem work done outside a native call. A fatal WebAssembly
// error there retires the engine, as one inside call() does.
async function withEngine(engine, work) {
  try {
    return await work(engine?.module)
  } catch (error) {
    if (engine && isFatalWasmError(error)) poison(engine, error)
    throw error
  }
}

function usableEngine(handle) {
  if (handle.failure) throw handle.failure
  if (!handle.engine) throw new Error('Model is not loaded')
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
// returns a Promise while the engine is still running, so treat that as fatal
// rather than let the next call in.
function callSync(handle, name, types, args, prepare) {
  const engine = usableEngine(handle)
  const { module } = engine
  try {
    if (prepare) prepare(module)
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

function validateJob(handle, messages, hasMedia) {
  return callSync(
    handle,
    'qvac_web_validate',
    ['number', 'string', 'number'],
    [handle.native, messages, hasMedia ? 1 : 0]
  )
}

// Mounts one model, including all sibling GGUF shards, read-only and returns
// the primary file's path inside the engine.
function mount(module, handle, path) {
  const mountpoint = `/qvac-files/${++mountCount}`
  return mountModelFiles(module, handle.mounts, mountpoint, path)
}

function busyError() {
  const error = new Error('Cannot set new job: a job is already set or being processed')
  error.code = 'RUN_BUSY'
  return error
}

function createInstance(owner, configurationParams, outputCb) {
  const handle = {
    owner,
    outputCb,
    params: configurationParams,
    native: 0,
    jobs: new Map(),
    pendingAdmissions: new Set(),
    nextJobId: 1,
    nextCacheOperationId: 1,
    pendingCacheOperations: 0,
    active: 0,
    activeSlots: 0,
    files: fileLifecycle.createModelFiles(),
    cooperative: false,
    finetuneJobId: null,
    pendingFinetuneAdmission: null,
    destroying: false,
    control: Promise.resolve(),
    mounts: [],
    engine: null,
    failure: null
  }
  return handle
}

function activate(handle) {
  try {
    const { config } = handle.params
    handle.cooperative = config?.parallel !== undefined && Number(config.parallel) > 1
  } catch (error) {
    return Promise.reject(error)
  }
  // Straight onto the engine queue, like a single-slot run, so a run or cache
  // call made right after activate() reaches the engine after the model is
  // created. Handle-serialized work still waits for it.
  const activation = enqueue(async () => {
    checkLoadFiles(handle.params)
    const snapshots = fileLifecycle.checkSnapshotDirectory(handle.params)
    const engine = await loadEngine()
    handle.engine = engine
    handle.serverPoc = typeof engine.module._qvac_web_server_poc === 'function'
    if (handle.serverPoc) handle.cooperative = true
    engine.handles.add(handle)
    fileLifecycle.attachEngine(handle.files, engine.files, snapshots)
    const { module } = engine
    try {
      const files = await mountLoadFiles(handle.params, (filePath) =>
        mount(module, handle, filePath)
      )
      handle.native = check(
        module,
        module.ccall(
          'qvac_web_create',
          'number',
          ['string', 'string', 'string'],
          [files.modelPath, files.projectionPath, JSON.stringify(files.config)]
        )
      )
      engine.instances.set(handle.native, handle)
      await call(handle, 'qvac_web_activate', ['number'], [handle.native])
    } catch (error) {
      if (isFatalWasmError(error)) poison(engine, error)
      throw error
    }
  })
  handle.control = handle.control.then(() => activation).catch(() => {})
  return activation
}

function stageMedia(module, handle, id, media) {
  for (let promptIndex = 0; promptIndex < media.length; promptIndex++) {
    for (let mediaIndex = 0; mediaIndex < media[promptIndex].length; mediaIndex++) {
      const content = media[promptIndex][mediaIndex]
      // ccall's `array` conversion uses the 8 MiB Wasm stack. Append bounded
      // chunks so a valid large image cannot overflow it during staging.
      const chunks = Math.max(1, Math.ceil(content.byteLength / MEDIA_STAGE_CHUNK_BYTES))
      for (let chunk = 0; chunk < chunks; chunk++) {
        const start = chunk * MEDIA_STAGE_CHUNK_BYTES
        const bytes = content.subarray(
          start,
          Math.min(start + MEDIA_STAGE_CHUNK_BYTES, content.byteLength)
        )
        check(
          module,
          module.ccall(
            'qvac_web_stage_media',
            'number',
            ['number', 'number', 'number', 'number', 'array', 'number'],
            [handle.native, id, promptIndex, mediaIndex, bytes, bytes.byteLength]
          )
        )
      }
    }
  }
}

function createJob(
  handle,
  id,
  legacy = false,
  reserved = false,
  finetunePaths = [],
  checkpointSaveDir = null
) {
  let resolveSettled
  const settled = new Promise((resolve) => {
    resolveSettled = resolve
  })
  const job = {
    cancelled: false,
    ended: false,
    submitted: false,
    terminals: [],
    callbackError: null,
    files: fileLifecycle.createJobFiles(finetunePaths, checkpointSaveDir),
    finetune: finetunePaths.length > 0,
    cancelMode: 0,
    discardPauseCheckpoint: false,
    legacy,
    // Set on a cooperative run until run() has its job ID; see releaseHeld().
    held: null,
    settled,
    resolveSettled
  }
  handle.jobs.set(id, job)
  handle.active++
  if (legacy && !reserved) legacyActiveJobs++
  return job
}

function allocateJobId(handle) {
  const first = handle.nextJobId
  do {
    const id = handle.nextJobId
    handle.nextJobId = id === 0x7fffffff ? 1 : id + 1
    if (!handle.jobs.has(id)) return id
  } while (handle.nextJobId !== first)
  throw new Error('No browser job ids are available')
}

async function persistJobFiles(handle, job) {
  if (handle.failure) return
  const outcome = {
    failed: Boolean(job.callbackError) || job.terminals.some(({ event }) => event === 'Error'),
    completed: job.terminals.some(
      ({ event, data }) =>
        event === 'JobEnded' && data?.op === 'finetune' && data.status === 'COMPLETED'
    ),
    // Read before the writes: a cancel that arrives while they run must not
    // clear the pause checkpoint this run just saved.
    clearPauseCheckpoint: job.finetune && job.discardPauseCheckpoint
  }
  await withEngine(usableEngine(handle), (module) =>
    fileLifecycle.persistJob(module, handle.files, job.files, outcome, (message) =>
      log(message, LOG_PRIORITY.WARNING)
    )
  )
}

async function prepareFinishedJob(handle, id, fallbackError = null) {
  const job = handle.jobs.get(id)
  if (!job) return null
  if (!job.ended && fallbackError) {
    job.ended = true
    job.terminals.push({ event: 'Error', data: null, error: fallbackError })
  }
  try {
    await persistJobFiles(handle, job)
  } catch (error) {
    job.ended = true
    job.terminals = [{ event: 'Error', data: null, error }]
  }
  // Report engine retirement even after a success or listener error. Some
  // output may still be missing from OPFS, and the model must be loaded again.
  if (handle.failure) {
    const fatal = job.terminals.find(
      ({ event, error }) => event === 'Error' && isFatalWasmError(error)
    )
    job.terminals = [fatal ?? { event: 'Error', data: null, error: handle.failure }]
    job.retired = true
  }
  return job
}

function finalizeFinishedJob(handle, id, job, deliver = true) {
  if (!job || !handle.jobs.has(id)) return
  handle.jobs.delete(id)
  handle.active--
  if (job.legacy) legacyActiveJobs--
  job.resolveSettled()
  if (!deliver) return
  if (job.held) job.held.push(() => deliverTerminals(handle, id, job))
  else deliverTerminals(handle, id, job)
}

async function finishJob(handle, id, fallbackError = null, deliver = true) {
  const job = await prepareFinishedJob(handle, id, fallbackError)
  finalizeFinishedJob(handle, id, job, deliver)
}

async function cleanupEnded(handle) {
  const finished = []
  for (const [id, job] of handle.jobs) {
    if (job.ended) finished.push([id, await prepareFinishedJob(handle, id)])
  }
  return finished
}

function cooperativeHandles() {
  const handles = []
  for (const engine of engines) {
    for (const handle of engine.handles) {
      if (
        handle.cooperative &&
        handle.native !== 0 &&
        (handle.jobs.size > 0 || handle.pendingCacheOperations > 0)
      ) {
        handles.push(handle)
      }
    }
  }
  return handles
}

function schedulePump() {
  if (pumpRunning || pumpScheduled) return
  pumpScheduled = true
  setTimeout(() => {
    pumpScheduled = false
    void runPump()
  }, 0)
}

async function runPump() {
  if (pumpRunning) return
  pumpRunning = true
  try {
    while (true) {
      const handles = cooperativeHandles()
      if (handles.length === 0) break
      const handle = handles[pumpCursor % handles.length]
      pumpCursor = (pumpCursor + 1) % Math.max(handles.length, 1)
      const finished = await enqueue(async () => {
        try {
          await call(handle, 'qvac_web_step', ['number'], [handle.native])
          handle.activeSlots = callSync(
            handle,
            'qvac_web_active_slots',
            ['number'],
            [handle.native]
          )
          return cleanupEnded(handle)
        } catch (error) {
          handle.activeSlots = 0
          const failed = []
          // A job still queued behind this step has not reached the engine and
          // its caller has no listener yet; it is submitted after the step.
          for (const [id, job] of [...handle.jobs]) {
            if (job.submitted) failed.push([id, await prepareFinishedJob(handle, id, error)])
          }
          return failed
        }
      })
      for (const [id, job] of finished) finalizeFinishedJob(handle, id, job)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  } finally {
    pumpRunning = false
    if (cooperativeHandles().length > 0) schedulePump()
  }
}

async function executeLegacyJob(handle, id, job, prepared) {
  await new Promise((resolve) => setTimeout(resolve, 0))
  try {
    if (!job.cancelled) {
      await withEngine(usableEngine(handle), (module) =>
        fileLifecycle.hydrateRun(module, handle.files, job.files, prepared)
      )
      await call(
        handle,
        'qvac_web_run',
        ['number', 'number', 'string'],
        [handle.native, id, prepared.json],
        (module) => {
          ensureMessageCacheDirectories(module, prepared.json)
          stageMedia(module, handle, id, prepared.media)
        }
      )
    }
  } catch (error) {
    if (!job.ended) {
      job.ended = true
      job.terminals.push({ event: 'Error', data: null, error })
    }
  }
  return prepareFinishedJob(handle, id)
}

// A cancelled or refused admission gives its busy reservation back once.
function releaseAdmission(handle, pending) {
  handle.pendingAdmissions.delete(pending)
  if (pending.reserved) {
    pending.reserved = false
    legacyActiveJobs--
  }
}

function runJob(handle, data, rejectWhenBusy = false) {
  if (handle.destroying) return Promise.reject(new Error('Model is not loaded'))
  if (handle.finetuneJobId !== null || handle.pendingFinetuneAdmission) {
    return Promise.reject(busyError())
  }
  const isBatch = data.length > 0 && Array.isArray(data[0].messages)
  if (isBatch && (!handle.cooperative || Number(handle.params.config?.parallel ?? 1) < 2)) {
    return Promise.reject(new Error('Batch run() requires the model loaded with parallel >= 2'))
  }
  const prepared = prepareRunData(data)
  if (prepared.cachePaths.length > 0 && !hasOpfs()) {
    return Promise.reject(new Error('Persistent browser cache keys require OPFS'))
  }
  if (!handle.cooperative && rejectWhenBusy && legacyActiveJobs > 0) {
    return Promise.reject(busyError())
  }
  if (!handle.cooperative) {
    const pending = { cancelled: false, reserved: true }
    handle.pendingAdmissions.add(pending)
    legacyActiveJobs++
    let settleAdmission
    const admission = new Promise((resolve, reject) => {
      settleAdmission = { resolve, reject }
    })
    // Takes its place on the engine queue now, admission and run together, so
    // a later saveCache() or run() on this worker runs after it.
    let id
    enqueue(async () => {
      try {
        if (pending.cancelled || handle.destroying) throw new Error('Job cancelled')
        validateJob(
          handle,
          prepared.json,
          prepared.media.some((media) => media.length > 0)
        )
      } catch (error) {
        releaseAdmission(handle, pending)
        throw error
      }
      handle.pendingAdmissions.delete(pending)
      pending.reserved = false
      id = allocateJobId(handle)
      const job = createJob(handle, id, true, true)
      settleAdmission.resolve({ accepted: true, id })
      return executeLegacyJob(handle, id, job, prepared)
    }).then(
      (finished) => finalizeFinishedJob(handle, id, finished),
      // Rejected once the engine queue has moved on, as an admitted run's
      // terminal is delivered.
      (error) => {
        if (id === undefined) settleAdmission.reject(error)
        else void finishJob(handle, id, error)
      }
    )
    return admission
  }

  const id = allocateJobId(handle)
  const job = createJob(handle, id, false, false)
  job.held = []

  return serializeHandle(handle, () =>
    enqueue(async () => {
      try {
        if (
          handle.serverPoc &&
          rejectWhenBusy &&
          handle.activeSlots >= Number(handle.params.config?.parallel ?? 1)
        ) {
          throw busyError()
        }
        await withEngine(usableEngine(handle), (module) =>
          fileLifecycle.hydrateRun(module, handle.files, job.files, prepared)
        )
        await call(
          handle,
          'qvac_web_submit',
          ['number', 'number', 'number', 'string'],
          [handle.native, id, isBatch ? 1 : 0, prepared.json],
          (module) => {
            ensureMessageCacheDirectories(module, prepared.json)
            stageMedia(module, handle, id, prepared.media)
          }
        )
        job.submitted = true
        if (job.cancelled) {
          await call(handle, 'qvac_web_cancel_job', ['number', 'number'], [handle.native, id])
        }
        handle.activeSlots = callSync(handle, 'qvac_web_active_slots', ['number'], [handle.native])
      } catch (error) {
        await finishJob(handle, id, error, false)
        throw error
      }
      schedulePump()
      releaseHeld(job)
      return isBatch ? { accepted: true, id, ids: prepared.ids } : { accepted: true, id }
    })
  )
}

async function stopJob(handle, id, savePauseCheckpoint, discardPauseCheckpoint) {
  const job = handle.jobs.get(id)
  if (!job) return
  job.cancelled = true
  job.cancelMode = savePauseCheckpoint ? 2 : 1
  if (job.finetune && discardPauseCheckpoint) job.discardPauseCheckpoint = true
  if (job.finetune) {
    await job.settled
    return
  }
  if (handle.cooperative && handle.native && !handle.failure) {
    // Cancelling an admitted job tears its slot down, which synchronizes with
    // the GPU and so may suspend.
    try {
      await enqueue(() =>
        call(handle, 'qvac_web_cancel_job', ['number', 'number'], [handle.native, id])
      )
    } catch (error) {
      if (!handle.failure) throw error
    }
    schedulePump()
  }
  await job.settled
}

// As natively, stopping one job neither saves nor removes a pause checkpoint,
// and without an id every job is stopped that way.
function cancelJob(handle, id) {
  if (id === undefined || id === null) return cancelAll(handle, 0, false)
  return stopJob(handle, id, 0, false)
}

function cancel(handle, savePauseCheckpoint = 1) {
  return cancelAll(handle, savePauseCheckpoint, true)
}

// Unload, and cancelJob without an id, stop every job without clearing pause
// checkpoints.
function cancelAll(handle, savePauseCheckpoint, clearPauseCheckpoints) {
  for (const pending of handle.pendingAdmissions) {
    pending.cancelled = true
    releaseAdmission(handle, pending)
  }
  const pendingFinetune = handle.pendingFinetuneAdmission
  if (pendingFinetune) pendingFinetune.cancelled = true
  const ids = [...handle.jobs.keys()]
  const discardPauseCheckpoint = clearPauseCheckpoints && !savePauseCheckpoint
  const pending = ids.map((id) => stopJob(handle, id, savePauseCheckpoint, discardPauseCheckpoint))
  if (pendingFinetune) pending.push(pendingFinetune.settled)
  // Read now: a finetune admitted before the cleanup runs replaces it.
  const checkpointSaveDir = handle.files.checkpointSaveDir
  return Promise.all(pending).then(async () => {
    if (clearPauseCheckpoints && !savePauseCheckpoint && checkpointSaveDir) {
      // A retired engine's memory is gone: clear OPFS without it.
      await enqueue(() =>
        withEngine(handle.engine?.failure ? null : handle.engine, (module) =>
          fileLifecycle.clearPauseCheckpoints(module, handle.files, checkpointSaveDir)
        )
      )
    }
  })
}

function finetune(handle, params) {
  if (!params || typeof params !== 'object') {
    return Promise.reject(new TypeError('Finetuning parameters are required'))
  }
  for (const key of ['trainDatasetDir', 'outputParametersDir']) {
    if (typeof params[key] !== 'string' || params[key].length === 0) {
      return Promise.reject(new TypeError(`${key} must be a non-empty string`))
    }
  }
  const normalized = { ...params }
  // As natively, null leaves an optional path unset.
  const unset = (value) => value === undefined || value === null || value === ''
  if (unset(normalized.checkpointSaveDir)) {
    // The native and SDK default, ./checkpoints, in the OPFS root.
    normalized.checkpointSaveDir = 'checkpoints'
  }
  for (const key of [
    'trainDatasetDir',
    'outputParametersDir',
    'checkpointSaveDir',
    'evalDatasetPath',
    'chatTemplatePath'
  ]) {
    if (unset(normalized[key])) continue
    if (typeof normalized[key] !== 'string') {
      return Promise.reject(new TypeError(`${key} must be a string`))
    }
    try {
      pathParts(normalized[key])
    } catch {
      return Promise.reject(new TypeError(`${key} must be a safe persistent path`))
    }
    normalized[key] = fileLifecycle.canonicalPersistentPath(normalized[key])
  }
  // As natively, an invalid parameter checked here is refused even when the
  // model is busy. Numeric options are type-checked later, by the engine.
  if (
    handle.destroying ||
    handle.finetuneJobId !== null ||
    handle.pendingFinetuneAdmission ||
    handle.active > 0 ||
    handle.pendingAdmissions.size > 0
  ) {
    return Promise.resolve(false)
  }
  if (!hasOpfs()) {
    return Promise.reject(new Error('Browser finetuning requires OPFS for outputs and checkpoints'))
  }
  const inputs = [normalized.trainDatasetDir]
  if (normalized.evalDatasetPath) inputs.push(normalized.evalDatasetPath)
  if (normalized.chatTemplatePath) inputs.push(normalized.chatTemplatePath)
  const outputs = [normalized.outputParametersDir]
  let resolveAdmission
  const admission = {
    cancelled: false,
    settled: new Promise((resolve) => {
      resolveAdmission = resolve
    })
  }
  handle.pendingFinetuneAdmission = admission
  return serializeHandle(handle, () => {
    try {
      if (admission.cancelled || handle.destroying) return false
      if (handle.failure) throw handle.failure
      if (!handle.native) throw new Error('Model is not loaded')
      fileLifecycle.admitFinetune(
        handle.files,
        [...inputs, ...outputs],
        normalized.checkpointSaveDir
      )
      const id = allocateJobId(handle)
      const job = createJob(handle, id, false, false, outputs, normalized.checkpointSaveDir)
      handle.finetuneJobId = id
      const execution = enqueue(async () => {
        try {
          await new Promise((resolve) => setTimeout(resolve, 0))
          await withEngine(usableEngine(handle), (module) =>
            fileLifecycle.prepareFinetune(module, handle.files, job.files, inputs)
          )
          await call(
            handle,
            'qvac_web_finetune',
            ['number', 'number', 'string'],
            [handle.native, id, stringify(normalized)]
          )
        } catch (error) {
          if (!job.ended) {
            job.ended = true
            job.terminals.push({ event: 'Error', data: null, error })
          }
        }
        return prepareFinishedJob(handle, id)
      })
      void execution.then((finished) => {
        handle.finetuneJobId = null
        finalizeFinishedJob(handle, id, finished)
      })
      return id
    } finally {
      if (handle.pendingFinetuneAdmission === admission) {
        handle.pendingFinetuneAdmission = null
      }
      resolveAdmission()
    }
  })
}

function assessFit(request) {
  try {
    validateFitRequest(request)
  } catch (error) {
    return Promise.reject(error)
  }
  return enqueue(async () => {
    const engine = await loadEngine()
    const mounts = []
    const handle = { engine, failure: null, mounts }
    let primaryError = null
    try {
      // As natively, a CPU load needs the model to exist and nothing more: it
      // returns before any companion file (LoRA, draft, projector) is opened.
      if (request.config?.device === 'cpu') {
        await mount(engine.module, handle, request.modelPath)
        return { status: 'unknown', devices: [], stats: {}, reason: 'cpu-load' }
      }
      // As natively, the fit names a LoRA adapter without opening it.
      const files = await mountLoadFiles(
        { path: request.modelPath, projectionPath: '', config: request.config ?? {} },
        (filePath) => mount(engine.module, handle, filePath),
        { mountLora: false }
      )
      // The engine checks the load and the budget as natively and names the
      // reason, so a new native check or reason needs no change here.
      const budget = (key) => [absent(request[key]) ? 0 : 1, request[key] ?? 0]
      await call(
        handle,
        'qvac_web_validate_fit',
        ['string', 'string', 'number', 'number', 'number', 'number'],
        [
          files.modelPath,
          JSON.stringify(files.config),
          ...budget('minCtxSize'),
          ...budget('marginBytes')
        ]
      )
      const { reason } = JSON.parse(engine.module.ccall('qvac_web_result', 'string'))
      return { status: 'unknown', devices: [], stats: {}, reason }
    } catch (error) {
      primaryError = error
      // A fatal error while mounting retires the engine for every model.
      if (isFatalWasmError(error)) poison(engine, error)
      throw error
    } finally {
      try {
        unmountModelFiles(engine.module, mounts)
        // As the last unload does, release an engine no model uses.
        if (engine.handles.size === 0) retire(engine)
      } catch (error) {
        if (isFatalWasmError(error)) poison(engine, error)
        else retire(engine)
        if (!primaryError) throw error
      }
    }
  })
}

// As natively, a discard drops only the model's native state and leaves the
// cache file.
async function finishCacheOperation(handle, cacheKey, discard) {
  if (discard) return
  await withEngine(usableEngine(handle), (module) =>
    fileLifecycle.cacheSaved(module, handle.files, cacheKey)
  )
}

function cacheOperation(handle, cacheKey, discard) {
  if (!discard && !hasOpfs()) {
    return Promise.reject(new Error('saveCache requires OPFS in the browser'))
  }
  cacheKey = fileLifecycle.canonicalPersistentPath(cacheKey)
  if (!handle.cooperative) {
    // Straight onto the engine queue, like a single-slot run, so the two keep
    // their call order.
    return enqueue(async () => {
      const prepare = await withEngine(handle.engine, () =>
        fileLifecycle.prepareCacheOperation(
          handle.files,
          cacheKey,
          discard,
          () => usableEngine(handle).module
        )
      )
      await call(
        handle,
        discard ? 'qvac_web_discard_cache' : 'qvac_web_save_cache',
        ['number', 'string'],
        [handle.native, cacheKey],
        prepare
      )
      await finishCacheOperation(handle, cacheKey, discard)
    })
  }
  handle.pendingCacheOperations++
  return serializeHandle(handle, async () => {
    try {
      const operationId = handle.nextCacheOperationId++
      await enqueue(async () => {
        const prepare = await withEngine(handle.engine, () =>
          fileLifecycle.prepareCacheOperation(
            handle.files,
            cacheKey,
            discard,
            () => usableEngine(handle).module
          )
        )
        // A cooperative save runs in this call and reads state back from the
        // GPU, which can suspend.
        await call(
          handle,
          'qvac_web_cache_request',
          ['number', 'number', 'string', 'number'],
          [handle.native, operationId, cacheKey, discard ? 1 : 0],
          prepare
        )
      })
      schedulePump()
      while (true) {
        const status = await enqueue(async () => {
          const current = callSync(
            handle,
            'qvac_web_cache_poll',
            ['number', 'number'],
            [handle.native, operationId]
          )
          if (current === 0) await finishCacheOperation(handle, cacheKey, discard)
          return current
        })
        if (status === 0) return
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    } finally {
      handle.pendingCacheOperations--
    }
  })
}

// Queued behind any running job, so the job still emits its terminal event.
function destroyInstance(handle) {
  handle.destroying = true
  return cancelAll(handle, 0, false).then(() =>
    serializeHandle(handle, () =>
      enqueue(async () => {
        // Read the resources only after earlier queued work has settled. In
        // particular, unload may be requested while activate() is still creating
        // the native instance and mounting its files.
        const engine = handle.engine
        const native = handle.native
        if (native && !handle.failure) {
          try {
            // Native unload writes the conversations with unsaved turns,
            // except ephemeral ones. Run it before destroying, so those
            // files can still be copied to OPFS.
            await withEngine(engine, (module) =>
              fileLifecycle.persistAtUnload(module, handle.files, (prepare) =>
                call(handle, 'qvac_web_flush_caches', ['number'], [native], prepare)
              )
            )
            // Destroying runs the flush again; what it writes now is not
            // copied, as a native write that fails at unload is lost.
            await call(handle, 'qvac_web_destroy', ['number'], [native])
          } catch (error) {
            if (!handle.failure) throw error
          }
        }
        handle.native = 0
        engine?.instances.delete(native)
        let cleanupError = null
        const module = engine?.module
        if (module) {
          try {
            unmountModelFiles(module, handle.mounts)
          } catch (error) {
            if (isFatalWasmError(error)) poison(engine, error)
            if (!handle.failure) cleanupError = error
            if (handle.failure) handle.mounts.length = 0
          }
        }
        if (cleanupError) throw cleanupError
        engine?.handles.delete(handle)
        // Every durable file the last model wrote is in OPFS: release the
        // engine and its memory, and let the next load start a fresh one.
        if (engine?.handles.size === 0) retire(engine)
        handle.engine = null
        fileLifecycle.attachEngine(handle.files, null)
      })
    )
  )
}

module.exports = {
  createInstance,
  activate,
  runJob,
  cancel,
  cancelJob,
  finetune,
  clearsPauseCheckpoints: true,
  destroyInstance,
  activeJobs: (handle) => handle.active,
  activeSlots: (handle) => handle.activeSlots,
  assessFit,
  saveCache: (handle, cacheKey) => cacheOperation(handle, cacheKey, false),
  discardCache: (handle, cacheKey) => cacheOperation(handle, cacheKey, true),
  calcTokens: (handle, params) => {
    if (queuedCalls > 0 || handle.active > 0) return Promise.reject(busyError())
    return enqueue(() =>
      call(
        handle,
        'qvac_web_calc_tokens',
        ['number', 'string'],
        [handle.native, JSON.stringify(params)]
      )
    )
  },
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

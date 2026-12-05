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
const { ensureMessageCacheDirectories, ensureParentDirectory } = require('./browser/cache-files.js')
const createEngine = require('./browser/create-engine.js')
const { validateFitRequest } = require('./browser/fit.js')
const { browserLoadConfig, checkLoadFiles, mountLoadFiles } = require('./browser/load-config.js')
const { mountModelFiles, unmountModelFiles } = require('./browser/model-files.js')
const { hydrateCheckpointTree, persistCompletedTree } = require('./browser/checkpoint-files.js')
const {
  hydrateFile,
  hasOpfs,
  pathParts,
  persistFile,
  persistTree,
  forgetPersistedCopies,
  removeMemfsTree,
  removeMemoryFile,
  removeMatchingDirectories
} = require('./browser/persistent-files.js')
const retryableModule = require('./browser/retryable-module.js')
const { prepareRunData } = require('./browser/run-data.js')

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

async function persistPendingCheckpoint(module, handle, job, path) {
  const persisted = await persistCompletedTree(module, path, snapshotStores(handle?.engine))
  if (persisted || !hasOpfs()) {
    job?.checkpointPaths.delete(path)
    handle?.checkpointPaths.delete(path)
    return persisted
  }
  job?.checkpointPaths.delete(path)
  handle?.checkpointPaths.delete(path)
  throw new Error(`Checkpoint output is unavailable: ${path}`)
}

async function persistPendingFinetuneState(handle, module) {
  for (const path of [...handle.checkpointPaths]) {
    const persisted = await persistPendingCheckpoint(module, handle, null, path)
    if (!persisted && hasOpfs()) throw new Error(`Pending checkpoint is unavailable: ${path}`)
  }
  for (const path of [...handle.pendingFinetunePaths]) {
    const persisted = await persistTree(module, path, snapshotStores(handle.engine))
    if (persisted || !hasOpfs()) handle.pendingFinetunePaths.delete(path)
    else throw new Error(`Pending finetune output is unavailable: ${path}`)
  }
}

function checkpointCleanupKey(root, prefix) {
  return `${pathParts(root).join('/')}|${prefix}`
}

function rememberCachePath(handle, path) {
  const key = pathParts(path).join('/')
  for (const current of handle.cachePaths) {
    if (pathParts(current).join('/') === key) return current
  }
  handle.cachePaths.add(path)
  return path
}

function holdMemoryPath(handle, path) {
  handle.memoryPaths.add(canonicalPersistentPath(path))
}

const MOUNT_ROOT = '/qvac-files'
// Folders Emscripten and the engine set up for every model, and the model
// mounts: they are never freed.
const ENGINE_DIRECTORIES = ['/tmp', '/dev', '/proc', '/home', MOUNT_ROOT]

// A model's sequence snapshots live under its cache_checkpoint_dir, which the
// engine resolves against its working directory, `/`.
function snapshotDirectory(handle) {
  const config = browserLoadConfig(handle.params?.config)
  const directory = config.cache_checkpoint_dir ?? config['cache-checkpoint-dir']
  if (directory === undefined || directory === '') return null
  const parts = []
  for (const part of directory.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

// The engine keeps each model's snapshots in a private folder it creates
// under its snapshot directory with mkdtemp(`qvac_llamacpp_XXXXXX`). They hold
// conversation state: no request reads or writes there, and no copy to OPFS
// of a cache key, finetune output or checkpoint around one takes it along.
const SNAPSHOT_STORE = /^qvac_llamacpp_[A-Za-z0-9]{6}$/

function snapshotStores(engine) {
  return (path) => {
    const canonical = canonicalPersistentPath(path)
    for (const directory of engine?.snapshotDirectories ?? []) {
      const prefix = directory === '/' ? '/' : `${directory}/`
      if (!canonical.startsWith(prefix)) continue
      if (SNAPSHOT_STORE.test(canonical.slice(prefix.length).split('/')[0])) return true
    }
    return false
  }
}

function refuseSnapshotPaths(handle, paths) {
  const inSnapshotStore = snapshotStores(handle.engine)
  for (const path of paths) {
    if (inSnapshotStore(path)) throw new TypeError(`${path} is inside a model's snapshot folder`)
  }
}

function overlapsPath(a, b) {
  return a === '/' || b === '/' || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

// After a successful unload, everything this model wrote is in OPFS, so its
// MEMFS copies only cost memory in an engine that later loads reuse. A path
// that overlaps a snapshot directory of any model the engine loaded stays:
// the engine keeps using those directories for its lifetime and cannot
// recreate them. A path another loaded model also holds is freed when the
// last of them unloads.
function releaseMemoryPaths(handle, engine) {
  const held = []
  for (const other of engine.handles) {
    if (other !== handle) held.push(...other.memoryPaths)
  }
  const paths = new Set([...engine.deferredPaths, ...handle.memoryPaths])
  engine.deferredPaths.clear()
  handle.memoryPaths.clear()
  handle.hydratedPaths.clear()
  for (const path of paths) {
    if (ENGINE_DIRECTORIES.some((directory) => overlapsPath(directory, path))) continue
    if ([...engine.snapshotDirectories].some((directory) => overlapsPath(directory, path))) continue
    if (held.some((other) => overlapsPath(other, path))) {
      engine.deferredPaths.add(path)
      continue
    }
    try {
      removeMemfsTree(engine.module, path)
      forgetPersistedCopies(engine.module, path)
    } catch (error) {
      log(`Could not free ${path} from memory: ${error?.message ?? error}`, LOG_PRIORITY.WARNING)
    }
  }
}

// As natively, a discard drops only this model's state: unload no longer
// writes the key, and the cache file stays in memory for later runs until
// unload frees it.
function finishCacheDiscard(handle, module, cacheKey) {
  const key = pathParts(cacheKey).join('/')
  for (const current of handle.cachePaths) {
    if (pathParts(current).join('/') === key) handle.cachePaths.delete(current)
  }
  if (!memfsFileExists(module, cacheKey) && memfsPathExists(module, cacheKey)) {
    throw new Error(`Expected a file at ${canonicalPersistentPath(cacheKey)}`)
  }
}

function canonicalPersistentPath(path) {
  return `/${pathParts(path).join('/')}`
}

async function cleanupCheckpointDirectories(handle, module, root, prefix) {
  const key = checkpointCleanupKey(root, prefix)
  handle.pendingCheckpointCleanups.set(key, { root, prefix })
  await removeMatchingDirectories(module, root, prefix)
  forgetCheckpointPaths(handle, root, prefix)
  handle.pendingCheckpointCleanups.delete(key)
}

async function retryCheckpointCleanups(handle, module) {
  for (const { root, prefix } of [...handle.pendingCheckpointCleanups.values()]) {
    await cleanupCheckpointDirectories(handle, module, root, prefix)
  }
}

const loadEngine = retryableModule(async () => {
  const engine = {
    module: null,
    handles: new Set(),
    instances: new Map(),
    snapshotDirectories: new Set(),
    deferredPaths: new Set(),
    failure: null
  }
  engine.module = await createEngine({
    print: (line) => log(line, LOG_PRIORITY.INFO),
    printErr: (line) => log(line, LOG_PRIORITY.WARNING),
    qvacEmit: (handle, jobId, event, payload) => emit(engine, handle, jobId, event, payload),
    qvacCancelled: (handle, jobId) => isCancelled(engine, handle, jobId),
    qvacCancelMode: (handle, jobId) => cancelMode(engine, handle, jobId),
    qvacPersistPath: (native, path) => {
      pathParts(path)
      const handle = engine.instances.get(native)
      const job = handle?.jobs.get(handle.finetuneJobId)
      if (job) job.checkpointPaths.add(path)
      if (handle) handle.checkpointPaths.add(path)
      return persistPendingCheckpoint(engine.module, handle, job, path)
    }
  })
  engines.add(engine)
  return engine
})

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

function stringifyFinite(value) {
  return JSON.stringify(value, (key, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) {
      throw new TypeError(`${key || 'value'} must be a finite number`)
    }
    return item
  })
}

function emit(engine, handle, jobId, event, payload) {
  const instance = engine.instances.get(handle)
  if (!instance) return 1
  const job = instance.jobs.get(jobId)
  if (!job) return 1
  if (event === 'Output' || event === 'BatchOutput') {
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
    job.terminals.push({ event, data: null, error: engineError(payload) })
  }
  return job.cancelled ? 1 : 0
}

function deliverOutput(handle, jobId, job, event, payload, replayed = false) {
  try {
    if (event === 'Output') {
      handle.outputCb(handle.owner, 'Output', payload, null, jobId)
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
  const terminals = job.callbackError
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
  if (engine.handles.size === 0) engines.delete(engine)
  loadEngine.reset()
}

function retire(engine) {
  loadEngine.reset()
  if (engine.handles.size === 0) engines.delete(engine)
}

function isFatalWasmError(error) {
  return error instanceof WebAssembly.RuntimeError || error?.name === 'RuntimeError'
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
  const mountpoint = `${MOUNT_ROOT}/${++mountCount}`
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
    cachePaths: new Set(),
    pendingFinetunePaths: new Set(),
    checkpointPaths: new Set(),
    pendingCheckpointCleanups: new Map(),
    hydratedPaths: new Set(),
    // MEMFS paths this model brought in from OPFS or wrote for it; unload frees
    // them once they are in OPFS.
    memoryPaths: new Set(),
    cooperative: false,
    finetuneJobId: null,
    pendingFinetuneAdmission: null,
    checkpointSaveDir: null,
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
    // Restoring or clearing pause checkpoints replaces every
    // pause_checkpoint_step_* folder in memory, so snapshots kept inside one
    // would be lost.
    const snapshots = snapshotDirectory(handle)
    if (snapshots?.split('/').some((part) => part.startsWith('pause_checkpoint_step_'))) {
      throw new TypeError(
        'cache_checkpoint_dir must not be inside a pause_checkpoint_step_* folder'
      )
    }
    const engine = await loadEngine()
    handle.engine = engine
    // loadEngine() caches a healthy engine across unload/reload cycles. The
    // last unload removes an idle engine from the pump's registry, so make
    // every activation register the cached engine again before it can admit
    // cooperative work.
    engines.add(engine)
    engine.handles.add(handle)
    // Before the native load: it may register the directory for the engine's
    // lifetime even when a later load step fails.
    if (snapshots) engine.snapshotDirectories.add(snapshots)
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
  cachePaths = [],
  finetunePaths = []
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
    cachePaths,
    finetunePaths,
    checkpointPaths: new Set(),
    finetune: finetunePaths.length > 0,
    checkpointSaveDir: null,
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

// A request that already failed keeps its own error: a failed write is then
// logged, and retried at the next terminal or finetune and at unload, which
// reports it.
function deferWrite(fails, error, message) {
  if (fails) throw error
  log(`${message}: ${error?.message ?? error}`, LOG_PRIORITY.WARNING)
}

async function persistJobFiles(handle, job) {
  if (handle.failure) return
  const module = usableEngine(handle).module
  const failed = Boolean(job.callbackError) || job.terminals.some(({ event }) => event === 'Error')
  const completed = job.terminals.some(
    ({ event, data }) =>
      event === 'JobEnded' && data?.op === 'finetune' && data.status === 'COMPLETED'
  )
  // Read before the writes below: a cancel that arrives while they run must
  // not clear the pause checkpoint this run just saved.
  const discardPauseCheckpoint = job.finetune && job.discardPauseCheckpoint
  // A failed request can still have written its conversation, natively or at
  // unload; native decides that, and a path without a file is skipped.
  for (const path of job.cachePaths) {
    rememberCachePath(handle, path)
    if (memfsFileExists(module, path)) handle.hydratedPaths.add(canonicalPersistentPath(path))
  }
  for (const path of job.finetunePaths) handle.pendingFinetunePaths.add(path)
  await persistJobCheckpoints(handle, module, job, failed)
  await persistCachePaths(handle, module, job, failed)
  await persistFinetuneOutputs(handle, module, job, failed, completed)
  if ((completed || discardPauseCheckpoint) && job.checkpointSaveDir) {
    try {
      await cleanupCheckpointDirectories(
        handle,
        module,
        job.checkpointSaveDir,
        'pause_checkpoint_step_'
      )
    } catch (error) {
      // Still pending: retried before unload, which reports it.
      deferWrite(
        !failed,
        error,
        `Pause checkpoint cleanup in ${job.checkpointSaveDir} failed and will be retried`
      )
    }
  }
}

async function persistJobCheckpoints(handle, module, job, failed) {
  for (const path of [...job.checkpointPaths]) {
    handle.checkpointPaths.add(path)
    try {
      await persistPendingCheckpoint(module, handle, job, path)
    } catch (error) {
      deferWrite(!failed, error, `Checkpoint write for ${path} failed`)
    }
  }
}

// A request can make a previously active conversation write its cache while
// the current conversation remains resident. Persist every known writable key
// so that switch/eviction output reaches OPFS at this terminal boundary. Only
// this request's own keys fail it.
async function persistCachePaths(handle, module, job, failed) {
  const ownKeys = new Set(job.cachePaths.map((path) => pathParts(path).join('/')))
  for (const path of handle.cachePaths) {
    try {
      await persistTree(module, path, snapshotStores(handle.engine))
    } catch (error) {
      const own = ownKeys.has(pathParts(path).join('/'))
      deferWrite(!failed && own, error, `Cache write for ${path} failed and will be retried`)
    }
  }
}

async function persistFinetuneOutputs(handle, module, job, failed, completed) {
  for (const path of job.finetunePaths) {
    let persisted
    try {
      persisted = await persistTree(module, path, snapshotStores(handle.engine))
    } catch (error) {
      deferWrite(!failed, error, `Finetune output write for ${path} failed and will be retried`)
      continue
    }
    handle.pendingFinetunePaths.delete(path)
    if (!persisted && hasOpfs() && completed) {
      throw new Error(`Completed finetune output is unavailable: ${path}`)
    }
  }
}

function forgetCheckpointPaths(handle, root, prefix) {
  const rootKey = `${pathParts(root).join('/')}/`
  for (const path of handle.checkpointPaths) {
    const key = pathParts(path).join('/')
    if (key.startsWith(rootKey) && key.slice(rootKey.length).startsWith(prefix)) {
      handle.checkpointPaths.delete(path)
    }
  }
}

function memfsPathExists(module, path) {
  try {
    module.FS.stat(path)
    return true
  } catch {
    return false
  }
}

function memfsFileExists(module, path) {
  try {
    return module.FS.isFile(module.FS.stat(path).mode)
  } catch {
    return false
  }
}

// Whether a model on this engine already has the current copy of a file in
// memory, possibly newer than OPFS when its copy there failed: restoring from
// OPFS would then overwrite it.
function inMemory(handle, key) {
  for (const other of usableEngine(handle).handles) {
    if (other.hydratedPaths.has(key)) return true
  }
  return false
}

async function hydrateJobFiles(handle, prepared) {
  const module = usableEngine(handle).module
  refuseSnapshotPaths(handle, prepared.hydratePaths)
  for (const path of prepared.hydratePaths) {
    holdMemoryPath(handle, path)
    const key = canonicalPersistentPath(path)
    if (inMemory(handle, key)) continue
    if (await hydrateFile(module, path)) handle.hydratedPaths.add(key)
  }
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
      await hydrateJobFiles(handle, prepared)
      job.cachePaths = prepared.cachePaths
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
  if (isBatch && !handle.cooperative) {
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
        await hydrateJobFiles(handle, prepared)
        job.cachePaths = prepared.cachePaths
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

async function cancelJob(
  handle,
  id,
  savePauseCheckpoint = 0,
  discardPauseCheckpoint = !savePauseCheckpoint
) {
  if (id === undefined || id === null) return cancel(handle)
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

function cancel(handle, savePauseCheckpoint = 0, clearPauseCheckpoints = true) {
  for (const pending of handle.pendingAdmissions) {
    pending.cancelled = true
    releaseAdmission(handle, pending)
  }
  const pendingFinetune = handle.pendingFinetuneAdmission
  if (pendingFinetune) pendingFinetune.cancelled = true
  const ids = [...handle.jobs.keys()]
  const discardPauseCheckpoint = clearPauseCheckpoints && !savePauseCheckpoint
  const pending = ids.map((id) =>
    cancelJob(handle, id, savePauseCheckpoint, discardPauseCheckpoint)
  )
  if (pendingFinetune) pending.push(pendingFinetune.settled)
  // Read now: a finetune admitted before the cleanup runs replaces it.
  const checkpointSaveDir = handle.checkpointSaveDir
  return Promise.all(pending).then(async () => {
    if (clearPauseCheckpoints && !savePauseCheckpoint && checkpointSaveDir) {
      await enqueue(() =>
        cleanupCheckpointDirectories(
          handle,
          handle.engine?.module,
          checkpointSaveDir,
          'pause_checkpoint_step_'
        )
      )
    }
  })
}

function finetune(handle, params) {
  if (
    handle.destroying ||
    handle.finetuneJobId !== null ||
    handle.pendingFinetuneAdmission ||
    handle.active > 0 ||
    handle.pendingAdmissions.size > 0
  ) {
    return Promise.resolve(false)
  }
  if (!params || typeof params !== 'object') {
    return Promise.reject(new TypeError('Finetuning parameters are required'))
  }
  for (const key of ['trainDatasetDir', 'outputParametersDir']) {
    if (typeof params[key] !== 'string' || params[key].length === 0) {
      return Promise.reject(new TypeError(`${key} must be a non-empty string`))
    }
  }
  const normalized = { ...params }
  if (normalized.checkpointSaveDir === undefined || normalized.checkpointSaveDir === '') {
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
    if (normalized[key] === undefined || normalized[key] === '') continue
    if (typeof normalized[key] !== 'string') {
      return Promise.reject(new TypeError(`${key} must be a string`))
    }
    try {
      pathParts(normalized[key])
    } catch {
      return Promise.reject(new TypeError(`${key} must be a safe persistent path`))
    }
    normalized[key] = canonicalPersistentPath(normalized[key])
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
      refuseSnapshotPaths(handle, [...inputs, ...outputs, normalized.checkpointSaveDir])
      handle.checkpointSaveDir = normalized.checkpointSaveDir
      for (const path of [...inputs, ...outputs, normalized.checkpointSaveDir]) {
        holdMemoryPath(handle, path)
      }
      const id = allocateJobId(handle)
      const job = createJob(handle, id, false, false, [], outputs)
      job.checkpointSaveDir = normalized.checkpointSaveDir
      handle.finetuneJobId = id
      const execution = enqueue(async () => {
        try {
          await new Promise((resolve) => setTimeout(resolve, 0))
          const module = usableEngine(handle).module
          await retryCheckpointCleanups(handle, module)
          await persistPendingFinetuneState(handle, module)
          // Restoring checkpoints replaces checkpointSaveDir in memory, so it
          // runs before the inputs, which may sit inside that directory.
          await hydrateCheckpointTree(module, normalized.checkpointSaveDir)
          // An input no longer in OPFS must not fall back to an earlier run's
          // copy, so the engine sees it missing, as native does.
          for (const path of inputs) {
            if (inMemory(handle, canonicalPersistentPath(path))) continue
            if (!(await hydrateFile(module, path))) removeMemoryFile(module, path)
          }
          for (const path of outputs) ensureParentDirectory(module, path)
          await call(
            handle,
            'qvac_web_finetune',
            ['number', 'number', 'string'],
            [handle.native, id, stringifyFinite(normalized)]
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

// Indexed by qvac_web_validate_fit's return value.
const FIT_UNKNOWN_REASONS = [
  'device-memory-unavailable',
  'cpu-load',
  'lora-adapter',
  'projector',
  'fit-disabled'
]

async function assessFit(request) {
  validateFitRequest(request)
  const engine = await loadEngine()
  const mounts = []
  const handle = { engine, failure: null, mounts }
  return enqueue(async () => {
    if (engine.failure) throw engine.failure
    let primaryError = null
    try {
      // As natively, a CPU load needs the model to exist and nothing more: it
      // returns before any companion file (LoRA, draft, projector) is opened.
      if (request.config?.device === 'cpu') {
        await mount(engine.module, handle, request.modelPath)
        return { status: 'unknown', devices: [], stats: {}, reason: 'cpu-load' }
      }
      const files = await mountLoadFiles(
        { path: request.modelPath, projectionPath: '', config: request.config ?? {} },
        (filePath) => mount(engine.module, handle, filePath)
      )
      const reason = await call(
        handle,
        'qvac_web_validate_fit',
        ['string', 'string'],
        [files.modelPath, JSON.stringify(files.config)]
      )
      return { status: 'unknown', devices: [], stats: {}, reason: FIT_UNKNOWN_REASONS[reason] }
    } catch (error) {
      primaryError = error
      throw error
    } finally {
      try {
        unmountModelFiles(engine.module, mounts)
      } catch (error) {
        retire(engine)
        if (!primaryError) throw error
      }
    }
  })
}

// Before a save: bring the key's OPFS copy into MEMFS once, so the engine
// sees the conversation it saves on top of.
async function hydrateCacheKey(handle, cacheKey) {
  holdMemoryPath(handle, cacheKey)
  if (inMemory(handle, cacheKey)) return
  if (await hydrateFile(usableEngine(handle).module, cacheKey)) {
    handle.hydratedPaths.add(cacheKey)
  }
}

// After the engine finished a save or discard of cacheKey.
async function finishCacheOperation(handle, cacheKey, discard) {
  if (discard) {
    await finishCacheDiscard(handle, usableEngine(handle).module, cacheKey)
    return
  }
  rememberCachePath(handle, cacheKey)
  await persistFile(usableEngine(handle).module, cacheKey)
  handle.hydratedPaths.add(cacheKey)
}

function cacheOperation(handle, cacheKey, discard) {
  if (!discard && !hasOpfs()) {
    return Promise.reject(new Error('saveCache requires OPFS in the browser'))
  }
  cacheKey = canonicalPersistentPath(cacheKey)
  if (!handle.cooperative) {
    // Straight onto the engine queue, like a single-slot run, so the two keep
    // their call order.
    return enqueue(async () => {
      refuseSnapshotPaths(handle, [cacheKey])
      if (!discard) await hydrateCacheKey(handle, cacheKey)
      await call(
        handle,
        discard ? 'qvac_web_discard_cache' : 'qvac_web_save_cache',
        ['number', 'string'],
        [handle.native, cacheKey],
        discard ? undefined : (module) => ensureParentDirectory(module, cacheKey)
      )
      await finishCacheOperation(handle, cacheKey, discard)
    })
  }
  handle.pendingCacheOperations++
  return serializeHandle(handle, async () => {
    try {
      const operationId = handle.nextCacheOperationId++
      await enqueue(async () => {
        refuseSnapshotPaths(handle, [cacheKey])
        if (!discard) {
          await hydrateCacheKey(handle, cacheKey)
          ensureParentDirectory(usableEngine(handle).module, cacheKey)
        }
        // A cooperative save runs in this call and reads state back from the
        // GPU, which can suspend.
        await call(
          handle,
          'qvac_web_cache_request',
          ['number', 'number', 'string', 'number'],
          [handle.native, operationId, cacheKey, discard ? 1 : 0]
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
  return cancel(handle, 0, false).then(() =>
    serializeHandle(handle, () =>
      enqueue(async () => {
        // Read the resources only after earlier queued work has settled. In
        // particular, unload may be requested while activate() is still creating
        // the native instance and mounting its files.
        const engine = handle.engine
        const native = handle.native
        if (native && !handle.failure) {
          try {
            await retryCheckpointCleanups(handle, engine.module)
            await persistPendingFinetuneState(handle, engine.module)
            // Native unload writes the conversations with unsaved turns,
            // except ephemeral ones. Run it before destroying, so those
            // files can still be copied to OPFS.
            await call(handle, 'qvac_web_flush_caches', ['number'], [native], (module) => {
              for (const path of handle.cachePaths) ensureParentDirectory(module, path)
            })
            for (const path of handle.cachePaths) {
              await persistTree(engine.module, path, snapshotStores(engine))
            }
            // Destroying runs the flush again; what it writes now is not
            // copied, as a native write that fails at unload is lost.
            await call(handle, 'qvac_web_destroy', ['number'], [native])
            releaseMemoryPaths(handle, engine)
          } catch (error) {
            if (!handle.failure) throw error
          }
        }
        // A model whose native load failed may still have hydrated files.
        if (!native && engine && !engine.failure) releaseMemoryPaths(handle, engine)
        handle.native = 0
        engine?.instances.delete(native)
        let cleanupError = null
        const module = engine?.module
        if (module) {
          try {
            unmountModelFiles(module, handle.mounts)
          } catch (error) {
            if (!handle.failure) cleanupError = error
            if (handle.failure) handle.mounts.length = 0
          }
        }
        if (cleanupError) throw cleanupError
        engine?.handles.delete(handle)
        if (engine?.handles.size === 0) engines.delete(engine)
        handle.engine = null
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
    loadEngine.reset()
  }
}

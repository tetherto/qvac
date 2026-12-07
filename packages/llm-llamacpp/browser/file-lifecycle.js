'use strict'

// The persistent files of browser models: which cache, finetune and checkpoint
// paths each model still has to copy to OPFS, which copies in engine memory are
// current, and when files move between OPFS and memory. The binding calls these
// around its native calls and keeps scheduling and job settlement to itself.
const { ensureParentDirectory } = require('./cache-files.js')
const {
  PAUSE_CHECKPOINT_PREFIX,
  hydrateCheckpointTree,
  persistCompletedTree
} = require('./checkpoint-files.js')
const { browserLoadConfig } = require('./load-config.js')
const {
  hasOpfs,
  hydrateFile,
  isFatalWasmError,
  opfsCanHoldFile,
  pathParts,
  persistFile,
  persistTree,
  removeMatchingDirectories,
  removeMemoryFile
} = require('./persistent-files.js')

// The engine keeps each model's snapshots in a private folder it creates
// under its snapshot directory with mkdtemp(`qvac_llamacpp_XXXXXX`). They hold
// conversation state: no request reads or writes there, and no copy to OPFS
// of a finetune output or checkpoint around one takes it along.
const SNAPSHOT_STORE = /^qvac_llamacpp_[A-Za-z0-9]{6}$/

function createEngineFiles() {
  return {
    snapshotDirectories: new Set(),
    // Files whose memory copy is current, possibly newer than OPFS when a copy
    // there failed: OPFS must not be restored over them.
    hydratedPaths: new Set()
  }
}

function createModelFiles() {
  return {
    engine: null,
    cachePaths: new Set(),
    pendingFinetunePaths: new Set(),
    checkpointPaths: new Set(),
    pendingCheckpointCleanups: new Set(),
    checkpointSaveDir: null
  }
}

function createJobFiles(finetunePaths = [], checkpointSaveDir = null) {
  return { cachePaths: [], finetunePaths, checkpointPaths: new Set(), checkpointSaveDir }
}

function canonicalPersistentPath(path) {
  return `/${pathParts(path).join('/')}`
}

// A model's sequence snapshots live under its cache_checkpoint_dir, which the
// engine resolves against its working directory, `/`. Restoring or clearing
// pause checkpoints replaces every pause_checkpoint_step_* folder in memory,
// so snapshots kept inside one would be lost.
function checkSnapshotDirectory(params) {
  const config = browserLoadConfig(params?.config)
  const directory = config.cache_checkpoint_dir ?? config['cache-checkpoint-dir']
  if (directory === undefined || directory === '') return null
  const parts = []
  for (const part of directory.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  if (parts.some((part) => part.startsWith(PAUSE_CHECKPOINT_PREFIX))) {
    throw new TypeError('cache_checkpoint_dir must not be inside a pause_checkpoint_step_* folder')
  }
  return `/${parts.join('/')}`
}

// Called at load before the native load, which may register the snapshot
// directory for the engine's lifetime even if a later load step fails; called
// with null at unload.
function attachEngine(files, engineFiles, snapshotDirectory = null) {
  files.engine = engineFiles
  if (snapshotDirectory) engineFiles.snapshotDirectories.add(snapshotDirectory)
}

function snapshotStores(engineFiles) {
  return (path) => {
    const canonical = canonicalPersistentPath(path)
    for (const directory of engineFiles?.snapshotDirectories ?? []) {
      const prefix = directory === '/' ? '/' : `${directory}/`
      if (!canonical.startsWith(prefix)) continue
      if (SNAPSHOT_STORE.test(canonical.slice(prefix.length).split('/')[0])) return true
    }
    return false
  }
}

function refuseSnapshotPaths(files, paths) {
  const inSnapshotStore = snapshotStores(files.engine)
  for (const path of paths) {
    if (inSnapshotStore(path)) throw new TypeError(`${path} is inside a model's snapshot folder`)
  }
}

// A missing path reads as false; a fatal engine error still reaches the binding.
function memfsPathExists(module, path) {
  try {
    module.FS.stat(path)
    return true
  } catch (error) {
    if (isFatalWasmError(error)) throw error
    return false
  }
}

function memfsFileExists(module, path) {
  try {
    return module.FS.isFile(module.FS.stat(path).mode)
  } catch (error) {
    if (isFatalWasmError(error)) throw error
    return false
  }
}

function memfsCanHoldFile(module, path) {
  let current = ''
  for (const part of pathParts(path).slice(0, -1)) {
    current += `/${part}`
    if (!memfsPathExists(module, current)) return true
    if (!module.FS.isDir(module.FS.stat(current).mode)) return false
  }
  return !memfsPathExists(module, path) || memfsFileExists(module, path)
}

// A cache key names one file. Where memory or OPFS cannot hold one, unload
// could never copy it to OPFS, so the key is refused before it is tracked.
async function refuseUnwritableCacheKeys(module, paths) {
  for (const path of paths) {
    if (!memfsCanHoldFile(module, path) || !(await opfsCanHoldFile(path))) {
      throw new TypeError(`Cannot keep a cache file at ${canonicalPersistentPath(path)}`)
    }
  }
}

// Paths reaching this module are canonical: run data, cache keys and finetune
// paths are normalized where the binding receives them.
async function hydrateOnce(module, files, path) {
  if (files.engine.hydratedPaths.has(path)) return
  if (await hydrateFile(module, path)) files.engine.hydratedPaths.add(path)
}

// Before a run: bring its cache keys' OPFS copies into memory, then track them.
async function hydrateRun(module, files, job, prepared) {
  refuseSnapshotPaths(files, prepared.hydratePaths)
  await refuseUnwritableCacheKeys(module, prepared.hydratePaths)
  for (const path of prepared.hydratePaths) await hydrateOnce(module, files, path)
  job.cachePaths = prepared.cachePaths
}

// Before a save or discard. A save brings the key's OPFS copy into memory
// once, so the engine sees the conversation it saves on top of. engineModule is
// a getter: an unusable engine is reported only after the snapshot refusal.
// Returns what to run on the engine just before the native save, if anything.
async function prepareCacheOperation(files, cacheKey, discard, engineModule) {
  refuseSnapshotPaths(files, [cacheKey])
  if (discard) return
  const module = engineModule()
  await refuseUnwritableCacheKeys(module, [cacheKey])
  await hydrateOnce(module, files, cacheKey)
  return () => ensureParentDirectory(module, cacheKey)
}

async function cacheSaved(module, files, cacheKey) {
  files.cachePaths.add(cacheKey)
  await persistFile(module, cacheKey)
  files.engine.hydratedPaths.add(cacheKey)
}

async function persistCacheFile(module, path) {
  if (memfsFileExists(module, path)) await persistFile(module, path)
}

async function persistCheckpoint(module, files, job, path) {
  const persisted = await persistCompletedTree(module, path, snapshotStores(files?.engine))
  job?.checkpointPaths.delete(path)
  files?.checkpointPaths.delete(path)
  if (persisted || !hasOpfs()) return persisted
  throw new Error(`Checkpoint output is unavailable: ${path}`)
}

// The engine wrote a checkpoint directory during a finetune.
function checkpointWritten(module, files, job, path) {
  pathParts(path)
  job?.checkpointPaths.add(path)
  return persistCheckpoint(module, files, job, path)
}

async function persistPendingFinetuneState(module, files) {
  for (const path of [...files.checkpointPaths]) {
    await persistCheckpoint(module, files, null, path)
  }
  for (const path of [...files.pendingFinetunePaths]) {
    const persisted = await persistTree(module, path, snapshotStores(files.engine))
    if (persisted || !hasOpfs()) files.pendingFinetunePaths.delete(path)
    else throw new Error(`Pending finetune output is unavailable: ${path}`)
  }
}

function forgetPauseCheckpointPaths(files, root) {
  const rootKey = `${pathParts(root).join('/')}/`
  for (const path of files.checkpointPaths) {
    const key = pathParts(path).join('/')
    if (key.startsWith(rootKey) && key.slice(rootKey.length).startsWith(PAUSE_CHECKPOINT_PREFIX)) {
      files.checkpointPaths.delete(path)
    }
  }
}

// Stays pending until it succeeds: retried before the next finetune and unload.
async function clearPauseCheckpoints(module, files, root) {
  const key = canonicalPersistentPath(root)
  files.pendingCheckpointCleanups.add(key)
  await removeMatchingDirectories(module, root, PAUSE_CHECKPOINT_PREFIX)
  forgetPauseCheckpointPaths(files, root)
  files.pendingCheckpointCleanups.delete(key)
}

// Outputs first, and each step runs even when the other fails, so a cleanup
// that keeps failing cannot strand a pending output.
async function retryPendingWrites(module, files) {
  let failure = null
  const hold = (error) => {
    if (isFatalWasmError(error)) throw error
    failure ??= error
  }
  // A pause checkpoint pending removal is never copied again.
  for (const root of files.pendingCheckpointCleanups) forgetPauseCheckpointPaths(files, root)
  await persistPendingFinetuneState(module, files).catch(hold)
  for (const root of [...files.pendingCheckpointCleanups]) {
    await clearPauseCheckpoints(module, files, root).catch(hold)
  }
  if (failure) throw failure
}

function admitFinetune(files, paths, checkpointSaveDir) {
  refuseSnapshotPaths(files, [...paths, checkpointSaveDir])
  files.checkpointSaveDir = checkpointSaveDir
}

async function prepareFinetune(module, files, job, inputs) {
  await retryPendingWrites(module, files)
  // Restoring checkpoints replaces checkpointSaveDir in memory, so it runs
  // before the inputs, which may sit inside that directory.
  await hydrateCheckpointTree(module, job.checkpointSaveDir)
  // An input no longer in OPFS must not fall back to an earlier run's copy, so
  // the engine sees it missing, as native does.
  for (const path of inputs) {
    if (files.engine.hydratedPaths.has(path)) continue
    if (!(await hydrateFile(module, path))) removeMemoryFile(module, path)
  }
  for (const path of job.finetunePaths) ensureParentDirectory(module, path)
}

// A request that already failed keeps its own error: a failed write is then
// logged, and retried at the next terminal or finetune and at unload, which
// reports it. A fatal engine error is never deferred: the binding retires the
// engine, and that request then reports the dead engine instead.
function deferWrite(warn, fails, error, message) {
  if (fails || isFatalWasmError(error)) throw error
  warn(`${message}: ${error?.message ?? error}`)
}

// After a job's terminal: copy what it wrote to OPFS.
async function persistJob(module, files, job, outcome, warn) {
  const { failed, completed, clearPauseCheckpoint } = outcome
  // A failed request can still have written its conversation, natively or at
  // unload; native decides that, and a path without a file is skipped.
  for (const path of job.cachePaths) {
    files.cachePaths.add(path)
    if (memfsFileExists(module, path)) files.engine.hydratedPaths.add(path)
  }
  for (const path of job.finetunePaths) files.pendingFinetunePaths.add(path)
  for (const path of [...job.checkpointPaths]) {
    files.checkpointPaths.add(path)
    try {
      await persistCheckpoint(module, files, job, path)
    } catch (error) {
      deferWrite(warn, !failed, error, `Checkpoint write for ${path} failed`)
    }
  }
  // A request can make a previously active conversation write its cache while
  // the current conversation remains resident. Persist every known writable
  // key so that switch/eviction output reaches OPFS at this terminal boundary.
  // Only this request's own keys fail it.
  const ownKeys = new Set(job.cachePaths)
  for (const path of files.cachePaths) {
    try {
      await persistCacheFile(module, path)
    } catch (error) {
      const own = ownKeys.has(path)
      deferWrite(warn, !failed && own, error, `Cache write for ${path} failed and will be retried`)
    }
  }
  // Native removes the pause checkpoint before it writes the output, so the
  // cleanup still runs when an output write fails, which then settles the job as
  // before. Otherwise any handle or engine could resume the stale OPFS copy.
  let outputFailure = null
  try {
    for (const path of job.finetunePaths) {
      let persisted
      try {
        persisted = await persistTree(module, path, snapshotStores(files.engine))
      } catch (error) {
        deferWrite(
          warn,
          !failed,
          error,
          `Finetune output write for ${path} failed and will be retried`
        )
        continue
      }
      files.pendingFinetunePaths.delete(path)
      if (!persisted && hasOpfs() && completed) {
        throw new Error(`Completed finetune output is unavailable: ${path}`)
      }
    }
  } catch (error) {
    if (isFatalWasmError(error)) throw error
    outputFailure = error
  }
  if ((completed || clearPauseCheckpoint) && job.checkpointSaveDir) {
    try {
      await clearPauseCheckpoints(module, files, job.checkpointSaveDir)
    } catch (error) {
      deferWrite(
        warn,
        !failed && !outputFailure,
        error,
        `Pause checkpoint cleanup in ${job.checkpointSaveDir} failed and will be retried`
      )
    }
  }
  if (outputFailure) throw outputFailure
}

// At unload: finish pending writes, let flush write the conversations native
// writes at unload, then copy the cache files to OPFS. flush runs the prepare
// callback it is given on the engine just before the native flush.
async function persistAtUnload(module, files, flush) {
  await retryPendingWrites(module, files)
  await flush(() => {
    for (const path of files.cachePaths) ensureParentDirectory(module, path)
  })
  for (const path of files.cachePaths) await persistCacheFile(module, path)
}

module.exports = {
  admitFinetune,
  attachEngine,
  cacheSaved,
  canonicalPersistentPath,
  checkSnapshotDirectory,
  checkpointWritten,
  clearPauseCheckpoints,
  createEngineFiles,
  createJobFiles,
  createModelFiles,
  hydrateRun,
  isFatalWasmError,
  persistAtUnload,
  persistJob,
  prepareCacheOperation,
  prepareFinetune
}

'use strict'

const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')
const RegistryConfig = require('./config')
const { RegistryDatabase } = require('@qvac/registry-schema')
const ReadyResource = require('ready-resource')
const Logger = require('./logger')
const Corestore = require('corestore')
const Hyperblobs = require('hyperblobs')
const { resolveSwarmOpts, createSwarm, liftPeerCap, forgetSuspendedQueue } = require('./swarm')
const { Seeding, blobSeededError, seedOverlapError } = require('./seeding')
const { SeedPeers } = require('./seed-peers')
const { UploadGate } = require('./upload-gate')
const { fetchBlobBlocks } = require('./blob-blocks')
const {
  startDownload,
  deliverBlob,
  failDownload,
  downloadBlobBlocks,
  RETRIABLE_DOWNLOAD_CODES
} = require('./blob-download')
const { storageFullError } = require('./storage-full')
const { decodeCoreKey, releaseId, rangesOverlap, parseBlobRange } = require('./blob-range')
const {
  TIMER_MAX_DELAY_MS,
  readTimeout,
  removeAbortListener,
  validateSignal
} = require('./download-options')
const PartialFile = require('./partial-file')
const IdEnc = require('hypercore-id-encoding')
const path = require('#path')
const fs = require('#fs')

const INFLIGHT_DRAIN_TIMEOUT_MS = 5000
const INFLIGHT_DRAIN_POLL_MS = 10

// While the app is backgrounded the swarm is suspended; a retry must wait for
// resume rather than burn its (small) retry budget timing out against a dead
// swarm. Bounded so a never-resumed runtime still fails instead of hanging.
const RESUME_WAIT_MAX_MS = 5 * 60 * 1000
const RESUME_WAIT_POLL_MS = 200
// Right after a resume, connected peers take a moment to reattach to the blob core.
const LIFT_GRACE_MS = 3000

function noop() {}

function downloadOptions(options) {
  if (options && typeof options !== 'object') {
    throw new Error(`Invalid options: ${typeof options}`)
  }
  options ??= {}
  validateSignal(options)
  return options
}

class QVACRegistryClient extends ReadyResource {
  constructor(opts = {}) {
    super()

    this.logger = new Logger(opts.logger)
    this.registryConfig = new RegistryConfig({ logger: this.logger })

    this.db = null
    this.hyperswarm = null
    this._connectionHandler = null
    this._metadataReady = null
    this._pendingReleases = new Map()
    this._seeding = new Seeding(this)
    this._seedPeers = new SeedPeers(this, opts)

    this.storage = this.registryConfig.getRegistryStorage(opts.storage)
    this._tempStorage = this.registryConfig.tempStoragePath || null
    this.registryCoreKey = this.registryConfig.getRegistryCoreKey(opts.registryCoreKey)
    this._swarmOpts = resolveSwarmOpts(opts.swarm)
    this._liftGraceMs = LIFT_GRACE_MS
    this.corestore = new Corestore(this.storage, opts.corestoreOpts || {})
    this._uploadGate = new UploadGate(this.corestore)
    // Opens while a blob is seeded.
    this._uploadGate.close()

    this.logger.debug('Initializing QVAC Registry Client', {
      mode: 'read',
      registryCoreKey: opts.registryCoreKey ? '***' : 'not provided'
    })

    // Callers get the open error from their own ready().
    this.ready().catch(noop)
  }

  async _open() {
    this.logger.debug('_open called')

    try {
      this.logger.debug('Opening corestore')
      await this.corestore.ready()

      this.logger.debug('Creating Hyperswarm for open')
      this.hyperswarm = this._createSwarm()
      this.hyperswarm.shouldRedial = (peerInfo) => this._seedPeers.shouldRedial(peerInfo)

      this._connectionHandler = (conn, peerInfo) => {
        this.logger.debug('Client peer connected', { peer: IdEnc.normalize(peerInfo.publicKey) })
        if (!this._seedPeers.admit(conn, peerInfo)) return
        this.corestore.replicate(conn)
      }
      this.hyperswarm.on('connection', this._connectionHandler)

      this._metadataReady = this._connectMetadataCore()
      await this._metadataReady
    } catch (err) {
      // ReadyResource skips _close after a failed open.
      const logger = this.logger
      await this._teardown().catch(function onCleanupError(e) {
        logger.warn('Cleanup after a failed open failed', { error: e.message })
      })
      throw err
    }
  }

  _createSwarm() {
    return createSwarm(this._swarmOpts)
  }

  // A suspend during flush() never settles it, which would leave update() waiting.
  _releaseAfterFlush(done) {
    let timer = null
    const bound = new Promise((resolve) => {
      timer = setTimeout(resolve, RESUME_WAIT_MAX_MS)
      if (timer.unref) timer.unref()
    })
    Promise.race([this.hyperswarm.flush().catch(noop), bound]).then(function release() {
      clearTimeout(timer)
      done()
    })
  }

  async _connectMetadataCore() {
    if (!this.registryCoreKey) {
      this.logger.error('Missing registry core key for read mode')
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.FAILED_TO_CONNECT,
        adds: 'Missing registry core key. Set QVAC_REGISTRY_CORE_KEY environment variable.'
      })
    }

    const viewKey = IdEnc.decode(this.registryCoreKey)
    const viewCore = this.corestore.get({ key: viewKey })
    await viewCore.ready()

    this.logger.debug('Joining hyperswarm for registry view', {
      viewKey: IdEnc.normalize(viewCore.key),
      discoveryKey: IdEnc.normalize(viewCore.discoveryKey)
    })

    const foundPeers = viewCore.findingPeers()
    this.hyperswarm.join(viewCore.discoveryKey, { client: true, server: false })
    this._releaseAfterFlush(foundPeers)

    this.logger.debug('Waiting for view core sync')
    const storage = this._watchStorageFull(viewCore)
    try {
      await this._updateCore(viewCore, storage, null)
    } catch (err) {
      throw storageFullError(err) || err
    } finally {
      storage.stop()
    }

    this.logger.debug('Creating RegistryDatabase from view core')
    this.db = new RegistryDatabase(viewCore, { extension: false })
    await this.db.ready()

    this.logger.debug('QVACRegistryClient metadata ready', {
      length: viewCore.length
    })
  }

  _closedError(cause) {
    return new QvacErrorRegistryClient({
      code: ERR_CODES.FAILED_TO_CONNECT,
      adds: 'The client is closed',
      cause
    })
  }

  // A store closed under a pending call fails it with whatever the closing core reports.
  _closedOr(err) {
    if (!this.closing || err instanceof QvacErrorRegistryClient) return err
    return this._closedError(err)
  }

  async _ensureMetadata() {
    await this.ready()
    if (this.closing) throw this._closedError()
    await this._metadataReady
    if (!this.db) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.FAILED_TO_CONNECT,
        adds: 'Registry database not available.'
      })
    }
  }

  async getModel(path, source) {
    this._validateString(path, 'path')
    this._validateString(source, 'source')

    try {
      this.logger.info('Getting model', { path, source })
      await this._ensureMetadata()

      const result = await this.db.getModel(path, source)
      this.logger.debug('getModel result', { result })
      return result ?? null
    } catch (error) {
      this.logger.error('Error getting model', error)
      throw error
    }
  }

  async findModels(query = {}, opts = {}) {
    await this._ensureMetadata()
    const { includeDeprecated = false } = opts
    this.logger.debug('findModels called', { query, includeDeprecated })

    let models = await this.db.findModelsByPath(query).toArray()

    if (!includeDeprecated) {
      models = models.filter((m) => !m.deprecated)
    }

    return models
  }

  async findModelsByEngine(query = {}) {
    await this._ensureMetadata()
    this.logger.debug('findModelsByEngine called', { query })
    return this.db.findModelsByEngine(query).toArray()
  }

  async findModelsByName(query = {}) {
    await this._ensureMetadata()
    this.logger.debug('findModelsByName called', { query })
    return this.db.findModelsByName(query).toArray()
  }

  async findModelsByQuantization(query = {}) {
    await this._ensureMetadata()
    this.logger.debug('findModelsByQuantization called', { query })
    return this.db.findModelsByQuantization(query).toArray()
  }

  /**
   * Find models with optional filters.
   * Uses the database's findBy method for efficient indexed queries.
   * @param {Object} params - Filter parameters
   * @param {string} [params.name] - Filter by name (partial match)
   * @param {string} [params.engine] - Filter by engine (exact match)
   * @param {string} [params.quantization] - Filter by quantization (partial match)
   * @param {boolean} [params.includeDeprecated=false] - Include deprecated models
   * @returns {Promise<Array>} Array of matching models
   */
  async findBy(params = {}) {
    await this._ensureMetadata()
    this.logger.debug('findBy called', { params })
    return this.db.findBy(params)
  }

  _validateString(value, name) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`Invalid ${name}: ${value}`)
    }
  }

  async _checkBlobProgress(core, blobPointer) {
    const totalBlocks = blobPointer.blockLength
    const totalBytes = blobPointer.byteLength

    if (totalBlocks === 0) {
      return { cachedBlocks: 0, totalBlocks: 0, totalBytes: 0 }
    }

    let cachedBlocks = 0
    for (let i = blobPointer.blockOffset; i < blobPointer.blockOffset + totalBlocks; i++) {
      const hasBlock = await core.has(i)
      if (hasBlock) cachedBlocks++
    }

    return { cachedBlocks, totalBlocks, totalBytes }
  }

  _decodeCoreKey(blobsCoreKey) {
    return decodeCoreKey(blobsCoreKey)
  }

  _releaseId(coreKey, blockStart) {
    return releaseId(coreKey, blockStart)
  }

  // A caller may start the next download of a blob before the previous one's
  // teardown finishes; clearing then would delete blocks the new one counted.
  // Loops because a clearBlob can register while we wait. Its error is its caller's.
  async _awaitPendingRelease(blobsCoreKey, blockStart) {
    const id = this._releaseId(this._decodeCoreKey(blobsCoreKey), blockStart)
    let pending = this._pendingReleases?.get(id)
    while (pending) {
      await pending.catch(() => {})
      pending = this._pendingReleases.get(id)
    }
  }

  // Null unless the download is `linear` and writes a file.
  async _openPartialFile(core, pointer, sha256, options) {
    if (!options.linear || !options.outputFile) return null
    const { blockOffset } = pointer
    const files = (this._partialFiles ??= new Set())
    const range = { ...pointer, byteOffset: pointer.byteOffset || 0 }
    const file = new PartialFile(core, range, options.outputFile, {
      // Without a digest the file is never continued and no block leaves the store early.
      sha256: options.keepBlocks ? null : sha256,
      logger: this.logger,
      stepBytes: this._saveStepBytes,
      // A seed, or another download of the same blob, still needs its blocks.
      mayDeleteBlocks: () =>
        !this._isSeeded(core, blockOffset, blockOffset + pointer.blockLength) &&
        ![...files].some(
          (other) =>
            other !== file && other.pointer.blockOffset === blockOffset && other.core.id === core.id
        ),
      deleteBlocks: (start, end) => this._trackClear(core, start, end, core.clear(start, end))
    })
    await file.open(options.signal)
    files.add(file)
    return file
  }

  async _getBlobsCore(blobsCoreKey) {
    const keyBuffer = this._decodeCoreKey(blobsCoreKey)

    this.logger.debug('Creating hyperblobs core', {
      blobCore: IdEnc.normalize(keyBuffer)
    })

    const core = this.corestore.get({ key: keyBuffer })
    await core.ready()

    const blobs = new Hyperblobs(core)
    await blobs.ready()

    return { core, blobs }
  }

  /**
   * Blocks while the swarm is suspended (app backgrounded), so a retry does not
   * fire against a swarm that cannot connect yet and exhaust the retry budget.
   * Bounded by RESUME_WAIT_MAX_MS; returns (and lets the retry proceed/fail) if
   * the runtime never resumes.
   */
  async _waitForSwarmResumed(signal) {
    if (!this.hyperswarm || !this.hyperswarm.suspended) return

    const start = Date.now()
    while (this.hyperswarm && this.hyperswarm.suspended) {
      if (signal && signal.aborted) throw new Error('Download cancelled')
      if (this.closing) throw this._closedError()
      if (Date.now() - start > RESUME_WAIT_MAX_MS) {
        this.logger.warn('Swarm still suspended after resume wait; retrying anyway')
        return
      }
      await new Promise((resolve) => setTimeout(resolve, RESUME_WAIT_POLL_MS))
    }
  }

  /**
   * Blocks until at least one peer is replicating the core, so a retry after a
   * network drop waits for the network to actually return instead of firing
   * (and timing out) against zero peers and burning the retry budget. Bounded
   * by RESUME_WAIT_MAX_MS. No-op when peer info is unavailable.
   * Resolves true once a peer is replicating (or peer info is unavailable),
   * false when `maxWaitMs` runs out first.
   */
  async _waitForPeers(core, signal, { maxWaitMs = RESUME_WAIT_MAX_MS, warn = true } = {}) {
    if (!core || !Array.isArray(core.peers)) return true
    if (core.peers.length > 0) return true

    const start = Date.now()
    while (core.peers.length === 0) {
      // A closed client gets no peers: without this the wait runs to its cap.
      if (this.closing) throw this._closedError()
      if (signal && signal.aborted) throw new Error('Download cancelled')
      if (Date.now() - start > maxWaitMs) {
        if (warn) this.logger.warn('No peers after reconnect wait; retrying anyway')
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, RESUME_WAIT_POLL_MS))
    }
    return true
  }

  _liftPeerCap() {
    if (this.closing) return null
    return liftPeerCap(this.hyperswarm)
  }

  _receivedSinceCheck(lift) {
    const received = lift.received - lift.checked
    lift.checked = lift.received
    return received
  }

  // A timeout before the download got any block of this blob (not just this core)
  // since the last check means the connected peers may all lack it: lift the cap
  // for one more try, even with no retries left. One lift per download; it holds
  // until the caller releases `lift` when the download ends.
  async _widenOnTimeout(core, blobPointer, options, lift, storage, attempt) {
    if (lift.release) return attempt()
    // Counts from the first attempt until the download ends, so blocks that land
    // between attempts (e.g. while reconnecting) count too.
    if (!lift.stopCounting) {
      const start = blobPointer.blockOffset
      const end = start + blobPointer.blockLength
      function onDownload(index) {
        if (index >= start && index < end) lift.received++
      }
      core.on('download', onDownload)
      lift.stopCounting = function stopCounting() {
        core.off('download', onDownload)
      }
    }
    try {
      return await attempt()
    } catch (err) {
      const retriable = err && RETRIABLE_DOWNLOAD_CODES.includes(err.code)
      if (retriable && this._receivedSinceCheck(lift) === 0) {
        lift.release = this._liftPeerCap()
      }
      if (!lift.release) throw err
      lift.stopCounting()
      this.logger.info(
        'Download got none of its blob from the connected peers; lifting the peer cap'
      )
    }
    // The held-back peers are known, so no topic lookup or wait for a peer on
    // the core, unlike _reconnectCore.
    await this._flushSwarm(options.signal, readTimeout(options), storage)
    return attempt()
  }

  // Bounded and cancellable: a suspend during flush() drops the queue without
  // resolving it.
  async _flushSwarm(signal, maxWaitMs, storage = null) {
    if (signal && signal.aborted) throw new Error('Download cancelled')
    if (storage && storage.error) throw storage.error
    if (!this.hyperswarm) return
    let timer = null
    let onAbort = null
    try {
      await Promise.race([
        this.hyperswarm.flush(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, Math.min(maxWaitMs, TIMER_MAX_DELAY_MS))
        }),
        new Promise((resolve, reject) => {
          if (!signal) return
          onAbort = function onAbort() {
            reject(new Error('Download cancelled'))
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }),
        new Promise((resolve, reject) => {
          if (storage) storage.onFull = reject
        })
      ])
    } finally {
      clearTimeout(timer)
      if (onAbort) removeAbortListener(signal, onAbort)
      if (storage) storage.onFull = null
    }
  }

  /**
   * Re-establish peers for a blobs core before retrying a download. After the
   * app backgrounds (or the network drops) the swarm connection for this core
   * is gone; this waits for the swarm to resume and for a peer to be replicating
   * the core, then re-runs the join + findingPeers + update sequence and awaits
   * it. Resume itself is cheap: the next attempt reuses the blocks already
   * cached in the core (the output file is re-streamed from those blocks, not
   * appended to).
   *
   * Honours `signal`: a foreground cancel during the (bounded but up to
   * RESUME_WAIT_MAX_MS) swarm/peer waits aborts promptly instead of blocking
   * until peers return or the cap elapses.
   */
  async _reconnectCore(core, signal, lift = null, seedLookup = null) {
    // Before the swarm check: a client that finished closing has no swarm, and
    // returning would send the retry against a closed core.
    if (this.closing) throw this._closedError()
    if (!core || !this.hyperswarm) return
    if (signal && signal.aborted) throw new Error('Download cancelled')

    await this._waitForSwarmResumed(signal)
    if (this.closing || !this.hyperswarm) throw this._closedError()

    this.logger.debug('Re-establishing peers before download retry', {
      discoveryKey: IdEnc.normalize(core.discoveryKey)
    })

    const done = core.findingPeers()
    this.hyperswarm.join(core.discoveryKey, { client: true, server: false })
    if (seedLookup) seedLookup.refresh().catch(noop)
    try {
      await this._flushSwarm(signal, RESUME_WAIT_MAX_MS)
    } finally {
      done()
    }
    await this._liftIfNoPeerArrives(core, signal, lift)
    await this._waitForPeers(core, signal)
    await this._updateCore(core, null, signal)
  }

  // A timeout while suspended or offline could not lift the cap; without a lift
  // here, _waitForPeers would wait out RESUME_WAIT_MAX_MS behind it.
  async _liftIfNoPeerArrives(core, signal, lift) {
    const mayLift =
      lift &&
      !lift.release &&
      Array.isArray(core.peers) &&
      core.peers.length === 0 &&
      lift.received === lift.checked
    if (!mayLift) return

    const peerArrived = await this._waitForPeers(core, signal, {
      maxWaitMs: this._liftGraceMs ?? LIFT_GRACE_MS,
      warn: false
    })
    if (peerArrived) return
    lift.release = this._liftPeerCap()
    if (!lift.release) return
    if (lift.stopCounting) lift.stopCounting()
    this.logger.info('No connected peer has the blob core; lifting the peer cap')
  }

  async downloadModel(path, source, options = {}) {
    this._validateString(path, 'path')
    this._validateString(source, 'source')
    options = downloadOptions(options)
    const download = {}

    try {
      this.logger.info('Downloading model', { path, source })
      this._assertNotClosing()
      await this._ensureMetadata()

      const model = await this.getModel(path, source)
      if (!model) {
        throw new QvacErrorRegistryClient({
          code: ERR_CODES.MODEL_NOT_FOUND,
          adds: `Model not found: ${path} (source: ${source})`
        })
      }

      if (!model.blobBinding || !model.blobBinding.coreKey) {
        throw new QvacErrorRegistryClient({
          code: ERR_CODES.MODEL_NOT_FOUND,
          adds: 'Model missing blob binding'
        })
      }

      this.logger.debug('Model metadata retrieved', { model })

      await startDownload(this, download, model.blobBinding, options, model.sha256)
      const artifact = await deliverBlob(this, download, model.blobBinding, options)

      this.logger.info('Model downloaded successfully')

      return {
        model,
        artifact
      }
    } catch (err) {
      throw await failDownload(this, download, err, options, 'Error downloading model')
    }
  }

  async downloadBlob(blobBinding, options = {}) {
    if (!blobBinding || !blobBinding.coreKey) {
      throw new Error('Invalid blobBinding: coreKey is required')
    }
    if (
      typeof blobBinding.blockOffset !== 'number' ||
      typeof blobBinding.blockLength !== 'number' ||
      typeof blobBinding.byteLength !== 'number'
    ) {
      throw new Error(
        'Invalid blobBinding: blockOffset, blockLength, and byteLength are required numbers'
      )
    }
    options = downloadOptions(options)
    const download = {}

    try {
      this.logger.info('Downloading blob directly', {
        coreKey:
          typeof blobBinding.coreKey === 'string'
            ? blobBinding.coreKey.slice(0, 12) + '...'
            : '(buffer)',
        blockOffset: blobBinding.blockOffset,
        blockLength: blobBinding.blockLength,
        byteLength: blobBinding.byteLength
      })

      await this.ready()
      this._assertNotClosing()
      await startDownload(this, download, blobBinding, options)

      const pointer = {
        blockOffset: blobBinding.blockOffset,
        blockLength: blobBinding.blockLength,
        byteOffset: blobBinding.byteOffset || 0,
        byteLength: blobBinding.byteLength
      }
      const artifact = await deliverBlob(this, download, pointer, options)

      this.logger.info('Blob download complete (direct)')

      return { artifact }
    } catch (err) {
      throw await failDownload(this, download, err, options, 'Error downloading blob directly')
    }
  }

  // Hypercore swallows a failed upgrade write, so a full disk would leave update() pending.
  async _updateCore(core, storage, signal) {
    if (signal && signal.aborted) return
    let onAbort = null
    try {
      await new Promise((resolve, reject) => {
        if (storage) storage.onFull = reject
        if (signal) {
          onAbort = function onAbort() {
            reject(new Error('Download cancelled'))
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        core.update().then(resolve, reject)
      })
    } finally {
      if (storage) storage.onFull = null
      if (onAbort) removeAbortListener(signal, onAbort)
    }
  }

  // Watches the whole download, not one attempt: a block that fails to store
  // between attempts would otherwise go unseen and the next attempt time out.
  _watchStorageFull(core) {
    const watch = {
      error: null,
      onFull: null,
      openedOutput: false,
      stop() {
        core.off('verification-error', onVerificationError)
      }
    }
    function onVerificationError(err) {
      if (watch.error) return
      watch.error = storageFullError(err)
      if (watch.error && watch.onFull) watch.onFull(watch.error)
    }
    core.on('verification-error', onVerificationError)
    return watch
  }

  // A full disk found before or during the reconnect ends it: the reconnect's
  // waits poll `aborted`, so they stop too instead of running out their cap.
  // A cancel still reports as a cancel.
  _reconnectBeforeRetry(core, storage, signal, lift = null, seedLookup = null) {
    function cancelled() {
      return Boolean(signal && signal.aborted)
    }
    if (storage.error && !cancelled()) return Promise.reject(storage.error)
    const listeners = new Set()
    const reconnectSignal = {
      get aborted() {
        return Boolean(storage.error) || cancelled()
      },
      addEventListener(event, listener) {
        if (event === 'abort') listeners.add(listener)
      },
      removeEventListener(event, listener) {
        listeners.delete(listener)
      }
    }
    function abort() {
      const pending = [...listeners]
      listeners.clear()
      for (const listener of pending) listener()
    }
    if (signal) {
      signal.addEventListener('abort', abort, { once: true })
    }
    return new Promise((resolve, reject) => {
      storage.onFull = (error) => {
        if (!cancelled()) reject(error)
        abort()
      }
      this._reconnectCore(core, reconnectSignal, lift, seedLookup).then(resolve, (err) =>
        reject((!cancelled() && storage.error) || err)
      )
    }).finally(() => {
      storage.onFull = null
      if (signal) removeAbortListener(signal, abort)
    })
  }

  // Each attempt rewrites the file from the start, so the partial only holds space.
  // A file no attempt opened is the caller's and stays.
  async _removePartialOnStorageFull(error, options, storage) {
    if (!storage || !storage.openedOutput) return
    if (!options.outputFile || !error || error.code !== ERR_CODES.STORAGE_FULL) return
    await fs.promises.unlink(options.outputFile).catch(() => {})
  }

  // An 'error' emitted with no listener throws, and a caller may not have read
  // the stream yet, so the failure waits for the caller's first 'error' listener.
  _failStreamOnStorageFull(stream, storage) {
    function onListener(event) {
      if (event !== 'error') return
      stream.off('newListener', onListener)
      // 'newListener' fires before the listener is added.
      queueMicrotask(() => stream.destroy(storage.error))
    }
    function fail(error) {
      if (stream.listenerCount('error') > 0) stream.destroy(error)
      else stream.on('newListener', onListener)
    }
    stream.once('close', () => storage.stop())
    if (storage.error) fail(storage.error)
    else storage.onFull = fail
  }

  // Stream version of _widenOnTimeout, lifting the cap until the stream closes.
  // The range download fetches whether or not the caller reads; checking at half
  // the read timeout leaves the held-back peers time to serve the pending read.
  _widenWhenStreamStalls(stream, core, blobPointer, timeoutMs) {
    const delay = timeoutMs / 2
    if (!(delay > 0)) return
    const client = this
    const logger = this.logger
    const start = blobPointer.blockOffset
    const end = start + blobPointer.blockLength
    let received = 0
    let closed = false
    let release = null
    function onDownload(index) {
      if (index >= start && index < end) received++
    }
    // Catches everything: a throw here would be an unhandled rejection.
    async function onStall() {
      core.off('download', onDownload)
      if (received > 0 || closed) return
      try {
        if ((await core.has(start, end)) || closed) return
        release = client._liftPeerCap()
      } catch {
        return
      }
      if (release) {
        logger.info('Stream got none of its blob from the connected peers; lifting the peer cap')
      }
    }
    function onClose() {
      closed = true
      clearTimeout(timer)
      core.off('download', onDownload)
      if (release) release()
    }
    const timer = setTimeout(onStall, Math.min(delay, TIMER_MAX_DELAY_MS))
    if (timer.unref) timer.unref()
    core.on('download', onDownload)
    stream.once('close', onClose)
  }

  _releaseOnStreamEnd(stream, core, blobs, rangeDownload, blockStart, blockEnd, opts) {
    let released = false

    // 'close' also covers a destroyed or errored stream; on 'end' alone a
    // cancelled stream download would never free its blocks.
    const release = () => {
      if (released) return
      released = true
      return this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, opts).catch(
        (e) => this.logger.warn('Error releasing blob resources', { error: e.message })
      )
    }

    stream.once('end', release)
    stream.once('close', release)
  }

  // A failed download keeps its blocks so the next attempt resumes from them;
  // `clearBlob` reclaims them. A cancel clears unless `clearBlocksOnCancel`
  // (read at cancel time) says otherwise.
  _shouldClearBlocksAfterError(options) {
    if (!options.signal || !options.signal.aborted) return false

    const clear = options.clearBlocksOnCancel
    if (clear === undefined) return true
    if (typeof clear !== 'function') return Boolean(clear)
    // A throwing policy must not skip the release or mask the download error.
    try {
      return Boolean(clear())
    } catch (err) {
      this.logger.warn('clearBlocksOnCancel threw; clearing blocks', { error: err?.message })
      return true
    }
  }

  _releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, opts = {}) {
    if (!core || !core.key || blockStart === undefined) {
      return this._doReleaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, opts)
    }

    // Queued behind a seed or unseed of the same blob, so the clear below acts on its outcome.
    const id = this._releaseId(core.key, blockStart)
    const after = this._pendingReleases?.get(id)
    const release = this._doReleaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
      ...opts,
      after
    })
    return this._trackRelease(id, release)
  }

  // Runs `op` after whatever is already clearing, seeding or unseeding the blob.
  _runBlobOp(id, op) {
    const previous = this._pendingReleases?.get(id)
    const run = async () => {
      if (previous) await previous.catch(noop)
      return op()
    }
    return this._trackRelease(id, run())
  }

  _trackRelease(id, release) {
    this._pendingReleases ??= new Map()
    const tracked = release.finally(() => {
      if (this._pendingReleases.get(id) === tracked) this._pendingReleases.delete(id)
    })
    this._pendingReleases.set(id, tracked)
    return tracked
  }

  async _doReleaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, opts) {
    const { seedLookup = null, after = null } = opts
    let clearError = null

    // Hypercore can commit in-flight responses after a range is destroyed.
    if (rangeDownload) rangeDownload.destroy()
    if (seedLookup) this._seedPeers.release(seedLookup)
    if (this._partialFiles?.delete(rangeDownload)) {
      await rangeDownload.saving
      // Only `close()` waits for it.
      const { compacting } = rangeDownload
      if (compacting) this._trackRelease(rangeDownload, compacting)
    }
    if (after) await after.catch(noop)

    if (blockStart !== undefined) {
      clearError = await this._clearReleased(core, rangeDownload, blockStart, blockEnd, opts)
    }
    await this._closeReleased(blobs, 'blob instance')
    await this._closeReleased(core, 'blob core')

    this.logger.debug('Blob resources released')
    if (clearError) throw clearError
  }

  // Returns a failed clear instead of throwing it: the release still has to close the core.
  async _clearReleased(core, rangeDownload, start, end, opts) {
    const { clearBlocks = true, strict = false, finished = false, forgetFile = true } = opts
    if (this._isSeeded(core, start, end)) {
      this.logger.info('Keeping blocks of a seeded blob', { start, end })
      const forget = !strict && forgetFile && (clearBlocks || finished)
      if (forget) await this._forgetPartialFile(core, start)
      // An explicit clear must not report blocks cleared that a seed now holds.
      return strict ? blobSeededError() : null
    }
    if (!clearBlocks) {
      this.logger.info('Keeping blob blocks', { start, end })
      if (finished) await this._forgetPartialFile(core, start)
      return null
    }
    if (!core) return null
    if (rangeDownload) await this._waitForInflightBlocks(core)
    try {
      await this._clearUnlessSeeded(core, start, end, { strict, forgetFile })
    } catch (err) {
      return err
    }
    return null
  }

  async _closeReleased(resource, name) {
    if (!resource) return
    try {
      await resource.close()
    } catch (e) {
      this.logger.warn(`Error closing ${name}`, { error: e.message })
    }
  }

  // A seed of an overlapping range can register while the caller waited, and
  // seedBlob waits for the clears listed here before it checks its blocks.
  async _clearUnlessSeeded(core, start, end, { strict, forgetFile }) {
    if (this._isSeeded(core, start, end)) {
      this.logger.info('Keeping blocks of a seeded blob', { start, end })
      if (strict) throw blobSeededError()
      if (forgetFile) await this._forgetPartialFile(core, start)
      return
    }
    const done = this._clearBlobBlocks(core, start, end, { strict, forgetFile })
    if (!core.key) return done
    await this._trackClear(core, start, end, done)
  }

  // Lists a running clear, so that a seed of its range waits for it.
  async _trackClear(core, start, end, done) {
    const clear = { prefix: `${IdEnc.normalize(core.key)}:`, start, end, done }
    this._clears ??= new Set()
    this._clears.add(clear)
    try {
      await done
    } finally {
      this._clears.delete(clear)
    }
  }

  // Otherwise a later download takes a finished file of the same name for a partial one.
  async _forgetPartialFile(core, start) {
    try {
      await core.setUserData(PartialFile.recordKey(start), null)
    } catch (err) {
      this.logger.warn('Could not forget a partial file', { error: err.message })
    }
  }

  _overlappingClears(coreKey, start, end) {
    if (!this._clears || this._clears.size === 0) return []
    const prefix = `${IdEnc.normalize(coreKey)}:`
    const overlapping = []
    for (const clear of this._clears) {
      if (clear.prefix === prefix && rangesOverlap(start, end, clear.start, clear.end)) {
        overlapping.push(clear.done.catch(noop))
      }
    }
    return overlapping
  }

  async _waitForInflightBlocks(core) {
    if (!Array.isArray(core.peers)) return

    const timeoutMs = this._inflightDrainTimeoutMs ?? INFLIGHT_DRAIN_TIMEOUT_MS
    const pollMs = this._inflightDrainPollMs ?? INFLIGHT_DRAIN_POLL_MS
    const deadline = Date.now() + timeoutMs
    while (core.peers.some((peer) => peer.inflight > 0 || peer.dataProcessing > 0)) {
      if (Date.now() >= deadline) {
        this.logger.warn('Timed out waiting for in-flight blob blocks before clearing', {
          timeoutMs,
          peers: core.peers.map((peer, index) => ({
            peer: index,
            inflight: peer.inflight,
            dataProcessing: peer.dataProcessing
          }))
        })
        return
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  }

  /**
   * Deletes a blob's cached blocks, e.g. those an abandoned download kept for
   * resume. No-op for blocks that were never downloaded.
   */
  async clearBlob(blobBinding) {
    if (!blobBinding || !blobBinding.coreKey) {
      throw new Error('Invalid blobBinding: coreKey is required')
    }
    if (
      typeof blobBinding.blockOffset !== 'number' ||
      typeof blobBinding.blockLength !== 'number'
    ) {
      throw new Error('Invalid blobBinding: blockOffset and blockLength are required numbers')
    }

    // Registered before the first await so a download called right after waits for it.
    const id = this._releaseId(this._decodeCoreKey(blobBinding.coreKey), blobBinding.blockOffset)
    const previous = this._pendingReleases?.get(id)
    await this._trackRelease(id, this._clearBlobNow(blobBinding, previous))
  }

  async _clearBlobNow(blobBinding, previous) {
    if (previous) await previous.catch(() => {})
    await this.ready()
    this._assertNotClosing()
    const key = this._decodeCoreKey(blobBinding.coreKey)
    const start = blobBinding.blockOffset
    const end = start + blobBinding.blockLength
    if (this._seeding?.overlaps(key, start, end)) throw blobSeededError()
    try {
      const { core, blobs } = await this._getBlobsCore(blobBinding.coreKey)
      // A cancel that kept its blocks skipped the drain; its in-flight blocks can still land.
      await this._waitForInflightBlocks(core)
      await this._doReleaseDownload(core, blobs, null, start, end, { strict: true })
    } catch (err) {
      throw this._closedOr(err)
    }
  }

  // Download cleanup is best-effort; `strict` lets an explicit clearBlob report failure.
  async _clearBlobBlocks(core, start, end, { strict = false, forgetFile = true } = {}) {
    try {
      const cleared = await core.clear(start, end, { diff: true })
      // Otherwise a later download takes a finished file of the same name for a partial one.
      if (forgetFile) await core.setUserData(PartialFile.recordKey(start), null)
      await core.compact()
      this.logger.info('Cleared blob blocks from corestore', {
        start,
        end,
        blocks: cleared ? cleared.blocks : end - start
      })
    } catch (err) {
      this.logger.warn('Failed to clear blob blocks from corestore', { error: err.message })
      if (strict) throw err
    }
  }

  _lookupSeeders(core, blobBinding) {
    return this._seedPeers ? this._seedPeers.lookup(core, blobBinding) : null
  }

  _isSeeded(core, blockStart, blockEnd) {
    if (!core || !core.key || !this._seeding) return false
    return this._seeding.overlaps(core.key, blockStart, blockEnd)
  }

  _assertOpen() {
    if (this.closing || !this.corestore || !this.hyperswarm) throw this._closedError()
  }

  _assertNotClosing() {
    if (this.closing) throw this._closedError()
  }

  /**
   * Announces a blob as a server and serves its blocks to peers that ask.
   * Every block of the blob must already be in the corestore. Resolves once
   * the announcement has been attempted; an offline device stays registered
   * and announces when the network returns.
   */
  async seedBlob(blobBinding) {
    const range = parseBlobRange(blobBinding)
    // Registered before the first await so a download release started right after waits for it.
    const seed = await this._runBlobOp(range.id, () => this._seeding.seed(blobBinding, range))
    await this._seeding.announced(seed, range)
  }

  /**
   * Stops announcing and serving every seeded blob. The blobs stay seeded, so
   * their blocks are kept and `resumeSeeding` needs no download.
   */
  async pauseSeeding() {
    await this._seeding.switchTo(true)
  }

  /** Announces and serves the seeded blobs again after `pauseSeeding`. */
  async resumeSeeding() {
    await this._seeding.switchTo(false)
  }

  get seedingPaused() {
    return this._seeding.paused
  }

  /**
   * Stops announcing and serving a blob, then clears its blocks unless
   * `clearBlocks` is false. Safe to call for a blob that is not seeded.
   */
  async unseedBlob(blobBinding, opts = {}) {
    const range = parseBlobRange(blobBinding)
    const clearBlocks = !opts || opts.clearBlocks !== false
    const { unannounced } = await this._runBlobOp(range.id, () =>
      this._unseedBlobNow(range, clearBlocks)
    )
    await unannounced
  }

  async _unseedBlobNow(range, clearBlocks) {
    await this.ready()
    this._assertOpen()
    const unseeded = await this._seeding.unseed(range)

    if (!clearBlocks) return unseeded
    this._assertOpen()
    try {
      await this._clearUnseeded(range)
    } catch (err) {
      throw this._closedOr(err)
    }
    return unseeded
  }

  async _clearUnseeded({ key, start, end }) {
    if (this._seeding.overlaps(key, start, end)) throw seedOverlapError()

    const core = this.corestore.get({ key })
    try {
      await core.ready()
      await this._waitForInflightBlocks(core)
    } catch (err) {
      await core.close().catch(noop)
      throw err
    }
    try {
      await this._doReleaseDownload(core, null, null, start, end, { strict: true })
    } catch (err) {
      // This blob's own seed is gone, so a seed found by the clear is another, overlapping one.
      if (err && err.code === ERR_CODES.BLOB_SEEDED) throw seedOverlapError()
      throw err
    }
  }

  /** The bindings of the seeded blobs, paused or not, with the bytes each has sent. */
  getSeededBlobs() {
    return this._seeding.list()
  }

  /**
   * Fetches a blob's blocks into the corestore and keeps them, without
   * writing a file. For seeding a blob whose file is already on disk.
   */
  async downloadBlobBlocks(blobBinding, options = {}) {
    await downloadBlobBlocks(this, blobBinding, options)
  }

  _fetchBlobBlocks(core, rangeDownload, blobBinding, options, storage) {
    return fetchBlobBlocks(this, core, rangeDownload, blobBinding, options, storage)
  }

  // A callback that throws inside hypercore's 'download' event cuts the block's
  // handling short and stalls the download, so no progress report may throw.
  _reportProgress(options, progress) {
    if (!options.onProgress) return
    try {
      options.onProgress(progress)
    } catch (err) {
      this.logger.warn('onProgress threw', { error: err?.message })
    }
  }

  // With a PartialFile, adds the blocks it lacks and resolves with its SHA-256.
  async _streamBlobToFile(blobs, core, blobPointer, filePath, options, storage, file = null) {
    const pointer = file ? file.rest : blobPointer
    const stored = await this._checkBlobProgress(core, pointer)
    const { blockLength: totalBlocks, byteLength: totalBytes } = blobPointer
    const cachedBlocks = totalBlocks - pointer.blockLength + stored.cachedBlocks

    this.logger.debug('Blob progress before download', {
      cachedBlocks,
      totalBlocks,
      totalBytes,
      resuming: cachedBlocks > 0 && cachedBlocks < totalBlocks
    })

    const bytesPerBlock = totalBlocks > 0 ? totalBytes / totalBlocks : 0
    let downloadedBytes = Math.floor(cachedBlocks * bytesPerBlock)

    if (downloadedBytes > 0) {
      this._reportProgress(options, {
        downloaded: downloadedBytes,
        total: totalBytes,
        cachedBlocks,
        totalBlocks
      })
    }

    const progressHandler = (index, bytes) => {
      if (
        index >= blobPointer.blockOffset &&
        index < blobPointer.blockOffset + blobPointer.blockLength
      ) {
        downloadedBytes += bytes
        this._reportProgress(options, {
          downloaded: Math.min(downloadedBytes, totalBytes),
          total: totalBytes,
          cachedBlocks,
          totalBlocks
        })
      }
    }

    if (storage.error && !options.signal?.aborted) throw storage.error
    // Opening the writer truncates an existing file.
    if (options.signal?.aborted) throw new Error('Download cancelled')
    try {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
    } catch (err) {
      throw storageFullError(err) || err
    }
    if (storage.error && !options.signal?.aborted) throw storage.error
    if (options.signal?.aborted) throw new Error('Download cancelled')

    const writeStream = file ? await file.start() : fs.createWriteStream(filePath)
    core.on('download', progressHandler)
    const rangeDownload =
      file ||
      core.download({
        start: blobPointer.blockOffset,
        length: blobPointer.blockLength
      })

    const stream = blobs.createReadStream(pointer, {
      wait: true,
      timeout: readTimeout(options),
      // The default also requests blocks far ahead of the ones read.
      ...(file && { prefetch: false })
    })

    storage.openedOutput = true
    const writerClosed = new Promise((resolve) => writeStream.once('close', resolve))
    let onAbort = null

    let failed = false
    let failure = null
    try {
      await new Promise((resolve, reject) => {
        storage.onFull = reject
        function onError(err) {
          reject(storage.error || storageFullError(err) || err)
        }

        if (file) file.pipe(stream, writeStream)
        else stream.pipe(writeStream)
        writeStream.on('finish', resolve)
        writeStream.on('error', onError)
        stream.on('error', onError)

        if (options.signal) {
          if (options.signal.aborted) {
            stream.destroy()
            writeStream.destroy()
            reject(new Error('Download cancelled'))
            return
          }
          onAbort = function onAbort() {
            stream.destroy()
            writeStream.destroy()
            reject(new Error('Download cancelled'))
          }
          options.signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    } catch (err) {
      failed = true
      failure = err
    } finally {
      if (onAbort) removeAbortListener(options.signal, onAbort)
      // Callers may release a file lock as soon as this settles.
      stream.destroy()
      writeStream.destroy()
      await writerClosed
      rangeDownload.destroy()
      core.off('download', progressHandler)
      storage.onFull = null
    }
    if (!failed) {
      if (!file) return
      const sha256 = await file.finish()
      if (sha256) return sha256
      return this._streamBlobToFile(blobs, core, blobPointer, filePath, options, storage, file)
    }
    // A block that failed to store while the writer closed still means a full disk,
    // not a timeout worth retrying.
    throw (!options.signal?.aborted && storage.error) || failure
  }

  async suspend(opts = {}) {
    this.logger.debug('suspend called')

    if (!this.opened || this.closing) {
      this.logger.debug('Skipping suspend while client is not open or is closing')
      return
    }

    if (this.hyperswarm && !this.hyperswarm.suspended) {
      await this.hyperswarm.suspend(opts)
      forgetSuspendedQueue(this.hyperswarm)
    }
    if (this.corestore) {
      await this.corestore.suspend(opts)
    }

    this.logger.debug('QVACRegistryClient suspended')
  }

  async resume(opts = {}) {
    this.logger.debug('resume called')

    if (!this.opened || this.closing) {
      this.logger.debug('Skipping resume while client is not open or is closing')
      return
    }

    if (this.corestore) {
      await this.corestore.resume()
    }
    // Also covers a swarm suspended or resumed through its exposed handle.
    forgetSuspendedQueue(this.hyperswarm)
    if (this.hyperswarm && this.hyperswarm.suspended) {
      await this.hyperswarm.resume(opts)
      forgetSuspendedQueue(this.hyperswarm)
    }

    this.logger.debug('QVACRegistryClient resumed')
  }

  async _close() {
    this.logger.debug('_close called')

    if (this._metadataReady) {
      await this._metadataReady.catch(() => {})
      this._metadataReady = null
    }

    // A release that ends can leave a compaction to wait for.
    while (this._pendingReleases?.size) await Promise.allSettled(this._pendingReleases.values())
    await this._teardown()
    this.logger.debug('QVACRegistryClient closed')
  }

  // Runs every step and throws the first failure; temp storage goes only once the corestore closed.
  async _teardown() {
    let failure = null

    if (this.db) {
      this.logger.debug('Closing database')
      try {
        await this.db.close()
        this.db = null
      } catch (e) {
        failure ??= e
      }
    }

    this._seedPeers?.clear()

    if (this.hyperswarm) {
      if (this._connectionHandler) {
        this.hyperswarm.off('connection', this._connectionHandler)
        this._connectionHandler = null
      }
      this.logger.debug('Destroying hyperswarm')
      try {
        await this.hyperswarm.destroy()
        this.hyperswarm = null
      } catch (e) {
        failure ??= e
      }
    }

    let storeClosed = true
    if (this.corestore) {
      this.logger.debug('Closing corestore')
      try {
        await this.corestore.close()
        this.corestore = null
      } catch (e) {
        storeClosed = false
        failure ??= e
      }
    }

    // After the store: a download release still running until then must find
    // its blob seeded, or it clears blocks the next seedBlob expects.
    this._seeding?.clear()

    if (storeClosed) await this._removeTempStorage()

    if (failure) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.FAILED_TO_CLOSE,
        adds: failure.message,
        cause: failure
      })
    }
  }

  async _removeTempStorage() {
    if (!this._tempStorage) return
    this.logger.debug('Removing temp storage', { storage: this._tempStorage })
    try {
      await fs.promises.rm(this._tempStorage, { recursive: true, force: true })
    } catch (e) {
      this.logger.warn('Failed to remove temp storage', { error: e.message })
    }
    this._tempStorage = null
  }
}

module.exports = QVACRegistryClient

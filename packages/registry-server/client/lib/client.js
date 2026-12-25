'use strict'

const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')
const { withRetry } = require('../utils/retry')
const RegistryConfig = require('./config')
const { RegistryDatabase } = require('@qvac/registry-schema')
const ReadyResource = require('ready-resource')
const Logger = require('./logger')
const Corestore = require('corestore')
const Hyperblobs = require('hyperblobs')
const {
  resolveSwarmOpts,
  createSwarm,
  liftPeerCap,
  reservePeerSlot,
  forgetQueuedPeers,
  forgetSuspendedQueue
} = require('./swarm')
const IdEnc = require('hypercore-id-encoding')
const crypto = require('hypercore-crypto')
const b4a = require('b4a')
const path = require('#path')
const fs = require('#fs')

const DEFAULT_DOWNLOAD_MAX_RETRIES = 3
const RETRIABLE_DOWNLOAD_CODES = ['REQUEST_TIMEOUT']
const INFLIGHT_DRAIN_TIMEOUT_MS = 5000
const INFLIGHT_DRAIN_POLL_MS = 10

// While the app is backgrounded the swarm is suspended; a retry must wait for
// resume rather than burn its (small) retry budget timing out against a dead
// swarm. Bounded so a never-resumed runtime still fails instead of hanging.
const RESUME_WAIT_MAX_MS = 5 * 60 * 1000
const RESUME_WAIT_POLL_MS = 200
// Right after a resume, connected peers take a moment to reattach to the blob core.
const LIFT_GRACE_MS = 3000

// Hypercore reports a block it could not store as a 'verification-error' whose
// cause is the storage error, and leaves the block request waiting until it
// times out. Without this check a full disk looks like a dropped connection.
const STORAGE_FULL_CODES = ['ENOSPC', 'EDQUOT']
// The rocksdb status text, for a storage error whose code is not the errno;
// macOS spells it "Disc quota" and Windows reports "not enough space on the disk".
const STORAGE_FULL_MESSAGE =
  /No space left on device|Dis[ck] quota exceeded|not enough space on the disk/i

function findStorageFullError(err, depth = 0) {
  if (!err || depth > 8) return null
  if (STORAGE_FULL_CODES.includes(err.code)) return err
  if (typeof err.message === 'string' && STORAGE_FULL_MESSAGE.test(err.message)) return err
  if (Array.isArray(err.errors)) {
    for (const inner of err.errors) {
      const found = findStorageFullError(inner, depth + 1)
      if (found) return found
    }
  }
  return findStorageFullError(err.cause, depth + 1)
}

function storageFullError(err) {
  if (err && err.code === ERR_CODES.STORAGE_FULL) return err
  const full = findStorageFullError(err)
  if (!full) return null
  return new QvacErrorRegistryClient({
    code: ERR_CODES.STORAGE_FULL,
    adds: full.message,
    cause: err
  })
}

// setTimeout stores its delay as a signed 32-bit integer; a longer delay, or
// Infinity, fires after 1 ms instead. Hypercore's block requests use setTimeout,
// so an unclamped `timeout: Infinity` read times out at once.
const TIMER_MAX_DELAY_MS = 2 ** 31 - 1 // about 24.8 days

function readTimeout(options) {
  const timeout = options.timeout || 30000
  return typeof timeout === 'number' ? Math.min(timeout, TIMER_MAX_DELAY_MS) : timeout
}

function noop() {}

function removeAbortListener(signal, listener) {
  signal.removeEventListener('abort', listener)
}

function validateSignal(options) {
  const signal = options && options.signal
  if (signal === undefined || signal === null) return
  if (
    typeof signal !== 'object' ||
    typeof signal.addEventListener !== 'function' ||
    typeof signal.removeEventListener !== 'function'
  ) {
    throw new Error('Invalid signal: expected an AbortSignal')
  }
}

// Seeders announce a blob here and never on the core's own topic: a core holds
// many blobs, and seeders of the others would fill a downloader's connections.
// Changing the namespace or the encoding hides seeders from older clients.
const SEED_TOPIC_NAMESPACE = b4a.from('qvac-registry-blob-seed')

const DEFAULT_MAX_SEED_PEERS = 32

// An empty range holds no block: an empty blob shares its offset with the blob stored after it.
function rangesOverlap(startA, endA, startB, endB) {
  return startA < endA && startB < endB && startA < endB && startB < endA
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
    this._seeds = new Map()
    this._inboundConnections = new Map()
    this._activeLookups = new Set()
    this._seedTopics = new Set()
    this._seederConnections = new Map()

    const maxSeedPeers = opts.maxSeedPeers ?? DEFAULT_MAX_SEED_PEERS
    if (!Number.isInteger(maxSeedPeers) || maxSeedPeers < 1) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_OPTIONS,
        adds: 'maxSeedPeers must be a positive integer'
      })
    }
    this._maxSeedPeers = maxSeedPeers

    const lookupSeeders = opts.lookupSeeders ?? true
    if (typeof lookupSeeders !== 'boolean') {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_OPTIONS,
        adds: 'lookupSeeders must be a boolean'
      })
    }
    this._lookupSeedTopics = lookupSeeders
    this._seedingPaused = false
    this._seedingSwitch = Promise.resolve()
    this._seedingSettled = Promise.resolve()

    this.storage = this.registryConfig.getRegistryStorage(opts.storage)
    this._tempStorage = this.registryConfig.tempStoragePath || null
    this.registryCoreKey = this.registryConfig.getRegistryCoreKey(opts.registryCoreKey)
    this._swarmOpts = resolveSwarmOpts(opts.swarm)
    this._liftGraceMs = LIFT_GRACE_MS
    this.corestore = new Corestore(this.storage, opts.corestoreOpts || {})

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

      this._connectionHandler = (conn, peerInfo) => {
        this.logger.debug('Client peer connected', { peer: IdEnc.normalize(peerInfo.publicKey) })
        if (!conn.isInitiator && !this._acceptInbound(conn, peerInfo)) return
        if (conn.isInitiator && !this._keepSeederConnection(conn, peerInfo)) return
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

  // A connection to a seeder takes one of its peer slots, so it is closed once
  // the downloads that needed it have released. Hyperswarm can finish dialling
  // a seeder after that, so a seeder is recognised by every topic ever looked
  // up. A peer also found on a core's own topic serves the registry and stays.
  // A seeder that fetches from this client over the same connection dials again.
  _keepSeederConnection(conn, peerInfo) {
    if (!this._isSeeder(peerInfo)) return true
    if (!this._needsSeeder(peerInfo)) {
      this._closeSeederConnection(conn, peerInfo)
      return false
    }
    // An earlier drop turned redialling off for this peer.
    peerInfo.reconnect(true)
    this._seederConnections.set(conn, peerInfo)
    conn.once('close', () => this._seederConnections.delete(conn))
    return true
  }

  // Hyperswarm redials a closed peer while one of its topics is joined, and a
  // blob this client seeds keeps its topic joined after a download of it released.
  _closeSeederConnection(conn, peerInfo) {
    peerInfo.reconnect(false)
    conn.destroy()
  }

  _isSeeder(peerInfo) {
    const topics = (peerInfo && peerInfo.topics) || []
    if (topics.length === 0 || !this._seedTopics) return false
    return topics.every((topic) => this._seedTopics.has(b4a.toString(topic, 'hex')))
  }

  // Seeders stay while a download runs. A seeder fetches over the connection
  // this client dialled too, so a pause keeps only those a running download found.
  _needsSeeder(peerInfo) {
    if (!this._activeLookups || this._activeLookups.size === 0) return false
    return !this._seedingPaused || this._lookupsThatFound(peerInfo).length > 0
  }

  _dropSeederConnectionsIfIdle() {
    // Before the connections close: each freed slot would go to a queued seeder.
    forgetQueuedPeers(
      this.hyperswarm,
      (peerInfo) => this._isSeeder(peerInfo) && !this._needsSeeder(peerInfo)
    )
    if (!this._seederConnections) return
    for (const [conn, peerInfo] of this._seederConnections) {
      if (this._needsSeeder(peerInfo)) continue
      this._seederConnections.delete(conn)
      this._closeSeederConnection(conn, peerInfo)
    }
  }

  // Peers dial in only while a blob is announced; a peer acting on a stale
  // announcement after the last unseed is turned away.
  _acceptInbound(conn, peerInfo) {
    if (!this._isServing() || this._inboundConnections.size >= this._maxSeedPeers) {
      conn.destroy()
      return false
    }
    this._inboundConnections.set(conn, peerInfo)
    // A served peer must not use up a connection the device needs for its own downloads.
    const releaseSlot = reservePeerSlot(this.hyperswarm)
    // Ahead of hyperswarm's own close handler, which dials a queued peer into
    // any free slot: the reserved one must be gone by then.
    conn.prependOnceListener('close', () => {
      releaseSlot()
      this._inboundConnections.delete(conn)
      this._redialSeeder(peerInfo)
    })
    return true
  }

  // Hyperswarm redials only the connections it opened. A seeder that dialled
  // in first carries this client's download over that connection, so when it
  // hangs up the lookups that found it run again and dial it back.
  _redialSeeder(peerInfo) {
    for (const lookup of this._lookupsThatFound(peerInfo)) {
      // A lookup already running may have passed the peer while it was connected.
      lookup
        .flushed()
        .then(() => lookup.refresh())
        .catch(noop)
    }
  }

  // The running downloads a peer may be a source of: those whose lookup found it.
  _lookupsThatFound(peerInfo) {
    const topics = (peerInfo && peerInfo.topics) || []
    if (topics.length === 0 || !this._activeLookups || this._activeLookups.size === 0) return []
    const found = new Set(topics.map((topic) => b4a.toString(topic, 'hex')))
    const lookups = []
    for (const lookup of this._activeLookups) {
      if (lookup.topic && found.has(b4a.toString(lookup.topic, 'hex'))) lookups.push(lookup)
    }
    return lookups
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

  _closedError() {
    return new QvacErrorRegistryClient({
      code: ERR_CODES.FAILED_TO_CONNECT,
      adds: 'The client is closed'
    })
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
    if (Buffer.isBuffer(blobsCoreKey)) return blobsCoreKey
    if (typeof blobsCoreKey === 'object' && blobsCoreKey.data) {
      return Buffer.from(blobsCoreKey.data)
    }
    return IdEnc.decode(blobsCoreKey)
  }

  _releaseId(coreKey, blockStart) {
    return `${IdEnc.normalize(coreKey)}:${blockStart}`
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
    // A timeout while suspended or offline could not lift the cap; without a lift
    // here, _waitForPeers would wait out RESUME_WAIT_MAX_MS behind it.
    const mayLift =
      lift &&
      !lift.release &&
      Array.isArray(core.peers) &&
      core.peers.length === 0 &&
      lift.received === lift.checked
    if (mayLift) {
      const peerArrived = await this._waitForPeers(core, signal, {
        maxWaitMs: this._liftGraceMs ?? LIFT_GRACE_MS,
        warn: false
      })
      if (!peerArrived) {
        lift.release = this._liftPeerCap()
        if (lift.release) {
          if (lift.stopCounting) lift.stopCounting()
          this.logger.info('No connected peer has the blob core; lifting the peer cap')
        }
      }
    }
    await this._waitForPeers(core, signal)
    await this._updateCore(core, null, signal)
  }

  async downloadModel(path, source, options = {}) {
    this._validateString(path, 'path')
    this._validateString(source, 'source')

    if (options && typeof options !== 'object') {
      throw new Error(`Invalid options: ${typeof options}`)
    }
    options ??= {}
    validateSignal(options)

    let core, blobs, blockStart, blockEnd, rangeDownload, storage, seedLookup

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

      await this._awaitPendingRelease(model.blobBinding.coreKey, model.blobBinding.blockOffset)
      // close() can run during any wait above; the store and the swarm are then gone.
      this._assertNotClosing()
      const blobsCore = await this._getBlobsCore(model.blobBinding.coreKey)
      core = blobsCore.core
      blobs = blobsCore.blobs
      this._assertNotClosing()

      this.logger.debug('Joining swarm for blobs core', {
        discoveryKey: IdEnc.normalize(core.discoveryKey)
      })

      const foundBlobPeers = core.findingPeers()
      this.hyperswarm.join(core.discoveryKey, { client: true, server: false })
      seedLookup = this._lookupSeeders(core, model.blobBinding)
      this._releaseAfterFlush(foundBlobPeers)

      // Before the sync, so a cancel during it still clears blocks.
      blockStart = model.blobBinding.blockOffset
      blockEnd = blockStart + model.blobBinding.blockLength

      storage = this._watchStorageFull(core)
      await this._updateCore(core, storage, options.signal)
      this._assertNotClosing()
      this.logger.debug('Blobs core updated')

      const totalSize = model.blobBinding.byteLength

      rangeDownload = core.download({
        start: model.blobBinding.blockOffset,
        length: model.blobBinding.blockLength
      })

      let artifact
      if (options.outputFile) {
        const lift = { release: null, received: 0, checked: 0, stopCounting: null }
        try {
          await withRetry(
            () =>
              this._widenOnTimeout(core, model.blobBinding, options, lift, storage, () =>
                this._streamBlobToFile(
                  blobs,
                  core,
                  model.blobBinding,
                  options.outputFile,
                  options,
                  storage
                )
              ),
            {
              maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
              retryCodes: RETRIABLE_DOWNLOAD_CODES,
              // Wait for the swarm to resume + reconnect peers before retrying,
              // so the retry doesn't immediately time out again against a dead
              // swarm (e.g. after the app backgrounded). The core's cached blocks
              // are not cleared until success, so the retry re-streams cheaply.
              beforeRetry: () =>
                this._reconnectBeforeRetry(core, storage, options.signal, lift, seedLookup),
              logger: this.logger
            }
          )
          storage.stop()
        } finally {
          if (lift.stopCounting) lift.stopCounting()
          if (lift.release) lift.release()
        }
        artifact = { path: options.outputFile, totalSize }

        await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      } else {
        const timeout = readTimeout(options)
        if (options.signal?.aborted) throw new Error('Download cancelled')
        const stream = blobs.createReadStream(model.blobBinding, { wait: true, timeout })
        artifact = { stream, totalSize }

        this._failStreamOnStorageFull(stream, storage)
        this._widenWhenStreamStalls(stream, core, model.blobBinding, timeout)

        this._releaseOnStreamEnd(stream, core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      }

      this.logger.info('Model downloaded successfully')

      return {
        model,
        artifact
      }
    } catch (err) {
      // Opening or updating the core on a full disk fails outside the watched blocks.
      const error = (!options.signal?.aborted && storageFullError(err)) || err
      this.logger.error('Error downloading model', error)
      if (storage) storage.stop()
      await this._removePartialOnStorageFull(error, options, storage)

      await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
        clearBlocks: this._shouldClearBlocksAfterError(options),
        seedLookup
      })

      throw error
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

    if (options && typeof options !== 'object') {
      throw new Error(`Invalid options: ${typeof options}`)
    }
    options ??= {}
    validateSignal(options)

    let core, blobs, blockStart, blockEnd, rangeDownload, storage, seedLookup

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

      await this._awaitPendingRelease(blobBinding.coreKey, blobBinding.blockOffset)
      // close() can run during the wait above; the store and the swarm are then gone.
      this._assertNotClosing()
      const blobsCore = await this._getBlobsCore(blobBinding.coreKey)
      core = blobsCore.core
      blobs = blobsCore.blobs
      this._assertNotClosing()

      this.logger.debug('Joining swarm for blobs core (direct)', {
        discoveryKey: IdEnc.normalize(core.discoveryKey)
      })

      const foundBlobPeers = core.findingPeers()
      this.hyperswarm.join(core.discoveryKey, { client: true, server: false })
      seedLookup = this._lookupSeeders(core, blobBinding)
      this._releaseAfterFlush(foundBlobPeers)

      blockStart = blobBinding.blockOffset
      blockEnd = blockStart + blobBinding.blockLength

      storage = this._watchStorageFull(core)
      await this._updateCore(core, storage, options.signal)
      this._assertNotClosing()
      this.logger.debug('Blobs core updated (direct)')

      const pointer = {
        blockOffset: blobBinding.blockOffset,
        blockLength: blobBinding.blockLength,
        byteOffset: blobBinding.byteOffset || 0,
        byteLength: blobBinding.byteLength
      }
      const totalSize = blobBinding.byteLength

      rangeDownload = core.download({
        start: pointer.blockOffset,
        length: pointer.blockLength
      })

      let artifact
      if (options.outputFile) {
        const lift = { release: null, received: 0, checked: 0, stopCounting: null }
        try {
          await withRetry(
            () =>
              this._widenOnTimeout(core, pointer, options, lift, storage, () =>
                this._streamBlobToFile(blobs, core, pointer, options.outputFile, options, storage)
              ),
            {
              maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
              retryCodes: RETRIABLE_DOWNLOAD_CODES,
              // Wait for swarm resume + peer reconnect before retrying (see
              // downloadModel). Cached blocks are reused; the file is re-streamed.
              beforeRetry: () =>
                this._reconnectBeforeRetry(core, storage, options.signal, lift, seedLookup),
              logger: this.logger
            }
          )
          storage.stop()
        } finally {
          if (lift.stopCounting) lift.stopCounting()
          if (lift.release) lift.release()
        }
        artifact = { path: options.outputFile, totalSize }

        await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      } else {
        const timeout = readTimeout(options)
        if (options.signal?.aborted) throw new Error('Download cancelled')
        const stream = blobs.createReadStream(pointer, { wait: true, timeout })
        artifact = { stream, totalSize }

        this._failStreamOnStorageFull(stream, storage)
        this._widenWhenStreamStalls(stream, core, pointer, timeout)

        this._releaseOnStreamEnd(stream, core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      }

      this.logger.info('Blob download complete (direct)')

      return { artifact }
    } catch (err) {
      // Opening or updating the core on a full disk fails outside the watched blocks.
      const error = (!options.signal?.aborted && storageFullError(err)) || err
      this.logger.error('Error downloading blob directly', error)
      if (storage) storage.stop()
      await this._removePartialOnStorageFull(error, options, storage)

      await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
        clearBlocks: this._shouldClearBlocksAfterError(options),
        seedLookup
      })

      throw error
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
    const { clearBlocks = true, strict = false, seedLookup = null, after = null } = opts
    let clearError = null

    // Hypercore can commit in-flight responses after a range is destroyed.
    if (rangeDownload) rangeDownload.destroy()
    if (seedLookup) {
      seedLookup.destroy().catch(noop)
      this._activeLookups?.delete(seedLookup)
      this._dropInboundIfIdle()
      this._dropSeederConnectionsIfIdle()
    }
    if (after) await after.catch(noop)

    if (blockStart !== undefined && this._isSeeded(core, blockStart, blockEnd)) {
      this.logger.info('Keeping blocks of a seeded blob', { start: blockStart, end: blockEnd })
      // An explicit clear must not report blocks cleared that a seed now holds.
      if (strict) clearError = this._blobSeededError()
    } else if (!clearBlocks && blockStart !== undefined) {
      this.logger.info('Keeping blob blocks', { start: blockStart, end: blockEnd })
    } else if (core && blockStart !== undefined) {
      if (rangeDownload) await this._waitForInflightBlocks(core)
      try {
        await this._clearUnlessSeeded(core, blockStart, blockEnd, strict)
      } catch (err) {
        clearError = err
      }
    }
    if (blobs) {
      try {
        await blobs.close()
      } catch (e) {
        this.logger.warn('Error closing blob instance', { error: e.message })
      }
    }
    if (core) {
      try {
        await core.close()
      } catch (e) {
        this.logger.warn('Error closing blob core', { error: e.message })
      }
    }

    this.logger.debug('Blob resources released')
    if (clearError) throw clearError
  }

  // A seed of an overlapping range can register while the caller waited, and
  // seedBlob waits for the clears listed here before it checks its blocks.
  async _clearUnlessSeeded(core, start, end, strict) {
    if (this._isSeeded(core, start, end)) {
      this.logger.info('Keeping blocks of a seeded blob', { start, end })
      if (strict) throw this._blobSeededError()
      return
    }
    if (!core.key) return this._clearBlobBlocks(core, start, end, { strict })

    const clear = { prefix: `${IdEnc.normalize(core.key)}:`, start, end, done: null }
    clear.done = this._clearBlobBlocks(core, start, end, { strict })
    this._clears ??= new Set()
    this._clears.add(clear)
    try {
      await clear.done
    } finally {
      this._clears.delete(clear)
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
    if (this._overlapsSeed(key, start, end)) throw this._blobSeededError()
    const { core, blobs } = await this._getBlobsCore(blobBinding.coreKey)
    // A cancel that kept its blocks skipped the drain; its in-flight blocks can still land.
    await this._waitForInflightBlocks(core)
    await this._doReleaseDownload(core, blobs, null, start, end, { strict: true })
  }

  // Download cleanup is best-effort; `strict` lets an explicit clearBlob report failure.
  async _clearBlobBlocks(core, start, end, { strict = false } = {}) {
    try {
      const cleared = await core.clear(start, end, { diff: true })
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

  _seedTopic(discoveryKey, blockOffset, blockLength) {
    const range = b4a.from(`${blockOffset}:${blockLength}`)
    return crypto.hash([SEED_TOPIC_NAMESPACE, discoveryKey, range])
  }

  _lookupSeeders(core, blobBinding) {
    if (this._lookupSeedTopics === false) return null
    const topic = this._seedTopic(
      core.discoveryKey,
      blobBinding.blockOffset,
      blobBinding.blockLength
    )
    const lookup = this.hyperswarm.join(topic, { client: true, server: false }) || null
    if (lookup) {
      this._activeLookups ??= new Set()
      this._activeLookups.add(lookup)
      this._seedTopics ??= new Set()
      this._seedTopics.add(b4a.toString(topic, 'hex'))
    }
    return lookup
  }

  _isSeeded(core, blockStart, blockEnd) {
    if (!core || !core.key) return false
    return this._overlapsSeed(core.key, blockStart, blockEnd)
  }

  // By range, not by id: a binding with another offset can still reach into a seeded blob.
  _overlapsSeed(coreKey, start, end) {
    if (!this._seeds || this._seeds.size === 0) return false
    const prefix = `${IdEnc.normalize(coreKey)}:`
    for (const [id, seed] of this._seeds) {
      if (id.startsWith(prefix) && rangesOverlap(start, end, seed.start, seed.end)) return true
    }
    return false
  }

  _parseBlobRange(blobBinding) {
    if (!blobBinding || !blobBinding.coreKey) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_BLOB_BINDING,
        adds: 'coreKey is required'
      })
    }
    const { blockOffset, blockLength } = blobBinding
    if (!Number.isSafeInteger(blockOffset) || blockOffset < 0) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_BLOB_BINDING,
        adds: 'blockOffset must be a non-negative integer'
      })
    }
    if (!Number.isSafeInteger(blockLength) || blockLength <= 0) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_BLOB_BINDING,
        adds: 'blockLength must be a positive integer'
      })
    }

    let key, id
    try {
      key = this._decodeCoreKey(blobBinding.coreKey)
      // Normalising is what rejects a buffer of the wrong length.
      id = this._releaseId(key, blockOffset)
    } catch (err) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_BLOB_BINDING,
        adds: 'coreKey is not a valid core key',
        cause: err
      })
    }

    return {
      key,
      id,
      start: blockOffset,
      end: blockOffset + blockLength
    }
  }

  // Seeds are keyed by core and offset; another length would name another topic and range.
  _assertSeededRange(seed, end) {
    if (seed.end === end) return
    throw new QvacErrorRegistryClient({
      code: ERR_CODES.INVALID_BLOB_BINDING,
      adds: 'blockLength does not match the seeded blob'
    })
  }

  _blobSeededError() {
    return new QvacErrorRegistryClient({
      code: ERR_CODES.BLOB_SEEDED,
      adds: 'unseedBlob stops serving it and clears its blocks.'
    })
  }

  _seedOverlapError() {
    return new QvacErrorRegistryClient({
      code: ERR_CODES.INVALID_BLOB_BINDING,
      adds: 'the block range overlaps a seeded blob'
    })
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
    const range = this._parseBlobRange(blobBinding)
    // Registered before the first await so a download release started right after waits for it.
    await this._runBlobOp(range.id, () => this._seedBlobNow(blobBinding, range))
  }

  async _seedBlobNow(blobBinding, { key, id, start, end }) {
    await this.ready()
    this._assertOpen()
    const seeded = this._seeds.get(id)
    if (seeded) {
      this._assertSeededRange(seeded, end)
      return
    }

    const core = this.corestore.get({ key })
    let seed = null
    try {
      await core.ready()
      // A clear that began during the check may have removed blocks it reported.
      let stored = false
      do {
        await Promise.all(this._overlappingClears(key, start, end))
        stored = await core.has(start, end)
      } while (this._overlappingClears(key, start, end).length > 0)
      if (!stored) {
        throw new QvacErrorRegistryClient({
          code: ERR_CODES.BLOB_BLOCKS_MISSING,
          adds: `blocks ${start}-${end - 1}`
        })
      }
      this._assertOpen()

      // Two seeds sharing blocks could not be unseeded and cleared one by one.
      if (this._overlapsSeed(key, start, end)) throw this._seedOverlapError()

      // No await between the block check and the registration: a download
      // finishing in between would otherwise clear the blocks just checked.
      seed = {
        topic: this._seedTopic(core.discoveryKey, start, end - start),
        discovery: null,
        core,
        start,
        end,
        uploadedBytes: 0,
        blobBinding: { ...blobBinding, coreKey: IdEnc.normalize(key) }
      }
      if (!this._seedingPaused) this._announceSeed(seed)
      this._countUploads(seed)
      this._seeds.set(id, seed)
      this.logger.info('Seeding blob', {
        discoveryKey: IdEnc.normalize(core.discoveryKey),
        start,
        end
      })

      if (seed.discovery) await seed.discovery.flushed()
      this._assertOpen()
    } catch (err) {
      // A caller told the seed failed must not be left serving it.
      if (seed && this._seeds.get(id) === seed) {
        this._seeds.delete(id)
        this._dropInboundIfIdle()
      }
      if (seed) await this._unannounceSeed(seed)
      await core.close().catch(noop)
      throw err
    }
  }

  _announceSeed(seed) {
    seed.discovery = this.hyperswarm.join(seed.topic, { server: true, client: false })
  }

  async _unannounceSeed(seed) {
    const discovery = seed.discovery
    seed.discovery = null
    if (discovery) await discovery.destroy().catch(noop)
  }

  // Hypercore reports every block sent on each session of the core; a core
  // holds many blobs, so only the blocks of this seed's range are its uploads.
  _countUploads(seed) {
    seed.core.on('upload', (index, byteLength) => {
      if (index < seed.start || index >= seed.end) return
      seed.uploadedBytes += byteLength
      // A listener that throws would otherwise throw inside hypercore's replication.
      try {
        this.emit('upload', {
          blobBinding: { ...seed.blobBinding },
          bytes: byteLength,
          uploadedBytes: seed.uploadedBytes
        })
      } catch (err) {
        this.logger.warn('An upload listener threw', { error: err?.message })
      }
    })
  }

  _isServing() {
    return !this._seedingPaused && !!this._seeds && this._seeds.size > 0
  }

  /**
   * Stops announcing and serving every seeded blob. The blobs stay seeded, so
   * their blocks are kept and `resumeSeeding` needs no download.
   */
  async pauseSeeding() {
    await this._switchSeeding(true)
  }

  /** Announces and serves the seeded blobs again after `pauseSeeding`. */
  async resumeSeeding() {
    await this._switchSeeding(false)
  }

  get seedingPaused() {
    return this._seedingPaused
  }

  // Switches apply in call order, so the later call wins. Only the switch is
  // queued, not its DHT work: a pause must not wait for a resume still announcing.
  _switchSeeding(paused) {
    const applied = this._seedingSwitch.then(() => this._applySeedingSwitch(paused))
    this._seedingSwitch = applied.catch(noop)
    return applied.then((switched) => switched.settled)
  }

  // Resolves once the switch is in effect; `settled` follows its announcements.
  async _applySeedingSwitch(paused) {
    await this.ready()
    this._assertOpen()
    // A repeated call waits for the announcements of the one that switched.
    if (this._seedingPaused === paused) return { settled: this._seedingSettled }
    this._seedingPaused = paused
    const seeds = [...this._seeds.values()]

    let settled
    if (paused) {
      this.logger.info('Paused seeding', { blobs: seeds.length })
      this._dropInboundIfIdle()
      this._dropSeederConnectionsIfIdle()
      settled = Promise.all(seeds.map((seed) => this._unannounceSeed(seed))).then(noop)
    } else {
      this.logger.info('Resumed seeding', { blobs: seeds.length })
      for (const seed of seeds) {
        if (!seed.discovery) this._announceSeed(seed)
      }
      settled = this._seedsAnnounced(seeds)
    }
    // Each caller gets the failure from its own promise.
    settled.catch(noop)
    this._seedingSettled = settled
    return { settled }
  }

  async _seedsAnnounced(seeds) {
    await Promise.all(seeds.map((seed) => (seed.discovery ? seed.discovery.flushed() : null)))
    this._assertOpen()
  }

  // A connected peer could keep fetching from a store that announces nothing.
  // Hyperswarm keeps one connection per peer, so a peer that dialled in may be
  // the source of a running download: the drop waits for downloads to release.
  // A pause has to stop uploads at once, so it keeps only the peers that a
  // running download found as seeders.
  _dropInboundIfIdle() {
    if (this._isServing() || !this._inboundConnections) return
    const downloading = !!this._activeLookups && this._activeLookups.size > 0
    for (const [conn, peerInfo] of this._inboundConnections) {
      if (downloading && !this._seedingPaused) continue
      if (downloading && this._lookupsThatFound(peerInfo).length > 0) continue
      this._inboundConnections.delete(conn)
      conn.destroy()
    }
  }

  /**
   * Stops announcing and serving a blob, then clears its blocks unless
   * `clearBlocks` is false. Safe to call for a blob that is not seeded.
   */
  async unseedBlob(blobBinding, opts = {}) {
    const range = this._parseBlobRange(blobBinding)
    const clearBlocks = !opts || opts.clearBlocks !== false
    await this._runBlobOp(range.id, () => this._unseedBlobNow(range, clearBlocks))
  }

  async _unseedBlobNow({ key, id, start, end }, clearBlocks) {
    await this.ready()
    this._assertOpen()

    const seed = this._seeds.get(id)
    if (seed) {
      this._assertSeededRange(seed, end)
      this._seeds.delete(id)
      this.logger.info('Stopped seeding blob', {
        discoveryKey: IdEnc.normalize(seed.core.discoveryKey),
        start,
        end
      })
      this._dropInboundIfIdle()
      await this._unannounceSeed(seed)
      await seed.core.close().catch(noop)
    }

    if (!clearBlocks) return
    this._assertOpen()
    if (this._overlapsSeed(key, start, end)) throw this._seedOverlapError()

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
      if (err && err.code === ERR_CODES.BLOB_SEEDED) throw this._seedOverlapError()
      throw err
    }
  }

  /** The bindings of the seeded blobs, paused or not, with the bytes each has sent. */
  getSeededBlobs() {
    const seeded = []
    for (const seed of this._seeds.values()) {
      seeded.push({ ...seed.blobBinding, uploadedBytes: seed.uploadedBytes })
    }
    return seeded
  }

  /**
   * Fetches a blob's blocks into the corestore and keeps them, without
   * writing a file. For seeding a blob whose file is already on disk.
   */
  async downloadBlobBlocks(blobBinding, options = {}) {
    const { key, start, end } = this._parseBlobRange(blobBinding)
    if (options && typeof options !== 'object') {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_OPTIONS,
        adds: `options must be an object, got ${typeof options}`
      })
    }
    options ??= {}
    validateSignal(options)

    let core, seedLookup, rangeDownload, blockStart, storage

    try {
      await this.ready()
      this._assertOpen()

      await this._awaitPendingRelease(key, start)
      this._assertOpen()
      core = this.corestore.get({ key })
      await core.ready()
      this._assertOpen()

      // A stored blob needs no peer, and the lookups below hold an offline call for seconds.
      if (await core.has(start, end)) {
        await this._releaseDownload(core, null, null, start, end, { clearBlocks: false })
        return
      }

      const foundBlobPeers = core.findingPeers()
      this.hyperswarm.join(core.discoveryKey, { client: true, server: false })
      seedLookup = this._lookupSeeders(core, blobBinding)
      this._releaseAfterFlush(foundBlobPeers)

      // Before the sync, so a cancel during it still clears blocks.
      blockStart = start
      storage = this._watchStorageFull(core)
      await this._updateCore(core, storage, options.signal)
      this._assertOpen()
      rangeDownload = core.download({ start, end })

      const lift = { release: null, received: 0, checked: 0, stopCounting: null }
      try {
        await withRetry(
          () =>
            this._widenOnTimeout(core, blobBinding, options, lift, storage, () =>
              this._fetchBlobBlocks(core, rangeDownload, blobBinding, options, storage)
            ),
          {
            maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
            retryCodes: RETRIABLE_DOWNLOAD_CODES,
            beforeRetry: () =>
              this._reconnectBeforeRetry(core, storage, options.signal, lift, seedLookup),
            logger: this.logger
          }
        )
        storage.stop()
      } finally {
        if (lift.stopCounting) lift.stopCounting()
        if (lift.release) lift.release()
      }

      await this._releaseDownload(core, null, rangeDownload, start, end, {
        clearBlocks: false,
        seedLookup
      })
    } catch (err) {
      // Opening or updating the core on a full disk fails outside the watched blocks.
      const error = (!options.signal?.aborted && storageFullError(err)) || err
      this.logger.error('Error downloading blob blocks', error)
      if (storage) storage.stop()

      await this._releaseDownload(core, null, rangeDownload, blockStart, end, {
        clearBlocks: this._shouldClearBlocksAfterError(options),
        seedLookup
      })

      throw error
    }
  }

  async _fetchBlobBlocks(core, rangeDownload, blobBinding, options, storage) {
    const start = blobBinding.blockOffset
    const end = start + blobBinding.blockLength
    const signal = options.signal
    // Before the signal check: a cancel clears the range, and a blob that is
    // already complete has nothing to cancel.
    if (await core.has(start, end)) return
    if (signal && signal.aborted) throw new Error('Download cancelled')
    if (storage.error) throw storage.error

    const { cachedBlocks, totalBlocks } = await this._checkBlobProgress(core, blobBinding)
    // The range fetches during the scan above, before anything waits on a full disk.
    if (storage.error && !(signal && signal.aborted)) throw storage.error
    const totalBytes = blobBinding.byteLength || 0
    const timeoutMs = readTimeout(options)
    let downloadedBytes = Math.floor((cachedBlocks * totalBytes) / totalBlocks)
    let timer = null
    let onBlock = null
    let onAbort = null

    try {
      await new Promise((resolve, reject) => {
        // A block that fails to store leaves the range waiting; a full disk ends it here.
        storage.onFull = reject
        // Hypercore puts no deadline on a range, so a stall is detected here.
        const stalled = () => {
          const err = new Error('REQUEST_TIMEOUT: No blob block received in time')
          err.code = 'REQUEST_TIMEOUT'
          reject(err)
        }
        timer = setTimeout(stalled, timeoutMs)

        onBlock = (index, bytes) => {
          if (index < start || index >= end) return
          clearTimeout(timer)
          timer = setTimeout(stalled, timeoutMs)
          downloadedBytes += bytes
          this._reportProgress(options, {
            downloaded: totalBytes ? Math.min(downloadedBytes, totalBytes) : downloadedBytes,
            total: totalBytes,
            cachedBlocks,
            totalBlocks
          })
        }
        core.on('download', onBlock)

        if (signal) {
          if (signal.aborted) return reject(new Error('Download cancelled'))
          onAbort = () => reject(new Error('Download cancelled'))
          signal.addEventListener('abort', onAbort, { once: true })
        }

        rangeDownload.done().then(resolve, reject)
      })
    } finally {
      clearTimeout(timer)
      if (onBlock) core.off('download', onBlock)
      if (onAbort) removeAbortListener(signal, onAbort)
      storage.onFull = null
    }
    if (storage.error && !(signal && signal.aborted)) throw storage.error

    // A closing core settles the range without its blocks.
    this._assertOpen()
    if (!(await core.has(start, end))) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.BLOB_BLOCKS_MISSING,
        adds: `blocks ${start}-${end - 1}`
      })
    }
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

  async _streamBlobToFile(blobs, core, blobPointer, filePath, options, storage) {
    const { cachedBlocks, totalBlocks, totalBytes } = await this._checkBlobProgress(
      core,
      blobPointer
    )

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

    core.on('download', progressHandler)

    const rangeDownload = core.download({
      start: blobPointer.blockOffset,
      length: blobPointer.blockLength
    })

    const stream = blobs.createReadStream(blobPointer, {
      wait: true,
      timeout: readTimeout(options)
    })

    const writeStream = fs.createWriteStream(filePath)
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

        stream.pipe(writeStream)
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
    if (!failed) return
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

    this._activeLookups?.clear()
    this._seedTopics?.clear()
    this._seederConnections?.clear()
    this._inboundConnections?.clear()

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
    this._seeds?.clear()

    if (this._tempStorage && storeClosed) {
      this.logger.debug('Removing temp storage', { storage: this._tempStorage })
      try {
        await fs.promises.rm(this._tempStorage, { recursive: true, force: true })
      } catch (e) {
        this.logger.warn('Failed to remove temp storage', { error: e.message })
      }
      this._tempStorage = null
    }

    if (failure) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.FAILED_TO_CLOSE,
        adds: failure.message,
        cause: failure
      })
    }
  }
}

module.exports = QVACRegistryClient

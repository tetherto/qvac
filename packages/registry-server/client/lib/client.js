'use strict'

const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')
const { withRetry } = require('../utils/retry')
const RegistryConfig = require('./config')
const { RegistryDatabase } = require('@qvac/registry-schema')
const ReadyResource = require('ready-resource')
const Logger = require('./logger')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const Hyperblobs = require('hyperblobs')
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

// Seeders announce a blob here and never on the core's own topic: a core holds
// many blobs, and seeders of the others would fill a downloader's connections.
// Changing the namespace or the encoding hides seeders from older clients.
const SEED_TOPIC_NAMESPACE = b4a.from('qvac-registry-blob-seed')

const DEFAULT_MAX_SEED_PEERS = 32

// Hyperswarm stops dialling out once its connections, inbound ones included,
// reach maxPeers: the limit grows with maxSeedPeers so served peers never use
// up the connections the device needs for its own downloads.
const SWARM_MAX_PEERS = 64
const OUTBOUND_HEADROOM = 32

function noop() {}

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
    this._inboundConnections = new Set()
    this._activeLookups = new Set()
    this._seedTopics = new Set()
    this._seederConnections = new Set()

    const maxSeedPeers = opts.maxSeedPeers ?? DEFAULT_MAX_SEED_PEERS
    if (!Number.isInteger(maxSeedPeers) || maxSeedPeers < 1) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.INVALID_OPTIONS,
        adds: 'maxSeedPeers must be a positive integer'
      })
    }
    this._maxSeedPeers = maxSeedPeers

    this.storage = this.registryConfig.getRegistryStorage(opts.storage)
    this._tempStorage = this.registryConfig.tempStoragePath || null
    this.registryCoreKey = this.registryConfig.getRegistryCoreKey(opts.registryCoreKey)
    this.corestore = new Corestore(this.storage, opts.corestoreOpts || {})

    this.logger.debug('Initializing QVAC Registry Client', {
      mode: 'read',
      registryCoreKey: opts.registryCoreKey ? '***' : 'not provided'
    })

    this.ready()
  }

  async _open() {
    this.logger.debug('_open called')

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
  }

  _createSwarm() {
    return new Hyperswarm(this._swarmOptions())
  }

  _swarmOptions() {
    return { maxPeers: Math.max(SWARM_MAX_PEERS, this._maxSeedPeers + OUTBOUND_HEADROOM) }
  }

  // A connection to a seeder takes one of its peer slots, so it is closed once
  // the downloads that needed it have released. Hyperswarm can finish dialling
  // a seeder after that, so a seeder is recognised by every topic ever looked
  // up. A peer also found on a core's own topic serves the registry and stays.
  // A seeder that fetches from this client over the same connection dials again.
  _keepSeederConnection(conn, peerInfo) {
    const topics = (peerInfo && peerInfo.topics) || []
    const seeder =
      topics.length > 0 && topics.every((topic) => this._seedTopics.has(b4a.toString(topic, 'hex')))
    if (!seeder) return true
    if (this._activeLookups.size === 0) {
      conn.destroy()
      return false
    }
    this._seederConnections.add(conn)
    conn.once('close', () => this._seederConnections.delete(conn))
    return true
  }

  _dropSeederConnectionsIfIdle() {
    if (!this._seederConnections || this._seederConnections.size === 0) return
    if (this._activeLookups?.size > 0) return
    for (const conn of this._seederConnections) conn.destroy()
    this._seederConnections.clear()
  }

  // Peers dial in only while a blob is announced; a peer acting on a stale
  // announcement after the last unseed is turned away.
  _acceptInbound(conn, peerInfo) {
    if (this._seeds.size === 0 || this._inboundConnections.size >= this._maxSeedPeers) {
      conn.destroy()
      return false
    }
    this._inboundConnections.add(conn)
    conn.once('close', () => {
      this._inboundConnections.delete(conn)
      this._redialSeeder(peerInfo)
    })
    return true
  }

  // Hyperswarm redials only the connections it opened. A seeder that dialled
  // in first carries this client's download over that connection, so when it
  // hangs up the lookups that found it run again and dial it back.
  _redialSeeder(peerInfo) {
    const topics = (peerInfo && peerInfo.topics) || []
    if (topics.length === 0 || this._activeLookups.size === 0) return
    const found = new Set(topics.map((topic) => b4a.toString(topic, 'hex')))
    for (const lookup of this._activeLookups) {
      if (!lookup.topic || !found.has(b4a.toString(lookup.topic, 'hex'))) continue
      // A lookup already running may have passed the peer while it was connected.
      lookup
        .flushed()
        .then(() => lookup.refresh())
        .catch(noop)
    }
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
    this.hyperswarm.flush().then(() => foundPeers())

    this.logger.debug('Waiting for view core sync')
    await viewCore.update()

    this.logger.debug('Creating RegistryDatabase from view core')
    this.db = new RegistryDatabase(viewCore, { extension: false })
    await this.db.ready()

    this.logger.debug('QVACRegistryClient metadata ready', {
      length: viewCore.length
    })
  }

  async _ensureMetadata() {
    await this.ready()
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
      this._assertNotClosing()
      if (signal && signal.aborted) throw new Error('Download cancelled')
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
   */
  async _waitForPeers(core, signal) {
    if (!core || !Array.isArray(core.peers)) return
    if (core.peers.length > 0) return

    const start = Date.now()
    while (core.peers.length === 0) {
      // A closed client gets no peers: without this the wait runs to its cap.
      this._assertNotClosing()
      if (signal && signal.aborted) throw new Error('Download cancelled')
      if (Date.now() - start > RESUME_WAIT_MAX_MS) {
        this.logger.warn('No peers after reconnect wait; retrying anyway')
        return
      }
      await new Promise((resolve) => setTimeout(resolve, RESUME_WAIT_POLL_MS))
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
  async _reconnectCore(core, signal, seedLookup) {
    // Before the swarm check: a client that finished closing has no swarm, and
    // returning would send the retry against a closed core.
    this._assertNotClosing()
    if (!core || !this.hyperswarm) return
    if (signal && signal.aborted) throw new Error('Download cancelled')

    await this._waitForSwarmResumed(signal)
    this._assertNotClosing()

    this.logger.debug('Re-establishing peers before download retry', {
      discoveryKey: IdEnc.normalize(core.discoveryKey)
    })

    const done = core.findingPeers()
    this.hyperswarm.join(core.discoveryKey, { client: true, server: false })
    if (seedLookup) seedLookup.refresh().catch(noop)
    try {
      await this.hyperswarm.flush()
    } finally {
      done()
    }
    await this._waitForPeers(core, signal)
    await core.update()
  }

  async downloadModel(path, source, options = {}) {
    this._validateString(path, 'path')
    this._validateString(source, 'source')

    if (options && typeof options !== 'object') {
      throw new Error(`Invalid options: ${typeof options}`)
    }
    options ??= {}

    let core, blobs, blockStart, blockEnd, rangeDownload, seedLookup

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
      this.hyperswarm.flush().then(() => foundBlobPeers())

      await core.update()
      this._assertNotClosing()
      this.logger.debug('Blobs core updated')

      const totalSize = model.blobBinding.byteLength

      rangeDownload = core.download({
        start: model.blobBinding.blockOffset,
        length: model.blobBinding.blockLength
      })

      blockStart = model.blobBinding.blockOffset
      blockEnd = blockStart + model.blobBinding.blockLength

      let artifact
      if (options.outputFile) {
        await withRetry(
          () => this._streamBlobToFile(blobs, core, model.blobBinding, options.outputFile, options),
          {
            maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
            retryCodes: RETRIABLE_DOWNLOAD_CODES,
            // Wait for the swarm to resume + reconnect peers before retrying,
            // so the retry doesn't immediately time out again against a dead
            // swarm (e.g. after the app backgrounded). The core's cached blocks
            // are not cleared until success, so the retry re-streams cheaply.
            beforeRetry: () => this._reconnectCore(core, options.signal, seedLookup),
            logger: this.logger
          }
        )
        artifact = { path: options.outputFile, totalSize }

        await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      } else {
        const stream = blobs.createReadStream(model.blobBinding, {
          wait: true,
          timeout: options.timeout || 30000
        })
        artifact = { stream, totalSize }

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
    } catch (error) {
      this.logger.error('Error downloading model', error)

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

    let core, blobs, blockStart, blockEnd, rangeDownload, seedLookup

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
      this.hyperswarm.flush().then(() => foundBlobPeers())

      await core.update()
      this._assertNotClosing()
      this.logger.debug('Blobs core updated (direct)')

      const pointer = {
        blockOffset: blobBinding.blockOffset,
        blockLength: blobBinding.blockLength,
        byteOffset: blobBinding.byteOffset || 0,
        byteLength: blobBinding.byteLength
      }
      const totalSize = blobBinding.byteLength

      blockStart = pointer.blockOffset
      blockEnd = blockStart + pointer.blockLength

      rangeDownload = core.download({
        start: pointer.blockOffset,
        length: pointer.blockLength
      })

      let artifact
      if (options.outputFile) {
        await withRetry(
          () => this._streamBlobToFile(blobs, core, pointer, options.outputFile, options),
          {
            maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
            retryCodes: RETRIABLE_DOWNLOAD_CODES,
            // Wait for swarm resume + peer reconnect before retrying (see
            // downloadModel). Cached blocks are reused; the file is re-streamed.
            beforeRetry: () => this._reconnectCore(core, options.signal, seedLookup),
            logger: this.logger
          }
        )
        artifact = { path: options.outputFile, totalSize }

        await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      } else {
        const stream = blobs.createReadStream(pointer, {
          wait: true,
          timeout: options.timeout || 30000
        })
        artifact = { stream, totalSize }

        this._releaseOnStreamEnd(stream, core, blobs, rangeDownload, blockStart, blockEnd, {
          clearBlocks: !options.keepBlocks,
          seedLookup
        })
      }

      this.logger.info('Blob download complete (direct)')

      return { artifact }
    } catch (error) {
      this.logger.error('Error downloading blob directly', error)

      await this._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
        clearBlocks: this._shouldClearBlocksAfterError(options),
        seedLookup
      })

      throw error
    }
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
    if (this.closing || !this.corestore || !this.hyperswarm) {
      throw new QvacErrorRegistryClient({ code: ERR_CODES.CLIENT_CLOSED })
    }
  }

  _assertNotClosing() {
    if (this.closing) throw new QvacErrorRegistryClient({ code: ERR_CODES.CLIENT_CLOSED })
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
      const topic = this._seedTopic(core.discoveryKey, start, end - start)
      seed = {
        discovery: this.hyperswarm.join(topic, { server: true, client: false }),
        core,
        start,
        end,
        blobBinding: { ...blobBinding, coreKey: IdEnc.normalize(key) }
      }
      this._seeds.set(id, seed)
      this.logger.info('Seeding blob', {
        discoveryKey: IdEnc.normalize(core.discoveryKey),
        start,
        end
      })

      await seed.discovery.flushed()
      this._assertOpen()
    } catch (err) {
      // A caller told the seed failed must not be left serving it.
      if (seed && this._seeds.get(id) === seed) {
        this._seeds.delete(id)
        this._dropInboundIfIdle()
      }
      if (seed) await seed.discovery.destroy().catch(noop)
      await core.close().catch(noop)
      throw err
    }
  }

  // A connected peer could keep fetching from a store that announces nothing.
  // Hyperswarm keeps one connection per peer, so a peer that dialled in may be
  // the source of a running download: the drop waits for downloads to release.
  _dropInboundIfIdle() {
    if (!this._seeds || this._seeds.size > 0) return
    if (this._activeLookups && this._activeLookups.size > 0) return
    for (const conn of this._inboundConnections) conn.destroy()
    this._inboundConnections.clear()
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
      await seed.discovery.destroy().catch(noop)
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

  /** The bindings of the blobs this client currently announces and serves. */
  getSeededBlobs() {
    const seeded = []
    for (const seed of this._seeds.values()) seeded.push({ ...seed.blobBinding })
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

    let core, seedLookup, rangeDownload, blockStart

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
      this.hyperswarm.flush().then(() => foundBlobPeers())

      await core.update()
      this._assertOpen()
      blockStart = start
      rangeDownload = core.download({ start, end })

      await withRetry(() => this._fetchBlobBlocks(core, rangeDownload, blobBinding, options), {
        maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
        retryCodes: RETRIABLE_DOWNLOAD_CODES,
        beforeRetry: () => this._reconnectCore(core, options.signal, seedLookup),
        logger: this.logger
      })

      await this._releaseDownload(core, null, rangeDownload, start, end, {
        clearBlocks: false,
        seedLookup
      })
    } catch (error) {
      this.logger.error('Error downloading blob blocks', error)

      await this._releaseDownload(core, null, rangeDownload, blockStart, end, {
        clearBlocks: this._shouldClearBlocksAfterError(options),
        seedLookup
      })

      throw error
    }
  }

  async _fetchBlobBlocks(core, rangeDownload, blobBinding, options) {
    const start = blobBinding.blockOffset
    const end = start + blobBinding.blockLength
    const signal = options.signal
    // Before the signal check: a cancel clears the range, and a blob that is
    // already complete has nothing to cancel.
    if (await core.has(start, end)) return
    if (signal && signal.aborted) throw new Error('Download cancelled')

    const { cachedBlocks, totalBlocks } = await this._checkBlobProgress(core, blobBinding)
    const totalBytes = blobBinding.byteLength || 0
    const timeoutMs = options.timeout || 30000
    let downloadedBytes = Math.floor((cachedBlocks * totalBytes) / totalBlocks)
    let timer = null
    let onBlock = null
    let onAbort = null

    try {
      await new Promise((resolve, reject) => {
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
          if (options.onProgress) {
            options.onProgress({
              downloaded: totalBytes ? Math.min(downloadedBytes, totalBytes) : downloadedBytes,
              total: totalBytes,
              cachedBlocks,
              totalBlocks
            })
          }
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
      if (onAbort && signal.removeEventListener) signal.removeEventListener('abort', onAbort)
    }

    // A closing core settles the range without its blocks.
    this._assertOpen()
    if (!(await core.has(start, end))) {
      throw new QvacErrorRegistryClient({
        code: ERR_CODES.BLOB_BLOCKS_MISSING,
        adds: `blocks ${start}-${end - 1}`
      })
    }
  }

  async _streamBlobToFile(blobs, core, blobPointer, filePath, options) {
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

    if (options.onProgress && downloadedBytes > 0) {
      options.onProgress({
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
        const capped = Math.min(downloadedBytes, totalBytes)
        if (options.onProgress) {
          options.onProgress({
            downloaded: capped,
            total: totalBytes,
            cachedBlocks,
            totalBlocks
          })
        }
      }
    }

    core.on('download', progressHandler)

    const rangeDownload = core.download({
      start: blobPointer.blockOffset,
      length: blobPointer.blockLength
    })

    const stream = blobs.createReadStream(blobPointer, {
      wait: true,
      timeout: options.timeout || 30000
    })

    const dir = path.dirname(filePath)
    await fs.promises.mkdir(dir, { recursive: true })

    const writeStream = fs.createWriteStream(filePath)
    const writerClosed = new Promise((resolve) => writeStream.once('close', resolve))

    try {
      await new Promise((resolve, reject) => {
        stream.pipe(writeStream)
        writeStream.on('finish', resolve)
        writeStream.on('error', reject)
        stream.on('error', reject)

        if (options.signal) {
          if (options.signal.aborted) {
            stream.destroy()
            writeStream.destroy()
            reject(new Error('Download cancelled'))
            return
          }
          options.signal.addEventListener(
            'abort',
            () => {
              stream.destroy()
              writeStream.destroy()
              reject(new Error('Download cancelled'))
            },
            { once: true }
          )
        }
      })
    } finally {
      // Callers may release a file lock as soon as this settles.
      stream.destroy()
      writeStream.destroy()
      await writerClosed
      rangeDownload.destroy()
      core.off('download', progressHandler)
    }
  }

  async suspend(opts = {}) {
    this.logger.debug('suspend called')

    if (!this.opened || this.closing) {
      this.logger.debug('Skipping suspend while client is not open or is closing')
      return
    }

    if (this.hyperswarm && !this.hyperswarm.suspended) {
      await this.hyperswarm.suspend(opts)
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
    if (this.hyperswarm && this.hyperswarm.suspended) {
      await this.hyperswarm.resume(opts)
    }

    this.logger.debug('QVACRegistryClient resumed')
  }

  async _close() {
    this.logger.debug('_close called')

    if (this._metadataReady) {
      await this._metadataReady.catch(() => {})
      this._metadataReady = null
    }

    if (this.db) {
      this.logger.debug('Closing database')
      await this.db.close()
      this.db = null
    }

    this._seeds?.clear()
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
      await this.hyperswarm.destroy()
      this.hyperswarm = null
    }

    if (this.corestore) {
      this.logger.debug('Closing corestore')
      await this.corestore.close()
      this.corestore = null
    }

    if (this._tempStorage) {
      this.logger.debug('Removing temp storage', { storage: this._tempStorage })
      try {
        await fs.promises.rm(this._tempStorage, { recursive: true, force: true })
      } catch (e) {
        this.logger.warn('Failed to remove temp storage', { error: e.message })
      }
      this._tempStorage = null
    }

    this.logger.debug('QVACRegistryClient closed')
  }
}

module.exports = QVACRegistryClient

'use strict'

const IdEnc = require('hypercore-id-encoding')
const crypto = require('hypercore-crypto')
const b4a = require('b4a')
const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')
const { rangesOverlap } = require('./blob-range')
const { joinTopic } = require('./swarm')

// Seeders announce a blob here and never on the core's own topic: a core holds
// many blobs, and seeders of the others would fill a downloader's connections.
// Changing the namespace or the encoding hides seeders from older clients.
const SEED_TOPIC_NAMESPACE = b4a.from('qvac-registry-blob-seed')

function noop() {}

function seedTopic(discoveryKey, blockOffset, blockLength) {
  const range = b4a.from(`${blockOffset}:${blockLength}`)
  return crypto.hash([SEED_TOPIC_NAMESPACE, discoveryKey, range])
}

function blobSeededError() {
  return new QvacErrorRegistryClient({
    code: ERR_CODES.BLOB_SEEDED,
    adds: 'unseedBlob stops serving it and clears its blocks.'
  })
}

function seedOverlapError() {
  return new QvacErrorRegistryClient({
    code: ERR_CODES.INVALID_BLOB_BINDING,
    adds: 'the block range overlaps a seeded blob'
  })
}

function blocksMissingError(start, end) {
  return new QvacErrorRegistryClient({
    code: ERR_CODES.BLOB_BLOCKS_MISSING,
    adds: `blocks ${start}-${end - 1}`
  })
}

// Seeds are keyed by core and offset; another length would name another topic and range.
function assertSeededRange(seed, end) {
  if (seed.end === end) return
  throw new QvacErrorRegistryClient({
    code: ERR_CODES.INVALID_BLOB_BINDING,
    adds: 'blockLength does not match the seeded blob'
  })
}

// The blobs a client announces and serves: which are seeded, whether they are
// announced, and how much of each has been sent.
class Seeding {
  constructor(client) {
    this._client = client
    this.seeds = new Map()
    this.paused = false
    this._switch = Promise.resolve()
    this._settled = Promise.resolve()
  }

  get serving() {
    return !this.paused && this.seeds.size > 0
  }

  // Nothing leaves the store unless a blob is served, whichever peers are connected.
  _updateUploadGate() {
    if (this.serving) this._client._uploadGate.open()
    else this._client._uploadGate.close()
  }

  // By range, not by id: a binding with another offset can still reach into a seeded blob.
  overlaps(coreKey, start, end) {
    if (this.seeds.size === 0) return false
    const prefix = `${IdEnc.normalize(coreKey)}:`
    for (const [id, seed] of this.seeds) {
      if (id.startsWith(prefix) && rangesOverlap(start, end, seed.start, seed.end)) return true
    }
    return false
  }

  list() {
    const seeded = []
    for (const seed of this.seeds.values()) {
      seeded.push({ ...seed.blobBinding, uploadedBytes: seed.uploadedBytes })
    }
    return seeded
  }

  // Checks and registers the blob, and returns its seed. The announcement is
  // awaited apart, so that whatever is queued behind this never waits for the DHT.
  async seed(blobBinding, { key, id, start, end }) {
    const client = this._client
    await client.ready()
    client._assertOpen()
    const seeded = this.seeds.get(id)
    if (seeded) {
      assertSeededRange(seeded, end)
      return seeded
    }

    const core = client.corestore.get({ key })
    try {
      await core.ready()
      // A clear that began during the check may have removed blocks it reported.
      let stored = false
      do {
        await Promise.all(client._overlappingClears(key, start, end))
        stored = await core.has(start, end)
      } while (client._overlappingClears(key, start, end).length > 0)

      // No await between the last clear check and the registration, not even of a
      // helper: a clear starting in between would remove the blocks just checked.
      if (!stored) throw blocksMissingError(start, end)
      client._assertOpen()
      return this._register(blobBinding, core, { key, id, start, end })
    } catch (err) {
      // Read before the cleanup: a close that starts during it did not cause this failure.
      const error = client._closedOr(err)
      await core.close().catch(noop)
      throw error
    }
  }

  async announced(seed, { id }) {
    const client = this._client
    try {
      if (seed.discovery) await seed.discovery.flushed()
      client._assertOpen()
    } catch (err) {
      // The teardown drops the seeds once the store closed; without its seed, a
      // download release still running until then would clear the blob's blocks.
      if (client.closing) throw client._closedOr(err)
      // A caller told the seed failed must not be left serving it.
      if (this.seeds.get(id) === seed) {
        this.seeds.delete(id)
        this._updateUploadGate()
        client._seedPeers.dropInboundIfIdle()
        client._seedPeers.dropSeedersIfIdle()
      }
      await this._unannounce(seed)
      await seed.core.close().catch(noop)
      throw err
    }
  }

  _register(blobBinding, core, { key, id, start, end }) {
    // Two seeds sharing blocks could not be unseeded and cleared one by one.
    if (this.overlaps(key, start, end)) throw seedOverlapError()

    const seed = {
      topic: seedTopic(core.discoveryKey, start, end - start),
      discovery: null,
      core,
      start,
      end,
      uploadedBytes: 0,
      blobBinding: { ...blobBinding, coreKey: IdEnc.normalize(key) }
    }
    if (!this.paused) this._announce(seed)
    this._countUploads(seed)
    this.seeds.set(id, seed)
    this._updateUploadGate()
    this._client.logger.info('Seeding blob', {
      discoveryKey: IdEnc.normalize(core.discoveryKey),
      start,
      end
    })
    return seed
  }

  _announce(seed) {
    seed.discovery = joinTopic(this._client.hyperswarm, seed.topic, { server: true, client: false })
  }

  async _unannounce(seed) {
    const discovery = seed.discovery
    seed.discovery = null
    if (discovery) await discovery.destroy().catch(noop)
  }

  // Hypercore reports every block sent on each session of the core; a core
  // holds many blobs, so only the blocks of this seed's range are its uploads.
  _countUploads(seed) {
    const client = this._client
    seed.core.on('upload', (index, byteLength) => {
      if (index < seed.start || index >= seed.end) return
      seed.uploadedBytes += byteLength
      // A listener that throws would otherwise throw inside hypercore's replication.
      try {
        client.emit('upload', {
          blobBinding: { ...seed.blobBinding },
          bytes: byteLength,
          uploadedBytes: seed.uploadedBytes
        })
      } catch (err) {
        client.logger.warn('An upload listener threw', { error: err?.message })
      }
    })
  }

  // Stops announcing and serving the blob; its blocks are the caller's to clear.
  // `unannounced` settles once the DHT was told, which clearing need not wait for.
  async unseed({ id, start, end }) {
    const seed = this.seeds.get(id)
    if (!seed) return { unannounced: null }
    assertSeededRange(seed, end)
    this.seeds.delete(id)
    this._updateUploadGate()
    this._client.logger.info('Stopped seeding blob', {
      discoveryKey: IdEnc.normalize(seed.core.discoveryKey),
      start,
      end
    })
    this._client._seedPeers.dropInboundIfIdle()
    this._client._seedPeers.dropSeedersIfIdle()
    const unannounced = this._unannounce(seed)
    await seed.core.close().catch(noop)
    return { unannounced }
  }

  // Switches apply in call order, so the later call wins. Only the switch is
  // queued, not its DHT work: a pause must not wait for a resume still announcing.
  switchTo(paused) {
    const applied = this._switch.then(() => this._apply(paused))
    this._switch = applied.catch(noop)
    return applied.then((switched) => switched.settled)
  }

  // Resolves once the switch is in effect; `settled` follows its announcements.
  async _apply(paused) {
    const client = this._client
    await client.ready()
    client._assertOpen()
    // A repeated call waits for the announcements of the one that switched.
    if (this.paused === paused) return { settled: this._settled }
    this.paused = paused
    this._updateUploadGate()
    const seeds = [...this.seeds.values()]
    client.logger.info(paused ? 'Paused seeding' : 'Resumed seeding', { blobs: seeds.length })

    const settled = paused ? this._stopServing(seeds) : this._startServing(seeds)
    // Each caller gets the failure from its own promise.
    settled.catch(noop)
    this._settled = settled
    return { settled }
  }

  _stopServing(seeds) {
    this._client._seedPeers.dropInboundIfIdle()
    this._client._seedPeers.dropSeedersIfIdle()
    return Promise.all(seeds.map((seed) => this._unannounce(seed))).then(noop)
  }

  _startServing(seeds) {
    for (const seed of seeds) {
      if (!seed.discovery) this._announce(seed)
    }
    return this._announced(seeds)
  }

  async _announced(seeds) {
    try {
      await Promise.all(seeds.map((seed) => (seed.discovery ? seed.discovery.flushed() : null)))
    } catch (err) {
      throw this._client._closedOr(err)
    }
    this._client._assertOpen()
  }

  clear() {
    this.seeds.clear()
  }
}

module.exports = { Seeding, seedTopic, blobSeededError, seedOverlapError, blocksMissingError }

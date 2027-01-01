'use strict'

const b4a = require('b4a')
const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')
const { joinTopic, reservePeerSlot, forgetQueuedPeers } = require('./swarm')
const { seedTopic } = require('./seeding')

const DEFAULT_MAX_SEED_PEERS = 32

function noop() {}

function invalidOption(adds) {
  return new QvacErrorRegistryClient({ code: ERR_CODES.INVALID_OPTIONS, adds })
}

function topicsOf(peerInfo) {
  return (peerInfo && peerInfo.topics) || []
}

// The connections seeding adds to a client: the peers it serves, which dialled
// in, and the seeders it dials for its own downloads.
class SeedPeers {
  constructor(client, opts = {}) {
    const maxSeedPeers = opts.maxSeedPeers ?? DEFAULT_MAX_SEED_PEERS
    if (!Number.isInteger(maxSeedPeers) || maxSeedPeers < 1) {
      throw invalidOption('maxSeedPeers must be a positive integer')
    }
    const lookupSeeders = opts.lookupSeeders ?? true
    if (typeof lookupSeeders !== 'boolean') throw invalidOption('lookupSeeders must be a boolean')

    this._client = client
    this._maxSeedPeers = maxSeedPeers
    this._lookupSeeders = lookupSeeders
    this.inbound = new Map()
    this.seeders = new Map()
    this.lookups = new Set()
    this.topics = new Set()
  }

  // False when the connection was closed instead of kept.
  admit(conn, peerInfo) {
    return conn.isInitiator ? this._keepSeeder(conn, peerInfo) : this._acceptInbound(conn, peerInfo)
  }

  lookup(core, blobBinding) {
    if (!this._lookupSeeders) return null
    const topic = seedTopic(core.discoveryKey, blobBinding.blockOffset, blobBinding.blockLength)
    const lookup =
      joinTopic(this._client.hyperswarm, topic, { client: true, server: false }) || null
    if (lookup) {
      this.lookups.add(lookup)
      this.topics.add(b4a.toString(topic, 'hex'))
    }
    return lookup
  }

  release(lookup) {
    lookup.destroy().catch(noop)
    this.lookups.delete(lookup)
    this.dropInboundIfIdle()
    this.dropSeedersIfIdle()
  }

  // A connection to a seeder takes one of its peer slots, so it is closed once
  // the downloads that needed it have released. Hyperswarm can finish dialling
  // a seeder after that, so a seeder is recognised by every topic ever looked
  // up. A peer also found on a core's own topic serves the registry and stays.
  // A seeder that fetches from this client over the same connection dials again.
  _keepSeeder(conn, peerInfo) {
    if (!this._isSeeder(peerInfo)) return true
    if (!this._isWanted(peerInfo)) {
      this._closeSeeder(conn, peerInfo)
      return false
    }
    // An earlier drop turned redialling off for this peer.
    peerInfo.reconnect(true)
    this.seeders.set(conn, peerInfo)
    conn.once('close', () => this.seeders.delete(conn))
    return true
  }

  // Hyperswarm redials a closed peer while one of its topics is joined, and a
  // blob this client seeds keeps its topic joined after a download of it released.
  _closeSeeder(conn, peerInfo) {
    peerInfo.reconnect(false)
    conn.destroy()
  }

  _isSeeder(peerInfo) {
    const topics = topicsOf(peerInfo)
    if (topics.length === 0) return false
    return topics.every((topic) => this.topics.has(b4a.toString(topic, 'hex')))
  }

  _isWanted(peerInfo) {
    return this._lookupsThatFound(peerInfo).length > 0
  }

  // False for a seeder no running download needs any more.
  shouldRedial(peerInfo) {
    return !this._isSeeder(peerInfo) || this._isWanted(peerInfo)
  }

  // A connected seeder that no running download found stays only while this
  // client serves, as it may be fetching over the connection.
  _keepsConnected(peerInfo) {
    if (this.lookups.size === 0) return false
    return this._client._seeding.serving || this._isWanted(peerInfo)
  }

  dropSeedersIfIdle() {
    // Before the connections close: each freed slot would go to a queued seeder.
    forgetQueuedPeers(this._client.hyperswarm, (peerInfo) => !this.shouldRedial(peerInfo))
    for (const [conn, peerInfo] of this.seeders) {
      if (this._keepsConnected(peerInfo)) continue
      this.seeders.delete(conn)
      // Found on a core's own topic since it connected: it serves the registry and stays.
      if (this._isSeeder(peerInfo)) this._closeSeeder(conn, peerInfo)
    }
  }

  // Peers dial in only while a blob is announced; a peer acting on a stale
  // announcement after the last unseed is turned away.
  _acceptInbound(conn, peerInfo) {
    if (!this._client._seeding.serving || this.inbound.size >= this._maxSeedPeers) {
      conn.destroy()
      return false
    }
    this.inbound.set(conn, peerInfo)
    // A served peer must not use up a connection the device needs for its own downloads.
    const releaseSlot = reservePeerSlot(this._client.hyperswarm)
    // Ahead of hyperswarm's own close handler, which dials a queued peer into
    // any free slot: the reserved one must be gone by then.
    conn.prependOnceListener('close', () => {
      releaseSlot()
      this.inbound.delete(conn)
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
    const topics = topicsOf(peerInfo)
    if (topics.length === 0 || this.lookups.size === 0) return []
    const found = new Set(topics.map((topic) => b4a.toString(topic, 'hex')))
    const lookups = []
    for (const lookup of this.lookups) {
      if (lookup.topic && found.has(b4a.toString(lookup.topic, 'hex'))) lookups.push(lookup)
    }
    return lookups
  }

  // A connected peer could keep fetching from a store that announces nothing.
  // Hyperswarm keeps one connection per peer, so a peer that dialled in may be
  // the source of a running download: the drop waits for downloads to release.
  // A pause has to stop uploads at once, so it keeps only the peers that a
  // running download found as seeders.
  dropInboundIfIdle() {
    const seeding = this._client._seeding
    if (seeding.serving) return
    const downloading = this.lookups.size > 0
    for (const [conn, peerInfo] of this.inbound) {
      if (downloading && !seeding.paused) continue
      if (downloading && this._lookupsThatFound(peerInfo).length > 0) continue
      this.inbound.delete(conn)
      conn.destroy()
    }
  }

  clear() {
    this.lookups.clear()
    this.topics.clear()
    this.seeders.clear()
    this.inbound.clear()
  }
}

module.exports = { SeedPeers, DEFAULT_MAX_SEED_PEERS }

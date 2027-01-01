'use strict'

const Hyperswarm = require('hyperswarm')
const HyperDHT = require('hyperdht')
const b4a = require('b4a')
const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')

// Hyperswarm's defaults open 500+ UDP NAT mappings within seconds, enough to
// exhaust a phone hotspot's NAT table. Blob cores are not announced, so
// maxPeers must exceed the registry-topic peers that lack a blob.
const DEFAULT_SWARM_OPTS = Object.freeze({ maxPeers: 8, maxParallel: 3, dhtConcurrency: 3 })

function resolveSwarmOpts(swarm) {
  const resolved = { ...DEFAULT_SWARM_OPTS }
  if (swarm === undefined || swarm === null) return resolved
  if (typeof swarm !== 'object' || Array.isArray(swarm)) {
    throw invalidSwarmOptions(`swarm must be an object, got ${describe(swarm)}`)
  }
  for (const name of Object.keys(swarm)) {
    if (swarm[name] !== undefined && !Object.hasOwn(DEFAULT_SWARM_OPTS, name)) {
      throw invalidSwarmOptions(`unknown swarm option ${name}`)
    }
  }

  for (const name of Object.keys(DEFAULT_SWARM_OPTS)) {
    const value = swarm[name]
    if (value === undefined) continue
    if (!Number.isInteger(value) || value < 1) {
      throw invalidSwarmOptions(`swarm.${name} must be a positive integer, got ${describe(value)}`)
    }
    resolved[name] = value
  }
  return resolved
}

function describe(value) {
  try {
    return String(value)
  } catch {
    return typeof value
  }
}

function invalidSwarmOptions(adds) {
  return new QvacErrorRegistryClient({ code: ERR_CODES.INVALID_SWARM_OPTIONS, adds })
}

// Hyperswarm dials a peer whose retry backoff ran out even when its topics were
// left meanwhile, so the owner is asked at that moment.
class RegistrySwarm extends Hyperswarm {
  _requeue(batch) {
    if (this.suspended || !this.shouldRedial) return super._requeue(batch)
    const redialled = []
    for (const peerInfo of batch) {
      if (this.shouldRedial(peerInfo)) {
        redialled.push(peerInfo)
        continue
      }
      peerInfo.waiting = false
      this._maybeDeletePeer(peerInfo)
    }
    super._requeue(redialled)
  }
}

function createSwarm({ maxPeers, maxParallel, dhtConcurrency }, dhtOpts = {}) {
  return new RegistrySwarm({
    maxPeers,
    maxParallel,
    dht: new HyperDHT({ ...dhtOpts, concurrency: dhtConcurrency })
  })
}

// Hyperswarm's own default, the most a lift raises the cap to.
const LIFTED_MAX_PEERS = 64

const lifts = new WeakMap()
// Slots reserved for the peers a swarm serves, on top of its configured cap.
const served = new WeakMap()

// Lifts the peer cap to the peers already found, while a download that got none
// of its blob from the connected ones runs. The returned release restores the
// cap once the last such download ends; null when the cap holds no peer back.
function liftPeerCap(swarm) {
  if (!swarm || swarm.destroyed) return null
  let lift = lifts.get(swarm)
  // A later stall re-lifts too: peers found since the first lift would stay held back.
  const holding = isHoldingPeersBack(swarm)
  if (!lift) {
    if (!holding) return null
    lift = { holders: 0, maxPeers: swarm.maxPeers }
    lifts.set(swarm, lift)
  }
  if (holding) {
    swarm.maxPeers = Math.max(swarm.maxPeers, Math.min(swarm.peers.size, liftCeiling(swarm)))
    // No public method drains the connect queue; without it they connect on the next swarm event.
    if (typeof swarm._attemptClientConnections === 'function') swarm._attemptClientConnections()
  }
  lift.holders++
  let released = false
  function release() {
    if (released) return
    released = true
    lift.holders--
    if (lift.holders > 0) return
    lifts.delete(swarm)
    swarm.maxPeers = lift.maxPeers
  }
  return release
}

// Hyperswarm counts the peers that dialled in against maxPeers too. Raising the
// cap by one per served peer keeps it a cap on the peers this client dials.
function reservePeerSlot(swarm) {
  if (!swarm || swarm.destroyed) return noop
  adjustPeerCap(swarm, 1)
  let released = false
  return function release() {
    if (released) return
    released = true
    adjustPeerCap(swarm, -1)
  }
}

function adjustPeerCap(swarm, by) {
  swarm.maxPeers += by
  served.set(swarm, (served.get(swarm) || 0) + by)
  // The cap a lift restores moves with it.
  const lift = lifts.get(swarm)
  if (lift) lift.maxPeers += by
}

// Served peers have slots of their own, so they do not count towards the most a lift dials.
function liftCeiling(swarm) {
  return LIFTED_MAX_PEERS + (served.get(swarm) || 0)
}

// Hyperswarm keeps dialling the peers it queued for a topic after the topic is
// left, as slots free up. `shouldForget` picks the peers no work needs any more.
function forgetQueuedPeers(swarm, shouldForget) {
  if (!swarm || !swarm.peers) return
  const queue = swarm._queue
  if (!queue || typeof queue.has !== 'function' || typeof queue.remove !== 'function') return
  for (const peer of [...swarm.peers.values()]) {
    if (!peer || !peer.queued || !queue.has(peer) || !shouldForget(peer)) continue
    queue.remove(peer)
    peer.queued = false
    // A pending flush counts the peer until its dial settles.
    if (typeof swarm._flushMaybe === 'function') swarm._flushMaybe(peer)
    if (typeof swarm._maybeDeletePeer === 'function') swarm._maybeDeletePeer(peer)
  }
}

function noop() {}

// Hyperswarm makes a topic joined again wait for its earlier leave. Offline that
// leave rejects, and every later refresh of the new join would fail with it.
function joinTopic(swarm, topic, opts) {
  const left = swarm._discovery?.get(b4a.toString(topic, 'hex'))
  if (left && left.destroying) left.destroying = left.destroying.catch(noop)
  return swarm.join(topic, opts)
}

function isHoldingPeersBack(swarm) {
  if (swarm.suspended || swarm.maxPeers >= liftCeiling(swarm)) return false
  // Dead connections still count against the cap until they time out.
  if (swarm.dht && swarm.dht.online === false) return false
  // Hyperswarm counts connects still in flight against the cap.
  const busy = swarm.connections.size + (swarm.connecting || 0)
  return busy >= swarm.maxPeers && hasQueuedPeer(swarm)
}

// Only queued peers wait on the cap; banned peers and those backing off a
// failed connect would not connect if it were lifted.
function hasQueuedPeer(swarm) {
  if (swarm._queue && swarm._queue.length === 0) return false
  for (const peer of swarm.peers.values()) {
    if (peer && peer.queued) return true
  }
  return false
}

// Hyperswarm's suspend() drops its queue but leaves those peers flagged, so they are never queued again.
// Remove once a release ships https://github.com/holepunchto/hyperswarm/pull/238.
function forgetSuspendedQueue(swarm) {
  if (!swarm || !swarm.peers) return
  const inQueue = queuedPeers(swarm._queue)
  if (!inQueue) return
  for (const peer of swarm.peers.values()) {
    if (peer && peer.queued && !inQueue.has(peer)) peer.queued = false
  }
}

function queuedPeers(queue) {
  if (!queue || queue.length === 0) return new Set()
  // Not the iterator: it follows each peer's current priority, which a rediscovery can change.
  if (Array.isArray(queue.priorities)) return new Set(queue.priorities.flat())
  if (typeof queue[Symbol.iterator] === 'function') return new Set(queue)
  return null
}

module.exports = {
  DEFAULT_SWARM_OPTS,
  LIFTED_MAX_PEERS,
  resolveSwarmOpts,
  createSwarm,
  joinTopic,
  liftPeerCap,
  reservePeerSlot,
  forgetQueuedPeers,
  forgetSuspendedQueue
}

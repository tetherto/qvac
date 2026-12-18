'use strict'

const Hyperswarm = require('hyperswarm')
const HyperDHT = require('hyperdht')
const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')

// Hyperswarm's defaults open 500+ UDP NAT mappings within seconds, enough to
// exhaust a phone hotspot's NAT table. Blob cores are not announced, so
// maxPeers must exceed the registry-topic peers that lack a blob.
const DEFAULT_SWARM_OPTS = Object.freeze({ maxPeers: 8, maxParallel: 3, dhtConcurrency: 3 })

function resolveSwarmOpts(swarm) {
  const resolved = { ...DEFAULT_SWARM_OPTS }
  if (swarm === undefined || swarm === null) return resolved
  if (typeof swarm !== 'object' || Array.isArray(swarm)) {
    throw invalidSwarmOptions(`swarm must be an object, got ${String(swarm)}`)
  }

  for (const name of Object.keys(DEFAULT_SWARM_OPTS)) {
    const value = swarm[name]
    if (value === undefined) continue
    if (!Number.isInteger(value) || value < 1) {
      throw invalidSwarmOptions(`swarm.${name} must be a positive integer, got ${String(value)}`)
    }
    resolved[name] = value
  }
  return resolved
}

function invalidSwarmOptions(adds) {
  return new QvacErrorRegistryClient({ code: ERR_CODES.INVALID_SWARM_OPTIONS, adds })
}

function createSwarm({ maxPeers, maxParallel, dhtConcurrency }, dhtOpts = {}) {
  return new Hyperswarm({
    maxPeers,
    maxParallel,
    dht: new HyperDHT({ ...dhtOpts, concurrency: dhtConcurrency })
  })
}

// Hyperswarm's own default, the most a lift raises the cap to.
const LIFTED_MAX_PEERS = 64

const lifts = new WeakMap()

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
    swarm.maxPeers = Math.max(swarm.maxPeers, Math.min(swarm.peers.size, LIFTED_MAX_PEERS))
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

function isHoldingPeersBack(swarm) {
  if (swarm.suspended || swarm.maxPeers >= LIFTED_MAX_PEERS) return false
  // Dead connections still count against the cap until they time out.
  if (swarm.dht && swarm.dht.online === false) return false
  // Hyperswarm counts connects still in flight against the cap.
  const busy = swarm.connections.size + (swarm.connecting || 0)
  return busy >= swarm.maxPeers && hasQueuedPeer(swarm)
}

// Only queued peers wait on the cap; banned peers and those backing off a
// failed connect would not connect if it were lifted.
function hasQueuedPeer(swarm) {
  // suspend() empties the queue but leaves its peers flagged as queued.
  if (swarm._queue && swarm._queue.length === 0) return false
  for (const peer of swarm.peers.values()) {
    if (peer && peer.queued) return true
  }
  return false
}

module.exports = {
  DEFAULT_SWARM_OPTS,
  LIFTED_MAX_PEERS,
  resolveSwarmOpts,
  createSwarm,
  liftPeerCap
}

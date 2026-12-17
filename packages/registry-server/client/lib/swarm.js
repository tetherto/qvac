'use strict'

const Hyperswarm = require('hyperswarm')
const HyperDHT = require('hyperdht')

// The registry has a handful of seeders. Hyperswarm's defaults (64 peers, 3
// connects and 10 DHT queries in flight) open 500+ UDP NAT mappings within
// seconds of joining, enough to exhaust a phone hotspot's NAT table.
// Blob cores are not announced, so blob data only comes from peers already
// connected on the registry topic: maxPeers must exceed the number of those
// peers that lack a blob, or a download can find no one to fetch it from.
const DEFAULT_SWARM_OPTS = Object.freeze({ maxPeers: 4, maxParallel: 2, dhtConcurrency: 3 })

function resolveSwarmOpts(swarm) {
  const resolved = { ...DEFAULT_SWARM_OPTS }
  if (swarm === undefined || swarm === null) return resolved
  if (typeof swarm !== 'object' || Array.isArray(swarm)) throw new Error(`Invalid swarm: ${swarm}`)

  for (const name of Object.keys(DEFAULT_SWARM_OPTS)) {
    const value = swarm[name]
    if (value === undefined) continue
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`Invalid swarm.${name}: ${value}`)
    }
    resolved[name] = value
  }
  return resolved
}

function createSwarm({ maxPeers, maxParallel, dhtConcurrency }) {
  return new Hyperswarm({
    maxPeers,
    maxParallel,
    dht: new HyperDHT({ concurrency: dhtConcurrency })
  })
}

// Hyperswarm's own default.
const WIDENED_MAX_PEERS = 64

// Lifts the peer cap once a download times out, in case every connected peer
// lacks the blob, and connects the peers the cap held back. A timeout while
// suspended or below the cap (backgrounded app, dropped network) is not the
// cap's doing, so it leaves the cap in place.
function widenSwarm(swarm) {
  if (!swarm || swarm.suspended || swarm.maxPeers >= WIDENED_MAX_PEERS) return false
  if (!swarm.connections) return false
  // Hyperswarm counts connects still in flight against the cap.
  if (swarm.connections.size + (swarm.connecting || 0) < swarm.maxPeers) return false
  swarm.maxPeers = WIDENED_MAX_PEERS
  // Held-back peers wait in Hyperswarm's connect queue, which it drains only on
  // its own events; no public method drains it.
  swarm._attemptClientConnections()
  return true
}

module.exports = {
  DEFAULT_SWARM_OPTS,
  WIDENED_MAX_PEERS,
  resolveSwarmOpts,
  createSwarm,
  widenSwarm
}

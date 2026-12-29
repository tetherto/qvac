'use strict'

const test = require('brittle')
const tmp = require('test-tmp')

// Runs the real _open up to the swarm; the registry metadata sync is skipped,
// and the DHT has no bootstrap nodes so the tests stay off the network.
function makeClient(storage, opts = {}) {
  const QVACRegistryClient = require('../../lib/client')
  const { createSwarm } = require('../../lib/swarm')
  class SwarmOnlyClient extends QVACRegistryClient {
    _createSwarm() {
      return createSwarm(this._swarmOpts, { bootstrap: [] })
    }

    // lunte-disable-next-line require-await
    async _connectMetadataCore() {}
  }
  return new SwarmOnlyClient({ logger: { enabled: false }, storage, ...opts })
}

test('swarm opens with conservative connection limits by default', async (t) => {
  const client = makeClient(await tmp(t))
  t.teardown(() => client.close())
  await client.ready()

  t.is(client.hyperswarm.maxPeers, 8)
  t.is(client.hyperswarm.maxParallel, 3)
  t.is(client.hyperswarm.dht.concurrency, 3)
})

test('swarm limits can be overridden one at a time', async (t) => {
  const client = makeClient(await tmp(t), { swarm: { maxPeers: 16, maxParallel: undefined } })
  t.teardown(() => client.close())
  await client.ready()

  t.is(client.hyperswarm.maxPeers, 16)
  t.is(client.hyperswarm.maxParallel, 3, 'the others keep their defaults')
  t.is(client.hyperswarm.dht.concurrency, 3)
})

// The maxParallel default equals Hyperswarm's, so only a custom value shows it is passed on.
test('custom swarm limits reach Hyperswarm', async (t) => {
  const client = makeClient(await tmp(t), {
    swarm: { maxPeers: 16, maxParallel: 5, dhtConcurrency: 4 }
  })
  t.teardown(() => client.close())
  await client.ready()

  t.is(client.hyperswarm.maxPeers, 16)
  t.is(client.hyperswarm.maxParallel, 5)
  t.is(client.hyperswarm.dht.concurrency, 4)
})

test('closing the client destroys the DHT it created', async (t) => {
  const client = makeClient(await tmp(t))
  await client.ready()
  const dht = client.hyperswarm.dht
  await client.close()

  t.ok(dht.destroyed)
})

test('invalid swarm limits are rejected with INVALID_SWARM_OPTIONS', async (t) => {
  const { ERR_CODES } = require('../../utils/error')
  const storage = await tmp(t)
  for (const swarm of [
    { maxPeers: 0 },
    { maxParallel: -1 },
    { dhtConcurrency: 1.5 },
    { maxPeers: '8' },
    5,
    [4],
    { maxpeers: 16 },
    { concurrency: 4 },
    { maxPeers: Object.create(null) }
  ]) {
    let code = null
    try {
      makeClient(storage, { swarm })
    } catch (err) {
      code = err.code
    }
    t.is(code, ERR_CODES.INVALID_SWARM_OPTIONS, JSON.stringify(swarm))
  }
})

function cappedSwarm(overrides = {}) {
  return {
    maxPeers: 4,
    suspended: false,
    connections: new Set([1, 2, 3, 4]),
    peers: new Map([1, 2, 3, 4, 5, 6, 7].map((n) => [n, { queued: n > 4 }])),
    drains: 0,
    _attemptClientConnections() {
      this.drains++
    },
    ...overrides
  }
}

test('liftPeerCap lifts the cap until released and connects the held-back peers', (t) => {
  const { liftPeerCap } = require('../../lib/swarm')
  const swarm = cappedSwarm()

  const release = liftPeerCap(swarm)
  t.ok(release)
  t.is(swarm.maxPeers, 7, 'to the peers found')
  t.is(swarm.drains, 1)

  release()
  t.is(swarm.maxPeers, 4, 'restored once the download ends')
  release()
  t.is(swarm.maxPeers, 4, 'a second release does nothing')
})

test('liftPeerCap restores the cap after the last of several lifts', (t) => {
  const { liftPeerCap } = require('../../lib/swarm')
  const swarm = cappedSwarm()

  const first = liftPeerCap(swarm)
  const second = liftPeerCap(swarm)
  t.is(swarm.drains, 1, 'a download stalled during a lift joins it')

  first()
  t.is(swarm.maxPeers, 7, 'still lifted while the other runs')
  second()
  t.is(swarm.maxPeers, 4)
})

test('liftPeerCap raises a held lift to peers found since, then restores the original cap', (t) => {
  const { liftPeerCap } = require('../../lib/swarm')
  const swarm = cappedSwarm()

  const first = liftPeerCap(swarm)
  t.is(swarm.maxPeers, 7)
  swarm.connections = new Set([1, 2, 3, 4, 5, 6, 7])
  swarm.peers = new Map([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, { queued: n > 7 }]))

  const second = liftPeerCap(swarm)
  t.is(swarm.maxPeers, 9, 'to the peers found now')
  t.is(swarm.drains, 2)

  first()
  second()
  t.is(swarm.maxPeers, 4)
})

test('liftPeerCap keeps the cap when the cap does not hold peers back', (t) => {
  const { liftPeerCap } = require('../../lib/swarm')
  const cases = {
    'below the cap': { connections: new Set([1]) },
    suspended: { suspended: true },
    offline: { dht: { online: false } },
    'every known peer connected': { peers: new Map([1, 2, 3, 4].map((n) => [n, {}])) },
    'unconnected peers backing off, none queued': {
      peers: new Map([1, 2, 3, 4, 5, 6].map((n) => [n, { waiting: n > 4 }]))
    },
    'peers left flagged as queued by a suspend': { _queue: { length: 0 } },
    destroyed: { destroyed: true },
    'cap already at Hyperswarm default': { maxPeers: 64 }
  }
  for (const [name, overrides] of Object.entries(cases)) {
    const swarm = cappedSwarm(overrides)
    const before = swarm.maxPeers
    t.is(liftPeerCap(swarm), null, name)
    t.is(swarm.maxPeers, before)
    t.is(swarm.drains, 0)
  }
  t.is(liftPeerCap(null), null)
})

test('liftPeerCap never lifts past the Hyperswarm default', (t) => {
  const { liftPeerCap, LIFTED_MAX_PEERS } = require('../../lib/swarm')
  const many = new Map(Array.from({ length: 100 }, (_, n) => [n, { queued: n >= 4 }]))
  const swarm = cappedSwarm({ peers: many })

  t.ok(liftPeerCap(swarm))
  t.is(swarm.maxPeers, LIFTED_MAX_PEERS)
})

test('liftPeerCap counts connects in flight against the cap', (t) => {
  const { liftPeerCap } = require('../../lib/swarm')
  const swarm = cappedSwarm({ connecting: 2, connections: new Set([1, 2]) })

  t.ok(liftPeerCap(swarm))
  t.is(swarm.maxPeers, 7, 'to the peers found')
})

test('liftPeerCap works on a Hyperswarm without the private drain', (t) => {
  const { liftPeerCap } = require('../../lib/swarm')
  const swarm = cappedSwarm({ _attemptClientConnections: undefined })

  t.ok(liftPeerCap(swarm))
  t.is(swarm.maxPeers, 7, 'to the peers found')
})

// The cap lift reads these Hyperswarm internals; a rename would quietly stop it.
test('the Hyperswarm in use still has the internals the cap lift reads', async (t) => {
  const client = makeClient(await tmp(t))
  t.teardown(() => client.close())
  await client.ready()
  const swarm = client.hyperswarm

  t.is(typeof swarm.connecting, 'number', 'connecting')
  t.is(typeof swarm._queue.length, 'number', '_queue.length')
  t.is(typeof swarm._attemptClientConnections, 'function', '_attemptClientConnections')
  t.is(typeof swarm._upsertPeer(Buffer.alloc(32, 1), null).queued, 'boolean', 'peer.queued')
})

test('an unknown swarm key left undefined is ignored', async (t) => {
  const client = makeClient(await tmp(t), { swarm: { maxPeers: 16, firewall: undefined } })
  t.teardown(() => client.close())
  await client.ready()
  t.is(client.hyperswarm.maxPeers, 16)
})

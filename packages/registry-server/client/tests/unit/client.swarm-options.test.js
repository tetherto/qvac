'use strict'

const test = require('brittle')
const tmp = require('test-tmp')

// Runs the real _open up to the swarm; the registry metadata sync is skipped.
function makeClient(storage, opts = {}) {
  const QVACRegistryClient = require('../../lib/client')
  class SwarmOnlyClient extends QVACRegistryClient {
    // lunte-disable-next-line require-await
    async _connectMetadataCore() {}
  }
  return new SwarmOnlyClient({ logger: { enabled: false }, storage, ...opts })
}

test('swarm opens with conservative connection limits by default', async (t) => {
  const client = makeClient(await tmp(t))
  t.teardown(() => client.close())
  await client.ready()

  t.is(client.hyperswarm.maxPeers, 4)
  t.is(client.hyperswarm.maxParallel, 2)
  t.is(client.hyperswarm.dht.concurrency, 3)
})

test('swarm limits can be overridden one at a time', async (t) => {
  const client = makeClient(await tmp(t), { swarm: { maxPeers: 16, maxParallel: undefined } })
  t.teardown(() => client.close())
  await client.ready()

  t.is(client.hyperswarm.maxPeers, 16)
  t.is(client.hyperswarm.maxParallel, 2, 'the others keep their defaults')
  t.is(client.hyperswarm.dht.concurrency, 3)
})

test('closing the client destroys the DHT it created', async (t) => {
  const client = makeClient(await tmp(t))
  await client.ready()
  const dht = client.hyperswarm.dht
  await client.close()

  t.ok(dht.destroyed)
})

test('invalid swarm limits are rejected', async (t) => {
  const storage = await tmp(t)
  for (const swarm of [
    { maxPeers: 0 },
    { maxParallel: -1 },
    { dhtConcurrency: 1.5 },
    { maxPeers: '8' },
    [4]
  ]) {
    t.exception(() => makeClient(storage, { swarm }), /Invalid swarm[.:]/, JSON.stringify(swarm))
  }
})

test('widenSwarm lifts the cap once and drains the connect queue', (t) => {
  const { widenSwarm, WIDENED_MAX_PEERS } = require('../../lib/swarm')
  let drains = 0
  const swarm = {
    maxPeers: 4,
    connections: new Set([1, 2, 3, 4]),
    _attemptClientConnections() {
      drains++
    }
  }

  t.ok(widenSwarm(swarm))
  t.is(swarm.maxPeers, WIDENED_MAX_PEERS)
  t.is(drains, 1)

  t.absent(widenSwarm(swarm), 'a second call does nothing')
  t.is(drains, 1)
  t.absent(widenSwarm(null))
})

test('widenSwarm keeps the cap when the cap did not hold peers back', (t) => {
  const { widenSwarm } = require('../../lib/swarm')
  function swarm(overrides) {
    return {
      maxPeers: 4,
      suspended: false,
      connections: new Set([1, 2, 3, 4]),
      _attemptClientConnections() {
        t.fail('should not drain')
      },
      ...overrides
    }
  }

  const below = swarm({ connections: new Set([1]) })
  t.absent(widenSwarm(below), 'below the cap')
  t.is(below.maxPeers, 4)

  const suspended = swarm({ suspended: true })
  t.absent(widenSwarm(suspended), 'suspended')
  t.is(suspended.maxPeers, 4)
})

test('widenSwarm counts connects in flight against the cap', (t) => {
  const { widenSwarm, WIDENED_MAX_PEERS } = require('../../lib/swarm')
  const swarm = {
    maxPeers: 4,
    connecting: 2,
    connections: new Set([1, 2]),
    _attemptClientConnections() {}
  }

  t.ok(widenSwarm(swarm))
  t.is(swarm.maxPeers, WIDENED_MAX_PEERS)
})

test('the Hyperswarm in use still drains its queue through _attemptClientConnections', async (t) => {
  const client = makeClient(await tmp(t))
  t.teardown(() => client.close())
  await client.ready()

  t.is(typeof client.hyperswarm._attemptClientConnections, 'function')
})

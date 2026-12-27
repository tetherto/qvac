'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Hyperswarm = require('hyperswarm')
const createTestnet = require('hyperdht/testnet')

// A local DHT on loopback: real Hyperswarm queueing, no outside network.
function makeClient(storage, bootstrap, swarm) {
  const QVACRegistryClient = require('../../lib/client')
  const { createSwarm } = require('../../lib/swarm')
  class TestnetClient extends QVACRegistryClient {
    _createSwarm() {
      return createSwarm(this._swarmOpts, { bootstrap })
    }

    // lunte-disable-next-line require-await
    async _connectMetadataCore() {}
  }
  return new TestnetClient({ logger: { enabled: false }, storage, swarm })
}

async function until(check, ms = 10000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}

test('peers the cap held back connect after a suspend and resume', async (t) => {
  const testnet = await createTestnet(3, { teardown: t.teardown })
  const topic = b4a.alloc(32, 7)

  for (let i = 0; i < 5; i++) {
    const server = new Hyperswarm({ bootstrap: testnet.bootstrap })
    t.teardown(() => server.destroy(), { order: 1 })
    server.on('connection', (conn) => conn.on('error', () => {}))
    await server.join(topic, { server: true, client: false }).flushed()
  }

  const client = makeClient(await tmp(t), testnet.bootstrap, { maxPeers: 2 })
  t.teardown(() => client.close(), { order: 0 })
  await client.ready()
  const swarm = client.hyperswarm
  swarm.on('connection', (conn) => conn.on('error', () => {}))
  swarm.join(topic, { client: true, server: false })
  await swarm.flush()
  t.ok(
    await until(() => swarm.connections.size === 2 && swarm.peers.size === 5),
    'two connected, three held back'
  )

  await client.suspend()
  await client.resume()
  await swarm.flush()

  const { liftPeerCap } = require('../../lib/swarm')
  const release = liftPeerCap(swarm)
  t.ok(release, 'the held-back peers are queued again')
  if (!release) return
  t.ok(await until(() => swarm.connections.size === 5), 'every peer connects under the lift')
  release()
})

// lunte-disable-next-line require-await
test('suspend leaves peers still in the connect queue flagged', async (t) => {
  const { forgetSuspendedQueue } = require('../../lib/swarm')
  const queued = { queued: true }
  const swarm = { peers: new Map([['a', queued]]), _queue: { length: 1 } }
  forgetSuspendedQueue(swarm)
  t.ok(queued.queued, 'a peer the queue still holds keeps its flag')
})

// lunte-disable-next-line require-await
test('suspend clears only the peers the new queue does not hold', async (t) => {
  const { forgetSuspendedQueue } = require('../../lib/swarm')
  const held = { queued: true }
  const stale = { queued: true }
  const queue = [held]
  const swarm = {
    peers: new Map([
      ['a', held],
      ['b', stale]
    ]),
    _queue: queue
  }
  forgetSuspendedQueue(swarm)
  t.ok(held.queued, 'the queued peer keeps its flag')
  t.absent(stale.queued, 'the dropped peer can be queued again')
})

test('resume clears the flags of a swarm suspended through its handle', async (t) => {
  const QVACRegistryClient = require('../../lib/client')
  const stale = { queued: true }
  const swarm = {
    suspended: true,
    peers: new Map([['a', stale]]),
    _queue: [],
    // lunte-disable-next-line require-await
    async resume() {
      swarm.suspended = false
    }
  }
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { debug() {} }
  client.opened = true
  client.closing = null
  client.corestore = null
  client.hyperswarm = swarm

  await client.resume()
  t.absent(stale.queued, 'the held-back peer can be queued again')
  t.absent(swarm.suspended, 'the swarm resumed')
})

test('resume clears the flags of a swarm already resumed through its handle', async (t) => {
  const QVACRegistryClient = require('../../lib/client')
  const stale = { queued: true }
  const swarm = { suspended: false, peers: new Map([['a', stale]]), _queue: [] }
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { debug() {} }
  client.opened = true
  client.closing = null
  client.corestore = null
  client.hyperswarm = swarm

  await client.resume()
  t.absent(stale.queued, 'the held-back peer can be queued again')
})

// lunte-disable-next-line require-await
test('a queued peer whose priority changed still counts as queued', async (t) => {
  const { forgetSuspendedQueue } = require('../../lib/swarm')
  // Rediscovery bumped its priority after it was queued in bucket 0.
  const bumped = { queued: true, priority: 1 }
  const stale = { queued: true, priority: 0 }
  const swarm = {
    peers: new Map([
      ['a', bumped],
      ['b', stale]
    ]),
    _queue: { priorities: [[bumped], []], length: 1 }
  }
  forgetSuspendedQueue(swarm)
  t.ok(bumped.queued, 'the queued peer keeps its flag')
  t.absent(stale.queued, 'the dropped peer can be queued again')
})

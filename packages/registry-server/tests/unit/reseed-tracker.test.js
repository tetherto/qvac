'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const path = require('path')
const Hypercore = require('hypercore')
const crypto = require('hypercore-crypto')
const IdEnc = require('hypercore-id-encoding')
const ReseedTracker = require('../../lib/reseed-tracker')

const quietLogger = { info() {}, warn() {}, error() {} }
const BLOCKS = 10

async function setup(t, peerKeyPair) {
  const dir = await tmp(t)
  const writer = new Hypercore(path.join(dir, 'writer'))
  await writer.ready()
  for (let i = 0; i < BLOCKS; i++) await writer.append(Buffer.from('block-' + i))

  const peer = new Hypercore(path.join(dir, 'peer'), writer.key)
  await peer.ready()

  const s1 = writer.replicate(true, { keyPair: crypto.keyPair() })
  const s2 = peer.replicate(false, { keyPair: peerKeyPair })
  s1.pipe(s2).pipe(s1)

  t.teardown(async () => {
    s1.destroy()
    s2.destroy()
    await peer.close()
    await writer.close()
  })

  while (!writer.replicator.peers.length || !peer.replicator.peers.length) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  return { writer, peer }
}

test('ReseedTracker ignores a non-blind peer that announces blocks it does not have', async (t) => {
  const blindPeerKeyPair = crypto.keyPair()
  const { writer, peer } = await setup(t, crypto.keyPair())

  // Announce the full range without holding any block.
  const wirePeer = peer.replicator.peers[0]
  if (typeof wirePeer.wireRange?.send !== 'function') {
    t.fail(
      'hypercore internal peer.wireRange.send is missing; this test forges a range message through it'
    )
    return
  }
  wirePeer.wireRange.send({ drop: false, start: 0, length: writer.length })
  await new Promise((resolve) => setTimeout(resolve, 100))

  t.is(peer.contiguousLength, 0, 'peer holds no blocks')
  t.is(writer.replicator.peers[0].remoteContiguousLength, BLOCKS, 'writer sees the announced range')

  const tracker = new ReseedTracker([IdEnc.normalize(blindPeerKeyPair.publicKey)], quietLogger)
  tracker.trackCore(writer)

  await t.exception(
    tracker.waitForComplete({ pollInterval: 50, progressTimeout: 500 }),
    /stalled/,
    'tracker does not report completion'
  )
  tracker.destroy()
})

test('ReseedTracker completes once a configured blind peer has every block', async (t) => {
  const blindPeerKeyPair = crypto.keyPair()
  const { writer, peer } = await setup(t, blindPeerKeyPair)

  await peer.download({ start: 0, end: writer.length }).done()

  const tracker = new ReseedTracker([IdEnc.normalize(blindPeerKeyPair.publicKey)], quietLogger)
  tracker.trackCore(writer)

  await t.execution(tracker.waitForComplete({ pollInterval: 50, progressTimeout: 2000 }))
  tracker.destroy()
})

test('ReseedTracker waitForCore is not held up by another tracked core', async (t) => {
  const blindPeerKeyPair = crypto.keyPair()
  const evicted = await setup(t, blindPeerKeyPair)
  const fresh = await setup(t, blindPeerKeyPair)

  await fresh.peer.download({ start: 0, end: fresh.writer.length }).done()

  const tracker = new ReseedTracker([IdEnc.normalize(blindPeerKeyPair.publicKey)], quietLogger)
  tracker.trackCore(evicted.writer)
  tracker.trackCore(fresh.writer)

  await t.exception(
    tracker.waitForComplete({ pollInterval: 50, progressTimeout: 500 }),
    /stalled/,
    'all tracked cores are never complete'
  )
  await t.execution(
    tracker.waitForCore(fresh.writer, fresh.writer.length, {
      pollInterval: 50,
      progressTimeout: 2000
    })
  )
  tracker.destroy()
})

test('ReseedTracker resolves concurrent waits', async (t) => {
  const blindPeerKeyPair = crypto.keyPair()
  const { writer, peer } = await setup(t, blindPeerKeyPair)

  const tracker = new ReseedTracker([IdEnc.normalize(blindPeerKeyPair.publicKey)], quietLogger)
  tracker.trackCore(writer)

  const first = tracker.waitForComplete({ pollInterval: 50, progressTimeout: 2000 })
  const second = tracker.waitForCore(writer, BLOCKS, { pollInterval: 50, progressTimeout: 2000 })
  await peer.download({ start: 0, end: writer.length }).done()

  await t.execution(Promise.all([first, second]))
  tracker.destroy()
})

test('ReseedTracker destroy rejects pending waits', async (t) => {
  const { writer } = await setup(t, crypto.keyPair())

  const tracker = new ReseedTracker([IdEnc.normalize(crypto.keyPair().publicKey)], quietLogger)
  tracker.trackCore(writer)

  const pending = tracker.waitForComplete({ pollInterval: 50, progressTimeout: 60000 })
  tracker.destroy()

  await t.exception(pending, /destroyed/)
})

test('ReseedTracker counts a lagging blind peer as progress once another holds the core', async (t) => {
  const complete = crypto.keyPair().publicKey
  const lagging = crypto.keyPair().publicKey
  const slow = { remotePublicKey: lagging, remoteContiguousLength: 0 }
  const core = {
    discoveryKey: crypto.randomBytes(32),
    length: BLOCKS,
    replicator: {
      peers: [{ remotePublicKey: complete, remoteContiguousLength: BLOCKS }, slow]
    }
  }

  // One block every 100ms takes ~1s, well past the 300ms stall timeout.
  const timer = setInterval(() => {
    if (slow.remoteContiguousLength < BLOCKS) slow.remoteContiguousLength++
  }, 100)
  t.teardown(() => clearInterval(timer))

  const tracker = new ReseedTracker(
    [IdEnc.normalize(complete), IdEnc.normalize(lagging)],
    quietLogger
  )
  await t.execution(tracker.waitForCore(core, BLOCKS, { pollInterval: 50, progressTimeout: 300 }))
  tracker.destroy()
})

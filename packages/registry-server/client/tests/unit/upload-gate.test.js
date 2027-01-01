'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const Corestore = require('corestore')
const { UploadGate } = require('../../lib/upload-gate')

// A gated store holding 9 blocks, connected to a store that holds the core at length 3.
async function setup(t, { closed }) {
  const gated = new Corestore(await tmp(t))
  const gate = new UploadGate(gated)
  const reader = new Corestore(await tmp(t))
  t.teardown(() => gated.close())
  t.teardown(() => reader.close())

  const writable = gated.get({ name: 'blobs' })
  await writable.append(['0', '1', '2'])
  const core = reader.get({ key: writable.key })
  await core.ready()

  const first = connect(gated, reader)
  await core.get(2)
  await disconnect(first)
  await writable.append(['3', '4', '5', '6', '7', '8'])

  if (closed) gate.close()
  const streams = connect(gated, reader)
  t.teardown(() => disconnect(streams))
  return { gate, core, writable }
}

function connect(a, b) {
  const streams = [a.replicate(true), b.replicate(false)]
  streams[0].pipe(streams[1]).pipe(streams[0])
  for (const stream of streams) stream.on('error', () => {})
  return streams
}

function disconnect(streams) {
  return Promise.all(
    streams.map((stream) => {
      const closed = new Promise((resolve) => stream.once('close', resolve))
      stream.destroy()
      return closed
    })
  )
}

async function until(condition) {
  for (let i = 0; i < 100 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function within(promise, ms) {
  const late = new Promise((resolve) => setTimeout(resolve, ms, 'late'))
  return Promise.race([promise, late])
}

test('a peer does not wait for an upgrade from a closed gate', async (t) => {
  const { gate, core } = await setup(t, { closed: true })
  await until(() => core.peers.length > 0 && core.peers[0].remoteSynced)

  // As a download does; without it an update never waits for peers.
  const foundPeers = core.findingPeers()
  const updating = core.update()
  foundPeers()
  t.is(await within(updating, 1000), false, 'the update settles without an upgrade')
  t.is(core.length, 3)

  gate.open()
  await until(() => core.peers[0].remoteUploading)
  await core.update()
  t.is(core.length, 9, 'the upgrade arrives once the gate opened')
  t.ok(await within(core.get(5), 1000), 'and so do the blocks')
})

test('a gate that opens while a sync is being handled still tells the peer', async (t) => {
  const { gate, core, writable } = await setup(t, { closed: true })
  await until(() => core.peers.length > 0 && core.peers[0].remoteSynced)

  const [peer] = writable.peers
  peer.syncsProcessing++
  gate.open()
  t.is(peer.syncsProcessing, 1, 'the sync in progress goes on')
  peer.syncsProcessing--
  await until(() => core.peers[0].remoteUploading)
  t.ok(core.peers[0].remoteUploading)
})

test('a block request during a repair does not throw', async (t) => {
  const { writable } = await setup(t, { closed: false })
  await until(() => writable.peers.length > 0)

  const [peer] = writable.peers
  const msg = { id: 1000, block: { index: 0, nodes: 0 } }
  peer.remoteRequests.set(msg.id, msg)
  writable.core._repairMode = true
  t.teardown(() => (writable.core._repairMode = false), { order: -1 })
  const fulfill = () => Promise.reject(new Error('a tree node is missing'))
  await t.execution(peer._fulfillRequest({ msg, fulfill }, false))
})

test('an empty core does not wait for a peer with a closed gate', async (t) => {
  const gated = new Corestore(await tmp(t))
  const gate = new UploadGate(gated)
  const reader = new Corestore(await tmp(t))
  t.teardown(() => gated.close())
  t.teardown(() => reader.close())
  const writable = gated.get({ name: 'blobs' })
  await writable.append(['0', '1', '2'])
  gate.close()
  const core = reader.get({ key: writable.key })
  await core.ready()
  const streams = connect(gated, reader)
  t.teardown(() => disconnect(streams))
  const foundPeers = core.findingPeers()
  const updating = core.update()
  await until(() => core.peers.length > 0 && core.peers[0].remoteSynced)
  foundPeers()
  t.not(await within(updating, 1000), 'late', 'the update settles')
  t.is(core.length, 3, 'the first sync brings the length')

  gate.open()
  await until(() => core.peers[0].remoteUploading)
  t.ok(await within(core.get(1), 1000), 'the blocks arrive once the gate opened')
})

'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('#fs')
const path = require('#path')
const Corestore = require('corestore')
const Hyperblobs = require('hyperblobs')
const Hyperswarm = require('hyperswarm')
const createTestnet = require('hyperdht/testnet')
const sodium = require('sodium-universal')
const b4a = require('b4a')
const IdEnc = require('hypercore-id-encoding')
const crypto = require('hypercore-crypto')
const QVACRegistryClient = require('../../lib/client')
const { createSwarm, liftPeerCap, reservePeerSlot } = require('../../lib/swarm')
const { seedTopic } = require('../../lib/seeding')
const { ERR_CODES } = require('../../utils/error')

const BLOB_BYTES = 5 * 64 * 1024 + 1234
const UNREACHABLE = { timeout: 1500, maxRetries: 1 }

// Bare has no global AbortController.
function cancellation() {
  const listeners = []
  const signal = {
    aborted: false,
    addEventListener(event, listener) {
      if (event === 'abort') listeners.push(listener)
    },
    removeEventListener(event, listener) {
      const index = listeners.indexOf(listener)
      if (index !== -1) listeners.splice(index, 1)
    }
  }

  return {
    signal,
    abort() {
      if (signal.aborted) return
      signal.aborted = true
      for (const listener of listeners.splice(0)) listener()
    }
  }
}

function sha256(buffer) {
  const out = b4a.alloc(sodium.crypto_hash_sha256_BYTES)
  sodium.crypto_hash_sha256(out, buffer)
  return b4a.toString(out, 'hex')
}

function payload(seed) {
  const buffer = b4a.alloc(BLOB_BYTES)
  for (let i = 0; i < buffer.length; i++) buffer[i] = (i * 31 + seed * 17 + (i >> 8)) & 0xff
  return buffer
}

// Stands in for the registry's blob peers: the writer of the blob core,
// announced as a server on the core's own topic.
async function createWriter(t, bootstrap, blobCount = 1) {
  const store = new Corestore(await tmp(t))
  const core = store.get({ name: 'blobs' })
  await core.ready()
  const blobs = new Hyperblobs(core)
  await blobs.ready()

  const bindings = []
  for (let i = 0; i < blobCount; i++) {
    const data = payload(i + 1)
    const pointer = await blobs.put(data)
    bindings.push({ coreKey: IdEnc.normalize(core.key), ...pointer, sha256: sha256(data) })
  }

  const swarm = new Hyperswarm({ bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  await swarm.join(core.discoveryKey, { server: true, client: false }).flushed()

  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await swarm.destroy()
    await blobs.close()
    await store.close()
  }
  t.teardown(close)

  return { bindings, close }
}

async function createClient(t, bootstrap, storage, opts = {}) {
  class TestnetClient extends QVACRegistryClient {
    _createSwarm() {
      return createSwarm(this._swarmOpts, { bootstrap })
    }
  }

  const client = new TestnetClient({
    storage: storage || (await tmp(t)),
    registryCoreKey: IdEnc.normalize(b4a.alloc(32, 7)),
    logger: { enabled: false },
    ...opts
  })
  await client.ready()
  t.teardown(() => client.close())
  return client
}

async function setup(t, blobCount) {
  const testnet = await createTestnet(3, t.teardown)
  const writer = await createWriter(t, testnet.bootstrap, blobCount)
  return { bootstrap: testnet.bootstrap, writer, bindings: writer.bindings }
}

async function storedBlocks(client, binding) {
  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  let blocks = 0
  for (let i = binding.blockOffset; i < binding.blockOffset + binding.blockLength; i++) {
    if (await core.has(i)) blocks++
  }
  await core.close()
  return blocks
}

function seededBindings(client) {
  return client.getSeededBlobs().map(({ uploadedBytes, ...binding }) => binding)
}

function announcesAsServer(client) {
  const swarm = client.hyperswarm
  return swarm.listening !== null || [...swarm._discovery.values()].some((d) => d.isServer)
}

async function downloadAndHash(t, client, binding, options = {}) {
  const outputFile = path.join(await tmp(t), 'blob.bin')
  await client.downloadBlob(binding, { outputFile, ...options })
  return sha256(await fs.promises.readFile(outputFile))
}

// Stands in for a download of the blob that is still running, so its seeders stay connected.
function holdSeeders(client, { coreKey, blockOffset, blockLength }) {
  const discoveryKey = crypto.discoveryKey(IdEnc.decode(coreKey))
  const lookup = {
    topic: seedTopic(discoveryKey, blockOffset, blockLength),
    flushed: () => Promise.resolve(true),
    refresh: () => Promise.resolve(true)
  }
  client._seedPeers.lookups.add(lookup)
  return lookup
}

async function rejection(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  return null
}

test('download without keepBlocks clears the blocks and never announces as a server', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  t.is(await downloadAndHash(t, client, binding), binding.sha256, 'the file is written')
  t.is(await storedBlocks(client, binding), 0, 'no blocks stay in the corestore')
  t.alike(client.getSeededBlobs(), [], 'nothing is seeded')
  t.absent(announcesAsServer(client), 'the swarm stays client-only')
})

test('keepBlocks keeps the blocks without announcing them', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  t.is(await downloadAndHash(t, client, binding, { keepBlocks: true }), binding.sha256)
  t.is(await storedBlocks(client, binding), binding.blockLength, 'every block is kept')
  t.alike(client.getSeededBlobs(), [], 'keeping blocks does not seed them')
  t.absent(announcesAsServer(client), 'the swarm stays client-only')
})

test('downloadModel honours keepBlocks', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  client._ensureMetadata = () => Promise.resolve()
  client.getModel = () => Promise.resolve({ name: 'model', blobBinding: binding })

  const outputFile = path.join(await tmp(t), 'model.bin')
  await client.downloadModel('models/model.bin', 's3', { outputFile, keepBlocks: true })
  t.is(await storedBlocks(client, binding), binding.blockLength, 'every block is kept')

  await client.downloadModel('models/model.bin', 's3', { outputFile })
  t.is(await storedBlocks(client, binding), 0, 'a later download without it clears them')
})

test('a seeded blob downloads on a second client with the writer offline', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await seeder.seedBlob(binding)
  t.alike(seeder.getSeededBlobs(), [{ ...binding, uploadedBytes: 0 }], 'the blob is listed once')

  const replica = seeder.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await replica.ready()
  t.absent(replica.writable, 'the seeder holds a read-only replica')
  await replica.close()

  t.absent(
    seeder.hyperswarm.status(replica.discoveryKey).isServer,
    'the core topic itself is not announced'
  )
  await writer.close()

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'sha256 matches')
  t.is(await storedBlocks(seeder, binding), binding.blockLength, 'the seeder still holds it')
})

test('unseedBlob stops serving and clears the blocks', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  await seeder.unseedBlob(binding)
  t.alike(seeder.getSeededBlobs(), [], 'nothing is seeded')
  t.is(await storedBlocks(seeder, binding), 0, 'the blocks are cleared')
  t.absent(
    [...seeder.hyperswarm._discovery.values()].some((d) => d.isServer),
    'no topic is announced'
  )

  const receiver = await createClient(t, bootstrap)
  const err = await rejection(downloadAndHash(t, receiver, binding, UNREACHABLE))
  t.ok(err, 'a second client can no longer download it')

  await seeder.unseedBlob(binding)
  t.pass('unseeding a blob that is not seeded is a no-op')
})

test('unseedBlob with clearBlocks false keeps the blocks and drops connected peers', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'served while seeded')

  await seeder.unseedBlob(binding, { clearBlocks: false })
  t.is(await storedBlocks(seeder, binding), binding.blockLength, 'the blocks are kept')
  t.is(seeder._seedPeers.inbound.size, 0, 'peers that dialled in are disconnected')

  const err = await rejection(downloadAndHash(t, receiver, binding, UNREACHABLE))
  t.ok(err, 'the kept blocks are no longer served')

  await seeder.seedBlob(binding)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'seeding again serves them')
})

test('pauseSeeding stops serving and keeps the blobs seeded', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'served while seeded')

  await seeder.pauseSeeding()
  await seeder.pauseSeeding()
  t.ok(seeder.seedingPaused, 'the client reports the pause')
  t.is(seeder.getSeededBlobs().length, 1, 'the blob stays seeded')
  t.is(seeder._seedPeers.inbound.size, 0, 'peers that dialled in are disconnected')
  t.absent(
    [...seeder.hyperswarm._discovery.values()].some((d) => d.isServer),
    'no topic is announced'
  )

  const err = await rejection(downloadAndHash(t, receiver, binding, UNREACHABLE))
  t.ok(err, 'a paused blob is not served')

  await downloadAndHash(t, seeder, binding)
  t.is(
    await storedBlocks(seeder, binding),
    binding.blockLength,
    'a plain download keeps its blocks'
  )

  await seeder.resumeSeeding()
  t.absent(seeder.seedingPaused, 'the client reports the resume')
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'served again after resume')
})

test('a resume while an offline pause is still unannouncing announces the blob again', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  // Offline, the DHT query of an unannounce rejects once its requests timed out.
  const { dht } = seeder.hyperswarm
  const unannounce = dht.unannounce
  dht.unannounce = () =>
    new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error('Too few nodes responded')), 200)
    })
  await Promise.all([seeder.pauseSeeding(), seeder.resumeSeeding()])
  dht.unannounce = unannounce

  const [seed] = seeder._seeding.seeds.values()
  t.ok(await seed.discovery.discovery.refresh(), 'the topic can be announced')
  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'and the blob is found')
})

test('a paused client sends no blocks to a peer it dials for a download', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [paused, wanted] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, paused, { keepBlocks: true })
  await client.seedBlob(paused)
  const other = await createClient(t, bootstrap)
  await downloadAndHash(t, other, wanted, { keepBlocks: true })
  await other.seedBlob(wanted)
  await writer.close()
  await client.pauseSeeding()

  // The stream holds the connection open for as long as nobody reads it.
  const { artifact } = await client.downloadBlob(wanted)
  for (let i = 0; i < 50 && other._seedPeers.inbound.size === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(other._seedPeers.inbound.size, 1, 'the paused client dialled the other one')

  const err = await rejection(downloadAndHash(t, other, paused, UNREACHABLE))
  t.ok(err, 'the paused blob does not download over that connection')
  t.is(await storedBlocks(other, paused), 0, 'not a single block was sent')
  t.is(client.getSeededBlobs()[0].uploadedBytes, 0)

  const chunks = []
  for await (const chunk of artifact.stream) chunks.push(chunk)
  t.is(sha256(b4a.concat(chunks)), wanted.sha256, 'the paused client still downloads')

  await client.resumeSeeding()
  t.is(await downloadAndHash(t, other, paused), paused.sha256, 'served again after resume')
})

test('a client that seeds nothing sends no blocks to a peer it dials for a download', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [kept, wanted] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, kept, { keepBlocks: true })
  const other = await createClient(t, bootstrap)
  await downloadAndHash(t, other, wanted, { keepBlocks: true })
  await other.seedBlob(wanted)
  await writer.close()

  // The stream holds the connection open for as long as nobody reads it.
  const { artifact } = await client.downloadBlob(wanted)
  for (let i = 0; i < 50 && other._seedPeers.inbound.size === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(other._seedPeers.inbound.size, 1, 'the client dialled the seeder')

  t.ok(await rejection(downloadAndHash(t, other, kept, UNREACHABLE)))
  t.is(await storedBlocks(other, kept), 0, 'not a single kept block was sent')

  await client.seedBlob(kept)
  t.is(await downloadAndHash(t, other, kept), kept.sha256, 'served once seeded')
  await client.unseedBlob(kept, { clearBlocks: false })
  t.ok(await rejection(downloadAndHash(t, other, kept, UNREACHABLE)), 'and not after the unseed')

  const chunks = []
  for await (const chunk of artifact.stream) chunks.push(chunk)
  t.is(sha256(b4a.concat(chunks)), wanted.sha256, 'its own download completes')
})

test('a pause and a resume gate the uploads of a connection that stays open', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)
  await writer.close()

  const receiver = await createClient(t, bootstrap)
  holdSeeders(receiver, binding)
  const core = receiver.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  const lookup = receiver._lookupSeeders(core, binding)
  await core.get(binding.blockOffset)
  t.is(core.peers.length, 1)

  // Keeps the connection that a pause would otherwise close.
  client._seedPeers.dropInboundIfIdle = () => {}
  await client.pauseSeeding()
  const uploaded = client.getSeededBlobs()[0].uploadedBytes
  const waiting = core.get(binding.blockOffset + 1)
  // A peer that ignores the pause and asks anyway, more often than hypercore forgives.
  const [peer] = core.peers
  for (let i = 0; i < 40; i++) {
    peer.wireRequest.send({
      id: 1000 + i,
      fork: 0,
      block: { index: binding.blockOffset + 2, nodes: 0 },
      hash: null,
      seek: null,
      upgrade: null,
      manifest: false,
      priority: 0
    })
  }
  await new Promise((resolve) => setTimeout(resolve, 300))
  t.is(client.getSeededBlobs()[0].uploadedBytes, uploaded, 'nothing is sent while paused')

  await client.resumeSeeding()
  t.ok(await waiting, 'the pending read completes over the same connection')
  t.is(core.peers[0], peer)
  t.absent(peer.paused, 'which was not given up on')
  await lookup.destroy()
  await core.close()
})

test('a blob seeded while paused is announced on resume', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.pauseSeeding()
  await seeder.seedBlob(binding)
  await writer.close()
  t.absent(
    [...seeder.hyperswarm._discovery.values()].some((d) => d.isServer),
    'nothing is announced while paused'
  )

  const receiver = await createClient(t, bootstrap)
  const err = await rejection(downloadAndHash(t, receiver, binding, UNREACHABLE))
  t.ok(err, 'not served while paused')

  await seeder.resumeSeeding()
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'served after resume')

  await seeder.pauseSeeding()
  await seeder.unseedBlob(binding)
  await seeder.resumeSeeding()
  t.alike(seeder.getSeededBlobs(), [], 'a blob unseeded while paused stays unseeded')
  t.is(await storedBlocks(seeder, binding), 0, 'and its blocks are cleared')
})

test('a pause and a resume called together leave the blob served', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  await Promise.all([seeder.pauseSeeding(), seeder.resumeSeeding()])
  t.absent(seeder.seedingPaused, 'the later call wins')

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'the blob is served')
})

test('a pause does not wait for a resume that is still announcing', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await seeder.pauseSeeding()

  // An announcement the DHT has not answered yet.
  let answer = null
  const announceSeed = seeder._seeding._announce
  seeder._seeding._announce = (seed) => {
    announceSeed.call(seeder._seeding, seed)
    seed.discovery.flushed = () => new Promise((resolve) => (answer = resolve))
  }

  const resumed = seeder.resumeSeeding()
  const paused = seeder.pauseSeeding()
  await new Promise((resolve) => setTimeout(resolve, 50))
  t.ok(seeder.seedingPaused, 'the pause is in effect')
  t.absent(
    [...seeder.hyperswarm._discovery.values()].some((d) => d.isServer),
    'no topic is announced'
  )

  answer()
  await Promise.all([resumed, paused])
  t.ok(seeder.seedingPaused, 'and holds once the resume has settled')

  seeder._seeding._announce = announceSeed
  await seeder.resumeSeeding()
  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'a later resume serves it')
})

test('a pause with a download running keeps only the peers that download found', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [wanted, own] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, wanted, { keepBlocks: true })
  await seeder.seedBlob(wanted)

  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, own, { keepBlocks: true })
  await client.seedBlob(own)
  await writer.close()

  // Both dial the client for its blob and stay connected; only the seeder holds the blob it wants.
  const receiver = await createClient(t, bootstrap)
  for (const peer of [seeder, receiver]) {
    holdSeeders(peer, own)
    t.is(await downloadAndHash(t, peer, own), own.sha256)
  }
  t.is(client._seedPeers.inbound.size, 2, 'both dialled in')

  const core = client.corestore.get({ key: IdEnc.decode(wanted.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, wanted)
  await client.hyperswarm.flush()

  await client.pauseSeeding()
  const kept = [...client._seedPeers.inbound.values()].map((peerInfo) => peerInfo.publicKey)
  t.alike(kept, [seeder.hyperswarm.keyPair.publicKey], 'only the seeder of the wanted blob stays')

  const err = await rejection(downloadAndHash(t, receiver, own, UNREACHABLE))
  t.ok(err, 'the other peer is no longer served')

  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
  t.is(client._seedPeers.inbound.size, 0, 'and the seeder goes once the download released')
})

test('a pause closes a seeder this client dialled that no running download found', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 3)
  const [own, earlier, running] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, own, { keepBlocks: true })
  await client.seedBlob(own)

  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, earlier, { keepBlocks: true })
  await seeder.seedBlob(earlier)

  // A download of another blob is still running when the one that dialled the seeder ends.
  const core = client.corestore.get({ key: IdEnc.decode(running.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, running)
  t.is(await downloadAndHash(t, client, earlier), earlier.sha256)
  await client.hyperswarm.flush()
  t.is(client._seedPeers.seeders.size, 1, 'the seeder stays connected for the running download')
  await writer.close()

  await client.pauseSeeding()
  t.is(client._seedPeers.seeders.size, 0, 'the pause closes it')

  const err = await rejection(downloadAndHash(t, seeder, own, UNREACHABLE))
  t.ok(err, 'the seeder cannot fetch the paused blob over that connection')
  t.is(client.getSeededBlobs()[0].uploadedBytes, 0, 'and nothing was sent')

  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
})

test('a seeded blob counts the bytes it sends to peers', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [binding, other] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await downloadAndHash(t, seeder, other, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await seeder.seedBlob(other)
  await writer.close()

  const uploads = []
  seeder.on('upload', (upload) => {
    uploads.push(upload)
    throw new Error('a listener that throws')
  })

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'sha256 matches')

  const [seeded, untouched] = seeder.getSeededBlobs()
  t.ok(seeded.uploadedBytes >= binding.byteLength, 'the served blob counts its bytes')
  t.is(untouched.uploadedBytes, 0, 'another blob on the same core counts none')
  t.ok(uploads.length > 0, 'uploads are reported as they happen')
  t.ok(
    uploads.every((upload) => upload.blobBinding.blockOffset === binding.blockOffset),
    'each upload names its blob'
  )
  t.is(
    uploads.reduce((sum, upload) => sum + upload.bytes, 0),
    seeded.uploadedBytes,
    'the reported bytes add up to the total'
  )
  t.is(uploads[uploads.length - 1].uploadedBytes, seeded.uploadedBytes, 'with a running total')

  await seeder.pauseSeeding()
  await seeder.resumeSeeding()
  t.is(seeder.getSeededBlobs()[0].uploadedBytes, seeded.uploadedBytes, 'a pause keeps the count')
})

test('lookupSeeders false downloads from the registry peers only', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)

  const receiver = await createClient(t, bootstrap, null, { lookupSeeders: false })
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'downloads from the writer')
  t.is(seeder.getSeededBlobs()[0].uploadedBytes, 0, 'the seeder sent nothing')
  t.is(receiver._seedPeers.topics.size, 0, 'no seed topic was looked up')

  await writer.close()
  const err = await rejection(downloadAndHash(t, receiver, binding, UNREACHABLE))
  t.ok(err, 'the seeder is not used with the writer offline')
})

test('lookupSeeders must be a boolean', async (t) => {
  for (const lookupSeeders of [0, 1, 'false']) {
    let err = null
    try {
      new QVACRegistryClient({ storage: await tmp(t), logger: { enabled: false }, lookupSeeders })
    } catch (e) {
      err = e
    }
    t.is(err && err.code, ERR_CODES.INVALID_OPTIONS, `rejects ${JSON.stringify(lookupSeeders)}`)
  }
})

test('seedBlob fails when the blocks are not all stored', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  const missing = await rejection(client.seedBlob(binding))
  t.is(missing && missing.code, ERR_CODES.BLOB_BLOCKS_MISSING, 'never downloaded')

  await downloadAndHash(t, client, binding)
  const cleared = await rejection(client.seedBlob(binding))
  t.is(cleared && cleared.code, ERR_CODES.BLOB_BLOCKS_MISSING, 'downloaded without keepBlocks')

  t.alike(client.getSeededBlobs(), [], 'nothing is seeded')
  t.absent(announcesAsServer(client), 'nothing is announced')
})

test('seedBlob and unseedBlob reject an invalid binding', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  for (const invalid of [
    null,
    { ...binding, coreKey: undefined },
    { ...binding, coreKey: 'not-a-key' },
    { ...binding, coreKey: b4a.alloc(5) },
    { ...binding, blockOffset: -1 },
    { ...binding, blockLength: 0 },
    { ...binding, blockLength: '4' },
    // A range that ends past the safe integers.
    { ...binding, blockOffset: Number.MAX_SAFE_INTEGER }
  ]) {
    const seedError = await rejection(client.seedBlob(invalid))
    t.is(seedError && seedError.code, ERR_CODES.INVALID_BLOB_BINDING)
    const unseedError = await rejection(client.unseedBlob(invalid))
    t.is(unseedError && unseedError.code, ERR_CODES.INVALID_BLOB_BINDING)
    const blocksError = await rejection(client.downloadBlobBlocks(invalid))
    t.is(blocksError && blocksError.code, ERR_CODES.INVALID_BLOB_BINDING)
  }
})

test('a seeded blob rejects a binding with another blockLength', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  const shorter = { ...binding, blockLength: binding.blockLength - 1 }
  const seedError = await rejection(client.seedBlob(shorter))
  t.is(seedError && seedError.code, ERR_CODES.INVALID_BLOB_BINDING)
  const unseedError = await rejection(client.unseedBlob(shorter))
  t.is(unseedError && unseedError.code, ERR_CODES.INVALID_BLOB_BINDING)

  t.alike(seededBindings(client), [binding], 'the blob stays seeded')
  t.is(await storedBlocks(client, binding), binding.blockLength, 'and keeps its blocks')
})

test('a reopened store seeds again without downloading', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const storage = await tmp(t)

  const first = await createClient(t, bootstrap, storage)
  await downloadAndHash(t, first, binding, { keepBlocks: true })
  await first.seedBlob(binding)
  await first.close()
  await writer.close()

  const reopened = await createClient(t, bootstrap, storage)
  t.alike(reopened.getSeededBlobs(), [], 'the client remembers no seed list')
  await reopened.seedBlob(binding)

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'sha256 matches')
})

test('downloadBlobBlocks fetches the blocks of a blob whose file already exists', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding)
  t.is(await storedBlocks(seeder, binding), 0, 'the earlier download kept nothing')

  const progress = []
  await seeder.downloadBlobBlocks(binding, { onProgress: (p) => progress.push(p) })
  t.is(await storedBlocks(seeder, binding), binding.blockLength, 'every block is stored')
  t.is(progress.length, binding.blockLength, 'progress is reported per block')
  t.is(progress[progress.length - 1].downloaded, binding.byteLength, 'up to the blob size')
  t.absent(announcesAsServer(seeder), 'fetching blocks does not announce them')

  let lookups = 0
  const lookupSeeders = seeder._lookupSeeders
  seeder._lookupSeeders = (...args) => {
    lookups++
    return lookupSeeders.apply(seeder, args)
  }
  const stored = []
  await seeder.downloadBlobBlocks(binding, { onProgress: (p) => stored.push(p) })
  seeder._lookupSeeders = lookupSeeders
  t.alike(
    stored.map((p) => p.downloaded),
    [binding.byteLength],
    'a stored blob reports its full size'
  )
  t.is(lookups, 0, 'a second call finds the blocks without looking for peers')

  await seeder.seedBlob(binding)
  await writer.close()

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'sha256 matches')
})

test('downloadBlobBlocks reports the blocks it resumes from', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await client.downloadBlobBlocks(binding)
  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  await core.clear(binding.blockOffset)
  await core.close()

  const progress = []
  await client.downloadBlobBlocks(binding, { onProgress: (p) => progress.push(p) })
  t.is(progress[0].cachedBlocks, binding.blockLength - 1)
  t.ok(progress[0].downloaded < binding.byteLength, 'the stored part comes first')
  t.is(progress.length, 2, 'then the missing block')
})

test('a resume that only misses the short last block ends at the full size', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  const outputFile = path.join(await tmp(t), 'blob.bin')

  for (const download of ['downloadBlobBlocks', 'downloadBlob']) {
    await client.downloadBlobBlocks(binding)
    const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
    await core.ready()
    await core.clear(binding.blockOffset + binding.blockLength - 1)
    await core.close()

    const progress = []
    await client[download](binding, { outputFile, onProgress: (p) => progress.push(p.downloaded) })
    t.is(progress[progress.length - 1], binding.byteLength, download)
    t.is(progress.filter((bytes) => bytes === binding.byteLength).length, 1, 'reported once')
  }
})

test('downloadBlobBlocks times out when no peer has the blob', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  await writer.close()
  const client = await createClient(t, bootstrap)

  const err = await rejection(client.downloadBlobBlocks(binding, { timeout: 500, maxRetries: 1 }))
  t.is(err && err.code, 'REQUEST_TIMEOUT')
})

test('downloadBlobBlocks clears what it fetched when cancelled', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  const controller = cancellation()
  const err = await rejection(
    client.downloadBlobBlocks(binding, {
      signal: controller.signal,
      onProgress: () => controller.abort()
    })
  )
  t.is(err && err.message, 'Download cancelled')
  t.is(await storedBlocks(client, binding), 0, 'the partial blocks are cleared')
})

test('downloadBlobBlocks keeps a complete blob when its signal is already aborted', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await client.downloadBlobBlocks(binding)

  const controller = cancellation()
  controller.abort()
  await client.downloadBlobBlocks(binding, { signal: controller.signal })
  t.is(await storedBlocks(client, binding), binding.blockLength, 'the stored blocks stay')
})

test('downloadBlobBlocks reports a full disk instead of retrying a timeout', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  await writer.close()
  const client = await createClient(t, bootstrap)

  let watched = null
  const watchStorageFull = client._watchStorageFull
  client._watchStorageFull = (core) => {
    watched = core
    return watchStorageFull.call(client, core)
  }
  const fetchBlocks = client._fetchBlobBlocks
  let attempts = 0
  client._fetchBlobBlocks = (...args) => {
    attempts++
    setTimeout(() => {
      const cause = Object.assign(new Error('write failed'), { code: 'ENOSPC' })
      watched.emit('verification-error', new Error('could not store block', { cause }))
    }, 100)
    return fetchBlocks.apply(client, args)
  }

  const err = await rejection(client.downloadBlobBlocks(binding, { timeout: 5000, maxRetries: 3 }))
  t.is(err && err.code, ERR_CODES.STORAGE_FULL)
  t.is(attempts, 1, 'not retried')
  t.is(watched.listenerCount('verification-error'), 0, 'the storage watch is removed')
})

test('downloadBlobBlocks reports a disk that fills while it counts the stored blocks', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  await writer.close()
  const client = await createClient(t, bootstrap)

  let watched = null
  const watchStorageFull = client._watchStorageFull
  client._watchStorageFull = (core) => {
    watched = core
    return watchStorageFull.call(client, core)
  }
  const checkBlobProgress = client._checkBlobProgress
  client._checkBlobProgress = (...args) => {
    const cause = Object.assign(new Error('write failed'), { code: 'ENOSPC' })
    watched.emit('verification-error', new Error('could not store block', { cause }))
    return checkBlobProgress.apply(client, args)
  }

  const err = await rejection(client.downloadBlobBlocks(binding, { timeout: 500, maxRetries: 1 }))
  t.is(err && err.code, ERR_CODES.STORAGE_FULL, 'not a timeout')
})

test('a progress callback that throws does not stall the download', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  const options = {
    timeout: 2000,
    maxRetries: 1,
    onProgress() {
      throw new Error('a callback that throws')
    }
  }

  t.is(await downloadAndHash(t, client, binding, options), binding.sha256, 'the file is written')
  await client.downloadBlobBlocks(binding, options)
  t.is(await storedBlocks(client, binding), binding.blockLength, 'every block is stored')

  // Blocks already stored are reported before the first one arrives.
  t.is(await downloadAndHash(t, client, binding, options), binding.sha256, 'nor a resumed one')
})

test('close during downloadBlobBlocks rejects instead of reporting the blocks stored', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  await writer.close()
  const client = await createClient(t, bootstrap)

  const fetchBlocks = client._fetchBlobBlocks
  const fetching = new Promise((resolve) => {
    client._fetchBlobBlocks = (...args) => {
      setTimeout(resolve, 200)
      return fetchBlocks.apply(client, args)
    }
  })

  const pending = rejection(client.downloadBlobBlocks(binding, { timeout: 5000, maxRetries: 1 }))
  await fetching
  await client.close()
  const err = await pending
  t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT)
})

test('close during a retry wait rejects instead of waiting for peers', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  await writer.close()
  const client = await createClient(t, bootstrap)

  const waitForPeers = client._waitForPeers
  const waiting = new Promise((resolve) => {
    client._waitForPeers = (...args) => {
      resolve()
      return waitForPeers.apply(client, args)
    }
  })

  const pending = rejection(client.downloadBlobBlocks(binding, { timeout: 300, maxRetries: 3 }))
  await waiting
  await client.close()
  const err = await pending
  t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT)
})

test('a cancel followed by a close during a retry wait reports the cancel', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  await writer.close()
  const client = await createClient(t, bootstrap)

  const waitForPeers = client._waitForPeers
  const waiting = new Promise((resolve) => {
    client._waitForPeers = (...args) => {
      resolve()
      return waitForPeers.apply(client, args)
    }
  })

  const { signal, abort } = cancellation()
  const pending = rejection(client.downloadBlobBlocks(binding, { timeout: 300, signal }))
  await waiting
  abort()
  await client.close()
  const err = await pending
  t.is(err && err.message, 'Download cancelled')
})

test('a cancel reports as a cancel when the closing store fails the download first', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  const { signal, abort } = cancellation()
  client._getBlobsCore = async () => {
    abort()
    await client.close()
    throw new Error('The corestore is closed')
  }
  const err = await rejection(client.downloadBlobBlocks(binding, { signal }))
  t.is(err && err.message, 'Download cancelled')
})

test('close while a download waits for an earlier release reports a closed client', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  const outputFile = path.join(await tmp(t), 'blob.bin')

  let release = null
  const earlier = new Promise((resolve) => {
    release = resolve
  })
  client._trackRelease(
    client._releaseId(IdEnc.decode(binding.coreKey), binding.blockOffset),
    earlier
  )

  const awaitPendingRelease = client._awaitPendingRelease
  const waiting = new Promise((resolve) => {
    client._awaitPendingRelease = (...args) => {
      resolve()
      return awaitPendingRelease.apply(client, args)
    }
  })

  const pending = rejection(client.downloadBlob(binding, { outputFile }))
  await waiting
  // close() waits for the release too.
  const closing = client.close()
  release()
  const err = await pending
  t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT)
  await closing
})

test('downloadBlobBlocks treats null options as none', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await client.downloadBlobBlocks(binding, null)
  t.is(await storedBlocks(client, binding), binding.blockLength, 'every block is stored')
  t.is(client._seedPeers.lookups.size, 0, 'the seeder lookup is released')

  const err = await rejection(client.downloadBlobBlocks(binding, 'fast'))
  t.is(err && err.code, ERR_CODES.INVALID_OPTIONS, 'options of another type are rejected')

  const signalError = await rejection(client.downloadBlobBlocks(binding, { signal: 'abort' }))
  t.is(signalError && signalError.code, ERR_CODES.INVALID_OPTIONS, 'a signal of another type too')
})

test('clearBlob refuses a seeded blob', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  const err = await rejection(client.clearBlob(binding))
  t.is(err && err.code, ERR_CODES.BLOB_SEEDED)
  t.is(await storedBlocks(client, binding), binding.blockLength, 'the blocks stay')
})

test('clearBlob of an empty blob at a seeded offset is a no-op', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  // An empty blob shares its offset with the blob stored after it.
  await client.clearBlob({ ...binding, blockLength: 0, byteLength: 0 })
  t.is(await storedBlocks(client, binding), binding.blockLength, 'the seeded blocks stay')
})

test('an unseed that waited reports a blob seeded meanwhile as an overlap', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })

  let release = null
  const waiting = new Promise((resolve) => {
    release = resolve
  })
  let reached = null
  const draining = new Promise((resolve) => {
    reached = resolve
  })
  const drain = client._waitForInflightBlocks.bind(client)
  client._waitForInflightBlocks = async (core) => {
    reached()
    await waiting
    return drain(core)
  }

  const inside = { ...binding, blockOffset: binding.blockOffset + 1, blockLength: 2 }
  const unseeding = rejection(client.unseedBlob(inside))
  await draining
  client._waitForInflightBlocks = drain
  await client.seedBlob(binding)
  release()

  const unseedError = await unseeding
  t.is(
    unseedError && unseedError.code,
    ERR_CODES.INVALID_BLOB_BINDING,
    'the same error as an overlap found before the wait'
  )
  t.is(await storedBlocks(client, binding), binding.blockLength, 'the seeded blob keeps its blocks')
})

test('a range that overlaps a seeded blob from another offset does not clear it', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  const inside = { ...binding, blockOffset: binding.blockOffset + 1, blockLength: 2 }
  const seedError = await rejection(client.seedBlob(inside))
  t.is(seedError && seedError.code, ERR_CODES.INVALID_BLOB_BINDING, 'it cannot be seeded as well')
  const clearError = await rejection(client.clearBlob(inside))
  t.is(clearError && clearError.code, ERR_CODES.BLOB_SEEDED)
  t.absent(clearError.message.includes('undefined'), 'the error names no missing detail')
  const unseedError = await rejection(client.unseedBlob(inside))
  t.is(unseedError && unseedError.code, ERR_CODES.INVALID_BLOB_BINDING)

  t.alike(seededBindings(client), [binding], 'the blob stays seeded')
  t.is(await storedBlocks(client, binding), binding.blockLength, 'and keeps its blocks')
})

test('downloading a seeded blob leaves its announcement in place', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  await Promise.all([downloadAndHash(t, seeder, binding), downloadAndHash(t, seeder, binding)])
  t.ok(announcesAsServer(seeder), 'the seed is still announced')

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'and another device finds it')
})

test('downloading a seeded blob without keepBlocks does not clear it', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  t.is(await downloadAndHash(t, seeder, binding), binding.sha256, 'the file is rewritten')
  t.is(await storedBlocks(seeder, binding), binding.blockLength, 'the blocks stay')

  const controller = cancellation()
  const cancelled = rejection(downloadAndHash(t, seeder, binding, { signal: controller.signal }))
  controller.abort()
  t.ok(await cancelled, 'a cancelled download rejects')
  t.is(await storedBlocks(seeder, binding), binding.blockLength, 'a cancel keeps them too')
})

test('a download and an unseed of the same blob at once both settle', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)

  const [hash] = await Promise.all([
    downloadAndHash(t, seeder, binding),
    seeder.unseedBlob(binding)
  ])
  t.is(hash, binding.sha256, 'the download completes')
  t.alike(seeder.getSeededBlobs(), [], 'the blob is no longer seeded')
  t.is(await storedBlocks(seeder, binding), 0, 'no blocks are left behind')
})

test('a clear that waited does not clear a blob seeded meanwhile from another offset', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })

  let release = null
  const waiting = new Promise((resolve) => {
    release = resolve
  })
  let reached = null
  const draining = new Promise((resolve) => {
    reached = resolve
  })
  const drain = client._waitForInflightBlocks.bind(client)
  client._waitForInflightBlocks = async (core) => {
    reached()
    await waiting
    return drain(core)
  }

  const inside = { ...binding, blockOffset: binding.blockOffset + 1, blockLength: 2 }
  const clearing = rejection(client.clearBlob(inside))
  await draining
  client._waitForInflightBlocks = drain
  await client.seedBlob(binding)
  release()

  const clearError = await clearing
  t.is(clearError && clearError.code, ERR_CODES.BLOB_SEEDED, 'the clear reports the seed')
  t.absent(clearError.message.includes('undefined'), 'with a complete message')
  t.is(await storedBlocks(client, binding), binding.blockLength, 'the seeded blob keeps its blocks')
})

test('a seed waits for a running clear of an overlapping range', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })

  let release = null
  const waiting = new Promise((resolve) => {
    release = resolve
  })
  let reached = null
  const started = new Promise((resolve) => {
    reached = resolve
  })
  const clearBlocks = client._clearBlobBlocks.bind(client)
  client._clearBlobBlocks = async (...args) => {
    reached()
    await waiting
    return clearBlocks(...args)
  }

  const inside = { ...binding, blockOffset: binding.blockOffset + 1, blockLength: 2 }
  const clearing = client.clearBlob(inside)
  await started
  const seeding = rejection(client.seedBlob(binding))
  await new Promise((resolve) => setTimeout(resolve, 100))
  release()
  await clearing

  const seedError = await seeding
  t.is(
    seedError && seedError.code,
    ERR_CODES.BLOB_BLOCKS_MISSING,
    'the seed sees the cleared blocks'
  )
  t.alike(client.getSeededBlobs(), [], 'and nothing is announced')
})

test('a clear that starts right after the block check finds the blob seeded', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })

  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  const start = binding.blockOffset
  let clearing = null
  let checks = 0
  const overlappingClears = client._overlappingClears
  client._overlappingClears = (...args) => {
    // The second look is the one after the blocks were checked.
    if (++checks === 2) {
      queueMicrotask(() => {
        clearing = client._clearUnlessSeeded(core, start, start + binding.blockLength, false)
      })
    }
    return overlappingClears.apply(client, args)
  }

  await client.seedBlob(binding)
  await clearing
  await core.close()
  t.is(client.getSeededBlobs().length, 1)
  t.is(await storedBlocks(client, binding), binding.blockLength, 'the seeded blocks stay')
})

test('a seed racing a download release never seeds cleared blocks', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  for (const seedFirst of [true, false]) {
    await downloadAndHash(t, client, binding, { keepBlocks: true })

    const racers = seedFirst
      ? [client.seedBlob(binding), downloadAndHash(t, client, binding)]
      : [downloadAndHash(t, client, binding), client.seedBlob(binding)]
    await Promise.allSettled(racers)

    // The download may finish while the seed is still being set up.
    const releasing = downloadAndHash(t, client, binding)
    const seeding = rejection(client.seedBlob(binding))
    await releasing
    await seeding

    const seeded = client.getSeededBlobs().length === 1
    const blocks = await storedBlocks(client, binding)
    t.ok(!seeded || blocks === binding.blockLength, 'a seeded blob holds every block')

    await client.unseedBlob(binding)
  }
})

test('a download release that starts during seedBlob waits for its outcome', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })

  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  const end = binding.blockOffset + binding.blockLength

  const seeding = client.seedBlob(binding)
  const releasing = client._releaseDownload(core, null, null, binding.blockOffset, end)
  await Promise.all([seeding, releasing])

  t.alike(seededBindings(client), [binding], 'the blob is seeded')
  t.is(await storedBlocks(client, binding), binding.blockLength, 'and its blocks were not cleared')
})

test('unseeding one blob leaves another on the same core served', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 3)
  const [first, second, third] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, first, { keepBlocks: true })
  await downloadAndHash(t, seeder, second, { keepBlocks: true })
  await downloadAndHash(t, seeder, third)
  await seeder.seedBlob(first)
  await seeder.seedBlob(second)
  t.is(seeder.getSeededBlobs().length, 2)
  await writer.close()

  await seeder.unseedBlob(first)
  t.alike(seededBindings(seeder), [second], 'only the other blob is listed')
  t.is(await storedBlocks(seeder, second), second.blockLength, 'its blocks are untouched')

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, second), second.sha256, 'the seeded blob downloads')
  t.ok(
    await rejection(downloadAndHash(t, receiver, first, UNREACHABLE)),
    'the unseeded blob does not'
  )
  t.ok(
    await rejection(downloadAndHash(t, receiver, third, UNREACHABLE)),
    'a blob that was never kept does not'
  )
})

test('close during seedBlob settles the call and later calls report a closed client', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })

  const seeding = rejection(client.seedBlob(binding))
  await client.close()
  const err = await seeding
  t.ok(err === null || err.code === ERR_CODES.FAILED_TO_CONNECT, 'the pending seed settles')

  const afterSeed = await rejection(client.seedBlob(binding))
  t.is(afterSeed && afterSeed.code, ERR_CODES.FAILED_TO_CONNECT)
  const afterUnseed = await rejection(client.unseedBlob(binding))
  t.is(afterUnseed && afterUnseed.code, ERR_CODES.FAILED_TO_CONNECT)
  const afterDownload = await rejection(downloadAndHash(t, client, binding))
  t.is(afterDownload && afterDownload.code, ERR_CODES.FAILED_TO_CONNECT)
  const afterModel = await rejection(client.downloadModel('models/model.bin', 's3'))
  t.is(afterModel && afterModel.code, ERR_CODES.FAILED_TO_CONNECT)
  const afterClear = await rejection(client.clearBlob(binding))
  t.is(afterClear && afterClear.code, ERR_CODES.FAILED_TO_CONNECT)
  t.alike(client.getSeededBlobs(), [])
})

test('close during the announcement of a seed or a resume reports a closed client', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings

  for (const announce of ['seedBlob', 'resumeSeeding']) {
    const client = await createClient(t, bootstrap)
    await downloadAndHash(t, client, binding, { keepBlocks: true })
    if (announce === 'resumeSeeding') {
      await client.seedBlob(binding)
      await client.pauseSeeding()
    }

    // Hyperswarm's flushed() rejects when the swarm fails to listen.
    const join = client.hyperswarm.join.bind(client.hyperswarm)
    client.hyperswarm.join = (...args) => {
      const discovery = join(...args)
      discovery.flushed = async () => {
        await client.close()
        throw new Error('Server is closed')
      }
      return discovery
    }
    const err = await rejection(client[announce](binding))
    t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT, `${announce} reports the closed client`)
    t.alike(client.getSeededBlobs(), [])
  }
})

test('a download does not wait for a seed or an unseed to reach the DHT', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })

  let reachDht = null
  const dht = new Promise((resolve) => {
    reachDht = resolve
  })
  const join = client.hyperswarm.join.bind(client.hyperswarm)
  client.hyperswarm.join = (topic, opts) => {
    const discovery = join(topic, opts)
    if (!opts.server) return discovery
    const destroy = discovery.destroy.bind(discovery)
    discovery.flushed = () => dht
    discovery.destroy = async () => {
      await dht
      return destroy()
    }
    return discovery
  }

  const settled = []
  const seeding = client.seedBlob(binding).then(() => settled.push('seed'))
  t.is(await downloadAndHash(t, client, binding), binding.sha256)
  const unseeding = client.unseedBlob(binding).then(() => settled.push('unseed'))
  t.is(await downloadAndHash(t, client, binding), binding.sha256)
  t.alike(settled, [], 'both calls still wait for the DHT')

  reachDht()
  await Promise.all([seeding, unseeding])
  t.alike(client.getSeededBlobs(), [])
  t.is(await storedBlocks(client, binding), 0, 'the unseed cleared the blocks')
})

test('close during a repeated seedBlob keeps the blob seeded until the store closed', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  // The store closes last, so a download release can still run after the seed call failed.
  let seededAtStoreClose = 0
  let err = null
  const closeStore = client.corestore.close.bind(client.corestore)
  const [seed] = client._seeding.seeds.values()
  let closing = null
  seed.discovery.flushed = () => {
    closing = client.close()
    return Promise.resolve(true)
  }
  const seeding = rejection(client.seedBlob(binding))
  client.corestore.close = async () => {
    err = await seeding
    seededAtStoreClose = client.getSeededBlobs().length
    return closeStore()
  }
  await seeding
  await closing
  t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT)
  t.is(seededAtStoreClose, 1, 'a late release still finds the seed')
  t.alike(client.getSeededBlobs(), [])
})

test('close during unseedBlob settles the call', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  const unseeding = rejection(client.unseedBlob(binding))
  await client.close()
  const err = await unseeding
  t.ok(err === null || err.code === ERR_CODES.FAILED_TO_CONNECT, 'the pending unseed settles')
  t.alike(client.getSeededBlobs(), [])
})

test('close during the clear of an unseed or a clearBlob lets the clear finish', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings

  for (const clear of ['unseedBlob', 'clearBlob']) {
    const storage = await tmp(t)
    const client = await createClient(t, bootstrap, storage)
    await downloadAndHash(t, client, binding, { keepBlocks: true })
    if (clear === 'unseedBlob') await client.seedBlob(binding)

    // The close starts after the call opened the core and before it clears.
    const waitForInflightBlocks = client._waitForInflightBlocks.bind(client)
    let closing = null
    client._waitForInflightBlocks = async (core) => {
      closing ??= client.close()
      await new Promise((resolve) => setTimeout(resolve, 50))
      return waitForInflightBlocks(core)
    }
    t.is(await rejection(client[clear](binding)), null, `${clear} succeeds`)
    await closing

    const reopened = await createClient(t, bootstrap, storage)
    t.is(await storedBlocks(reopened, binding), 0, 'the blocks are gone')
    await reopened.close()
  }
})

test('close during a download to a file reports a closed client', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  // The store closes once the download has opened the core and joined the swarm.
  const streamBlobToFile = client._streamBlobToFile.bind(client)
  client._streamBlobToFile = async (...args) => {
    await client.close()
    return streamBlobToFile(...args)
  }
  const err = await rejection(downloadAndHash(t, client, binding))
  t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT, 'not the error of the closed core')
})

test('a download release that runs during close keeps the blocks of a seeded blob', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const storage = await tmp(t)
  const client = await createClient(t, bootstrap, storage)

  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)

  // Stands in for a cancelled download that releases while close() tears down.
  const destroy = client.hyperswarm.destroy.bind(client.hyperswarm)
  client.hyperswarm.destroy = async (...args) => {
    const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
    await core.ready()
    const end = binding.blockOffset + binding.blockLength
    await client._releaseDownload(core, null, null, binding.blockOffset, end)
    return destroy(...args)
  }
  await client.close()

  const reopened = await createClient(t, bootstrap, storage)
  t.is(await storedBlocks(reopened, binding), binding.blockLength, 'the blocks are still stored')
  await reopened.seedBlob(binding)
  t.alike(seededBindings(reopened), [binding], 'and the blob seeds again')
})

test('a seeder serves at most maxSeedPeers peers at once', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap, null, { maxSeedPeers: 1 })

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  const first = await createClient(t, bootstrap)
  const running = holdSeeders(first, binding)
  t.is(await downloadAndHash(t, first, binding), binding.sha256, 'the first peer is served')
  t.is(seeder._seedPeers.inbound.size, 1)

  const second = await createClient(t, bootstrap)
  const err = await rejection(downloadAndHash(t, second, binding, UNREACHABLE))
  t.ok(err, 'a peer over the limit is refused')
  t.is(seeder._seedPeers.inbound.size, 1)

  first._seedPeers.lookups.delete(running)
  first._seedPeers.dropSeedersIfIdle()
  t.is(await downloadAndHash(t, second, binding), binding.sha256, 'served once a slot frees up')
})

test('a finished download gives its seeder slot back', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap, null, { maxSeedPeers: 1 })

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  const first = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, first, binding), binding.sha256)
  for (let i = 0; i < 50 && seeder._seedPeers.inbound.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder._seedPeers.inbound.size, 0, 'the downloader disconnected after its download')

  const second = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, second, binding), binding.sha256, 'the next peer is served')
})

test('a seeder found on the core topic after it connected stays connected', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  const client = await createClient(t, bootstrap)
  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, binding)
  await client.hyperswarm.flush()
  const [[conn, peerInfo]] = client._seedPeers.seeders

  await seeder.hyperswarm.join(core.discoveryKey, { server: true, client: false }).flushed()
  await client.hyperswarm.join(core.discoveryKey, { server: false, client: true }).flushed()
  t.is(peerInfo.topics.length, 2, 'the peer was found on both topics')

  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
  t.absent(conn.destroying, 'the connection stays open')
  t.is(client._seedPeers.seeders.size, 0, 'and no longer counts as a seeder')
})

test('a seeder connection that opens after its download released is closed', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  const client = await createClient(t, bootstrap)

  // Kept before anyone seeds the blob, so the next download reads local blocks.
  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)

  // Stands in for a slow dial: the connection reaches the client late.
  const emit = client.hyperswarm.emit.bind(client.hyperswarm)
  const late = []
  client.hyperswarm.emit = (event, ...args) => {
    if (event !== 'connection') return emit(event, ...args)
    late.push(args)
    return true
  }

  t.is(await downloadAndHash(t, client, binding, { keepBlocks: true }), binding.sha256)
  for (let i = 0; i < 50 && late.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  client.hyperswarm.emit = emit
  t.ok(late.length > 0, 'the seeder was dialled')
  t.is(client._seedPeers.lookups.size, 0, 'after the download released')

  for (const args of late) emit('connection', ...args)
  for (let i = 0; i < 50 && seeder._seedPeers.inbound.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder._seedPeers.inbound.size, 0, 'the seeder slot is given back')
  t.is(client._seedPeers.seeders.size, 0)
})

test('a finished download gives its seeders back while another one runs', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [finished, running] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, finished, { keepBlocks: true })
  await seeder.seedBlob(finished)
  await writer.close()

  const client = await createClient(t, bootstrap)
  const core = client.corestore.get({ key: IdEnc.decode(running.coreKey) })
  await core.ready()
  const runningLookup = client._lookupSeeders(core, running)
  const seedLookup = client._lookupSeeders(core, finished)
  await client.hyperswarm.flush()
  t.is(client._seedPeers.seeders.size, 1, 'the seeder is connected')

  client._seedPeers.release(seedLookup)
  t.is(client._seedPeers.seeders.size, 0, 'its slot is free for the running download')
  client._seedPeers.release(runningLookup)
  await core.close()
})

test('a client that serves dials no seeder of a finished download while another runs', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 3)
  const [finished, running, own] = bindings
  for (let i = 0; i < 3; i++) {
    const seeder = await createClient(t, bootstrap)
    await downloadAndHash(t, seeder, finished, { keepBlocks: true })
    await seeder.seedBlob(finished)
  }

  const client = await createClient(t, bootstrap, null, { swarm: { maxPeers: 1 } })
  await downloadAndHash(t, client, own, { keepBlocks: true })
  await client.seedBlob(own)
  await writer.close()
  const swarm = client.hyperswarm
  for (let i = 0; i < 50 && swarm.connections.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  const core = client.corestore.get({ key: IdEnc.decode(running.coreKey) })
  await core.ready()
  const runningLookup = client._lookupSeeders(core, running)
  const seedLookup = client._lookupSeeders(core, finished)
  await swarm.flush()
  for (let i = 0; i < 50 && client._seedPeers.seeders.size === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(client._seedPeers.seeders.size, 1, 'one seeder takes the only slot')
  t.ok(swarm._queue.length > 0, 'the others are queued')

  client._seedPeers.release(seedLookup)
  t.is(swarm._queue.length, 0, 'the queued seeders are forgotten')
  t.is(client._seedPeers.seeders.size, 1, 'the connected one may be fetching and stays')

  await client.unseedBlob(own)
  t.is(client._seedPeers.seeders.size, 0, 'until the client serves nothing')
  client._seedPeers.release(runningLookup)
  await core.close()
})

test('seeders still queued when a download releases are not dialled', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  for (let i = 0; i < 4; i++) {
    const seeder = await createClient(t, bootstrap)
    await downloadAndHash(t, seeder, binding, { keepBlocks: true })
    await seeder.seedBlob(binding)
  }

  const client = await createClient(t, bootstrap, null, { swarm: { maxPeers: 1 } })
  const swarm = client.hyperswarm
  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, binding)
  await swarm.flush()
  const queued = [...swarm.peers.values()].filter((peer) => peer.queued)
  t.ok(queued.length > 0, 'the peer cap holds seeders back')

  const dialled = []
  const connect = swarm._connect.bind(swarm)
  swarm._connect = (peerInfo, ...args) => {
    dialled.push(peerInfo)
    return connect(peerInfo, ...args)
  }

  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
  t.is(swarm._queue.length, 0, 'the queue is emptied')
  for (let i = 0; i < 50 && swarm.connections.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await new Promise((resolve) => setTimeout(resolve, 500))
  t.absent(
    queued.some((peer) => dialled.includes(peer)),
    'the freed slot goes to none of them'
  )
})

test('a seeder in retry backoff is dialled again only while a download needs it', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  for (const needed of [false, true]) {
    const client = await createClient(t, bootstrap)
    const swarm = client.hyperswarm
    const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
    await core.ready()
    const seedLookup = client._lookupSeeders(core, binding)
    const other = needed ? client._lookupSeeders(core, binding) : null
    await swarm.flush()
    const [[conn, peerInfo]] = client._seedPeers.seeders
    const closed = new Promise((resolve) => conn.once('close', resolve))
    conn.destroy()
    await closed
    await new Promise((resolve) => setTimeout(resolve, 0))
    t.ok(peerInfo.waiting, 'the seeder waits to be dialled again')

    const attempted = swarm.stats.connects.client.attempted
    await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
    // Longer than hyperswarm's first retry backoff.
    await new Promise((resolve) => setTimeout(resolve, 3500))
    const dialled = swarm.stats.connects.client.attempted - attempted
    if (needed) t.ok(dialled > 0, 'another download still gets it back')
    else t.is(dialled, 0, 'no download is left to dial it for')
    if (other) client._seedPeers.release(other)
  }
})

test('a client that seeds also gives its seeder slot back', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [served, own] = bindings
  const seeder = await createClient(t, bootstrap, null, { maxSeedPeers: 1 })
  await downloadAndHash(t, seeder, served, { keepBlocks: true })
  await seeder.seedBlob(served)

  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, own, { keepBlocks: true })
  await client.seedBlob(own)
  await writer.close()

  t.is(await downloadAndHash(t, client, served), served.sha256)
  for (let i = 0; i < 50 && seeder._seedPeers.inbound.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder._seedPeers.inbound.size, 0, 'the slot is free while the client keeps seeding')

  t.is(await downloadAndHash(t, seeder, own), own.sha256, 'and the client still serves its blob')
})

test('a client that seeds a blob does not redial its other seeders after a download of it', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)

  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, binding, { keepBlocks: true })
  await client.seedBlob(binding)
  await writer.close()

  const swarm = client.hyperswarm
  const core = client.corestore.get({ key: IdEnc.decode(binding.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, binding)
  await swarm.flush()
  t.is(client._seedPeers.seeders.size, 1, 'the other seeder is connected')

  const dialled = []
  const connect = swarm._connect.bind(swarm)
  swarm._connect = (peerInfo, ...args) => {
    dialled.push(peerInfo)
    return connect(peerInfo, ...args)
  }

  // The client's own seed keeps the blob's topic joined after the release.
  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
  // Longer than hyperswarm's first retry backoff.
  await new Promise((resolve) => setTimeout(resolve, 2500))
  // The writer went offline while connected, so hyperswarm does redial that one.
  const seederKey = seeder.hyperswarm.keyPair.publicKey
  t.absent(
    dialled.some((peer) => b4a.equals(peer.publicKey, seederKey)),
    'the closed seeder is not dialled again'
  )
})

test('a seeder that dialled in and hung up is dialled back while a download needs it', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t, 2)
  const [wanted, own] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, wanted, { keepBlocks: true })
  await seeder.seedBlob(wanted)

  const client = await createClient(t, bootstrap)
  await downloadAndHash(t, client, own, { keepBlocks: true })
  await client.seedBlob(own)
  await writer.close()

  // The seeder dials the client for a download of its own and stays connected.
  const running = {}
  seeder._seedPeers.lookups.add(running)
  t.is(await downloadAndHash(t, seeder, own), own.sha256)
  t.is(client._seedPeers.inbound.size, 1, 'the seeder dialled in')

  // The client's lookup finds the seeder already connected, so it dials nothing.
  const core = client.corestore.get({ key: IdEnc.decode(wanted.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, wanted)
  await client.hyperswarm.flush()
  t.is(client._seedPeers.seeders.size, 0, 'the download runs over the connection it has')

  seeder._seedPeers.lookups.delete(running)
  seeder._seedPeers.dropSeedersIfIdle()
  for (let i = 0; i < 50 && client._seedPeers.seeders.size === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(client._seedPeers.seeders.size, 1, 'the client dialled the seeder back')

  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
  t.is(client._seedPeers.lookups.size, 0)
})

test('maxSeedPeers must be a positive integer', async (t) => {
  for (const maxSeedPeers of [0, -1, 1.5, '4']) {
    let err = null
    try {
      new QVACRegistryClient({ storage: await tmp(t), logger: { enabled: false }, maxSeedPeers })
    } catch (e) {
      err = e
    }
    t.is(err && err.code, ERR_CODES.INVALID_OPTIONS, `rejects ${JSON.stringify(maxSeedPeers)}`)
  }
})

test('a served peer does not use up a connection the client dials with', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  const dialled = seeder.hyperswarm.maxPeers

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)

  const receiver = await createClient(t, bootstrap)
  holdSeeders(receiver, binding)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256)
  t.is(seeder._seedPeers.inbound.size, 1, 'the receiver dialled in')
  t.is(seeder.hyperswarm.maxPeers, dialled + 1, 'the cap grows by the served peer')

  await receiver.close()
  for (let i = 0; i < 50 && seeder._seedPeers.inbound.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder.hyperswarm.maxPeers, dialled, 'and shrinks back when it leaves')
})

test('a served peer gives its slot back before the swarm fills the free one', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)
  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  const dialled = seeder.hyperswarm.maxPeers

  const listeners = []
  const conn = {
    destroy() {},
    on(event, listener) {
      if (event === 'close') listeners.push(listener)
    },
    once(event, listener) {
      this.on(event, listener)
    },
    prependOnceListener(event, listener) {
      if (event === 'close') listeners.unshift(listener)
    }
  }

  // Hyperswarm adds its close handler before it hands the connection over,
  // and that handler dials a queued peer when the cap leaves room.
  let capAtClose = null
  conn.on('close', () => (capAtClose = seeder.hyperswarm.maxPeers))
  t.ok(seeder._seedPeers._acceptInbound(conn, { topics: [] }), 'the peer is served')
  t.is(seeder.hyperswarm.maxPeers, dialled + 1)

  for (const listener of listeners.splice(0)) listener()
  t.is(capAtClose, dialled, 'the cap is back before the swarm looks at it')
})

test('a peer cap lifted while a peer is served is restored with that peer counted', (t) => {
  const swarm = {
    maxPeers: 2,
    connecting: 0,
    connections: new Set(['a', 'b']),
    peers: new Map([
      ['a', {}],
      ['b', {}],
      ['c', { queued: true }],
      ['d', { queued: true }]
    ]),
    _queue: { length: 2 }
  }

  const releaseLift = liftPeerCap(swarm)
  t.is(swarm.maxPeers, 4, 'lifted to the peers found')
  const releaseSlot = reservePeerSlot(swarm)
  t.is(swarm.maxPeers, 5)
  releaseLift()
  t.is(swarm.maxPeers, 3, 'the configured cap plus the served peer')
  releaseSlot()
  releaseSlot()
  t.is(swarm.maxPeers, 2)
})

test('served peers do not count towards the most a lift dials', (t) => {
  const peers = new Map()
  for (let i = 0; i < 80; i++) peers.set(String(i), { queued: i >= 70 })
  const swarm = {
    maxPeers: 8,
    connecting: 0,
    connections: new Set(),
    peers,
    _queue: { length: 10 }
  }

  const releaseSlots = []
  for (let i = 0; i < 62; i++) {
    swarm.connections.add(`served-${i}`)
    releaseSlots.push(reservePeerSlot(swarm))
  }
  for (let i = 0; i < 8; i++) swarm.connections.add(`dialled-${i}`)
  t.is(swarm.maxPeers, 70, 'above the most a lift raises a cap to')

  const releaseLift = liftPeerCap(swarm)
  t.ok(releaseLift, 'the cap still lifts for the peers the client dials')
  t.is(swarm.maxPeers, 80, 'to the peers found')

  releaseLift()
  for (const releaseSlot of releaseSlots) releaseSlot()
  t.is(swarm.maxPeers, 8)
})

test('the last unseed keeps inbound peers until a running download releases', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap)

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)

  const receiver = await createClient(t, bootstrap)
  holdSeeders(receiver, binding)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256)
  t.is(seeder._seedPeers.inbound.size, 1, 'the receiver dialled in')

  const lookup = {}
  seeder._seedPeers.lookups.add(lookup)
  await seeder.unseedBlob(binding, { clearBlocks: false })
  t.is(seeder._seedPeers.inbound.size, 1, 'kept while a download is running')

  seeder._seedPeers.lookups.delete(lookup)
  seeder._seedPeers.dropInboundIfIdle()
  t.is(seeder._seedPeers.inbound.size, 0, 'dropped once it has released')
})

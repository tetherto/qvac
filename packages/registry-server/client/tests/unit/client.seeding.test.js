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
const QVACRegistryClient = require('../../lib/client')
const { createSwarm, liftPeerCap, reservePeerSlot } = require('../../lib/swarm')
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

function announcesAsServer(client) {
  const swarm = client.hyperswarm
  return swarm.listening !== null || [...swarm._discovery.values()].some((d) => d.isServer)
}

async function downloadAndHash(t, client, binding, options = {}) {
  const outputFile = path.join(await tmp(t), 'blob.bin')
  await client.downloadBlob(binding, { outputFile, ...options })
  return sha256(await fs.promises.readFile(outputFile))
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
  t.alike(seeder.getSeededBlobs(), [binding], 'the blob is listed once')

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
  t.is(seeder._inboundConnections.size, 0, 'peers that dialled in are disconnected')

  const err = await rejection(downloadAndHash(t, receiver, binding, UNREACHABLE))
  t.ok(err, 'the kept blocks are no longer served')

  await seeder.seedBlob(binding)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'seeding again serves them')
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
    { ...binding, blockLength: '4' }
  ]) {
    const seedError = await rejection(client.seedBlob(invalid))
    t.is(seedError && seedError.code, ERR_CODES.INVALID_BLOB_BINDING)
    const unseedError = await rejection(client.unseedBlob(invalid))
    t.is(unseedError && unseedError.code, ERR_CODES.INVALID_BLOB_BINDING)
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

  t.alike(client.getSeededBlobs(), [binding], 'the blob stays seeded')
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
  await seeder.downloadBlobBlocks(binding)
  seeder._lookupSeeders = lookupSeeders
  t.is(lookups, 0, 'a second call finds the blocks without looking for peers')

  await seeder.seedBlob(binding)
  await writer.close()

  const receiver = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256, 'sha256 matches')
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
  await client.close()
  release()
  const err = await pending
  t.is(err && err.code, ERR_CODES.FAILED_TO_CONNECT)
})

test('downloadBlobBlocks treats null options as none', async (t) => {
  const { bootstrap, bindings } = await setup(t)
  const [binding] = bindings
  const client = await createClient(t, bootstrap)

  await client.downloadBlobBlocks(binding, null)
  t.is(await storedBlocks(client, binding), binding.blockLength, 'every block is stored')
  t.is(client._activeLookups.size, 0, 'the seeder lookup is released')

  const err = await rejection(client.downloadBlobBlocks(binding, 'fast'))
  t.is(err && err.code, ERR_CODES.INVALID_OPTIONS, 'options of another type are rejected')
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

  t.alike(client.getSeededBlobs(), [binding], 'the blob stays seeded')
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

  t.alike(client.getSeededBlobs(), [binding], 'the blob is seeded')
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
  t.alike(seeder.getSeededBlobs(), [second], 'only the other blob is listed')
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
  t.alike(reopened.getSeededBlobs(), [binding], 'and the blob seeds again')
})

test('a seeder serves at most maxSeedPeers peers at once', async (t) => {
  const { bootstrap, writer, bindings } = await setup(t)
  const [binding] = bindings
  const seeder = await createClient(t, bootstrap, null, { maxSeedPeers: 1 })

  await downloadAndHash(t, seeder, binding, { keepBlocks: true })
  await seeder.seedBlob(binding)
  await writer.close()

  const first = await createClient(t, bootstrap)
  const running = {}
  first._activeLookups.add(running)
  t.is(await downloadAndHash(t, first, binding), binding.sha256, 'the first peer is served')
  t.is(seeder._inboundConnections.size, 1)

  const second = await createClient(t, bootstrap)
  const err = await rejection(downloadAndHash(t, second, binding, UNREACHABLE))
  t.ok(err, 'a peer over the limit is refused')
  t.is(seeder._inboundConnections.size, 1)

  first._activeLookups.delete(running)
  first._dropSeederConnectionsIfIdle()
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
  for (let i = 0; i < 50 && seeder._inboundConnections.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder._inboundConnections.size, 0, 'the downloader disconnected after its download')

  const second = await createClient(t, bootstrap)
  t.is(await downloadAndHash(t, second, binding), binding.sha256, 'the next peer is served')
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
  t.is(client._activeLookups.size, 0, 'after the download released')

  for (const args of late) emit('connection', ...args)
  for (let i = 0; i < 50 && seeder._inboundConnections.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder._inboundConnections.size, 0, 'the seeder slot is given back')
  t.is(client._seederConnections.size, 0)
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
  for (let i = 0; i < 50 && seeder._inboundConnections.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder._inboundConnections.size, 0, 'the slot is free while the client keeps seeding')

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
  t.is(client._seederConnections.size, 1, 'the other seeder is connected')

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
  seeder._activeLookups.add(running)
  t.is(await downloadAndHash(t, seeder, own), own.sha256)
  t.is(client._inboundConnections.size, 1, 'the seeder dialled in')

  // The client's lookup finds the seeder already connected, so it dials nothing.
  const core = client.corestore.get({ key: IdEnc.decode(wanted.coreKey) })
  await core.ready()
  const seedLookup = client._lookupSeeders(core, wanted)
  await client.hyperswarm.flush()
  t.is(client._seederConnections.size, 0, 'the download runs over the connection it has')

  seeder._activeLookups.delete(running)
  seeder._dropSeederConnectionsIfIdle()
  for (let i = 0; i < 50 && client._seederConnections.size === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(client._seederConnections.size, 1, 'the client dialled the seeder back')

  await client._releaseDownload(core, null, null, undefined, undefined, { seedLookup })
  t.is(client._activeLookups.size, 0)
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
  receiver._activeLookups.add({})
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256)
  t.is(seeder._inboundConnections.size, 1, 'the receiver dialled in')
  t.is(seeder.hyperswarm.maxPeers, dialled + 1, 'the cap grows by the served peer')

  await receiver.close()
  for (let i = 0; i < 50 && seeder._inboundConnections.size > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  t.is(seeder.hyperswarm.maxPeers, dialled, 'and shrinks back when it leaves')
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
  receiver._activeLookups.add({})
  t.is(await downloadAndHash(t, receiver, binding), binding.sha256)
  t.is(seeder._inboundConnections.size, 1, 'the receiver dialled in')

  const lookup = {}
  seeder._activeLookups.add(lookup)
  await seeder.unseedBlob(binding, { clearBlocks: false })
  t.is(seeder._inboundConnections.size, 1, 'kept while a download is running')

  seeder._activeLookups.delete(lookup)
  seeder._dropInboundIfIdle()
  t.is(seeder._inboundConnections.size, 0, 'dropped once it has released')
})

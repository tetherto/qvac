'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('#fs')
const path = require('#path')
const Corestore = require('corestore')
const Hyperblobs = require('hyperblobs')
const QVACRegistryClient = require('../../lib/client')
const { ERR_CODES } = require('../../utils/error')

const PAYLOAD_BYTES = 4 * 1024 * 1024
const STORED_BLOCKS = 4
// Long enough that an attempt failing on its own timeout is told apart from one
// failing on the storage error.
const TIMEOUT_MS = 5000

function exists(file) {
  return fs.promises.stat(file).then(
    () => true,
    () => false
  )
}

function enospc() {
  const err = new Error('While appending to file: reader/db/000004.log: No space left on device')
  err.code = 'ENOSPC'
  return err
}

// Builds a writer and a reader corestore replicating over a local stream, plus a
// client that downloads from the reader. With `fullAfterBlocks` set, the reader
// stores that many blocks and then fails every write the way rocksdb-native does
// on a full disk, so hypercore's own replicator handles the failure.
async function setup(t, { fullAfterBlocks = null, storageError = enospc } = {}) {
  const root = await tmp(t)

  const writerStore = new Corestore(path.join(root, 'writer'))
  const writerCore = writerStore.get({ name: 'blobs' })
  await writerCore.ready()
  const writerBlobs = new Hyperblobs(writerCore)
  await writerBlobs.ready()
  const pointer = await writerBlobs.put(Buffer.alloc(PAYLOAD_BYTES, 1))
  const binding = { coreKey: writerCore.key, ...pointer }

  const readerStore = new Corestore(path.join(root, 'reader'))
  const readerCore = readerStore.get({ key: writerCore.key })
  await readerCore.ready()
  const readerBlobs = new Hyperblobs(readerCore)
  await readerBlobs.ready()

  const verificationErrors = []
  readerCore.on('verification-error', (err) => verificationErrors.push(err))

  if (fullAfterBlocks !== null) {
    const verify = readerCore.core.verify
    let stored = 0
    readerCore.core.verify = function (...args) {
      if (stored++ < fullAfterBlocks) return verify.apply(this, args)
      return Promise.reject(new Error('Batch was not applied', { cause: storageError() }))
    }
  }

  const writerReplication = writerStore.replicate(true)
  const readerReplication = readerStore.replicate(false)
  writerReplication.pipe(readerReplication).pipe(writerReplication)
  writerReplication.on('error', () => {})
  readerReplication.on('error', () => {})

  t.teardown(async () => {
    readerReplication.destroy()
    writerReplication.destroy()
    await readerStore.close()
    await writerStore.close()
  })

  const retries = []
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = {
    info() {},
    debug() {},
    error() {},
    warn(message) {
      if (message.startsWith('Retrying')) retries.push(message)
    }
  }
  client.ready = () => Promise.resolve()
  client.hyperswarm = { join() {}, flush: () => Promise.resolve() }
  client._getBlobsCore = () => Promise.resolve({ core: readerCore, blobs: readerBlobs })

  return { root, binding, client, retries, verificationErrors, readerStore }
}

test('a full disk fails the download with STORAGE_FULL instead of retrying a timeout', async (t) => {
  const { root, binding, client, retries, verificationErrors } = await setup(t, {
    fullAfterBlocks: STORED_BLOCKS
  })

  const started = Date.now()
  let error = null
  try {
    await client.downloadBlob(binding, {
      outputFile: path.join(root, 'model.bin'),
      timeout: TIMEOUT_MS,
      maxRetries: 3
    })
  } catch (err) {
    error = err
  }
  const elapsed = Date.now() - started

  t.ok(verificationErrors.length > 0, 'hypercore reported the failed write as a verification-error')
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL')
  t.is(error?.name, 'STORAGE_FULL')
  t.ok(error?.message.includes('No space left on device'), 'the message names the storage error')
  t.is(error?.cause?.cause?.code, 'ENOSPC', 'keeps the storage error as the cause')
  t.is(retries.length, 0, 'does not retry')
  t.ok(elapsed < TIMEOUT_MS, `fails before the request timeout (${elapsed} ms)`)
  t.absent(await exists(path.join(root, 'model.bin')), 'removes the partial output file')
})

test('a full disk while writing the output file also rejects with STORAGE_FULL', async (t) => {
  const { root, binding, client } = await setup(t)
  const outputFile = path.join(root, 'model.bin')

  const createWriteStream = fs.createWriteStream
  t.teardown(() => {
    fs.createWriteStream = createWriteStream
  })
  fs.createWriteStream = function (file, options) {
    const writer = createWriteStream.call(this, file, options)
    if (file === outputFile) setTimeout(() => writer.destroy(enospc()), 0)
    return writer
  }

  await t.exception(
    () => client.downloadBlob(binding, { outputFile, timeout: TIMEOUT_MS, maxRetries: 3 }),
    /Not enough disk space/,
    'rejects with STORAGE_FULL'
  )
  t.absent(await exists(outputFile), 'removes the partial output file')
})

test('a full disk destroys a streamed download with STORAGE_FULL', async (t) => {
  const { binding, client } = await setup(t, { fullAfterBlocks: STORED_BLOCKS })

  const { artifact } = await client.downloadBlob(binding, { timeout: TIMEOUT_MS })
  const error = await new Promise((resolve) => {
    artifact.stream.on('data', () => {})
    artifact.stream.on('error', resolve)
    artifact.stream.on('end', () => resolve(null))
  })

  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'the stream errors with STORAGE_FULL')
})

test('a full disk fails an unread stream once the caller listens for errors', async (t) => {
  const { binding, client, verificationErrors } = await setup(t, { fullAfterBlocks: STORED_BLOCKS })

  const { artifact } = await client.downloadBlob(binding, { timeout: TIMEOUT_MS })
  const deadline = Date.now() + TIMEOUT_MS
  while (verificationErrors.length === 0) {
    if (Date.now() > deadline) throw new Error('hypercore never reported the failed write')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  t.is(artifact.stream.destroyed, false, 'the stream is not destroyed under the caller')
  const start = Date.now()
  const error = await new Promise((resolve) => artifact.stream.once('error', resolve))
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'the late listener gets STORAGE_FULL')
  t.ok(Date.now() - start < TIMEOUT_MS, 'without waiting for the read timeout')
})

test('a full disk reported without an errno code still fails with STORAGE_FULL', async (t) => {
  const { root, binding, client, retries } = await setup(t, {
    fullAfterBlocks: STORED_BLOCKS,
    storageError: () => new Error('IO error: No space left on device')
  })

  await t.exception(
    () =>
      client.downloadBlob(binding, {
        outputFile: path.join(root, 'model.bin'),
        timeout: TIMEOUT_MS,
        maxRetries: 3
      }),
    /Not enough disk space/,
    'rejects with STORAGE_FULL'
  )
  t.is(retries.length, 0, 'does not retry')
})

// A client whose every attempt times out and whose reconnect waits on a suspended
// swarm, as after the app backgrounds. `fullDisk()` reports a block that failed to store.
function reconnectingDownload(outputFile, options = {}, { opensOutput = true, swarm = {} } = {}) {
  const listeners = new Set()
  const core = {
    discoveryKey: Buffer.alloc(32),
    peers: [],
    on(event, fn) {
      if (event === 'verification-error') listeners.add(fn)
    },
    off(event, fn) {
      if (event === 'verification-error') listeners.delete(fn)
    },
    findingPeers() {
      return () => {}
    },
    update: () => Promise.resolve(),
    download() {
      return { destroy() {} }
    }
  }

  const state = { joins: 0, attempts: 0, listeners }
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { info() {}, debug() {}, warn() {}, error() {} }
  client.ready = () => Promise.resolve()
  client.hyperswarm = {
    suspended: true,
    peers: new Map(),
    connections: new Set(),
    maxPeers: 4,
    join() {
      state.joins++
    },
    flush: () => Promise.resolve(),
    ...swarm
  }
  client._getBlobsCore = () => Promise.resolve({ core, blobs: {} })
  client._releaseDownload = () => Promise.resolve()
  client._streamBlobToFile = (blobs, core, pointer, filePath, attemptOptions, storage) => {
    state.attempts++
    if (opensOutput) storage.openedOutput = true
    const err = new Error('Request timed out')
    err.code = 'REQUEST_TIMEOUT'
    return Promise.reject(err)
  }

  const binding = { coreKey: Buffer.alloc(32), blockOffset: 0, blockLength: 4, byteLength: 4096 }
  state.download = client.downloadBlob(binding, { outputFile, maxRetries: 3, ...options }).then(
    () => null,
    (err) => err
  )
  state.fullDisk = () => {
    for (const fn of listeners) fn(new Error('Batch was not applied', { cause: enospc() }))
  }
  state.settled = () =>
    Promise.race([
      state.download,
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 2000))
    ])
  return state
}

test('a full disk during the reconnect before a retry ends the download', async (t) => {
  const state = reconnectingDownload(path.join(await tmp(t), 'model.bin'))

  await new Promise((resolve) => setTimeout(resolve, 100))
  const joinsBeforeFull = state.joins
  state.fullDisk()

  const error = await state.settled()
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL while reconnecting')
  t.is(state.attempts, 1, 'no second attempt starts')

  await new Promise((resolve) => setTimeout(resolve, 500))
  t.is(
    state.joins,
    joinsBeforeFull,
    'the reconnect stops waiting for the swarm instead of joining later'
  )
  t.is(state.listeners.size, 0, 'stops watching the core')
})

test('a full disk during the reconnect flush ends the download', async (t) => {
  const state = reconnectingDownload(
    path.join(await tmp(t), 'model.bin'),
    {},
    { swarm: { suspended: false, flush: () => new Promise(() => {}) } }
  )

  await new Promise((resolve) => setTimeout(resolve, 100))
  state.fullDisk()

  const error = await state.settled()
  t.is(
    error?.code,
    ERR_CODES.STORAGE_FULL,
    'rejects with STORAGE_FULL instead of waiting out the flush'
  )
  t.is(state.attempts, 1, 'no second attempt starts')
})

test('a cancel during the reconnect stays a cancel when the disk also fills', async (t) => {
  const signal = { aborted: false }
  const state = reconnectingDownload(path.join(await tmp(t), 'model.bin'), { signal })

  await new Promise((resolve) => setTimeout(resolve, 100))
  signal.aborted = true
  state.fullDisk()

  const error = await state.settled()
  t.is(error?.message, 'Download cancelled', 'rejects as cancelled')
  t.is(state.attempts, 1, 'no second attempt starts')
})

test('a full disk during the reconnect removes the partial output file', async (t) => {
  const outputFile = path.join(await tmp(t), 'model.bin')
  await fs.promises.writeFile(outputFile, Buffer.alloc(1024))
  const state = reconnectingDownload(outputFile)

  await new Promise((resolve) => setTimeout(resolve, 100))
  state.fullDisk()

  const error = await state.settled()
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL')
  t.absent(await exists(outputFile), 'removes the partial the timed-out attempt left')
})

test('a full disk keeps an output file no attempt opened', async (t) => {
  const outputFile = path.join(await tmp(t), 'model.bin')
  await fs.promises.writeFile(outputFile, Buffer.alloc(1024))
  const state = reconnectingDownload(outputFile, {}, { opensOutput: false })

  await new Promise((resolve) => setTimeout(resolve, 100))
  state.fullDisk()

  const error = await state.settled()
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL')
  t.ok(await exists(outputFile), "keeps the caller's file")
})

test('a full disk while opening the blobs core also rejects with STORAGE_FULL', async (t) => {
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { info() {}, debug() {}, warn() {}, error() {} }
  client.ready = () => Promise.resolve()
  client._getBlobsCore = () =>
    Promise.reject(new Error('Batch was not applied', { cause: enospc() }))

  const binding = { coreKey: Buffer.alloc(32), blockOffset: 0, blockLength: 4, byteLength: 4096 }
  const outputFile = path.join(await tmp(t), 'model.bin')
  const error = await client.downloadBlob(binding, { outputFile }).then(
    () => null,
    (err) => err
  )
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL')
})

// The first write is the upgrade that core.update() stores; hypercore swallows its
// failure, so without a watch on the update the download never settles.
test('a full disk during the first sync of the blobs core rejects with STORAGE_FULL', async (t) => {
  const { root, binding, client, verificationErrors } = await setup(t, { fullAfterBlocks: 0 })

  const started = Date.now()
  const error = await client
    .downloadBlob(binding, {
      outputFile: path.join(root, 'model.bin'),
      timeout: TIMEOUT_MS,
      maxRetries: 3
    })
    .then(
      () => null,
      (err) => err
    )

  t.ok(verificationErrors.length > 0, 'the failed upgrade write was reported')
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL')
  t.ok(Date.now() - started < TIMEOUT_MS, 'without waiting out a timeout')
  t.absent(await exists(path.join(root, 'model.bin')), 'no output file is created')
})

test('a cancel during the first sync of the blobs core rejects as cancelled', async (t) => {
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { info() {}, debug() {}, warn() {}, error() {} }
  client.ready = () => Promise.resolve()
  client.hyperswarm = { join() {}, flush: () => Promise.resolve() }
  const listeners = new Set()
  const core = {
    key: Buffer.alloc(32, 1),
    discoveryKey: Buffer.alloc(32, 2),
    findingPeers: () => () => {},
    update: () => new Promise(() => {}),
    on: (event, fn) => listeners.add(fn),
    off: (event, fn) => listeners.delete(fn),
    clears: 0,
    clear() {
      this.clears++
      return Promise.resolve(null)
    },
    compact: () => Promise.resolve(),
    close: () => Promise.resolve()
  }
  client._getBlobsCore = () => Promise.resolve({ core, blobs: { close: () => Promise.resolve() } })

  // Bare has no global AbortController.
  const abortListeners = new Set()
  const signal = {
    aborted: false,
    addEventListener: (event, fn) => abortListeners.add(fn),
    removeEventListener: (event, fn) => abortListeners.delete(fn)
  }
  const binding = { coreKey: core.key, blockOffset: 0, blockLength: 4, byteLength: 4096 }
  const pending = client.downloadBlob(binding, {
    outputFile: path.join(await tmp(t), 'model.bin'),
    signal
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  signal.aborted = true
  for (const fn of [...abortListeners]) fn()

  const error = await pending.then(
    () => null,
    (err) => err
  )
  t.is(error?.message, 'Download cancelled', 'settles as a cancel instead of waiting on the sync')
  t.is(core.clears, 1, 'clears the blob blocks as any cancel does')
  t.is(listeners.size, 0, 'stops watching the core')
  t.is(abortListeners.size, 0, 'removes its abort listener')
})

test('an already-cancelled download leaves an existing output file alone', async (t) => {
  const { root, binding, client } = await setup(t)
  const outputFile = path.join(root, 'model.bin')
  await fs.promises.writeFile(outputFile, Buffer.alloc(1024, 7))

  const error = await client.downloadBlob(binding, { outputFile, signal: { aborted: true } }).then(
    () => null,
    (err) => err
  )

  t.is(error?.message, 'Download cancelled')
  t.is((await fs.promises.stat(outputFile)).size, 1024, 'the file is not truncated')
})

test('a full disk during the first registry sync fails ready() with STORAGE_FULL', async (t) => {
  const { binding, readerStore } = await setup(t, { fullAfterBlocks: 0 })
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { info() {}, debug() {}, warn() {}, error() {} }
  client.corestore = readerStore
  client.registryCoreKey = binding.coreKey.toString('hex')
  client.hyperswarm = { join() {}, flush: () => Promise.resolve() }

  const started = Date.now()
  const error = await client._connectMetadataCore().then(
    () => null,
    (err) => err
  )
  t.is(error?.code, ERR_CODES.STORAGE_FULL, 'rejects with STORAGE_FULL instead of hanging')
  t.ok(Date.now() - started < TIMEOUT_MS)
})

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

  return { root, binding, client, retries, verificationErrors }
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

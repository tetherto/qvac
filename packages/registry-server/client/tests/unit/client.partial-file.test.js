'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const crypto = require('#crypto')
const fs = require('#fs')
const path = require('#path')
const Corestore = require('corestore')
const Hyperblobs = require('hyperblobs')
const QVACRegistryClient = require('../../lib/client')
const PartialFile = require('../../lib/partial-file')
const { ERR_CODES } = require('../../utils/error')

const BLOCK_SIZE = 1024
const BLOCKS = 4000
const STEP = 256 * BLOCK_SIZE

// A peer that serves one blob, and clients that download it into a store they can reopen.
async function setup(t) {
  const root = await tmp(t)
  const peerStore = new Corestore(path.join(root, 'peer'))
  const peerCore = peerStore.get({ name: 'blobs' })
  const data = Buffer.alloc(BLOCKS * BLOCK_SIZE)
  for (let i = 0; i < data.length; i += 512) data.writeUInt32LE(i, i)
  const pointer = await new Hyperblobs(peerCore).put(data, { blockSize: BLOCK_SIZE })
  const sha256 = crypto.createHash('sha256').update(data).digest('hex')
  t.teardown(() => peerStore.close())

  async function open() {
    const store = new Corestore(path.join(root, 'reader'))
    const theirs = peerStore.replicate(true)
    const ours = store.replicate(false)
    theirs.on('error', () => {})
    ours.on('error', () => {})
    theirs.pipe(ours).pipe(theirs)

    const client = Object.create(QVACRegistryClient.prototype)
    client.warnings = []
    client.logger = {
      info() {},
      debug() {},
      warn: (message) => client.warnings.push(message),
      error() {}
    }
    client.ready = () => Promise.resolve()
    client.corestore = store
    client.hyperswarm = { join() {}, flush: () => Promise.resolve() }
    client._saveStepBytes = STEP
    const core = store.get({ key: peerCore.key })
    await core.ready()
    const received = []
    core.on('download', (index) => received.push(index))
    let closed = false
    async function close() {
      if (closed) return
      closed = true
      theirs.destroy()
      ours.destroy()
      await store.close()
    }
    t.teardown(close)
    return { client, core, received, close }
  }

  return {
    data,
    sha256,
    open,
    binding: { coreKey: peerCore.key, ...pointer, sha256 },
    outputFile: path.join(root, 'model.bin.part')
  }
}

function countStored(core) {
  return Promise.all(Array.from({ length: BLOCKS }, (_, i) => core.has(i))).then(
    (has) => has.filter(Boolean).length
  )
}

// Cancels once `bytes` are in the file; resolves with the download's error.
function downloadUntil(client, binding, options, bytes) {
  let cancel = null
  const signal = {
    aborted: false,
    addEventListener: (_, listener) => (cancel = listener),
    removeEventListener() {}
  }
  return client
    .downloadBlob(binding, {
      linear: true,
      signal,
      ...options,
      onProgress: ({ downloaded }) => {
        if (downloaded < bytes || signal.aborted) return
        signal.aborted = true
        cancel()
      }
    })
    .then(
      () => null,
      (err) => err
    )
}

const exists = (file) =>
  fs.promises.stat(file).then(
    () => true,
    () => false
  )

test('blocks leave the store while the download runs, and each is fetched once', async (t) => {
  const { data, sha256, open, binding, outputFile } = await setup(t)
  const { client, core, received } = await open()
  let deletedDuring = 0
  const clear = core.core.state.clear
  core.core.state.clear = function (start, end, ...rest) {
    if (received.length < BLOCKS) deletedDuring += end - start
    return clear.call(this, start, end, ...rest)
  }

  const { artifact } = await client.downloadBlob(binding, { linear: true, outputFile })
  t.ok(deletedDuring > 0, `deletes before the last block arrives (${deletedDuring})`)
  t.is(received.length, BLOCKS)
  t.is(new Set(received).size, BLOCKS)
  t.is(artifact.sha256, sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.is(await countStored(core), 0)
})

test('a paused download continues from the file after the store is reopened', async (t) => {
  const { data, sha256, open, binding, outputFile } = await setup(t)
  const first = await open()
  const options = { outputFile, clearBlocksOnCancel: false }
  const error = await downloadUntil(first.client, binding, options, data.length / 2)
  t.is(error?.message, 'Download cancelled')
  await first.close()

  const second = await open()
  const progress = []
  const { artifact } = await second.client.downloadBlob(binding, {
    linear: true,
    outputFile,
    onProgress: ({ downloaded }) => progress.push(downloaded)
  })
  t.is(artifact.sha256, sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.ok(progress[0] < data.length / 2, 'reading the partial file reports progress')
  t.alike(
    progress,
    [...progress].sort((a, b) => a - b),
    'progress never goes back'
  )
  const again = second.received.filter((index) => first.received.includes(index))
  t.alike(again, [], 'nothing is downloaded twice')
})

test('a timed-out attempt continues from the file', async (t) => {
  const { data, sha256, open, binding, outputFile } = await setup(t)
  const { client, received } = await open()
  client._reconnectCore = () => Promise.resolve()
  const getBlobsCore = client._getBlobsCore
  client._getBlobsCore = async (key) => {
    const opened = await getBlobsCore.call(client, key)
    const createReadStream = opened.blobs.createReadStream
    let attempts = 0
    opened.blobs.createReadStream = (...args) => {
      const stream = createReadStream.apply(opened.blobs, args)
      if (attempts++ > 0) return stream
      let blocks = 0
      stream.on('data', () => {
        if (++blocks !== BLOCKS / 2) return
        stream.destroy(Object.assign(new Error('timed out'), { code: 'REQUEST_TIMEOUT' }))
      })
      return stream
    }
    return opened
  }

  const { artifact } = await client.downloadBlob(binding, { linear: true, outputFile })
  t.is(artifact.sha256, sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.is(received.length, BLOCKS, 'nothing is downloaded twice')
})

test('a damaged or missing partial file is downloaded again', async (t) => {
  const { data, sha256, open, binding, outputFile } = await setup(t)
  const { client } = await open()
  const options = { outputFile, clearBlocksOnCancel: false }

  await downloadUntil(client, binding, options, data.length / 2)
  const handle = await fs.promises.open(outputFile, 'r+')
  await handle.write(Buffer.from('damaged'), 0, 7, 100)
  await handle.close()
  const damaged = await client.downloadBlob(binding, { linear: true, outputFile })
  t.is(damaged.artifact.sha256, sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.ok(client.warnings.some((message) => message.includes('damaged')))

  await downloadUntil(client, binding, options, data.length / 2)
  await fs.promises.unlink(outputFile)
  const missing = await client.downloadBlob(binding, { linear: true, outputFile })
  t.is(missing.artifact.sha256, sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
})

test('a cancel that clears removes the partial file and its blocks', async (t) => {
  const { data, open, binding, outputFile } = await setup(t)
  const { client, core } = await open()
  const error = await downloadUntil(client, binding, { outputFile }, data.length / 2)
  t.is(error?.message, 'Download cancelled')
  t.absent(await exists(outputFile))
  t.is(await countStored(core), 0)
})

test('two downloads of the same blob both complete', async (t) => {
  const { data, sha256, open, binding, outputFile } = await setup(t)
  const { client } = await open()
  const files = [outputFile, `${outputFile}2`]
  const results = await Promise.all(
    files.map((file) => client.downloadBlob(binding, { linear: true, outputFile: file }))
  )
  for (const { artifact } of results) t.is(artifact.sha256, sha256)
  for (const file of files) t.alike(await fs.promises.readFile(file), data)
})

// A file whose first save waits, with its record not yet stored, until `finish()`.
async function savingFile(t, opts) {
  const filePath = path.join(await tmp(t), 'model.bin.part')
  const cleared = []
  let finish = null
  let reached = null
  const waiting = new Promise((resolve) => (reached = resolve))
  const core = {
    setUserData: () =>
      new Promise((resolve) => {
        finish = resolve
        reached()
      }),
    clear: (start, end) => Promise.resolve(cleared.push([start, end])),
    compact: () => Promise.resolve()
  }
  const pointer = { blockOffset: 0, blockLength: BLOCKS, byteOffset: 0, byteLength: 1e9 }
  const file = new PartialFile(core, pointer, filePath, {
    stepBytes: STEP,
    sha256: '0'.repeat(64),
    logger: { info() {}, warn() {} },
    ...opts
  })
  await fs.promises.writeFile(filePath, Buffer.alloc(STEP))
  for (let i = 0; i < STEP / BLOCK_SIZE; i++) file.add(Buffer.alloc(BLOCK_SIZE))
  await waiting
  return { file, filePath, cleared, finish: () => finish() }
}

test('a download that starts during a save keeps the blocks it needs', async (t) => {
  let others = 0
  const joined = await savingFile(t, { mayDeleteBlocks: () => others === 0 })
  others = 1
  joined.finish()
  await joined.file.settled()
  t.alike(joined.cleared, [])

  const alone = await savingFile(t)
  alone.finish()
  await alone.file.settled()
  t.is(alone.cleared.length, 1, 'without one, the blocks are deleted')
})

test('a disk that fills during the first save leaves the file it saved', async (t) => {
  const client = Object.create(QVACRegistryClient.prototype)
  const { file, filePath, finish } = await savingFile(t)
  const removed = client._removePartialOnStorageFull(
    { code: ERR_CODES.STORAGE_FULL },
    { outputFile: filePath },
    { openedOutput: true },
    file
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  finish()
  await removed
  t.ok(file.saved)
  t.ok(await exists(filePath))
})

test('bytes whose write failed are not counted, and the next download adds them', async (t) => {
  const { data, sha256, open, binding, outputFile } = await setup(t)
  const { client } = await open()
  const createWriteStream = fs.createWriteStream
  fs.createWriteStream = (...args) => {
    const stream = createWriteStream(...args)
    for (const name of ['_write', '_writev']) {
      const write = stream[name]
      if (!write) continue
      stream[name] = function (...params) {
        const held = fs.statSync(outputFile).size
        if (held < data.length / 2) return write.apply(this, params)
        params.at(-1)(Object.assign(new Error('write failed'), { code: 'EIO' }))
      }
    }
    return stream
  }
  t.teardown(() => {
    fs.createWriteStream = createWriteStream
  })

  let counted = 0
  await t.exception(
    client.downloadBlob(binding, {
      linear: true,
      outputFile,
      onProgress: ({ downloaded }) => (counted = downloaded)
    }),
    /write failed/
  )
  const { size } = await fs.promises.stat(outputFile)
  t.ok(counted > 0 && counted <= size, `counted ${counted} of the ${size} bytes in the file`)

  fs.createWriteStream = createWriteStream
  const { artifact } = await client.downloadBlob(binding, { linear: true, outputFile })
  t.is(artifact.sha256, sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
})

test('blocks stay when the file does not hold them or cannot be continued', async (t) => {
  const short = await savingFile(t)
  short.finish()
  await short.file.settled()
  t.is(short.cleared.length, 1)
  await fs.promises.truncate(short.filePath, STEP + 1)
  for (let i = 0; i < STEP / BLOCK_SIZE; i++) short.file.add(Buffer.alloc(BLOCK_SIZE))
  await short.file.settled()
  t.is(short.cleared.length, 1, 'nothing more is deleted for a file that is too short')

  const { open, binding, outputFile } = await setup(t)
  const { client, core, received } = await open()
  const { sha256: _, ...withoutDigest } = binding
  let deletedDuring = 0
  const clear = core.core.state.clear
  core.core.state.clear = function (...args) {
    if (received.length < BLOCKS) deletedDuring++
    return clear.apply(this, args)
  }
  await client.downloadBlob(withoutDigest, { linear: true, outputFile })
  t.is(deletedDuring, 0, 'without a digest, no block is deleted during the download')
  t.is(await countStored(core), 0, 'and all are at the end')
})

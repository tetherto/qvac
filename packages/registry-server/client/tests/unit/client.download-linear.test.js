'use strict'

const test = require('brittle')
const tmp = require('test-tmp')
const crypto = require('#crypto')
const fs = require('#fs')
const path = require('#path')
const Corestore = require('corestore')
const Hyperblobs = require('hyperblobs')
const QVACRegistryClient = require('../../lib/client')
const OrderedDownload = require('../../lib/ordered-download')

const BLOCK_SIZE = 1024
const BLOCKS = 4000

const sha256Of = (data) => crypto.createHash('sha256').update(data).digest('hex')

// A peer that serves one blob, and clients that download it into a store they can reopen.
async function setup(t) {
  const root = await tmp(t)
  const peerStore = new Corestore(path.join(root, 'peer'))
  const peerCore = peerStore.get({ name: 'blobs' })
  const data = Buffer.alloc(BLOCKS * BLOCK_SIZE)
  for (let i = 0; i < data.length; i += 512) data.writeUInt32LE(i, i)
  const pointer = await new Hyperblobs(peerCore).put(data, { blockSize: BLOCK_SIZE })
  t.teardown(() => peerStore.close())

  const binding = { coreKey: peerCore.key, ...pointer, sha256: sha256Of(data) }
  const outputFile = path.join(root, 'model.bin.part')

  async function open() {
    const store = new Corestore(path.join(root, 'reader'))
    const theirs = peerStore.replicate(true)
    const ours = store.replicate(false)
    theirs.on('error', () => {})
    ours.on('error', () => {})
    theirs.pipe(ours).pipe(theirs)

    const client = Object.create(QVACRegistryClient.prototype)
    client.logger = { info() {}, debug() {}, warn() {}, error() {} }
    client.ready = () => Promise.resolve()
    client.corestore = store
    client.hyperswarm = { join() {}, flush: () => Promise.resolve() }
    client._saveStepBytes = 256 * BLOCK_SIZE
    const core = store.get({ key: peerCore.key })
    await core.ready()
    const received = []
    core.on('download', (index) => received.push(index))

    async function close() {
      theirs.destroy()
      ours.destroy()
      await Promise.all(client._pendingReleases?.values() || [])
      await store.close()
    }
    t.teardown(close)

    const download = (options = {}, blob = binding) =>
      client.downloadBlob(blob, { linear: true, outputFile, ...options })
    return { client, core, received, close, download }
  }

  return { data, binding, outputFile, open }
}

// Cancels a download half-way and keeps what it has.
async function pauseHalfway(t, { download }, blob) {
  let cancel = null
  const signal = {
    aborted: false,
    addEventListener: (_, listener) => (cancel = listener),
    removeEventListener() {}
  }
  function onProgress({ downloaded, total }) {
    if (downloaded < total / 2 || signal.aborted) return
    signal.aborted = true
    cancel()
  }
  await t.exception(
    download({ signal, onProgress, clearBlocksOnCancel: false }, blob),
    /Download cancelled/
  )
}

test('linear: blocks leave the store while the file is written', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const { client, core, received, download } = await open()
  let clearedEarly = 0
  const clear = core.core.state.clear
  core.core.state.clear = function (start, end, ...rest) {
    if (received.length < BLOCKS) clearedEarly += end - start
    return clear.call(this, start, end, ...rest)
  }

  const progress = []
  const { artifact } = await download({ onProgress: (event) => progress.push(event.downloaded) })
  t.is(artifact.sha256, binding.sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.is(progress.at(-1), data.length)
  t.is(received.length, BLOCKS, 'each block is received once')
  t.ok(clearedEarly > 0, `blocks deleted before the last one arrives (${clearedEarly})`)

  await Promise.all(client._pendingReleases.values())
  const stored = await Promise.all(Array.from({ length: BLOCKS }, (_, i) => core.has(i)))
  t.absent(stored.includes(true), 'no block stays in the store')
})

test('linear: compaction holds up neither the download nor deleting blocks, only close', async (t) => {
  const { open } = await setup(t)
  const { client, download } = await open()
  const getBlobsCore = client._getBlobsCore
  const compactions = []
  let clears = 0
  client._getBlobsCore = async (key) => {
    const opened = await getBlobsCore.call(client, key)
    const { clear } = opened.core
    opened.core.compact = () => new Promise((resolve) => compactions.push(resolve))
    opened.core.clear = function (...args) {
      clears++
      return clear.apply(this, args)
    }
    return opened
  }
  client._teardown = () => Promise.resolve()

  await download()
  t.ok(clears > 2, `blocks are deleted while the store is compacted (${clears} times)`)
  let closed = false
  const closing = client._close().then(() => (closed = true))
  while (compactions.length < 2) await new Promise((resolve) => setTimeout(resolve, 5))
  compactions[1]()
  await new Promise((resolve) => setTimeout(resolve, 50))
  t.absent(closed)
  compactions[0]()
  await closing
})

test('linear: a paused download continues from the file after a restart', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const first = await open()
  await pauseHalfway(t, first)
  await first.close()

  const second = await open()
  const { artifact } = await second.download()
  t.is(artifact.sha256, binding.sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  const again = second.received.filter((index) => first.received.includes(index))
  t.alike(again, [], 'nothing is downloaded twice')
})

test('linear: a download that times out continues from the file', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const { client, received, download } = await open()
  client._reconnectCore = () => Promise.resolve()
  const getBlobsCore = client._getBlobsCore
  client._getBlobsCore = async (key) => {
    const opened = await getBlobsCore.call(client, key)
    const createReadStream = opened.blobs.createReadStream
    opened.blobs.createReadStream = function (...args) {
      opened.blobs.createReadStream = createReadStream
      const stream = createReadStream.apply(this, args)
      let blocks = 0
      stream.on('data', () => {
        if (++blocks !== BLOCKS / 2) return
        stream.destroy(Object.assign(new Error('timed out'), { code: 'REQUEST_TIMEOUT' }))
      })
      return stream
    }
    return opened
  }

  const { artifact } = await download()
  t.is(artifact.sha256, binding.sha256)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.is(received.length, BLOCKS, 'nothing is downloaded twice')
})

const damages = {
  'changed bytes': async (file) => {
    const handle = await fs.promises.open(file, 'r+')
    await handle.write(Buffer.from('damaged'), 0, 7, 100)
    await handle.close()
  },
  'missing bytes': (file) => fs.promises.truncate(file, 100),
  'no file': (file) => fs.promises.unlink(file)
}
for (const [name, damage] of Object.entries(damages)) {
  test(`linear: a corrupted partial file is downloaded again (${name})`, async (t) => {
    const { data, binding, outputFile, open } = await setup(t)
    const reader = await open()
    await pauseHalfway(t, reader)
    await damage(outputFile)
    const { artifact } = await reader.download()
    t.is(artifact.sha256, binding.sha256)
    t.alike(await fs.promises.readFile(outputFile), data)
  })
}

test('linear: a blob that does not match the registry digest is reported, also after a pause', async (t) => {
  const { data, binding, open } = await setup(t)
  const reader = await open()
  const corrupted = { ...binding, sha256: 'c'.repeat(64) }
  const whole = await reader.download({}, corrupted)
  t.is(whole.artifact.sha256, sha256Of(data), 'returns the digest of the bytes it wrote')
  await pauseHalfway(t, reader, corrupted)
  const continued = await reader.download({}, corrupted)
  t.is(continued.artifact.sha256, sha256Of(data), 'downloads again once, then returns')
})

test('linear: a cancel that clears deletes the partial file', async (t) => {
  const { outputFile, open } = await setup(t)
  const { download } = await open()
  await pauseHalfway(t, {
    download: (options) => download({ ...options, clearBlocksOnCancel: true })
  })
  await t.exception(fs.promises.stat(outputFile), /ENOENT/)
})

test('linear: a cancel before the download starts keeps an existing file', async (t) => {
  const { outputFile, open } = await setup(t)
  const { download } = await open()
  await fs.promises.writeFile(outputFile, 'existing')
  const signal = { aborted: true, addEventListener() {}, removeEventListener() {} }
  await t.exception(download({ signal }), /Download cancelled/)
  t.is((await fs.promises.readFile(outputFile)).toString(), 'existing')
})

test('linear: a cancel before a repeated download starts keeps the finished file', async (t) => {
  const { data, outputFile, open } = await setup(t)
  const { download } = await open()
  await download()
  const signal = { aborted: true, addEventListener() {}, removeEventListener() {} }
  await t.exception(download({ signal }), /Download cancelled/)
  t.ok(data.equals(await fs.promises.readFile(outputFile)))
})

test('linear: two downloads of the same blob both complete', async (t) => {
  const { data, outputFile, open } = await setup(t)
  const { download } = await open()
  const files = [outputFile, `${outputFile}2`]
  await Promise.all(files.map((file) => download({ outputFile: file })))
  for (const file of files) t.alike(await fs.promises.readFile(file), data)
})

async function storedBlocks(client, core) {
  await Promise.all(client._pendingReleases?.values() || [])
  const stored = await Promise.all(Array.from({ length: BLOCKS }, (_, i) => core.has(i)))
  return stored.filter(Boolean).length
}

const cancelled = { aborted: true, addEventListener() {}, removeEventListener() {} }

test('linear: keepBlocks keeps every block, also after a paused download', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const reader = await open()
  await pauseHalfway(t, reader)

  const { artifact } = await reader.download({ keepBlocks: true })
  t.is(artifact.sha256, binding.sha256)
  t.is(await storedBlocks(reader.client, reader.core), BLOCKS)

  await t.exception(reader.download({ signal: cancelled }), /Download cancelled/)
  t.ok(data.equals(await fs.promises.readFile(outputFile)), 'a later cancel keeps the file')
})

test('linear: a cancel with keepBlocks deletes the partial file of an earlier download', async (t) => {
  const { outputFile, open } = await setup(t)
  const reader = await open()
  await pauseHalfway(t, reader)
  await t.exception(reader.download({ keepBlocks: true, signal: cancelled }), /Download cancelled/)
  await t.exception(fs.promises.stat(outputFile), /ENOENT/)
})

for (const keepBlocks of [false, true]) {
  const outcome = keepBlocks ? 'deletes a file it cannot continue' : 'keeps a file it can continue'
  test(`linear: a full disk ${outcome}`, async (t) => {
    const { outputFile, open } = await setup(t)
    const { client, download } = await open()
    const getBlobsCore = client._getBlobsCore
    let core = null
    client._getBlobsCore = async (key) => {
      const opened = await getBlobsCore.call(client, key)
      core = opened.core
      return opened
    }
    function onProgress({ downloaded, total }) {
      if (downloaded < total / 2) return
      core.emit('verification-error', Object.assign(new Error('full'), { code: 'ENOSPC' }))
    }

    await t.exception(download({ keepBlocks, onProgress }), /full/)
    const kept = await fs.promises.stat(outputFile).then(
      () => true,
      () => false
    )
    t.is(kept, !keepBlocks)
  })
}

test('linear: a cancelled downloadBlobBlocks leaves a partial file to be continued', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const { client, received, download } = await open()
  client._assertOpen = () => {}
  await pauseHalfway(t, { download })
  const before = received.length
  await t.exception(client.downloadBlobBlocks(binding, { signal: cancelled }), /Download cancelled/)

  await download()
  t.ok(data.equals(await fs.promises.readFile(outputFile)))
  t.ok(received.length - before < BLOCKS, 'the file was continued')
})

test('linear: a binding without a byte offset downloads', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const { download } = await open()
  await download({}, { ...binding, byteOffset: undefined })
  t.ok(data.equals(await fs.promises.readFile(outputFile)))
})

test('linear: a download of a seeded blob deletes none of its blocks', async (t) => {
  const { data, binding, outputFile, open } = await setup(t)
  const { client, core, download } = await open()
  await download({ keepBlocks: true })
  client._seeding = { overlaps: () => true }
  let clears = 0
  const clear = core.core.state.clear
  core.core.state.clear = function (...args) {
    clears++
    return clear.apply(this, args)
  }

  const { artifact } = await download()
  t.is(artifact.sha256, binding.sha256)
  t.is(await storedBlocks(client, core), BLOCKS)
  t.is(clears, 0)

  await t.exception(download({ signal: cancelled }), /Download cancelled/)
  t.ok(data.equals(await fs.promises.readFile(outputFile)), 'a later cancel keeps the file')
})

test('linear: a seed waits for blocks being deleted during the download', async (t) => {
  const { binding, open } = await setup(t)
  const { client, download } = await open()
  const getBlobsCore = client._getBlobsCore
  let listed = null
  client._getBlobsCore = async (key) => {
    const opened = await getBlobsCore.call(client, key)
    const { clear } = opened.core
    opened.core.clear = async function (...args) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      listed ??= client._overlappingClears(binding.coreKey, 0, BLOCKS).length
      return clear.apply(this, args)
    }
    return opened
  }

  await download()
  t.is(listed, 1)
})

test('linear: a late block limits how far ahead blocks are requested', (t) => {
  const requested = []
  const core = {
    download({ blocks }) {
      requested.push(...blocks)
      return { done: () => Promise.resolve(), destroy() {} }
    }
  }
  const download = new OrderedDownload(core, 10, 5000)
  t.is(requested.length, 1024)
  for (let i = 0; i < 5000; i++) download.advance()
  t.alike(
    requested,
    Array.from({ length: 5000 }, (_, i) => 10 + i),
    'every block once, in order'
  )
})

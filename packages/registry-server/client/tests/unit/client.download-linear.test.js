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
// More than one of Hypercore's 4096-block sections, which it does not fetch in order.
const BLOCKS = 10000

test('blocks arrive close to file order, so the file keeps up with the download', async (t) => {
  const root = await tmp(t)
  const peerStore = new Corestore(path.join(root, 'peer'))
  const peerCore = peerStore.get({ name: 'blobs' })
  const data = Buffer.alloc(BLOCKS * BLOCK_SIZE)
  for (let i = 0; i < data.length; i += 512) data.writeUInt32LE(i, i)
  const pointer = await new Hyperblobs(peerCore).put(data, { blockSize: BLOCK_SIZE })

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
  const core = store.get({ key: peerCore.key })
  await core.ready()
  t.teardown(async () => {
    theirs.destroy()
    ours.destroy()
    await store.close()
    await peerStore.close()
  })

  const missing = new Set(Array.from({ length: BLOCKS }, (_, i) => i))
  let first = 0
  let furthestAhead = 0
  core.on('download', (index) => {
    missing.delete(index)
    while (first < BLOCKS && !missing.has(first)) first++
    furthestAhead = Math.max(furthestAhead, index - first)
  })
  const outputFile = path.join(root, 'model.bin')
  const progress = []
  const { artifact } = await client.downloadBlob(
    { coreKey: peerCore.key, ...pointer },
    { linear: true, outputFile, onProgress: ({ downloaded }) => progress.push(downloaded) }
  )

  t.is(missing.size, 0)
  // In random order, or with one `linear` range, a block arrives almost a whole file ahead.
  t.ok(furthestAhead < 3000, `no block arrives far ahead of the file (${furthestAhead})`)
  t.alike(await fs.promises.readFile(outputFile), data)
  t.is(progress.length, BLOCKS, 'each block is counted when it is written')
  t.is(progress.at(-1), data.length)
  t.is(artifact.sha256, crypto.createHash('sha256').update(data).digest('hex'))
})

test('finishing a download does not wait for another one on the same core', async (t) => {
  const client = Object.create(QVACRegistryClient.prototype)
  const warnings = []
  client.logger = { info() {}, debug() {}, warn: (message) => warnings.push(message), error() {} }
  const requests = [{ block: { index: 500 } }]
  const blocks = [{ index: 600, processing: 1 }]
  const core = {
    peers: [{ inflight: 1, dataProcessing: 0 }],
    core: { replicator: { _inflight: requests, _blocks: blocks } }
  }

  const started = Date.now()
  await client._waitForInflightBlocks(core, 0, 100)
  t.ok(Date.now() - started < 2000, 'returns while the other blob is still downloading')
  t.alike(warnings, [])

  client._inflightDrainTimeoutMs = 600
  await client._waitForInflightBlocks(core, 450, 550)
  t.is(warnings.length, 1, 'still waits for requests of its own blocks')
  await client._waitForInflightBlocks(core, 550, 650)
  t.is(warnings.length, 2, 'and for its own blocks that are being stored')
})

test('a download returns while the store is compacted, and the same blob waits for it', async (t) => {
  const client = Object.create(QVACRegistryClient.prototype)
  client.logger = { info() {}, debug() {}, warn() {}, error() {} }
  const steps = []
  let finishCompacting
  const core = {
    key: Buffer.alloc(32, 1),
    peers: [],
    clear: () => Promise.resolve(steps.push('cleared')),
    compact: () => new Promise((resolve) => (finishCompacting = resolve)),
    close: () => Promise.resolve(steps.push('core closed'))
  }

  await client._releaseDownload(core, null, null, 0, 10)
  t.alike(steps, ['cleared'], 'returns with the blocks deleted, before compaction ends')

  const next = client._awaitPendingRelease(core.key, 0).then(() => steps.push('next download'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  t.alike(steps, ['cleared'])
  finishCompacting()
  await next
  t.alike(steps, ['cleared', 'core closed', 'next download'])
})

// A core whose blocks arrive when the test says so.
function manualCore() {
  const listeners = new Set()
  const ranges = []
  return {
    requested: () => ranges.reduce((most, range) => Math.max(most, range.end), 0),
    on: (_, listener) => listeners.add(listener),
    off: (_, listener) => listeners.delete(listener),
    download({ blocks }) {
      const range = { missing: new Set(blocks), end: blocks.at(-1) + 1 }
      const done = new Promise((resolve) => (range.finish = resolve))
      ranges.push(range)
      return { done: () => done, destroy() {} }
    },
    async arrive(from, to) {
      for (let i = from; i < to; i++) {
        for (const range of ranges) {
          if (!range.missing.delete(i)) continue
          for (const listener of listeners) listener(i)
          if (range.missing.size === 0) range.finish()
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
}

test('a late block or a slow file stops the download from running ahead', async (t) => {
  const length = 50000
  const late = manualCore()
  const download = new OrderedDownload(late, { start: 0, length })
  for (let i = 0; i < 10; i++) await late.arrive(1, late.requested())
  const ahead = late.requested()
  t.ok(ahead < 5000, `waits for the missing block (${ahead} blocks requested)`)
  await late.arrive(0, 1)
  t.ok(late.requested() > ahead, 'goes on once it arrives')
  download.destroy()

  const slow = manualCore()
  const bounded = new OrderedDownload(slow, { start: 0, length, bounded: true })
  for (let i = 0; i < 10; i++) await slow.arrive(0, slow.requested())
  const unwritten = slow.requested()
  t.ok(unwritten < 5000, `waits for the file (${unwritten} blocks requested)`)
  for (let i = 0; i < unwritten; i++) bounded.advance()
  t.ok(slow.requested() > unwritten, 'goes on once the file has them')
  bounded.destroy()
})

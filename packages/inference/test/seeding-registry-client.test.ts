import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import Corestore from 'corestore'
import Hyperdrive from 'hyperdrive'
import Hyperswarm from 'hyperswarm'
import createTestnet from 'hyperdht/testnet'
import { QVACRegistryClient } from '@qvac/registry-client'
import { DEFAULT_REGISTRY_CORE_KEY } from '@/constants/index'
import { openSeedRegistryClient } from '@/seeding/registry-seeding'
import { createUploadLimiter } from '@/seeding/upload-limiter'
import type { SeedBlobBinding } from '@/seeding/seed-list'

// The seed store's registry client against the real @qvac/registry-client: a
// blob core stands in for the registry, on a local DHT.

type Test = { teardown(fn: () => void | Promise<void>, opts?: { order?: number }): void }

const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
// A published client without the seeding calls cannot run this; the seed store refuses it by name.
const canSeed = typeof proto['seedBlob'] === 'function'
const seedingTest = canSeed ? test : test.skip

function tempDir(t: Test, label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qvac-seed-registry-${label}-`))
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }), { order: 10 })
  return dir
}

seedingTest(
  'registry seeding: keeps or fetches the blocks, serves them, and frees them',
  async (t) => {
    const testnet = await createTestnet(3)
    t.teardown(() => testnet.destroy(), { order: 5 })
    const createSwarm = proto['_createSwarm']
    proto['_createSwarm'] = () => new Hyperswarm({ bootstrap: testnet.bootstrap })
    t.teardown(() => {
      proto['_createSwarm'] = createSwarm
    })

    // The stand-in registry: one blob core holding two models.
    const downloaded = crypto.randomBytes(400_000)
    const cached = crypto.randomBytes(300_000)
    const writerStore = new Corestore(tempDir(t, 'writer'))
    const drive = new Hyperdrive(writerStore)
    await drive.ready()
    const put = (name: string, data: Buffer) =>
      (drive as unknown as { put(name: string, data: Buffer): Promise<void> }).put(name, data)
    await put('/downloaded.gguf', downloaded)
    await put('/cached.gguf', cached)
    const blobs = (await drive.getBlobs()) as unknown as {
      core: { key: Buffer; discoveryKey: Buffer }
    }
    const bindingOf = async (name: string, content: Buffer): Promise<SeedBlobBinding> => {
      const blob = (await drive.entry(name))!.value!.blob!
      return {
        coreKey: blobs.core.key.toString('hex'),
        blockOffset: blob.blockOffset,
        blockLength: blob.blockLength,
        byteOffset: blob.byteOffset,
        byteLength: blob.byteLength,
        sha256: crypto.createHash('sha-256').update(content).digest('hex')
      }
    }
    const downloadedBinding = await bindingOf('/downloaded.gguf', downloaded)
    const cachedBinding = await bindingOf('/cached.gguf', cached)
    const writerSwarm = new Hyperswarm({ bootstrap: testnet.bootstrap })
    writerSwarm.on('connection', (connection) => writerStore.replicate(connection))
    await writerSwarm.join(blobs.core.discoveryKey, { server: true, client: false }).flushed()
    let writerOnline = true
    const closeWriter = async () => {
      if (!writerOnline) return
      writerOnline = false
      await writerSwarm.destroy()
      await drive.close()
      await writerStore.close()
    }
    t.teardown(closeWriter)

    const bucket = createUploadLimiter(8 * 1024 * 1024)
    let limited = 0
    const limiter = {
      attach(connection: Parameters<typeof bucket.attach>[0]) {
        limited++
        bucket.attach(connection)
      },
      destroy: () => bucket.destroy()
    }
    const seeder = await openSeedRegistryClient(tempDir(t, 'seeder'), limiter)
    let seederOpen = true
    const closeSeeder = async () => {
      if (!seederOpen) return
      seederOpen = false
      await seeder.close()
      limiter.destroy()
    }
    t.teardown(closeSeeder)

    const seededCount = () =>
      (seeder.client as unknown as { getSeededBlobs(): unknown[] }).getSeededBlobs().length

    // A model downloaded through the seed store keeps its blocks.
    const kept = path.join(tempDir(t, 'kept'), 'downloaded.gguf')
    await seeder.client.downloadBlob(downloadedBinding, {
      outputFile: kept,
      timeout: 10_000,
      keepBlocks: true
    } as Parameters<typeof seeder.client.downloadBlob>[1])
    t.ok((fs.readFileSync(kept) as Buffer).equals(downloaded))

    // A model that was already on disk has no blocks: seeding fetches them.
    await seeder.seed(cachedBinding)
    t.is(seededCount(), 1, 'the blob is announced once its blocks were fetched')
    await seeder.seed(cachedBinding)
    t.is(seededCount(), 1, 'seeding it again changes nothing')

    // With the registry gone, the kept blocks are seeded without a fetch, and a
    // device that downloads either model gets it from the seeder.
    await closeWriter()
    await seeder.seed(downloadedBinding)
    t.is(seededCount(), 2, 'the downloaded model is seeded from the blocks it kept')
    const receiver = new QVACRegistryClient({
      registryCoreKey: DEFAULT_REGISTRY_CORE_KEY,
      storage: tempDir(t, 'receiver'),
      corestoreOpts: { wait: false },
      logger: { enabled: false }
    })
    await receiver.ready()
    t.teardown(() => receiver.close())
    const out = tempDir(t, 'out')
    for (const [binding, content, name] of [
      [downloadedBinding, downloaded, 'downloaded.gguf'],
      [cachedBinding, cached, 'cached.gguf']
    ] as const) {
      const outputFile = path.join(out, name)
      await receiver.downloadBlob(binding, { outputFile, timeout: 10_000, maxRetries: 1 })
      t.ok((fs.readFileSync(outputFile) as Buffer).equals(content), `the receiver got ${name}`)
    }

    t.ok(limited >= 2, 'the connections of the seed store pass the upload limiter')

    await seeder.unseed(cachedBinding)
    await seeder.unseed(downloadedBinding)
    t.is(seededCount(), 0, 'stopping withdraws the blobs')
    await closeSeeder()
  }
)

test('registry seeding: a client that cannot seed is refused by name', async (t) => {
  const names = ['seedBlob', 'unseedBlob', 'downloadBlobBlocks', 'ready', 'close']
  const original = Object.fromEntries(names.map((name) => [name, proto[name]]))
  proto['seedBlob'] = undefined
  proto['ready'] = async () => {}
  proto['close'] = async function (this: { corestore: { close(): Promise<void> } }) {
    await this.corestore.close()
  }
  t.teardown(() => {
    Object.assign(proto, original)
  })
  const limiter = createUploadLimiter(1024 * 1024)
  const error = await openSeedRegistryClient(tempDir(t, 'old-client'), limiter).then(
    () => undefined,
    (caught: unknown) => caught
  )
  limiter.destroy()
  t.is((error as { name?: string })?.name, 'SEEDING_FAILED')
  t.ok((error as Error).message.includes('@qvac/registry-client'), (error as Error)?.message)
})

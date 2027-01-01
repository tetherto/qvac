import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import { spawn } from 'bare-subprocess'
import { AbortController } from 'bare-abort-controller'
import Corestore from 'corestore'
import Hyperdrive from 'hyperdrive'
import Hyperswarm from 'hyperswarm'
import createTestnet from 'hyperdht/testnet'
import {
  getSeedingStatus,
  resetSeedingForTest,
  seedModel,
  startSeeding,
  stopSeeding
} from '@/seeding/manager'
import { getSeedDir, markSeedsRemoving, readSeedList, updateSeedList } from '@/seeding/seed-list'
import {
  setSeedRegistryClientFactoryForTest,
  type SeedRegistryClient
} from '@/seeding/registry-seeding'
import { releaseSeedsOfFile } from '@/seeding/removal'
import { setSwarmBootstrapForTest } from '@/runtime/swarm-options'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import { downloadAndValidateFile } from '@/handlers/load-model/hyperdrive'
import { removeUnitForApp } from '@/utils/cache/model-links'
import { getConfiguredCacheDir } from '@/runtime/state'
import { qvacConfigSchema, seedModelRequestSchema, stopSeedingRequestSchema } from '@/schemas/index'
import { send } from '@/dispatch'
import { loadModel } from '@/api/load-model'
import { downloadAsset } from '@/api/download-asset'
import { registerPlugin, unregisterPlugin } from '@/plugins/registry'
import {
  ChecksumValidationFailedError,
  DownloadCancelledError,
  SeedingOwnedByAnotherProcessError,
  SeedingSourceNotSupportedError,
  SeedOptionRemovedError
} from '@/errors/index'
import type { SeedBlobBinding } from '@/seeding/seed-list'
import type { Request } from '@/schemas/index'
import { sleep, useTempHome, waitUntil } from './fixtures/app-home'
import { useTestCacheDir } from './fixtures/test-cache'
import { makeFakePlugin } from './fixtures/fake-plugin'
import { stubClient } from './fixtures/registry-client-stub'

// Seeding runs against a local DHT: a seeding engine and a loading one find
// each other the way two devices do.

type Test = { teardown(fn: () => void | Promise<void>, opts?: { order?: number }): void }

const BARE = Bare.argv[0] ?? 'bare'
const CHILD_SCRIPT = path.resolve(os.cwd(), 'test/dist/test/fixtures/seeding-child.js')

let counter = 0

function unique(name: string): string {
  return `${Date.now()}-${counter++}-${name}`
}

function bytes(size: number, salt: number): Buffer {
  const content = Buffer.alloc(size)
  for (let i = 0; i < size; i++) content[i] = (i * 31 + salt) % 251
  return content
}

function sha256(content: Buffer): string {
  return crypto.createHash('sha-256').update(content).digest('hex')
}

function sameBytes(file: string, expected: Buffer): boolean {
  const actual = fs.readFileSync(file) as Buffer
  return actual.length === expected.length && sha256(actual) === sha256(expected)
}

function localFile(home: string, name: string, content: Buffer): string {
  const file = path.join(home, 'local', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

async function useSeeding(t: Test): Promise<{ home: string; bootstrap: string }> {
  useTestCacheDir()
  // An earlier test in this process may have closed its engine.
  await resetSeedingForTest()
  const home = useTempHome(t)
  const testnet = await createTestnet(3)
  setSwarmBootstrapForTest(testnet.bootstrap)
  // Before the home is removed.
  t.teardown(
    async () => {
      await resetSeedingForTest()
      setSeedRegistryClientFactoryForTest(undefined)
      setSwarmBootstrapForTest(undefined)
      await testnet.destroy()
    },
    { order: -1 }
  )
  return { home, bootstrap: JSON.stringify(testnet.bootstrap) }
}

async function rejection(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (error: unknown) => error
  )
}

function startChild(
  t: Test,
  mode: string,
  home: string,
  bootstrap: string,
  args: string[] = [],
  holdMs = 60_000
) {
  const resultFile = path.join(home, `seeding-child-${unique('result')}.json`)
  const child = spawn(
    BARE,
    [
      CHILD_SCRIPT,
      mode,
      home,
      resultFile,
      String(holdMs),
      getConfiguredCacheDir(),
      bootstrap,
      ...args
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  )
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  t.teardown(
    async () => {
      child.kill()
      await exited
    },
    { order: -2 }
  )
  return {
    child,
    exited,
    resultFile,
    result: () =>
      JSON.parse(fs.readFileSync(resultFile, 'utf8') as unknown as string) as Record<string, any>
  }
}

test('seedModel: a local file gets a dedicated address another device loads from', async (t) => {
  const { home } = await useSeeding(t)
  const content = bytes(300_000, 1)
  const name = unique('finetune.gguf')
  const file = localFile(home, name, content)

  const seeded = await seedModel({ modelSrc: file })
  t.is(seeded.address.type, 'dedicated')
  t.is(seeded.address.name, name, 'the address is named after the file by default')
  t.is(seeded.state, 'seeding')
  t.is(seeded.source.src, `pear://${seeded.address.key}/${name}`)
  t.is(seeded.source.sha256Checksum, sha256(content))
  t.is(seeded.source.expectedSize, content.length)

  const again = await seedModel({ modelSrc: file })
  t.alike(again.source, seeded.source, 'the same arguments give the same source')

  const status = getSeedingStatus()
  t.ok(status.owner)
  t.ok(status.enabled)
  t.is(status.seeds.length, 1)
  t.is(status.seeds[0]?.state, 'seeding')

  const loaded = await resolveModelPath(seeded.source)
  t.teardown(() => fs.rmSync(loaded, { force: true }))
  t.ok(sameBytes(loaded, content), 'the receiver gets the seeded bytes')
  t.ok(fs.existsSync(file), 'the seeded file stays where it is')

  await resetSeedingForTest()
  t.is(
    await resolveModelPath(seeded.source),
    loaded,
    'with the seeder gone, the cached file is used: its checksum says it is the right one'
  )
})

test('pear:// loader: a drive the store already holds is checked for a newer version', async (t) => {
  useTestCacheDir()
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-seed-stale-')))
  const [ownerDir, replicaDir] = dirs as [string, string]
  const ownerStore = new Corestore(ownerDir)
  const owner = new Hyperdrive(ownerStore)
  await owner.ready()
  const replicaStore = new Corestore(replicaDir)
  const replica = new Hyperdrive(replicaStore, owner.key)
  await replica.ready()
  type Piped = { pipe(target: unknown): Piped; destroy(): void }
  const replicate = (store: Corestore, initiator: boolean) =>
    (store as unknown as { replicate(isInitiator: boolean): Piped }).replicate(initiator)
  const out = replicate(ownerStore, true)
  const back = replicate(replicaStore, false)
  out.pipe(back).pipe(out)
  t.teardown(async () => {
    out.destroy()
    back.destroy()
    await owner.close()
    await ownerStore.close()
    await replica.close()
    await replicaStore.close()
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
  })
  const put = (data: Buffer) =>
    (owner as unknown as { put(name: string, data: Buffer): Promise<void> }).put(
      '/model.gguf',
      data
    )

  const first = bytes(90_000, 90)
  const second = bytes(95_000, 91)
  const target = path.join(replicaDir, 'model.gguf')
  await put(first)
  await downloadAndValidateFile(replica, 'model.gguf', target, 0, sha256(first))
  t.ok(sameBytes(target, first))

  await put(second)
  await downloadAndValidateFile(replica, 'model.gguf', target, 0, sha256(second))
  t.ok(sameBytes(target, second), 'the replica read the replaced file, not the one it had stored')
})

test('seedModel: the descriptor checksum is enforced on a pear:// load', async (t) => {
  const { home } = await useSeeding(t)
  const name = unique('checked.gguf')
  const file = localFile(home, name, bytes(100_000, 2))
  const seeded = await seedModel({ modelSrc: file, address: { name: 'checked' } })

  const wrong = sha256(bytes(10, 9))
  const error = await rejection(resolveModelPath({ src: seeded.source.src, sha256Checksum: wrong }))
  t.ok(error instanceof ChecksumValidationFailedError, (error as Error)?.message)

  const cached = path.join(getConfiguredCacheDir())
  const leftovers = (fs.readdirSync(cached) as string[]).filter((entry) => entry.endsWith(name))
  t.alike(leftovers, [], 'a file that fails the check never enters the cache')
})

test('seedModel: a newer file under the same name keeps the address and reaches receivers', async (t) => {
  const { home } = await useSeeding(t)
  const name = unique('versioned.gguf')
  const first = bytes(200_000, 3)
  const second = bytes(260_000, 4)
  const file = localFile(home, name, first)

  const v1 = await seedModel({ modelSrc: file, address: { name: 'versioned' } })
  const loadedV1 = await resolveModelPath(v1.source)
  t.teardown(() => fs.rmSync(loadedV1, { force: true }))
  t.ok(sameBytes(loadedV1, first))

  fs.writeFileSync(file, second)
  const v2 = await seedModel({ modelSrc: file, address: { name: 'versioned' } })
  t.is(v2.address.key, v1.address.key, 'the address does not change')
  t.is(v2.source.src, v1.source.src)
  t.is(v2.source.sha256Checksum, sha256(second))
  t.is(getSeedingStatus().seeds.length, 1, 'the name still lists one model')

  const loadedV2 = await resolveModelPath(v2.source)
  t.ok(sameBytes(loadedV2, second), 'a receiver with the new source gets the new file')

  const stale = await rejection(resolveModelPath(v1.source))
  t.ok(
    stale instanceof ChecksumValidationFailedError,
    'the old source no longer matches what the address serves'
  )
})

test('seeding resumes when the engine starts, without seedModel or a download', async (t) => {
  const { home } = await useSeeding(t)
  const content = bytes(150_000, 5)
  const name = unique('resumed.gguf')
  const file = localFile(home, name, content)
  const seeded = await seedModel({ modelSrc: file, address: { name: 'resumed' } })

  await resetSeedingForTest()
  t.is(getSeedingStatus().seeds[0]?.state, 'pending', 'listed, and not served while closed')
  fs.rmSync(file)

  startSeeding()
  await waitUntil(() => getSeedingStatus().seeds[0]?.state === 'seeding')
  t.is(getSeedingStatus().seeds[0]?.address.key, seeded.address.key, 'at the same address')

  const loaded = await resolveModelPath(seeded.source)
  t.teardown(() => fs.rmSync(loaded, { force: true }))
  t.ok(sameBytes(loaded, content), 'served from the kept blocks, the file is not needed')
})

test('stopSeeding: by source, by returned source, by address and all, keeping the files', async (t) => {
  const { home } = await useSeeding(t)
  const files = ['a.gguf', 'b.gguf', 'c.gguf', 'd.gguf'].map((name, index) =>
    localFile(home, unique(name), bytes(50_000, 10 + index))
  )
  const [a, b, c, d] = files as [string, string, string, string]
  await seedModel({ modelSrc: a, address: { name: 'a' } })
  const seededB = await seedModel({ modelSrc: b, address: { name: 'b' } })
  await seedModel({ modelSrc: c, address: { name: 'c' } })
  await seedModel({ modelSrc: d, address: { name: 'd' } })
  t.is(getSeedingStatus().seeds.length, 4)

  t.is(await stopSeeding({ modelSrc: a }), 1, 'by the source that was seeded')
  t.is(await stopSeeding({ modelSrc: seededB.source.src }), 1, 'by the source seedModel returned')
  t.is(await stopSeeding({ address: { name: 'c' } }), 1, 'by address')
  t.is(await stopSeeding({ address: { name: 'c' } }), 0, 'nothing left to stop there')
  t.alike(
    getSeedingStatus().seeds.map((seed) => seed.address.name),
    ['d']
  )
  t.is(await stopSeeding({ all: true }), 1)
  t.is(getSeedingStatus().seeds.length, 0)
  t.alike(readSeedList(getSeedDir()), [], 'the list is empty, so nothing resumes')
  for (const file of files) t.ok(fs.existsSync(file), 'the model file stays')

  const gone = await rejection(
    resolveModelPath(seededB.source, undefined, AbortSignalAfter(t, 3_000))
  )
  t.ok(gone instanceof Error, 'a stopped model is no longer served')
})

function AbortSignalAfter(t: Test, ms: number) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DownloadCancelledError()), ms)
  t.teardown(() => clearTimeout(timer))
  return controller.signal
}

test('the removal path stops seeding the model it removes', async (t) => {
  const { home } = await useSeeding(t)
  const unit = unique('managed.gguf')
  fs.mkdirSync(getConfiguredCacheDir(), { recursive: true })
  fs.writeFileSync(path.join(getConfiguredCacheDir(), unit), bytes(60_000, 20))
  const outside = localFile(home, unique('outside.gguf'), bytes(60_000, 21))

  await seedModel({ modelSrc: unit, address: { name: 'managed' } })
  await seedModel({ modelSrc: outside, address: { name: 'outside' } })
  t.is(getSeedingStatus().seeds.length, 2)

  t.is(await removeUnitForApp(unit), 'removed')
  t.alike(
    getSeedingStatus().seeds.map((seed) => seed.address.name),
    ['outside'],
    'removing the model ends its seeding'
  )

  await releaseSeedsOfFile(outside)
  t.is(getSeedingStatus().seeds.length, 0, 'so does removing a file loaded where it is')
  t.alike(readSeedList(getSeedDir()), [])
})

test('a removal marked for another app does not touch this app, and its owner acts on it later', async (t) => {
  const { home } = await useSeeding(t)
  const file = localFile(home, unique('mine.gguf'), bytes(40_000, 22))
  await seedModel({ modelSrc: file, address: { name: 'mine' } })

  t.is(
    markSeedsRemoving('another-app', () => true),
    0,
    'an app that never seeded has no list to mark'
  )
  t.absent(fs.existsSync(getSeedDir('another-app')), 'and gets no seed folder')
  t.is(getSeedingStatus().seeds.length, 1)

  // What a cleanup run by another app leaves for this one.
  updateSeedList(getSeedDir(), (records) =>
    records.map((record) => ({ ...record, removing: true }))
  )
  await waitUntil(() => readSeedList(getSeedDir()).length === 0, 10_000)
  t.is(getSeedingStatus().seeds.length, 0, 'the owner stops seeding what was marked')
})

test('seedModel: a pear:// source is re-served at the address it came from', async (t) => {
  const { bootstrap } = await useSeeding(t)
  const content = bytes(220_000, 30)
  const name = unique('origin.gguf')
  const originDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-seed-origin-'))
  const store = new Corestore(originDir)
  const drive = new Hyperdrive(store)
  await drive.ready()
  await (drive as unknown as { put(name: string, data: Buffer): Promise<void> }).put(
    `/${name}`,
    content
  )
  const swarm = new Hyperswarm({ bootstrap: JSON.parse(bootstrap) })
  swarm.on('connection', (connection) => store.replicate(connection))
  await swarm.join(drive.discoveryKey, { server: true, client: false }).flushed()
  let originOpen = true
  const closeOrigin = async () => {
    if (!originOpen) return
    originOpen = false
    await swarm.destroy()
    await drive.close()
    await store.close()
  }
  t.teardown(
    async () => {
      await closeOrigin()
      fs.rmSync(originDir, { recursive: true, force: true })
    },
    { order: -3 }
  )

  const src = `pear://${drive.key.toString('hex')}/${name}`
  const seeded = await seedModel({ modelSrc: src })
  t.is(seeded.address.type, 'hyperdrive')
  t.is(seeded.source.src, src, 'the source is unchanged')
  t.is(seeded.state, 'seeding')

  await closeOrigin()
  const loaded = await resolveModelPath({ src, sha256Checksum: sha256(content) })
  t.teardown(() => fs.rmSync(loaded, { force: true }))
  t.ok(sameBytes(loaded, content), 'served by this device with the origin offline')

  t.is(await stopSeeding({ modelSrc: src }), 1)
})

test('seedModel: a registry model is served at its registry address and returns its source', async (t) => {
  const content = bytes(80_000, 40)
  const binding: SeedBlobBinding = {
    coreKey: 'ab'.repeat(32),
    blockOffset: 7,
    blockLength: 2,
    byteOffset: 0,
    byteLength: content.length,
    sha256: sha256(content)
  }
  await resetSeedingForTest()
  stubClient(t, { getModel: async () => ({ blobBinding: binding }) })
  t.teardown(
    async () => {
      await resetSeedingForTest()
      setSeedRegistryClientFactoryForTest(undefined)
    },
    { order: -1 }
  )
  useTestCacheDir()

  const calls: string[] = []
  const downloads: Record<string, unknown>[] = []
  setSeedRegistryClientFactoryForTest(async (storage) => {
    calls.push(`open:${path.basename(storage)}`)
    const client: SeedRegistryClient = {
      client: {
        downloadModel: async (_path: string, _source: string, options: Record<string, unknown>) => {
          downloads.push(options)
          fs.writeFileSync(options['outputFile'] as string, content)
          return { artifact: { path: options['outputFile'] } }
        }
      } as unknown as SeedRegistryClient['client'],
      seed: async (seeded) => {
        calls.push(`seed:${seeded.blockOffset}`)
      },
      unseed: async (unseeded) => {
        calls.push(`unseed:${unseeded.blockOffset}`)
      },
      close: async () => {
        calls.push('close')
      }
    }
    return client
  })

  const src = `registry://hf/someone/repo/resolve/abc123/${unique('seeded.gguf')}`
  const seeded = await seedModel({ modelSrc: src, sha256Checksum: sha256(content) })
  t.is(seeded.address.type, 'registry')
  t.is(seeded.source.src, src, 'the registry source is returned unchanged')
  t.absent(seeded.source.sha256Checksum)
  t.is(seeded.state, 'seeding')
  t.alike(calls, ['open:registry', 'seed:7'])
  t.is(downloads.length, 1, 'the download went through the seed store')
  t.is(downloads[0]?.['keepBlocks'], true, 'and kept its blocks')

  const record = readSeedList(getSeedDir())[0]
  t.is(record?.kind, 'registry')
  t.alike(record?.bindings, [binding])
  t.is(record?.units?.length, 1, 'the model files are recorded for the removal path')

  t.is(await stopSeeding({ modelSrc: src }), 1)
  t.alike(calls.slice(2), ['unseed:7'], 'stopping frees the kept blocks')
  for (const unit of record?.units ?? []) await removeUnitForApp(unit)
})

test('seedModel: sources a dedicated address cannot serve are refused before any download', async (t) => {
  await useSeeding(t)
  for (const src of [
    'https://example.com/models/model-00001-of-00003.gguf',
    'https://example.com/models/model.tar.gz',
    '/models/'
  ]) {
    const error = await rejection(seedModel({ modelSrc: src, address: { name: 'x' } }))
    t.ok(error instanceof SeedingSourceNotSupportedError, `${src}: ${(error as Error)?.message}`)
  }
  const malformed = await rejection(seedModel({ modelSrc: 'pear://not-a-key/model.gguf' }))
  t.ok(malformed instanceof SeedingSourceNotSupportedError, (malformed as Error)?.message)
  t.is(getSeedingStatus().seeds.length, 0)
})

test('seedModel: a cancelled call leaves nothing listed', async (t) => {
  const { home } = await useSeeding(t)
  const file = localFile(home, unique('cancelled.gguf'), bytes(50_000, 50))
  const controller = new AbortController()
  controller.abort(new DownloadCancelledError())
  const error = await rejection(
    seedModel({ modelSrc: file, address: { name: 'cancelled' } }, { signal: controller.signal })
  )
  t.ok(error instanceof DownloadCancelledError, (error as Error)?.message)
  t.alike(readSeedList(getSeedDir()), [])
})

test('the address accepts a name only, never key material', (t) => {
  const base = { type: 'seedModel', modelSrc: '/models/a.gguf' }
  t.ok(seedModelRequestSchema.safeParse({ ...base, address: { name: 'mine' } }).success)
  for (const address of [
    { name: 'mine', key: 'ab'.repeat(32) },
    { name: 'mine', keyPair: {} },
    { key: 'ab'.repeat(32) },
    { name: '' }
  ]) {
    t.absent(
      seedModelRequestSchema.safeParse({ ...base, address }).success,
      JSON.stringify(address)
    )
  }
  t.absent(
    stopSeedingRequestSchema.safeParse({ type: 'stopSeeding', all: true, modelSrc: 'x' }).success,
    'stopSeeding takes one target'
  )
})

test('the seeding config block takes a switch and an upload limit, nothing else', (t) => {
  t.ok(qvacConfigSchema.safeParse({}).success, 'the block is optional')
  t.ok(qvacConfigSchema.safeParse({ seeding: {} }).success)
  t.ok(
    qvacConfigSchema.safeParse({ seeding: { enabled: false, uploadLimitBytesPerSecond: 65536 } })
      .success
  )
  for (const seeding of [
    { uploadLimitBytesPerSecond: 65535 },
    { uploadLimitBytesPerSecond: 1.5e6 + 0.5 },
    { enabled: 'yes' },
    { maxPeers: 4 }
  ]) {
    t.absent(qvacConfigSchema.safeParse({ seeding }).success, JSON.stringify(seeding))
  }
})

test('two processes of one app: one owns seeding, the other is told, then takes over', async (t) => {
  const { home, bootstrap } = await useSeeding(t)
  const content = bytes(120_000, 60)
  const name = unique('shared.gguf')
  const file = localFile(home, name, content)

  const owner = startChild(t, 'seed', home, bootstrap, [file, 'shared'])
  await waitUntil(() => fs.existsSync(owner.resultFile), 30_000)
  const first = owner.result()
  t.ok(first['ok'], first['error'])
  const key = first['seed'].address.key as string

  const refused = await rejection(seedModel({ modelSrc: file, address: { name: 'other' } }))
  t.ok(refused instanceof SeedingOwnedByAnotherProcessError, (refused as Error)?.message)
  t.is((refused as SeedingOwnedByAnotherProcessError).ownerPid, first['pid'])
  const stop = await rejection(stopSeeding({ all: true }))
  t.ok(stop instanceof SeedingOwnedByAnotherProcessError, 'stopping is refused the same way')

  const watching = getSeedingStatus()
  t.absent(watching.owner)
  t.is(watching.ownerPid, first['pid'])
  t.is(watching.seeds[0]?.state, 'external', "the other process's model is listed")

  const loaded = await resolveModelPath(first['seed'].source)
  t.teardown(() => fs.rmSync(loaded, { force: true }))
  t.ok(sameBytes(loaded, content), 'loading is unaffected in the process that does not own')

  // However the owner ends, the OS frees its lock.
  owner.child.kill(os.constants.signals.SIGKILL)
  await owner.exited
  await waitUntil(() => getSeedingStatus().seeds[0]?.state === 'seeding', 20_000)
  const taken = getSeedingStatus()
  t.ok(taken.owner, 'this process took over')
  t.is(taken.seeds[0]?.address.key, key, 'at the same address')
})

test('seeding disabled in the config: seedModel registers, nothing is announced', async (t) => {
  const { home, bootstrap } = await useSeeding(t)
  const file = localFile(home, unique('paused.gguf'), bytes(40_000, 70))
  const child = startChild(t, 'paused', home, bootstrap, [file, 'paused'], 100)
  await child.exited
  const result = child.result()
  t.ok(result['ok'], result['error'])
  t.is(result['seed'].state, 'paused')
  t.is(result['status'].enabled, false)
  t.is(result['status'].seeds[0].state, 'paused')
  t.is(result['swarms'], 0, 'no swarm is opened')
  t.is(readSeedList(getSeedDir()).length, 1, 'the model stays listed for when seeding is enabled')

  // The next start of the app has seeding enabled: it resumes with no new call.
  startSeeding()
  await waitUntil(() => getSeedingStatus().seeds[0]?.state === 'seeding', 20_000)
  t.pass('enabling it resumes without a download')
})

test('the upload limit comes from the config', async (t) => {
  const { home, bootstrap } = await useSeeding(t)
  t.is(getSeedingStatus().uploadLimitBytesPerSecond, 1024 * 1024, 'the default')
  const child = startChild(t, 'limit', home, bootstrap, [], 100)
  await child.exited
  t.is(child.result()['status'].uploadLimitBytesPerSecond, 131072)
})

test('mobile runtimes refuse the seeding calls with a typed error', async (t) => {
  const { home, bootstrap } = await useSeeding(t)
  const file = localFile(home, unique('mobile.gguf'), bytes(1_000, 80))
  const child = startChild(t, 'mobile', home, bootstrap, [file], 100)
  await child.exited
  const result = child.result()
  t.is(result['seed'], 'SEEDING_NOT_SUPPORTED')
  t.is(result['stop'], 'SEEDING_NOT_SUPPORTED')
  t.is(result['status'], 'SEEDING_NOT_SUPPORTED')
  t.absent(fs.existsSync(getSeedDir()), 'and open no seed store')
})

test('the seed option is rejected by name on loadModel and downloadAsset', async (t) => {
  useTempHome(t)
  registerPlugin(makeFakePlugin('fake-seed-option'))
  t.teardown(() => unregisterPlugin('fake-seed-option'))

  const load = await rejection(
    loadModel({
      modelSrc: '/models/a.gguf',
      modelType: 'fake-seed-option',
      seed: true
    } as unknown as Parameters<typeof loadModel>[0])
  )
  t.ok(load instanceof SeedOptionRemovedError, (load as Error)?.message)
  t.ok((load as Error).message.includes('seedModel()'), 'the error names seedModel()')

  const download = await rejection(
    downloadAsset({ assetSrc: '/models/a.gguf', seed: false } as unknown as Parameters<
      typeof downloadAsset
    >[0])
  )
  t.ok(download instanceof SeedOptionRemovedError, 'even when it is false')

  // A client that still sends the field on the wire.
  const wire = await rejection(
    send({ type: 'downloadAsset', assetSrc: '/models/a.gguf', seed: true } as unknown as Request)
  )
  t.ok(wire instanceof SeedOptionRemovedError, (wire as Error)?.message)
  await sleep(0)
})

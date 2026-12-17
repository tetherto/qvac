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
import {
  createUploadLimiter,
  type LimitedConnection,
  type UploadLimiter
} from '@/seeding/upload-limiter'

// Stores replicate over swarm connections on a local DHT, as two devices do.

type Test = { teardown(fn: () => void | Promise<void>, opts?: { order?: number }): void }
type Replicating = { replicate(connection: unknown): void }
type Writable = {
  put(name: string, data: Buffer): Promise<void>
  get(name: string): Promise<Buffer>
}

const SIZE = 4_000_000
const LIMIT = 1_000_000
// Hypercore answers a peer's queued requests in one write, which goes out whole.
const LARGEST_WRITE = 1_500_000
// The bucket starts full, and the last write does not wait for what it overdraws.
const FASTEST_MS = ((SIZE - LIMIT - LARGEST_WRITE) / LIMIT) * 1000

interface Sent {
  at: number
  bytes: number
}

// Records what reaches the connection once the limiter lets it through.
function recordWrites(connection: LimitedConnection, log: Sent[]): void {
  const write = connection._write
  connection._write = function recorded(data, callback) {
    log.push({ at: Date.now(), bytes: data.byteLength })
    write.call(connection, data, callback)
  }
}

// A write goes out only while the bucket holds tokens: what was sent before it
// never exceeds the first second's worth plus the limit for the time since.
function exceedsLimit(log: Sent[]): string | null {
  let sent = 0
  for (const write of log) {
    const allowed = LIMIT * (1 + (write.at - log[0]!.at + 50) / 1000)
    if (sent > allowed) return `${sent} bytes were out after ${write.at - log[0]!.at} ms`
    sent += write.bytes
  }
  return null
}

async function useTestnet(t: Test) {
  const testnet = await createTestnet(3)
  t.teardown(() => testnet.destroy(), { order: 1 })
  return testnet.bootstrap
}

async function makePeer(
  t: Test,
  bootstrap: { host: string; port: number }[],
  options: { key?: Buffer; limiter?: UploadLimiter; log?: Sent[] } = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-limiter-'))
  const store = new Corestore(dir)
  const drive = options.key ? new Hyperdrive(store, options.key) : new Hyperdrive(store)
  await drive.ready()
  const swarm = new Hyperswarm({ bootstrap })
  swarm.on('connection', (connection) => {
    if (options.log) recordWrites(connection as unknown as LimitedConnection, options.log)
    options.limiter?.attach(connection as unknown as LimitedConnection)
    ;(store as unknown as Replicating).replicate(connection)
  })
  t.teardown(async () => {
    await swarm.destroy()
    await drive.close()
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { drive, swarm }
}

async function timedGet(drive: Hyperdrive, name: string): Promise<{ ms: number; data: Buffer }> {
  await drive.update({ wait: true })
  const start = Date.now()
  const data = await (drive as unknown as Writable).get(name)
  return { ms: Date.now() - start, data }
}

test('upload limiter: a seeder uploads no faster than the limit and the bytes arrive intact', async (t) => {
  const bootstrap = await useTestnet(t)
  const limiter = createUploadLimiter(LIMIT)
  t.teardown(() => limiter.destroy())
  const content = crypto.randomBytes(SIZE)
  const log: Sent[] = []
  const seeder = await makePeer(t, bootstrap, { limiter, log })
  await (seeder.drive as unknown as Writable).put('/model.bin', content)
  await seeder.swarm.join(seeder.drive.discoveryKey, { server: true, client: false }).flushed()

  const receiver = await makePeer(t, bootstrap, { key: seeder.drive.key })
  receiver.swarm.join(receiver.drive.discoveryKey, { server: false, client: true })
  await receiver.swarm.flush()

  const { ms, data } = await timedGet(receiver.drive, '/model.bin')
  t.ok(data.equals(content), 'the file is intact')
  t.is(exceedsLimit(log), null, 'no write went out while the bucket was empty')
  t.ok(ms >= FASTEST_MS, `took ${ms} ms, the limit allows no less than ${FASTEST_MS} ms`)
  t.ok(ms < (SIZE / LIMIT) * 1000 * 2, `took ${ms} ms, about what the limit allows`)
})

test('upload limiter: downloads over a limited connection are not slowed', async (t) => {
  const bootstrap = await useTestnet(t)
  const limiter = createUploadLimiter(LIMIT)
  t.teardown(() => limiter.destroy())
  const content = crypto.randomBytes(SIZE)
  const origin = await makePeer(t, bootstrap)
  await (origin.drive as unknown as Writable).put('/model.bin', content)
  await origin.swarm.join(origin.drive.discoveryKey, { server: true, client: false }).flushed()

  // The limited side downloads here: only its small requests pass the limiter.
  const seeder = await makePeer(t, bootstrap, { key: origin.drive.key, limiter })
  seeder.swarm.join(seeder.drive.discoveryKey, { server: true, client: true })
  await seeder.swarm.flush()

  const { ms, data } = await timedGet(seeder.drive, '/model.bin')
  t.ok(data.equals(content), 'the file is intact')
  t.ok(ms < FASTEST_MS / 2, `took ${ms} ms; a limited upload of it takes over ${FASTEST_MS} ms`)
})

test('upload limiter: connections share one limit', async (t) => {
  const bootstrap = await useTestnet(t)
  const limiter = createUploadLimiter(LIMIT)
  t.teardown(() => limiter.destroy())
  const content = crypto.randomBytes(SIZE)
  const log: Sent[] = []
  const seeder = await makePeer(t, bootstrap, { limiter, log })
  await (seeder.drive as unknown as Writable).put('/model.bin', content)
  await seeder.swarm.join(seeder.drive.discoveryKey, { server: true, client: false }).flushed()

  const receivers = [
    await makePeer(t, bootstrap, { key: seeder.drive.key }),
    await makePeer(t, bootstrap, { key: seeder.drive.key })
  ]
  for (const receiver of receivers) {
    receiver.swarm.join(receiver.drive.discoveryKey, { server: false, client: true })
    await receiver.swarm.flush()
  }

  const start = Date.now()
  const results = await Promise.all(
    receivers.map((receiver) => timedGet(receiver.drive, '/model.bin'))
  )
  const ms = Date.now() - start
  t.ok(
    results.every((result) => result.data.equals(content)),
    'both files are intact'
  )
  t.is(exceedsLimit(log), null, 'the two connections together stayed within one limit')
  const fastest = ((2 * SIZE - LIMIT - 2 * LARGEST_WRITE) / LIMIT) * 1000
  t.ok(ms >= fastest, `two receivers took ${ms} ms, one limit allows no less than ${fastest} ms`)
})

test('upload limiter: destroy lets held writes through', async (t) => {
  const sent: number[] = []
  const connection: LimitedConnection = {
    _write(data, callback) {
      sent.push(data.byteLength)
      callback(null)
    }
  }
  const limiter = createUploadLimiter(100)
  limiter.attach(connection)
  let done = 0
  connection._write(Buffer.alloc(100), () => done++)
  connection._write(Buffer.alloc(100), () => done++)
  t.alike(sent, [100], 'the second write waits for the bucket')
  limiter.destroy()
  t.alike(sent, [100, 100], 'and goes out when the limiter is destroyed')
  t.is(done, 2)

  const closed: LimitedConnection = {
    destroyed: true,
    _write() {
      t.fail('a closed connection is not written to')
    }
  }
  const second = createUploadLimiter(100)
  second.attach(closed)
  let called = false
  closed._write(Buffer.alloc(10), () => {
    called = true
  })
  t.ok(called, 'its held write is completed without writing')
  second.destroy()
})

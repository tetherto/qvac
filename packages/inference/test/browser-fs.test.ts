import test from 'brittle'
import Buffer from 'bare-buffer'
import fs, { hydrate, mountFile } from '@/browser/fs'
import {
  MAX_MEDIA_BYTES,
  resolveBatchMediaContent,
  resolveMediaContent
} from '@/browser/media-content'
import { processLiveness } from '@/browser/liveness'
import { pid, processLockName } from '@/browser/os'

class FakeBlob {
  protected readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
  get size(): number {
    return this.bytes.byteLength
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytes.slice().buffer as ArrayBuffer
  }
  slice(start = 0, end = this.bytes.byteLength): FakeBlob {
    return new FakeBlob(this.bytes.slice(start, end))
  }
  stream() {
    // Two chunks, so readers see more than one.
    const half = Math.ceil(this.bytes.byteLength / 2)
    const chunks = [this.bytes.slice(0, half), this.bytes.slice(half)].filter((c) => c.byteLength)
    return {
      getReader: () => ({
        read: async () => {
          const value = chunks.shift()
          return value ? { done: false as const, value } : { done: true as const }
        },
        cancel: async () => {}
      }),
      pipeTo: async (writable: { write(d: Uint8Array): Promise<void>; close(): Promise<void> }) => {
        for (const chunk of chunks.splice(0)) await writable.write(chunk)
        await writable.close()
      }
    }
  }
}

class FakeFile extends FakeBlob {
  readonly name: string
  readonly lastModified: number
  constructor(name: string, bytes: Uint8Array, lastModified: number) {
    super(bytes)
    this.name = name
    this.lastModified = lastModified
  }
}

function concat(a: Uint8Array, b: Uint8Array, at: number): Uint8Array {
  const out = new Uint8Array(Math.max(a.byteLength, at + b.byteLength))
  out.set(a)
  out.set(b, at)
  return out
}

function notFound(name: string): Error {
  const error = new Error(`${name} not found`)
  error.name = 'NotFoundError'
  return error
}

class FakeFileHandle {
  readonly kind = 'file'
  // Every write stamps the time, as OPFS does.
  private content: Uint8Array = new Uint8Array(0)
  lastModified = Date.now()
  get bytes(): Uint8Array {
    return this.content
  }
  set bytes(bytes: Uint8Array) {
    this.content = bytes
    this.lastModified = Date.now()
  }
  name: string
  parent: FakeDirectory
  constructor(name: string, parent: FakeDirectory) {
    this.name = name
    this.parent = parent
  }
  async getFile(): Promise<FakeFile> {
    return new FakeFile(this.name, this.bytes.slice(), this.lastModified)
  }
  async createWritable(options?: { keepExistingData?: boolean }) {
    let next: Uint8Array<ArrayBufferLike> = options?.keepExistingData
      ? this.bytes.slice()
      : new Uint8Array(0)
    let position = 0
    return {
      write: async (data: Uint8Array) => {
        next = concat(next, data, position)
        position += data.byteLength
      },
      seek: async (nextPosition: number) => {
        position = nextPosition
      },
      close: async () => {
        this.bytes = next
      }
    }
  }
  async move(directory: FakeDirectory, name: string): Promise<void> {
    this.parent.children.delete(this.name)
    this.name = name
    this.parent = directory
    directory.children.set(name, this)
  }
}

class FakeDirectory {
  readonly kind = 'directory'
  readonly children = new Map<string, FakeDirectory | FakeFileHandle>()
  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirectory> {
    let child = this.children.get(name)
    if (!child && options?.create) {
      child = new FakeDirectory()
      this.children.set(name, child)
    }
    if (!(child instanceof FakeDirectory)) throw notFound(name)
    return child
  }
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFileHandle> {
    let child = this.children.get(name)
    if (!child && options?.create) {
      child = new FakeFileHandle(name, this)
      this.children.set(name, child)
    }
    if (!(child instanceof FakeFileHandle)) throw notFound(name)
    return child
  }
  async removeEntry(name: string): Promise<void> {
    if (!this.children.delete(name)) throw notFound(name)
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<[string, FakeDirectory | FakeFileHandle]> {
    yield* [...this.children.entries()]
  }
}

const encode = (text: string): Uint8Array => Buffer.from(text)
const decode = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString()

const root = new FakeDirectory()
const qvac = await root.getDirectoryHandle('.qvac', { create: true })
const existing = await qvac.getFileHandle('config.json', { create: true })
existing.bytes = encode('{"cached":true}')
// Bare has no Web Crypto, which the browser pid is drawn from. Lend it only for
// the call, so other suites in this process keep their own request ids.
function withWebCrypto<T>(fn: () => T): T {
  const scope = globalThis as { crypto?: unknown }
  const saved = scope.crypto
  scope.crypto = { randomUUID: () => '00000001-0000-4000-8000-000000000000' }
  try {
    return fn()
  } finally {
    if (saved === undefined) delete scope.crypto
    else scope.crypto = saved
  }
}
let getDirectoryCalls = 0
let failNextGetDirectory = true
// Other browser suites in this process add to the same navigator.
const testNavigator = ((globalThis as { navigator?: { storage?: unknown } }).navigator ??= {})
testNavigator.storage = {
  getDirectory: async () => {
    getDirectoryCalls++
    if (failNextGetDirectory) {
      failNextGetDirectory = false
      throw new Error('temporary OPFS initialization failure')
    }
    return root
  }
}

async function opfsText(...path: string[]): Promise<string> {
  let directory = root
  for (const part of path.slice(0, -1)) directory = await directory.getDirectoryHandle(part)
  const handle = await directory.getFileHandle(path[path.length - 1]!)
  return decode(handle.bytes)
}

test('hydrate: retries after failure and shares one concurrent initialization', async (t) => {
  await t.exception(hydrate(), /temporary OPFS initialization failure/)
  await Promise.all(Array.from({ length: 20 }, () => hydrate()))
  t.is(getDirectoryCalls, 2, 'one failed attempt and one shared retry')
  t.ok(fs.existsSync('/.qvac/config.json'))
  t.is(fs.statSync('/.qvac/config.json').size, 15)
  t.ok(fs.statSync('/.qvac').isDirectory())
  t.is(fs.readFileSync('/.qvac/config.json', 'utf8'), '{"cached":true}')
  t.alike(fs.readdirSync('/.qvac'), ['config.json'])
})

// Web Locks shared by every worker of the origin, installed for one test: each
// lock is held until its callback's promise settles.
function useQueryLocks(t: { teardown(fn: () => void): void }) {
  const held = new Set<string>()
  const locks = {
    request(name: string, _options: object, callback: () => Promise<void> | undefined) {
      held.add(name)
      return Promise.resolve(callback()).finally(() => held.delete(name))
    },
    async query() {
      return { held: [...held].map((name) => ({ name })), pending: [] }
    }
  }
  const scope = testNavigator as { locks?: unknown }
  const saved = scope.locks
  scope.locks = locks
  t.teardown(() => {
    scope.locks = saved
  })
  return { held, locks }
}

test('browser liveness: a worker is alive while it holds its pid lock, 20x', async (t) => {
  const { held, locks } = useQueryLocks(t)

  const own = withWebCrypto(pid)
  t.is(pid(), own, 'the pid stays the same for the worker')
  t.ok(Number.isSafeInteger(own) && own > 0, 'the pid is a positive integer')
  t.ok(held.has(processLockName(own)), 'the worker holds its pid lock')

  for (let run = 0; run < 20; run++) {
    const others = [own + 1 + run * 2, own + 2 + run * 2]
    const releases: (() => void)[] = []
    for (const other of others) {
      void locks.request(
        processLockName(other),
        {},
        () => new Promise<void>((resolve) => releases.push(resolve))
      )
    }
    const whileRunning = await processLiveness('/.qvac/model-fit')
    t.ok(others.every(whileRunning), `run ${run}: other running workers are alive`)
    t.absent(whileRunning(own), `run ${run}: this worker's own marker is not a running fit`)
    t.absent(whileRunning(own + 1000), `run ${run}: a worker without a lock is gone`)

    releases[0]!()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const afterExit = await processLiveness('/.qvac/model-fit')
    t.absent(afterExit(others[0]!), `run ${run}: a worker that ended is gone`)
    t.ok(afterExit(others[1]!), `run ${run}: the other worker is still alive`)
    releases[1]!()
  }
})

test('missing paths fail with ENOENT', async (t) => {
  t.is(fs.existsSync('/nope'), false)
  t.exception(() => fs.statSync('/nope'), /ENOENT/)
  await t.exception(fs.promises.stat('/nope'), /ENOENT/)
  await t.exception(fs.promises.unlink('/nope'), /ENOENT/)
  t.exception(() => fs.writeFileSync('/missing-dir/file', 'x'), /ENOENT/)
})

test('synchronous writes are visible at once and reach OPFS in order', async (t) => {
  fs.mkdirSync('/.qvac/models/a/b', { recursive: true })
  fs.writeFileSync('/.qvac/models/a/b/lock.json', '{"pid":1}')
  t.is(fs.readFileSync('/.qvac/models/a/b/lock.json', 'utf8'), '{"pid":1}')
  // A promise call waits for every earlier change to reach OPFS.
  await fs.promises.writeFile('/.qvac/models/flush', '')
  t.is(await opfsText('.qvac', 'models', 'a', 'b', 'lock.json'), '{"pid":1}')
  fs.unlinkSync('/.qvac/models/a/b/lock.json')
  await fs.promises.rm('/.qvac/models/flush')
  await t.exception(opfsText('.qvac', 'models', 'a', 'b', 'lock.json'), /NotFound|not found/)
})

test('write stream: writes, then appends to resume a download', async (t) => {
  const path = '/.qvac/models/model.gguf'
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream(path)
    stream.on('error', reject)
    stream.on('finish', () => resolve())
    stream.write(encode('abc'))
    stream.end()
  })
  t.is(fs.statSync(path).size, 3)

  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream(path, { flags: 'a' })
    stream.on('error', reject)
    stream.on('finish', () => resolve())
    stream.write(encode('def'))
    stream.end()
  })
  t.is(fs.statSync(path).size, 6)
  t.is(await opfsText('.qvac', 'models', 'model.gguf'), 'abcdef')
})

test('read stream: reads a whole file and an inclusive byte range', async (t) => {
  const read = async (options?: { start?: number; end?: number }) => {
    let text = ''
    for await (const chunk of fs.createReadStream('/.qvac/models/model.gguf', options)) {
      text += decode(chunk as Uint8Array)
    }
    return text
  }
  t.is(await read(), 'abcdef')
  t.is(await read({ start: 1, end: 3 }), 'bcd')
})

test('descriptors: open, read at a position, close', async (t) => {
  const fd = await fs.open('/.qvac/models/model.gguf')
  const buffer = new Uint8Array(4)
  t.is(await fs.read(fd, buffer, 0, 4, 2), 4)
  t.is(decode(buffer), 'cdef')
  await fs.close(fd)
  await t.exception(fs.read(fd, buffer, 0, 1, 0), /EBADF/)
})

test('rename and recursive rm update both the index and OPFS', async (t) => {
  await fs.promises.rename('/.qvac/models/model.gguf', '/.qvac/models/a/model.gguf')
  t.is(fs.existsSync('/.qvac/models/model.gguf'), false)
  t.is(await opfsText('.qvac', 'models', 'a', 'model.gguf'), 'abcdef')

  await t.exception(fs.promises.rm('/.qvac/models/a'), /ENOTEMPTY/)
  await fs.promises.rm('/.qvac/models/a', { recursive: true })
  t.is(fs.existsSync('/.qvac/models/a/model.gguf'), false)
  t.alike(fs.readdirSync('/.qvac/models'), [])
  await fs.promises.rm('/.qvac/models/a', { recursive: true, force: true })
})

test('write stream: a small file written by stream is readable synchronously', async (t) => {
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream('/.qvac/small.json')
    stream.on('error', reject)
    stream.on('finish', () => resolve())
    stream.write(encode('{"a":'))
    stream.write(encode('1}'))
    stream.end()
  })
  t.is(fs.readFileSync('/.qvac/small.json', 'utf8'), '{"a":1}')
})

test('write stream: a failed write is reported as a stream error', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  const full = await qvacDir.getFileHandle('full.bin', { create: true })
  full.createWritable = async () => ({
    write: async () => {
      throw new Error('QuotaExceededError')
    },
    seek: async () => {},
    close: async () => {}
  })
  const error = await new Promise<Error>((resolve) => {
    const stream = fs.createWriteStream('/.qvac/full.bin')
    stream.on('error', resolve)
    stream.write(encode('data'))
  })
  t.ok(/QuotaExceeded/.test(error.message))
})

test('a failed write releases its OPFS writable and keeps the original error', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (const kind of ['write', 'stream'] as const) {
    const handle = await qvacDir.getFileHandle(`aborted-${kind}.bin`, { create: true })
    let aborted = 0
    handle.createWritable = async () => ({
      write: async () => {
        if (kind === 'write') throw new Error('QuotaExceededError')
      },
      seek: async () => {},
      close: async () => {
        throw new Error('QuotaExceededError')
      },
      abort: async () => {
        aborted++
      }
    })
    if (kind === 'write') {
      await t.exception(fs.promises.writeFile('/.qvac/aborted-write.bin', 'data'), /QuotaExceeded/)
    } else {
      const error = await new Promise<Error>((resolve) => {
        const stream = fs.createWriteStream('/.qvac/aborted-stream.bin')
        stream.on('error', resolve)
        stream.end(encode('data'))
      })
      t.ok(/QuotaExceeded/.test(error.message), 'the commit failure is reported')
    }
    t.is(aborted, 1, `${kind}: the writable was aborted`)
  }
})

test('a failed synchronous persistence is reported by the next read of that path only, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  await fs.promises.mkdir('/.qvac/persist-failures')
  const dir = await qvacDir.getDirectoryHandle('persist-failures')
  for (let round = 0; round < 20; round++) {
    const full = await dir.getFileHandle(`full-${round}.bin`, { create: true })
    full.createWritable = async () => {
      throw new Error('QuotaExceededError')
    }
    fs.writeFileSync(`/.qvac/persist-failures/full-${round}.bin`, encode('data'))
    fs.writeFileSync(`/.qvac/persist-failures/b-${round}`, encode('B'))
    fs.writeFileSync(`/.qvac/persist-failures/c-${round}`, encode('C'))
    // An unrelated call neither fails nor skips its own work.
    await fs.promises.writeFile(`/.qvac/persist-failures/e-${round}`, 'E')
    t.is(await opfsText('.qvac', 'persist-failures', `b-${round}`), 'B', `round ${round}: b`)
    t.is(await opfsText('.qvac', 'persist-failures', `c-${round}`), 'C', `round ${round}: c`)
    t.is(await opfsText('.qvac', 'persist-failures', `e-${round}`), 'E', `round ${round}: e`)
    t.is((await fs.promises.stat(`/.qvac/persist-failures/b-${round}`)).size, 1)
    await t.exception(
      fs.promises.stat(`/.qvac/persist-failures/full-${round}.bin`),
      /QuotaExceededError/,
      `round ${round}: the failed path reports it`
    )
    t.is((await fs.promises.stat(`/.qvac/persist-failures/full-${round}.bin`)).size, 0, 'once')
  }
})

test('a synchronous removal of a file another worker already removed is not a failure', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  fs.writeFileSync('/.qvac/gone-marker', '')
  await fs.promises.writeFile('/.qvac/flush-gone', '')
  qvacDir.children.delete('gone-marker')
  fs.unlinkSync('/.qvac/gone-marker')
  fs.writeFileSync('/.qvac/after-gone', 'ok')
  t.is(await fs.promises.readFile('/.qvac/after-gone', 'utf8'), 'ok')
  t.ok((await fs.promises.stat('/.qvac/flush-gone')).isFile())
  await t.exception(fs.promises.stat('/.qvac/gone-marker'), /ENOENT/)
})

test('a refresh keeps synchronous changes made while it reads OPFS, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  await fs.promises.mkdir('/.qvac/refresh-race')
  const dir = await qvacDir.getDirectoryHandle('refresh-race')
  const slow = await dir.getFileHandle('slow', { create: true })
  slow.bytes = encode('slow')
  const getFile = slow.getFile.bind(slow)
  let during: (() => void) | null = null
  slow.getFile = async () => {
    const file = await getFile()
    during?.()
    return file
  }
  fs.writeFileSync('/.qvac/refresh-race/a', 'old')
  for (let round = 0; round < 20; round++) {
    const added = `/.qvac/refresh-race/added-${round}`
    const value = `new-${round}`
    during = () => {
      during = null
      fs.writeFileSync('/.qvac/refresh-race/a', value)
      fs.writeFileSync(added, 'x')
    }
    await fs.promises.stat('/.qvac/refresh-race/slow')
    t.is(fs.readFileSync('/.qvac/refresh-race/a', 'utf8'), value, `round ${round}: not reverted`)
    t.ok(fs.existsSync(added), `round ${round}: not dropped`)
    await fs.promises.stat('/.qvac/refresh-race/slow')
    t.is(fs.readFileSync('/.qvac/refresh-race/a', 'utf8'), value, 'and OPFS agrees')
    t.ok(fs.existsSync(added))
  }
})

test('a refresh keeps synchronous changes made while it waits for earlier writes, 20x', async (t) => {
  await fs.promises.mkdir('/.qvac/refresh-wait')
  fs.writeFileSync('/.qvac/refresh-wait/a', 'old')
  for (let round = 0; round < 20; round++) {
    const added = `/.qvac/refresh-wait/added-${round}`
    const stat = fs.promises.stat('/.qvac/refresh-wait/a')
    fs.writeFileSync(added, 'x')
    fs.writeFileSync('/.qvac/refresh-wait/a', `new-${round}`)
    await stat
    t.ok(fs.existsSync(added), `round ${round}: not dropped`)
    t.is(fs.readFileSync('/.qvac/refresh-wait/a', 'utf8'), `new-${round}`, `round ${round}: kept`)
  }
})

test('a refresh of a directory removed meanwhile leaves no orphan entries, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let round = 0; round < 20; round++) {
    const dir = `/.qvac/removed-${round}`
    await fs.promises.mkdir(`${dir}/d`, { recursive: true })
    await fs.promises.writeFile(`${dir}/d/f`, 'f')
    const handle = await (
      await (await qvacDir.getDirectoryHandle(`removed-${round}`)).getDirectoryHandle('d')
    ).getFileHandle('f')
    const getFile = handle.getFile.bind(handle)
    handle.getFile = async () => {
      const file = await getFile()
      await fs.promises.rm(`${dir}/d`, { recursive: true })
      return file
    }
    await fs.promises.stat(`${dir}/d/f`).catch(() => {})
    t.absent(fs.existsSync(`${dir}/d`), `round ${round}: the directory is gone`)
    t.absent(fs.existsSync(`${dir}/d/f`), `round ${round}: and so is its file`)
  }
})

test('a refresh whose directory is removed after its handle was found leaves no entries, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let round = 0; round < 20; round++) {
    const dir = `/.qvac/handle-removed-${round}`
    await fs.promises.mkdir(`${dir}/d`, { recursive: true })
    await fs.promises.writeFile(`${dir}/d/f`, 'f')
    const parent = await qvacDir.getDirectoryHandle(`handle-removed-${round}`)
    const getDirectoryHandle = parent.getDirectoryHandle.bind(parent)
    let removing = false
    parent.getDirectoryHandle = async (name, options) => {
      const handle = await getDirectoryHandle(name, options)
      if (name === 'd' && !removing) {
        removing = true
        await fs.promises.rm(`${dir}/d`, { recursive: true })
      }
      return handle
    }
    await fs.promises.readdir(`${dir}/d`).catch(() => {})
    t.absent(fs.existsSync(`${dir}/d`), `round ${round}: the directory is gone`)
    t.absent(fs.existsSync(`${dir}/d/f`), `round ${round}: and so is its file`)
  }
})

test('a refresh whose parent folder is removed after its handle was found leaves no entries, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let round = 0; round < 20; round++) {
    const dir = `/.qvac/parent-removed-${round}`
    await fs.promises.mkdir(`${dir}/d`, { recursive: true })
    await fs.promises.writeFile(`${dir}/d/f`, 'f')
    const parent = await qvacDir.getDirectoryHandle(`parent-removed-${round}`)
    const getDirectoryHandle = parent.getDirectoryHandle.bind(parent)
    let removing = false
    parent.getDirectoryHandle = async (name, options) => {
      const handle = await getDirectoryHandle(name, options)
      if (name === 'd' && !removing) {
        removing = true
        await fs.promises.rm(dir, { recursive: true })
      }
      return handle
    }
    await fs.promises.readdir(`${dir}/d`).catch(() => {})
    t.absent(fs.existsSync(dir), `round ${round}: the parent folder is gone`)
    t.absent(fs.existsSync(`${dir}/d`), `round ${round}: and so is the directory`)
    t.absent(fs.existsSync(`${dir}/d/f`), `round ${round}: and its file`)
  }
})

test('a refresh whose folder above is removed while it reads leaves no entries, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let round = 0; round < 20; round++) {
    const top = `/.qvac/ancestor-${round}`
    await fs.promises.mkdir(`${top}/d`, { recursive: true })
    await fs.promises.writeFile(`${top}/d/f`, 'f')
    const handle = await (
      await (await qvacDir.getDirectoryHandle(`ancestor-${round}`)).getDirectoryHandle('d')
    ).getFileHandle('f')
    const getFile = handle.getFile.bind(handle)
    handle.getFile = async () => {
      const file = await getFile()
      await fs.promises.rm(top, { recursive: true })
      return file
    }
    handle.lastModified = Date.now() + 60_000
    await fs.promises.stat(`${top}/d/f`).catch(() => {})
    t.absent(fs.existsSync(`${top}/d`), `round ${round}: the folder is gone`)
    t.absent(fs.existsSync(`${top}/d/f`), `round ${round}: and so is its file`)
  }
})

test('a synchronous write made while a promise write or unlink persists wins, 20x', async (t) => {
  const createWritable = FakeFileHandle.prototype.createWritable
  const removeEntry = FakeDirectory.prototype.removeEntry
  t.teardown(() => {
    FakeFileHandle.prototype.createWritable = createWritable
    FakeDirectory.prototype.removeEntry = removeEntry
  })
  await fs.promises.mkdir('/.qvac/race', { recursive: true })
  for (let round = 0; round < 20; round++) {
    const written = `/.qvac/race/w-${round}`
    let fired = false
    FakeFileHandle.prototype.createWritable = function (this: FakeFileHandle, options) {
      if (!fired && this.name === `w-${round}`) {
        fired = true
        fs.writeFileSync(written, 'sync')
      }
      return createWritable.call(this, options)
    }
    await fs.promises.writeFile(written, 'promise')
    t.is(
      fs.readFileSync(written, 'utf8'),
      'sync',
      `round ${round}: the later sync write is indexed`
    )
    t.is(await fs.promises.readFile(written, 'utf8'), 'sync', `round ${round}: and stored`)
    FakeFileHandle.prototype.createWritable = createWritable

    const removed = `/.qvac/race/u-${round}`
    await fs.promises.writeFile(removed, 'old')
    let unlinkFired = false
    FakeDirectory.prototype.removeEntry = async function (this: FakeDirectory, name: string) {
      if (!unlinkFired && name === `u-${round}`) {
        unlinkFired = true
        fs.writeFileSync(removed, 'new')
      }
      return removeEntry.call(this, name)
    }
    await fs.promises.unlink(removed)
    t.ok(fs.existsSync(removed), `round ${round}: the later sync write survives the unlink`)
    t.is(await fs.promises.readFile(removed, 'utf8'), 'new')
    FakeDirectory.prototype.removeEntry = removeEntry
  }
})

test('concurrent promise writes, unlinks, renames and copies leave the index as OPFS, 20x', async (t) => {
  await fs.promises.mkdir('/.qvac/concurrent', { recursive: true })
  for (let round = 0; round < 20; round++) {
    const dir = `/.qvac/concurrent/${round}`
    await fs.promises.mkdir(dir, { recursive: true })
    const parts = ['.qvac', 'concurrent', String(round)]
    const stored = (name: string) => opfsText(...parts, name).catch(() => null)
    const indexed = (name: string) =>
      fs.existsSync(`${dir}/${name}`) ? fs.readFileSync(`${dir}/${name}`, 'utf8') : null

    await Promise.all([
      fs.promises.writeFile(`${dir}/w`, 'a'),
      fs.promises.writeFile(`${dir}/w`, 'b')
    ])
    t.is(indexed('w'), await stored('w'), `round ${round}: two writes agree`)

    await fs.promises.writeFile(`${dir}/u`, 'old')
    await Promise.all([fs.promises.unlink(`${dir}/u`), fs.promises.writeFile(`${dir}/u`, 'new')])
    t.is(indexed('u'), await stored('u'), `round ${round}: unlink then write agree`)

    await fs.promises.writeFile(`${dir}/src`, 'src')
    await Promise.all([
      fs.promises.rename(`${dir}/src`, `${dir}/dst`),
      fs.promises.writeFile(`${dir}/dst`, 'w')
    ])
    t.is(indexed('dst'), await stored('dst'), `round ${round}: rename then write agree`)

    await fs.promises.writeFile(`${dir}/from`, 'copied')
    await Promise.all([
      fs.promises.copyFile(`${dir}/from`, `${dir}/to`),
      fs.promises.writeFile(`${dir}/to`, 'x')
    ])
    t.is(indexed('to'), await stored('to'), `round ${round}: copy then write agree`)
  }
})

test('a background write does not bring back a folder another tab removed', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  await fs.promises.mkdir('/.qvac/gone-elsewhere', { recursive: true })
  qvacDir.children.delete('gone-elsewhere')
  fs.writeFileSync('/.qvac/gone-elsewhere/file', 'late')
  await fs.promises.readdir('/.qvac').catch(() => {})
  t.absent(qvacDir.children.has('gone-elsewhere'), 'the folder stays removed in OPFS')
})

test('a refresh reading a folder that is removed and created again brings back nothing, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let round = 0; round < 20; round++) {
    const dir = `/.qvac/recreated-${round}`
    await fs.promises.mkdir(dir, { recursive: true })
    await fs.promises.writeFile(`${dir}/old`, 'old bytes')
    const handle = await (
      await qvacDir.getDirectoryHandle(`recreated-${round}`)
    ).getFileHandle('old')
    handle.lastModified = Date.now() + 60_000
    const arrayBuffer = FakeBlob.prototype.arrayBuffer
    let fired = false
    FakeBlob.prototype.arrayBuffer = async function (this: FakeBlob) {
      if (!fired) {
        fired = true
        await fs.promises.rm(dir, { recursive: true })
        await fs.promises.mkdir(dir)
      }
      return arrayBuffer.call(this)
    }
    try {
      await fs.promises.readdir(dir)
    } finally {
      FakeBlob.prototype.arrayBuffer = arrayBuffer
    }
    t.ok(fired, `round ${round}: the folder was replaced during the read`)
    t.absent(fs.existsSync(`${dir}/old`), `round ${round}: the old file stays gone`)
    t.alike(await fs.promises.readdir(dir), [], `round ${round}: the new folder is empty`)
  }
})

test('a later successful change of a path clears its failed background write', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  await fs.promises.mkdir('/.qvac/superseded')
  const dir = await qvacDir.getDirectoryHandle('superseded')
  const handle = await dir.getFileHandle('f', { create: true })
  const createWritable = handle.createWritable.bind(handle)
  handle.createWritable = async () => {
    throw new Error('QuotaExceededError')
  }
  fs.writeFileSync('/.qvac/superseded/f', 'lost')
  await fs.promises.writeFile('/.qvac/superseded/other', 'flush')
  handle.createWritable = createWritable
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream('/.qvac/superseded/f')
    stream.on('error', reject)
    stream.on('close', resolve)
    stream.end(encode('stream'))
  })
  t.is(await fs.promises.readFile('/.qvac/superseded/f', 'utf8'), 'stream')

  const getDirectoryHandle = dir.getDirectoryHandle.bind(dir)
  dir.getDirectoryHandle = async (name: string, options?: { create?: boolean }) => {
    if (name === 'made') {
      dir.getDirectoryHandle = getDirectoryHandle
      throw new Error('QuotaExceededError')
    }
    return getDirectoryHandle(name, options)
  }
  fs.mkdirSync('/.qvac/superseded/made')
  await fs.promises.writeFile('/.qvac/superseded/other', 'flush')
  await fs.promises.mkdir('/.qvac/superseded/made', { recursive: true })
  t.ok((await fs.promises.stat('/.qvac/superseded/made')).isDirectory())
})

test('rename moves the file in OPFS without copying it, and replaces an existing target, 20x', async (t) => {
  const createWritable = FakeFileHandle.prototype.createWritable
  let writables = 0
  FakeFileHandle.prototype.createWritable = function (this: FakeFileHandle, options) {
    writables++
    return createWritable.call(this, options)
  }
  t.teardown(() => {
    FakeFileHandle.prototype.createWritable = createWritable
  })
  for (let round = 0; round < 20; round++) {
    const dir = `/.qvac/move-${round}`
    await fs.promises.mkdir(`${dir}/sub`, { recursive: true })
    await fs.promises.writeFile(`${dir}/a.part`, 'model bytes')
    await fs.promises.writeFile(`${dir}/sub/a.gguf`, 'old bytes')
    writables = 0
    await fs.promises.rename(`${dir}/a.part`, `${dir}/sub/a.gguf`)
    t.is(writables, 0, `round ${round}: nothing is copied`)
    t.is(
      await opfsText('.qvac', `move-${round}`, 'sub', 'a.gguf'),
      'model bytes',
      `round ${round}: moved over the old file`
    )
    t.absent(fs.existsSync(`${dir}/a.part`), `round ${round}: the source is gone`)
    t.is(fs.readFileSync(`${dir}/sub/a.gguf`, 'utf8'), 'model bytes')
  }
})

test('rename copies the file where OPFS has no move()', async (t) => {
  const move = FakeFileHandle.prototype.move
  delete (FakeFileHandle.prototype as { move?: unknown }).move
  t.teardown(() => {
    FakeFileHandle.prototype.move = move
  })
  await fs.promises.mkdir('/.qvac/copy-rename', { recursive: true })
  await fs.promises.writeFile('/.qvac/copy-rename/a.part', 'model bytes')
  await fs.promises.rename('/.qvac/copy-rename/a.part', '/.qvac/copy-rename/a.gguf')
  t.is(await opfsText('.qvac', 'copy-rename', 'a.gguf'), 'model bytes')
  t.absent(fs.existsSync('/.qvac/copy-rename/a.part'))
  await t.exception(
    opfsText('.qvac', 'copy-rename', 'a.part'),
    /not found/,
    'the source left OPFS too'
  )
})

function countReads(t: { teardown(fn: () => void): void }) {
  const arrayBuffer = FakeBlob.prototype.arrayBuffer
  const reads = { count: 0 }
  FakeBlob.prototype.arrayBuffer = function (this: FakeBlob) {
    reads.count++
    return arrayBuffer.call(this)
  }
  t.teardown(() => {
    FakeBlob.prototype.arrayBuffer = arrayBuffer
  })
  return reads
}

test('a refresh reads an unchanged file once, however many calls follow', async (t) => {
  const reads = countReads(t)
  const fitDir = await (
    await root.getDirectoryHandle('.qvac')
  ).getDirectoryHandle('many', {
    create: true
  })
  const names = Array.from({ length: 20 }, (_, index) => `f${index}.json`)
  for (const name of names) {
    const handle = await fitDir.getFileHandle(name, { create: true })
    handle.bytes = encode(`{"n":"${name}"}`)
    handle.lastModified = Date.now() - 10_000
  }
  await fs.promises.readdir('/.qvac/many')
  for (const name of names) await fs.promises.stat(`/.qvac/many/${name}`)
  t.is(reads.count, names.length, 'each file is read once')
  t.is(fs.readFileSync('/.qvac/many/f7.json', 'utf8'), '{"n":"f7.json"}')
})

test('a refresh rereads a file rewritten with the same length, even at the same time, 20x', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let round = 0; round < 20; round++) {
    const dir = await qvacDir.getDirectoryHandle(`rewrite-${round}`, { create: true })
    const handle = await dir.getFileHandle('state.json', { create: true })
    const path = `/.qvac/rewrite-${round}/state.json`

    // Two writes in one millisecond, read between them: the time is not past yet.
    const sameTime = Date.now() + 60_000
    handle.bytes = encode('aaaa')
    handle.lastModified = sameTime
    await fs.promises.stat(path)
    t.is(fs.readFileSync(path, 'utf8'), 'aaaa', `round ${round}: first content`)
    handle.bytes = encode('bbbb')
    handle.lastModified = sameTime
    await fs.promises.stat(path)
    t.is(fs.readFileSync(path, 'utf8'), 'bbbb', `round ${round}: same length and time, new content`)

    // A file last changed in the past, then rewritten by another worker.
    handle.bytes = encode('cccc')
    handle.lastModified = Date.now() - 10_000
    await fs.promises.stat(path)
    handle.bytes = encode('dddd')
    await fs.promises.stat(path)
    t.is(fs.readFileSync(path, 'utf8'), 'dddd', `round ${round}: a later rewrite is read`)

    // A coarse file clock: a rewrite after the read keeps the earlier time.
    const coarse = Date.now() - 500
    handle.bytes = encode('eeee')
    handle.lastModified = coarse
    await fs.promises.stat(path)
    handle.bytes = encode('ffff')
    handle.lastModified = coarse
    await fs.promises.stat(path)
    t.is(
      fs.readFileSync(path, 'utf8'),
      'ffff',
      `round ${round}: a rewrite in the same clock tick is read`
    )
  }
})

test('renaming a file onto itself keeps it', async (t) => {
  await fs.promises.writeFile('/.qvac/self-rename', 'keep')
  await fs.promises.rename('/.qvac/self-rename', '/.qvac/self-rename')
  t.is(await opfsText('.qvac', 'self-rename'), 'keep')
  t.is(await fs.promises.readFile('/.qvac/self-rename', 'utf8'), 'keep')
})

test('destroying a write stream closes and preserves its completed chunks', async (t) => {
  const path = '/.qvac/interrupted.part'
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream(path)
    stream.on('error', reject)
    stream.on('close', resolve)
    stream.write(encode('partial'), (error?: Error | null) => {
      if (error) reject(error)
      else stream.destroy()
    })
  })
  t.is(await opfsText('.qvac', 'interrupted.part'), 'partial')
  t.is((await fs.promises.stat(path)).size, 7)
})

test('promise calls see files added to OPFS after the index was loaded', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  const local = await qvacDir.getDirectoryHandle('local', { create: true })
  const picked = await local.getFileHandle('picked.gguf', { create: true })
  picked.bytes = encode('GGUF')
  t.is(fs.existsSync('/.qvac/local/picked.gguf'), false, 'not in the index yet')
  t.alike(await fs.promises.readdir('/.qvac/local'), ['picked.gguf'])
  t.is((await fs.promises.stat('/.qvac/local/picked.gguf')).size, 4)
  t.ok(fs.existsSync('/.qvac/local/picked.gguf'), 'indexed after the refresh')

  picked.bytes = encode('GGUF-updated')
  t.is((await fs.promises.stat('/.qvac/local/picked.gguf')).size, 12)
  local.children.delete('picked.gguf')
  await t.exception(fs.promises.stat('/.qvac/local/picked.gguf'), /ENOENT/)
})

test('fit liveness lists fit markers other workers added or removed after hydration, 20x', async (t) => {
  useQueryLocks(t)
  const qvacDir = await root.getDirectoryHandle('.qvac')
  const fitDir = await qvacDir.getDirectoryHandle('model-fit', { create: true })
  for (let run = 0; run < 20; run++) {
    const name = `key.${1000 + run}.running`
    const marker = await fitDir.getFileHandle(name, { create: true })
    marker.bytes = encode('')
    t.absent(fs.existsSync(`/.qvac/model-fit/${name}`), `run ${run}: not in the index yet`)
    await withWebCrypto(() => processLiveness('/.qvac/model-fit'))
    t.ok(
      fs.existsSync(`/.qvac/model-fit/${name}`),
      `run ${run}: a marker added elsewhere is listed`
    )

    fitDir.children.delete(name)
    await withWebCrypto(() => processLiveness('/.qvac/model-fit'))
    t.absent(
      fs.existsSync(`/.qvac/model-fit/${name}`),
      `run ${run}: a marker removed elsewhere is gone`
    )
  }
})

test('force-rm deletes cache directories created by another worker after hydration', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  for (let iteration = 0; iteration < 20; iteration++) {
    const name = `external-cache-${iteration}`
    const directory = await qvacDir.getDirectoryHandle(name, { create: true })
    const file = await directory.getFileHandle('model.gguf', { create: true })
    file.bytes = encode(`model-${iteration}`)
    t.absent(fs.existsSync(`/.qvac/${name}`), 'the local index is stale before deletion')

    await fs.promises.rm(`/.qvac/${name}`, { recursive: true, force: true })

    await t.exception(qvacDir.getDirectoryHandle(name), /NotFound|not found/)
  }
})

test('promise mutations discover parents and files created by another worker', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  const directory = await qvacDir.getDirectoryHandle('external-mutations', { create: true })
  const source = await directory.getFileHandle('source.bin', { create: true })
  source.bytes = encode('external')

  await fs.promises.rename(
    '/.qvac/external-mutations/source.bin',
    '/.qvac/external-mutations/renamed.bin'
  )
  t.is(await fs.promises.readFile('/.qvac/external-mutations/renamed.bin', 'utf8'), 'external')

  await fs.promises.writeFile('/.qvac/external-mutations/new.bin', 'new')
  t.is(await opfsText('.qvac', 'external-mutations', 'new.bin'), 'new')
  await fs.promises.unlink('/.qvac/external-mutations/new.bin')
  await t.exception(opfsText('.qvac', 'external-mutations', 'new.bin'), /NotFound|not found/)
})

test('mkdir, streams, and readdir refresh directory state changed by another worker', async (t) => {
  const qvacDir = await root.getDirectoryHandle('.qvac')
  const external = await qvacDir.getDirectoryHandle('external-streams', { create: true })
  const original = await external.getFileHandle('existing.bin', { create: true })
  original.bytes = encode('old')

  await t.exception(fs.promises.mkdir('/.qvac/external-streams'), /EEXIST/)
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream('/.qvac/external-streams/new.bin')
    stream.on('error', reject)
    stream.on('finish', resolve)
    stream.end(encode('new'))
  })
  t.is(await opfsText('.qvac', 'external-streams', 'new.bin'), 'new')

  qvacDir.children.delete('external-streams')
  await t.exception(fs.promises.readdir('/.qvac/external-streams'), /ENOENT/)
})

test('promise readdir sees OPFS directories outside /.qvac created after hydration', async (t) => {
  await t.exception(fs.promises.readdir('./checkpoints'), /ENOENT/)
  const checkpoints = await root.getDirectoryHandle('checkpoints', { create: true })
  for (let iteration = 0; iteration < 20; iteration++) {
    const name = `pause_checkpoint_step_${iteration}`
    await checkpoints.getDirectoryHandle(name, { create: true })
    t.absent(fs.existsSync(`/checkpoints/${name}`), 'the startup index does not have it')
    t.ok((await fs.promises.readdir('./checkpoints')).includes(name))
    checkpoints.children.delete(name)
    t.absent((await fs.promises.readdir('/checkpoints')).includes(name))
  }
  root.children.delete('checkpoints')
  const missing = await fs.promises
    .readdir('/checkpoints')
    .catch((error: { code?: string }) => error)
  t.is((missing as { code?: string }).code, 'ENOENT')
})

function within<T>(promise: Promise<T>, ms: number): Promise<T | 'pending'> {
  return Promise.race([
    promise,
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms))
  ])
}

function writeChunk(stream: ReturnType<typeof fs.createWriteStream>, text: string): Promise<void> {
  return new Promise((resolve, reject) =>
    stream.write(encode(text), (error?: Error | null) => (error ? reject(error) : resolve()))
  )
}

function endStream(stream: ReturnType<typeof fs.createWriteStream>): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.on('error', reject)
    stream.on('finish', () => resolve())
    stream.end()
  })
}

test('an open write stream blocks neither other paths nor other streams 20x', async (t) => {
  await fs.promises.mkdir('/.qvac/concurrent-streams', { recursive: true })
  for (let iteration = 0; iteration < 20; iteration++) {
    const first = fs.createWriteStream(`/.qvac/concurrent-streams/first-${iteration}.bin`)
    await writeChunk(first, 'abc')

    t.alike(
      await within(
        fs.promises.stat('/.qvac').then((s) => s.isDirectory()),
        1000
      ),
      true
    )
    const listed = await within(fs.promises.readdir('/.qvac/concurrent-streams'), 1000)
    t.ok(Array.isArray(listed) && listed.includes(`first-${iteration}.bin`))
    t.is(
      (await fs.promises.stat(`/.qvac/concurrent-streams/first-${iteration}.bin`)).size,
      3,
      'the file being written keeps its written size'
    )

    const second = fs.createWriteStream(`/.qvac/concurrent-streams/second-${iteration}.bin`)
    t.is(await within(writeChunk(second, 'xyz'), 1000), undefined, 'a second stream writes')
    await endStream(second)
    t.is(await opfsText('.qvac', 'concurrent-streams', `second-${iteration}.bin`), 'xyz')

    await writeChunk(first, 'def')
    await endStream(first)
    t.is(await opfsText('.qvac', 'concurrent-streams', `first-${iteration}.bin`), 'abcdef')
  }
})

test('reads and removals of a file being written wait for its stream 20x', async (t) => {
  await fs.promises.mkdir('/.qvac/streaming-dir', { recursive: true })
  for (let iteration = 0; iteration < 20; iteration++) {
    const path = `/.qvac/streaming-dir/model-${iteration}.bin`
    const stream = fs.createWriteStream(path)
    await writeChunk(stream, 'abc')
    const read = fs.promises.readFile(path, 'utf8')
    t.is(await within(read, 50), 'pending', 'the read waits for the stream')
    await writeChunk(stream, 'def')
    await endStream(stream)
    t.is(await read, 'abcdef')

    const removing = fs.createWriteStream(path)
    await writeChunk(removing, 'new')
    const removed = fs.promises.rm('/.qvac/streaming-dir', { recursive: true, force: true })
    t.is(await within(removed, 50), 'pending', 'removing the directory waits for the stream')
    await endStream(removing)
    await removed
    t.absent(fs.existsSync('/.qvac/streaming-dir'))
    await fs.promises.mkdir('/.qvac/streaming-dir', { recursive: true })
  }
})

test('mountFile: a File handed over by the page is read in place, never copied to OPFS', async (t) => {
  const path = '/.qvac/mounted/abc/picked-in-place.gguf'
  mountFile(path, new FakeFile('picked-in-place.gguf', encode('GGUF-in-place'), 7))
  t.ok(fs.existsSync(path))
  t.alike(await fs.promises.readdir('/.qvac/mounted'), ['abc'])
  t.ok(fs.existsSync(path), 'refreshing a virtual parent keeps its mounted descendants')
  t.alike(await fs.promises.readdir('/.qvac/mounted/abc'), ['picked-in-place.gguf'])
  t.is((await fs.promises.stat(path)).size, 13)
  let text = ''
  for await (const chunk of fs.createReadStream(path, { start: 5 })) {
    text += decode(chunk as Uint8Array)
  }
  t.is(text, 'in-place')
  await fs.promises.copyFile(path, '/.qvac/copied-mounted.gguf')
  t.is(await fs.promises.readFile('/.qvac/copied-mounted.gguf', 'utf8'), 'GGUF-in-place')
  await fs.promises.unlink(path)
  t.absent(fs.existsSync(path), 'unlink removes a mounted file without requiring an OPFS copy')
  await t.exception(
    root.getDirectoryHandle('.qvac').then((d) => d.getDirectoryHandle('mounted')),
    /not found/
  )
})

test('mounted files can be overwritten and their virtual directories removed', async (t) => {
  const path = '/.qvac/virtual/model.gguf'
  mountFile(path, new FakeFile('model.gguf', encode('mounted'), 1))
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createWriteStream(path)
    stream.on('error', reject)
    stream.on('finish', resolve)
    stream.end(encode('persisted'))
  })
  t.is(await fs.promises.readFile(path, 'utf8'), 'persisted')

  mountFile('/.qvac/virtual/second.gguf', new FakeFile('second.gguf', encode('second'), 1))
  await fs.promises.rm('/.qvac/virtual', { recursive: true })
  t.absent(fs.existsSync('/.qvac/virtual'))
})

test('mounted files reject an invalid stream implementation at the read boundary', async (t) => {
  const invalid = {
    size: 1,
    lastModified: 1,
    arrayBuffer: async () => encode('x').buffer as ArrayBuffer,
    slice() {
      return this
    },
    stream: () => ({})
  }
  mountFile('/.qvac/invalid-stream.gguf', invalid)
  const stream = fs.createReadStream('/.qvac/invalid-stream.gguf')
  const failed = new Promise<Error>((resolve) => stream.on('error', resolve))
  stream.resume()
  const error = await failed
  t.ok(/must provide a readable stream/.test(error.message))
  await fs.promises.unlink('/.qvac/invalid-stream.gguf')
})

test('browser file lifecycle remains ordered across 20 iterations', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const directory = `/.qvac/stress-${iteration}`
    const partial = `${directory}/model.part`
    const final = `${directory}/model.gguf`
    await fs.promises.mkdir(directory)
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createWriteStream(partial)
      stream.on('error', reject)
      stream.on('finish', resolve)
      stream.write(encode(`part-${iteration}`))
      stream.end(encode('-done'))
    })
    await fs.promises.rename(partial, final)
    t.is(await fs.promises.readFile(final, 'utf8'), `part-${iteration}-done`)
    await fs.promises.rm(directory, { recursive: true })
    t.is(fs.existsSync(final), false)
  }
})

test('media paths reach the engine as bytes, from a mounted file or from OPFS', async (t) => {
  const mounted = '/.qvac/mounted/media/photo.jpg'
  mountFile(mounted, new FakeFile('photo.jpg', encode('picked-image'), 3))
  await fs.promises.writeFile('/.qvac/stored.png', encode('stored-image'))
  const bytes = new Uint8Array([1, 2, 3])
  const prompt: Array<{ role: string; type?: string; content: unknown }> = [
    { role: 'system', content: 'Describe images.' },
    { role: 'user', type: 'media', content: '/.qvac/stored.png' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'A: ' },
        { type: 'media', content: mounted },
        { type: 'media', content: bytes }
      ]
    }
  ]
  const resolved = await resolveMediaContent(prompt)
  t.alike(resolved[0], prompt[0], 'text messages pass through')
  t.is(decode(resolved[1]!.content as Uint8Array), 'stored-image', 'an attachment message is read')
  const parts = resolved[2]!.content as Array<{ type: string; content?: unknown; text?: string }>
  t.alike(parts[0], { type: 'text', text: 'A: ' })
  t.is(decode(parts[1]!.content as Uint8Array), 'picked-image', 'a mounted part is read in place')
  t.is(parts[2]!.content, bytes, 'bytes the caller passed are kept')
  t.is(prompt[1]!.content, '/.qvac/stored.png', "the caller's prompt is not mutated")
  await t.exception(
    resolveMediaContent([{ role: 'user', type: 'media', content: '/.qvac/missing.jpg' }]),
    /not found|ENOENT/
  )
  await fs.promises.unlink(mounted)
  await fs.promises.unlink('/.qvac/stored.png')
})

test('media resolution refuses a file above the media limit without reading it', async (t) => {
  const huge = new FakeFile('huge.wav', encode('x'), 1)
  let read = false
  Object.defineProperty(huge, 'size', { value: MAX_MEDIA_BYTES + 1 })
  huge.arrayBuffer = async () => {
    read = true
    return new ArrayBuffer(0)
  }
  mountFile('/.qvac/mounted/huge/huge.wav', huge)
  await t.exception(
    resolveMediaContent([{ role: 'user', type: 'media', content: '/.qvac/mounted/huge/huge.wav' }]),
    /REQUEST_VALIDATION_FAILED|up to/
  )
  t.absent(read, 'the file was not read into memory')
})

test('media resolution keeps each prompt in order across 20 concurrent calls', async (t) => {
  const paths = Array.from({ length: 20 }, (_, index) => `/.qvac/mounted/stress/${index}.jpg`)
  paths.forEach((path, index) =>
    mountFile(path, new FakeFile(`${index}.jpg`, encode(`image-${index}`), 1))
  )
  const resolved = await Promise.all(
    paths.map((path) =>
      resolveMediaContent<Array<{ type: string; content: unknown }>>([
        { type: 'media', content: path }
      ])
    )
  )
  resolved.forEach((prompt, index) =>
    t.is(decode(prompt[0]!.content as Uint8Array), `image-${index}`)
  )
  for (const path of paths) await fs.promises.unlink(path)
})

test('media resolution reads one file at a time, each once per request, 20x', async (t) => {
  const reads = { total: 0, active: 0, peak: 0 }
  class CountingFile extends FakeFile {
    override async arrayBuffer(): Promise<ArrayBuffer> {
      reads.total++
      reads.peak = Math.max(reads.peak, ++reads.active)
      await new Promise<void>((resolve) => setImmediate(resolve))
      reads.active--
      return super.arrayBuffer()
    }
  }
  for (let run = 0; run < 20; run++) {
    reads.total = 0
    reads.peak = 0
    const repeated = `/.qvac/mounted/fanout/${run}/same.jpg`
    const others = [0, 1, 2].map((index) => `/.qvac/mounted/fanout/${run}/${index}.jpg`)
    mountFile(repeated, new CountingFile('same.jpg', encode('same'), 1))
    others.forEach((path, index) =>
      mountFile(path, new CountingFile(`${index}.jpg`, encode(`other-${index}`), 1))
    )
    const prompt = [
      {
        role: 'user',
        content: [
          ...Array.from({ length: 32 }, () => ({ type: 'media', content: repeated })),
          ...others.map((path) => ({ type: 'media', content: path }))
        ]
      }
    ]
    const [message] =
      await resolveMediaContent<Array<{ content: Array<{ content: unknown }> }>>(prompt)
    t.is(reads.total, 4, `run ${run}: each file is read once`)
    t.is(reads.peak, 1, `run ${run}: one read at a time`)
    t.is(
      decode(message!.content[31]!.content as Uint8Array),
      'same',
      `run ${run}: every reference gets the bytes`
    )
    t.is(decode(message!.content[34]!.content as Uint8Array), 'other-2', `run ${run}: in order`)
    for (const path of [repeated, ...others]) await fs.promises.unlink(path)
  }
})

test('batch media resolution reads each file once for the whole batch, one at a time, 20x', async (t) => {
  const reads = { total: 0, active: 0, peak: 0 }
  class CountingFile extends FakeFile {
    override async arrayBuffer(): Promise<ArrayBuffer> {
      reads.total++
      reads.peak = Math.max(reads.peak, ++reads.active)
      await new Promise<void>((resolve) => setImmediate(resolve))
      reads.active--
      return super.arrayBuffer()
    }
  }
  for (let run = 0; run < 20; run++) {
    reads.total = 0
    reads.peak = 0
    const shared = `/.qvac/mounted/batch/${run}/same.jpg`
    mountFile(shared, new CountingFile('same.jpg', encode('same'), 1))
    const prompts = Array.from({ length: 32 }, (_, index) => ({
      id: String(index),
      prompt: [{ role: 'user', content: [{ type: 'media', content: shared }] }]
    }))
    const resolved = await resolveBatchMediaContent(prompts)
    t.is(reads.total, 1, `run ${run}: the file is read once for the batch`)
    t.is(reads.peak, 1, `run ${run}: one read at a time`)
    t.alike(
      resolved.map((prompt) => prompt.id),
      prompts.map((prompt) => prompt.id),
      `run ${run}: prompts keep their order`
    )
    const last = resolved[31]!.prompt[0]!.content[0]!.content as unknown as Uint8Array
    t.is(decode(last), 'same', `run ${run}: every prompt gets the bytes`)
    await fs.promises.unlink(shared)
  }
})

test('the browser build swaps in the media reader; native passes media paths as is', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(
    pkg.browser['./dist/plugins/builtin/llamacpp-completion/ops/media-content.js'],
    './dist/browser/media-content.js'
  )
  const native = await import('@/plugins/builtin/llamacpp-completion/ops/media-content')
  const prompt = [{ role: 'user', type: 'media', content: '/photos/cat.jpg' }]
  t.is(await native.resolveMediaContent(prompt), prompt)
})

test('the browser build deletes registry caches without a corestore to clear', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(
    pkg.browser['./dist/handlers/load-model/registry-blobs.js'],
    './dist/browser/registry-blobs.js'
  )
  const browserBlobs = await import('@/browser/registry-blobs')
  t.is(
    await browserBlobs.findRegistryBlobBinding(
      'someone/uncatalogued-GGUF/resolve/main/model-Q4_K_M.gguf',
      'hf'
    ),
    undefined,
    'an uncatalogued model needs no registry client to plan its deletion'
  )
  await browserBlobs.clearRegistryBlobs([{ coreKey: 'key', blockOffset: 0, blockLength: 1 }])
  const nativeBlobs = await import('@/handlers/load-model/registry-blobs')
  await nativeBlobs.clearRegistryBlobs([])
  t.pass('the browser module clears nothing, and native clears nothing for no bindings')
})

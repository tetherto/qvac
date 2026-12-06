'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const {
  CHECKPOINT_COMPLETE_BYTES,
  CHECKPOINT_COMPLETE_FILE,
  hydrateCheckpointTree,
  persistCompletedTree
} = require('../../browser/checkpoint-files.js')
const {
  hydrateFile,
  pathParts,
  persistFile,
  persistTree,
  removeMatchingDirectories
} = require('../../browser/persistent-files.js')

let fakeClock = 0
const tick = () => ++fakeClock

function fileBytes(name, bytes, lastModified = tick()) {
  return {
    name,
    lastModified,
    size: bytes.byteLength,
    slice(start, end) {
      const part = bytes.slice(start, end)
      return {
        arrayBuffer: () =>
          Promise.resolve(part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength))
      }
    },
    arrayBuffer() {
      return Promise.resolve(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      )
    },
    stream() {
      let offset = 0
      return {
        getReader() {
          return {
            read() {
              if (offset === bytes.byteLength) return Promise.resolve({ done: true })
              const end = Math.min(offset + 3, bytes.byteLength)
              const value = bytes.slice(offset, end)
              offset = end
              return Promise.resolve({ done: false, value })
            },
            releaseLock() {}
          }
        }
      }
    }
  }
}

function trackedFileBytes(name, bytes, state) {
  return {
    name,
    size: bytes.byteLength,
    stream() {
      let offset = 0
      return {
        getReader() {
          return {
            read() {
              if (offset === bytes.byteLength) return Promise.resolve({ done: true })
              const end = Math.min(offset + 3, bytes.byteLength)
              const value = bytes.slice(offset, end)
              offset = end
              return Promise.resolve({ done: false, value })
            },
            cancel() {
              state.cancelCount++
              return Promise.resolve()
            },
            releaseLock() {
              state.releaseCount++
            }
          }
        }
      }
    }
  }
}

function fsError(name) {
  const error = new Error(name)
  error.name = name
  return error
}

function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function eventually(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error('condition was not reached')
}

class FileHandle {
  constructor(name, bytes = new Uint8Array()) {
    this.kind = 'file'
    this.name = name
    this.bytes = bytes
    this.lastModified = tick()
    this.abortCount = 0
    this.activeWritables = 0
    this.maxActiveWritables = 0
    this.createWritableCount = 0
    this.failWrite = null
    this.failCreateWritable = null
    this.failClose = null
    this.writeGate = null
  }

  getFile() {
    return Promise.resolve(fileBytes(this.name, this.bytes, this.lastModified))
  }

  createWritable() {
    this.createWritableCount++
    if (this.failCreateWritable) throw this.failCreateWritable
    const chunks = []
    this.activeWritables++
    this.maxActiveWritables = Math.max(this.maxActiveWritables, this.activeWritables)
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      this.activeWritables--
    }
    return Promise.resolve({
      write: async (chunk) => {
        if (this.failWrite) throw this.failWrite
        if (this.writeGate) await this.writeGate
        chunks.push(new Uint8Array(chunk))
      },
      close: () => {
        if (this.failClose) throw this.failClose
        const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
        this.bytes = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) {
          this.bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        this.lastModified = tick()
        settle()
        return Promise.resolve()
      },
      abort: () => {
        this.abortCount++
        settle()
        return Promise.resolve()
      }
    })
  }
}

class DirectoryHandle {
  constructor(name = '') {
    this.kind = 'directory'
    this.name = name
    this.children = new Map()
    this.failRemove = null
    this.failDescendantFile = null
  }

  getDirectoryHandle(name, options = {}) {
    const current = this.children.get(name)
    if (current?.kind === 'file') throw fsError('TypeMismatchError')
    if (current) return Promise.resolve(current)
    if (!options.create) throw fsError('NotFoundError')
    const directory = new DirectoryHandle(name)
    directory.failDescendantFile = this.failDescendantFile
    this.children.set(name, directory)
    return Promise.resolve(directory)
  }

  getFileHandle(name, options = {}) {
    const current = this.children.get(name)
    if (current?.kind === 'directory') throw fsError('TypeMismatchError')
    if (current) return Promise.resolve(current)
    if (!options.create) throw fsError('NotFoundError')
    const file = new FileHandle(name)
    if (this.failDescendantFile?.enabled) {
      file.failWrite = this.failDescendantFile.error
      this.failDescendantFile.enabled = false
    }
    this.children.set(name, file)
    return Promise.resolve(file)
  }

  removeEntry(name) {
    if (this.failRemove) throw this.failRemove
    if (!this.children.delete(name)) throw fsError('NotFoundError')
    return Promise.resolve()
  }

  async *entries() {
    yield* this.children.entries()
  }
}

async function opfsDirectory(root, path, create = true) {
  let directory = root
  for (const name of path.split('/').filter(Boolean)) {
    directory = await directory.getDirectoryHandle(name, { create })
  }
  return directory
}

// A private snapshot folder name, as mkdtemp(`qvac_llamacpp_XXXXXX`) makes it.
// mkdtemp in the browser engine draws from A-P and a-p.
function snapshotStoreName(iteration) {
  const letter = (value) => String.fromCharCode(65 + (value % 16))
  return `qvac_llamacpp_pane${letter(iteration >> 4)}${letter(iteration)}`
}

function opfsHasName(directory, prefix) {
  for (const [name, entry] of directory.children) {
    if (name.startsWith(prefix)) return true
    if (entry.children && opfsHasName(entry, prefix)) return true
  }
  return false
}

async function opfsWrite(root, path, bytes) {
  const parts = path.split('/').filter(Boolean)
  const name = parts.pop()
  const directory = await opfsDirectory(root, parts.join('/'))
  directory.children.set(name, new FileHandle(name, bytes))
}

function committedDirectory(directory) {
  const marker = directory.children.get(CHECKPOINT_COMPLETE_FILE)
  if (!marker) return null
  const bytes = marker.bytes
  if (
    bytes.byteLength === CHECKPOINT_COMPLETE_BYTES.byteLength &&
    bytes.every((value, index) => value === CHECKPOINT_COMPLETE_BYTES[index])
  ) {
    return directory
  }
  const generation = String.fromCharCode(...bytes.subarray(5))
  return directory.children.get(generation) ?? null
}

function generationMarkerBytes(name) {
  const encoded = Uint8Array.from(name, (character) => character.charCodeAt(0))
  const bytes = new Uint8Array(5 + encoded.byteLength)
  bytes.set([81, 86, 65, 67, 2])
  bytes.set(encoded, 5)
  return bytes
}

function memoryFs() {
  const entries = new Map([['/', { kind: 'directory' }]])
  let nextIno = 1
  const fileEntry = (bytes) => ({ kind: 'file', bytes, ino: nextIno++, mtime: tick() })
  function mkdirTree(path) {
    let current = ''
    for (const part of path.split('/').filter(Boolean)) {
      current += `/${part}`
      if (!entries.has(current)) entries.set(current, { kind: 'directory' })
    }
  }
  return {
    mkdirTree,
    open(path, mode) {
      if (mode === 'w') entries.set(path, fileEntry(new Uint8Array()))
      if (!entries.has(path)) throw Object.assign(new Error('missing'), { errno: 44 })
      return { path }
    },
    close() {},
    write(handle, source, offset, length, position) {
      const entry = entries.get(handle.path)
      const next = new Uint8Array(Math.max(entry.bytes.byteLength, position + length))
      next.set(entry.bytes)
      next.set(source.subarray(offset, offset + length), position)
      entry.bytes = next
      entry.mtime = tick()
      return length
    },
    read(handle, target, offset, length, position) {
      const source = entries.get(handle.path).bytes
      const count = Math.min(length, Math.max(0, source.byteLength - position))
      target.set(source.subarray(position, position + count), offset)
      return count
    },
    stat(path) {
      const entry = entries.get(path)
      if (!entry) throw Object.assign(new Error('missing'), { errno: 44 })
      return {
        mode: entry.kind === 'file' ? 1 : 2,
        size: entry.bytes?.byteLength ?? 0,
        ino: entry.ino,
        mtime: entry.mtime
      }
    },
    isFile: (mode) => mode === 1,
    isDir: (mode) => mode === 2,
    readdir(path) {
      const prefix = path === '/' ? '/' : `${path}/`
      const names = new Set(['.', '..'])
      for (const candidate of entries.keys()) {
        if (candidate.startsWith(prefix)) {
          const name = candidate.slice(prefix.length).split('/')[0]
          if (name) names.add(name)
        }
      }
      return [...names]
    },
    unlink: (path) => entries.delete(path),
    rmdir(path) {
      const prefix = `${path}/`
      for (const candidate of entries.keys()) {
        if (candidate.startsWith(prefix)) throw new Error(`directory not empty: ${path}`)
      }
      entries.delete(path)
    },
    bytes: (path) => entries.get(path)?.bytes,
    exists: (path) => entries.has(path),
    set(path, bytes) {
      const slash = path.lastIndexOf('/')
      if (slash > 0) mkdirTree(path.slice(0, slash))
      entries.set(path, fileEntry(new Uint8Array(bytes)))
    }
  }
}

test('tree and checkpoint persistence leave skipped paths out of OPFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const module = { FS: memoryFs() }
      const skip = (path) => path.split('/').some((name) => name.startsWith('qvac_llamacpp_'))
      for (const [label, persist, root] of [
        ['tree', persistTree, `/skip-tree-${iteration}`],
        ['checkpoint', persistCompletedTree, `/skip-checkpoint-${iteration}`]
      ]) {
        module.FS.set(`${root}/adapter.gguf`, Uint8Array.of(iteration))
        module.FS.set(`${root}/${snapshotStoreName(iteration)}/seq-0.bin`, Uint8Array.of(1))
        t.ok(await persist(module, root, skip), `${label} persisted ${iteration + 1}`)
        const directory = await opfsDirectory(opfs.root, root, false)
        t.ok(opfsHasName(directory, 'adapter.gguf'), `${label} output copied ${iteration + 1}`)
        t.absent(opfsHasName(directory, 'qvac_llamacpp_'), `${label} skips ${iteration + 1}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser directory persistence and pause-checkpoint cleanup hold 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/round-${iteration}`
      const source = Uint8Array.of(iteration, 1, 2, 3, 4, 5, 6)
      const checkpoint = Uint8Array.of(9, 8, 7, iteration)
      const first = { FS: memoryFs() }
      first.FS.set(`${base}/input.bin`, source)
      first.FS.set(`${base}/checkpoints/pause_checkpoint_step_1/state.bin`, source)
      first.FS.set(`${base}/checkpoints/checkpoint_step_2/state.bin`, checkpoint)
      first.FS.set(`${base}/output.bin`, checkpoint)
      t.ok(await persistTree(first, base), `persist tree ${iteration + 1}`)
      const persisted = await opfsDirectory(root, base, false)
      t.alike(
        persisted.children.get('output.bin').bytes,
        checkpoint,
        `persisted bytes ${iteration + 1}`
      )

      await removeMatchingDirectories(first, `${base}/checkpoints`, 'pause_checkpoint_step_')
      t.is(
        first.FS.exists(`${base}/checkpoints/pause_checkpoint_step_1`),
        false,
        `pause removed from memory ${iteration + 1}`
      )
      const checkpoints = await opfsDirectory(root, `${base}/checkpoints`, false)
      t.absent(
        checkpoints.children.get('pause_checkpoint_step_1'),
        `pause removed ${iteration + 1}`
      )
      t.ok(
        checkpoints.children.get('checkpoint_step_2'),
        `periodic checkpoint kept ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('browser persistence maps relative and absolute paths safely 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const relative = `cache-${iteration}/session.bin`
      const absolute = `/absolute-${iteration}/session.bin`
      const relativeBytes = Uint8Array.of(iteration, 1, 2)
      const absoluteBytes = Uint8Array.of(iteration, 3, 4)
      const module = { FS: memoryFs() }
      module.FS.set(relative, relativeBytes)
      module.FS.set(absolute, absoluteBytes)
      await persistFile(module, relative)
      await persistFile(module, absolute)

      const restored = { FS: memoryFs() }
      t.ok(await hydrateFile(restored, relative), `relative hydrate ${iteration + 1}`)
      t.ok(await hydrateFile(restored, absolute), `absolute hydrate ${iteration + 1}`)
      t.alike(restored.FS.bytes(relative), relativeBytes, `relative bytes ${iteration + 1}`)
      t.alike(restored.FS.bytes(absolute), absoluteBytes, `absolute bytes ${iteration + 1}`)
    }
    for (const invalid of [
      '',
      '/',
      '.',
      '..',
      'cache/../escape.bin',
      '/cache/./file.bin',
      'cache/..\0suffix/file.bin'
    ]) {
      let error = null
      try {
        pathParts(invalid)
      } catch (cause) {
        error = cause
      }
      t.ok(error instanceof TypeError && /Invalid OPFS path/.test(error.message), invalid)
    }
  } finally {
    opfs.restore()
  }
})

test('browser persistence copies to OPFS only when either side changed 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/unchanged-${iteration}/session.bin`
      const module = { FS: memoryFs() }
      module.FS.set(path, Uint8Array.of(1, 2, iteration))
      await persistFile(module, path)
      const directory = await opfsDirectory(root, `unchanged-${iteration}`, false)
      const handle = directory.children.get('session.bin')
      t.is(handle.createWritableCount, 1, `first copy written ${iteration + 1}`)

      await persistFile(module, path)
      await persistTree(module, path)
      t.is(handle.createWritableCount, 1, `unchanged copy skipped ${iteration + 1}`)

      const source = module.FS.open(path, 'r')
      module.FS.write(source, Uint8Array.of(9), 0, 1, 0)
      module.FS.close(source)
      await persistFile(module, path)
      t.is(handle.createWritableCount, 2, `in-place MEMFS write copied ${iteration + 1}`)
      t.alike(handle.bytes, Uint8Array.of(9, 2, iteration), `new bytes copied ${iteration + 1}`)

      module.FS.set(path, Uint8Array.of(9, 2, iteration))
      await persistFile(module, path)
      t.is(handle.createWritableCount, 3, `replaced MEMFS file copied ${iteration + 1}`)

      await opfsWrite(root, path, Uint8Array.of(7, 7, 7))
      await persistFile(module, path)
      const replaced = directory.children.get('session.bin')
      t.alike(
        replaced.bytes,
        Uint8Array.of(9, 2, iteration),
        `external OPFS change overwritten ${iteration + 1}`
      )

      await directory.removeEntry('session.bin')
      await persistFile(module, path)
      t.alike(
        directory.children.get('session.bin')?.bytes,
        Uint8Array.of(9, 2, iteration),
        `deleted OPFS file rewritten ${iteration + 1}`
      )

      const restored = { FS: memoryFs() }
      t.ok(await hydrateFile(restored, path), `hydrated ${iteration + 1}`)
      const hydratedHandle = directory.children.get('session.bin')
      const writes = hydratedHandle.createWritableCount
      await persistFile(restored, path)
      t.is(hydratedHandle.createWritableCount, writes, `hydrated copy skipped ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser persistence keeps a committed copy and recopies when its metadata is unreadable or fresh 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/metadata-${iteration}/session.bin`
      const bytes = Uint8Array.of(4, 5, iteration)
      const module = { FS: memoryFs() }
      module.FS.set(path, bytes)
      const directory = await opfsDirectory(root, `metadata-${iteration}`)
      const handle = new FileHandle('session.bin')
      const getFile = handle.getFile.bind(handle)
      let failReads = 1
      handle.getFile = () => {
        if (handle.createWritableCount > 0 && failReads > 0) {
          failReads--
          return Promise.reject(fsError('NotReadableError'))
        }
        return getFile()
      }
      directory.children.set('session.bin', handle)

      await persistFile(module, path)
      t.alike(handle.bytes, bytes, `committed copy kept ${iteration + 1}`)
      await persistFile(module, path)
      t.is(handle.createWritableCount, 2, `unrecorded copy written again ${iteration + 1}`)
      await persistFile(module, path)
      t.is(handle.createWritableCount, 2, `recorded copy skipped ${iteration + 1}`)

      const stat = module.FS.stat
      const fresh = Date.now() + 60_000
      module.FS.stat = (candidate) => ({ ...stat(candidate), mtime: fresh })
      module.FS.set(path, Uint8Array.of(6, 6, iteration))
      await persistFile(module, path)
      await persistFile(module, path)
      t.is(handle.createWritableCount, 4, `fresh source not recorded ${iteration + 1}`)
      module.FS.stat = stat
    }
  } finally {
    opfs.restore()
  }
})

test('browser persistence uses canonical cross-context Web Locks 20x', async (t) => {
  const root = new DirectoryHandle()
  const tails = new Map()
  const requested = []
  const locks = {
    request(name, task) {
      requested.push(name)
      const previous = tails.get(name) ?? Promise.resolve()
      const result = previous.catch(() => {}).then(task)
      const settled = result
        .catch(() => {})
        .finally(() => {
          if (tails.get(name) === settled) tails.delete(name)
        })
      tails.set(name, settled)
      return result
    }
  }
  const environment = installNavigator({
    locks,
    storage: { getDirectory: () => Promise.resolve(root) }
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `web-lock-${iteration}/state.bin`
      const aliases = [path, `/${path}`, `/web-lock-${iteration}//state.bin`]
      const modules = aliases.map((alias, index) => {
        const module = { FS: memoryFs() }
        module.FS.set(alias, Uint8Array.of(index + 1, iteration))
        return module
      })
      const start = requested.length
      await Promise.all(aliases.map((alias, index) => persistFile(modules[index], alias)))
      t.alike(
        requested.slice(start),
        Array(3).fill(`qvac-opfs:${path}`),
        `canonical lock name ${iteration + 1}`
      )
      const directory = await opfsDirectory(root, `web-lock-${iteration}`, false)
      const file = directory.children.get('state.bin')
      t.is(file.maxActiveWritables, 1, `cross-context writers serialized ${iteration + 1}`)
      t.alike(file.bytes, Uint8Array.of(3, iteration), `last writer committed ${iteration + 1}`)
    }
  } finally {
    environment.restore()
  }
})

test('browser persistence aborts failed writes and serializes same-path callers', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `concurrent-${iteration}/state.bin`
      const absoluteAlias = `/${path}`
      const repeatedSlashAlias = `/concurrent-${iteration}//state.bin`
      const first = { FS: memoryFs() }
      const second = { FS: memoryFs() }
      const third = { FS: memoryFs() }
      first.FS.set(path, Uint8Array.of(1, iteration))
      second.FS.set(absoluteAlias, Uint8Array.of(2, iteration))
      third.FS.set(repeatedSlashAlias, Uint8Array.of(3, iteration))
      await Promise.all([
        persistFile(first, path),
        persistFile(second, absoluteAlias),
        persistFile(third, repeatedSlashAlias)
      ])
      const directory = await opfsDirectory(root, `concurrent-${iteration}`, false)
      const handle = directory.children.get('state.bin')
      t.alike(handle.bytes, Uint8Array.of(3, iteration), `last alias writer ${iteration + 1}`)
      t.is(handle.maxActiveWritables, 1, `serialized writers ${iteration + 1}`)

      handle.failWrite = fsError('QuotaExceededError')
      first.FS.set(path, Uint8Array.of(4, iteration))
      let failure = null
      try {
        await persistFile(first, path)
      } catch (error) {
        failure = error
      }
      t.is(failure && failure.name, 'QuotaExceededError', `quota failure ${iteration + 1}`)
      t.alike(handle.bytes, Uint8Array.of(3, iteration), `old bytes preserved ${iteration + 1}`)
      t.is(handle.abortCount, 1, `failed writer aborted ${iteration + 1}`)
      handle.failWrite = null
      third.FS.set(repeatedSlashAlias, Uint8Array.of(5, iteration))
      await persistFile(third, repeatedSlashAlias)
      t.alike(handle.bytes, Uint8Array.of(5, iteration), `rejected tail recovered ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser persistence recovers when the MEMFS source cannot be opened 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/source-open-${iteration}/state.bin`
      const bytes = Uint8Array.of(1, 2, iteration)
      const module = { FS: memoryFs() }
      module.FS.set(path, bytes)
      const open = module.FS.open
      const close = module.FS.close
      let failOpen = true
      let failClose = false
      module.FS.open = (candidate, mode) => {
        if (failOpen && candidate === path && mode === 'r') {
          failOpen = false
          throw new Error('injected source open failure')
        }
        return open(candidate, mode)
      }
      module.FS.close = (handle) => {
        if (failClose) {
          failClose = false
          throw new Error('injected source close failure')
        }
        return close(handle)
      }

      await t.exception.all(
        () => persistFile(module, path),
        /injected source open failure/,
        `source failure surfaced ${iteration + 1}`
      )
      const directory = await opfsDirectory(root, `/source-open-${iteration}`, false).catch(
        () => null
      )
      t.is(directory, null, `no destination acquired ${iteration + 1}`)

      failClose = true
      await t.exception.all(
        () => persistFile(module, path),
        /injected source close failure/,
        `sole close failure surfaced ${iteration + 1}`
      )
      const recovered = await opfsDirectory(root, `/source-open-${iteration}`, false)
      const handle = recovered.children.get('state.bin')
      handle.failWrite = fsError('QuotaExceededError')
      failClose = true
      await t.exception.all(
        () => persistFile(module, path),
        /QuotaExceededError/,
        `primary write failure preserved ${iteration + 1}`
      )
      handle.failWrite = null

      await persistFile(module, path)
      t.alike(handle.bytes, bytes, `same-path retry persisted ${iteration + 1}`)
      t.is(handle.activeWritables, 0, `no writable leaked ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('new browser persistence destinations are removed after failed commits 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const failure of ['failCreateWritable', 'failWrite', 'failClose']) {
        const directoryPath = `/new-destination-${iteration}-${failure}`
        const path = `${directoryPath}/state.bin`
        const bytes = Uint8Array.of(5, iteration)
        const directory = await opfsDirectory(root, directoryPath)
        const getFileHandle = directory.getFileHandle.bind(directory)
        let inject = true
        directory.getFileHandle = async (name, options) => {
          const handle = await getFileHandle(name, options)
          if (inject && options?.create) {
            handle[failure] = fsError('QuotaExceededError')
            inject = false
          }
          return handle
        }
        const module = { FS: memoryFs() }
        module.FS.set(path, bytes)

        await t.exception.all(
          () => persistFile(module, path),
          /QuotaExceededError/,
          `${failure} surfaced ${iteration + 1}`
        )
        t.absent(directory.children.get('state.bin'), `${failure} entry removed ${iteration + 1}`)
        const restarted = { FS: memoryFs() }
        t.is(
          await hydrateFile(restarted, path),
          false,
          `${failure} restart refused ${iteration + 1}`
        )

        await persistFile(module, path)
        t.alike(
          directory.children.get('state.bin').bytes,
          bytes,
          `${failure} retry recovered ${iteration + 1}`
        )
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser hydration releases a mounted-file reader when MEMFS open fails 20x', async (t) => {
  const mountedDescriptor = Object.getOwnPropertyDescriptor(globalThis, MOUNTED_FILES_KEY)
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/hydrate-open-${iteration}/state.bin`
      const bytes = Uint8Array.of(3, 4, iteration)
      const readerState = { cancelCount: 0, releaseCount: 0 }
      mounted.set(path, trackedFileBytes('state.bin', bytes, readerState))
      const module = { FS: memoryFs() }
      const open = module.FS.open
      const close = module.FS.close
      let failOpen = true
      let failClose = false
      module.FS.open = (candidate, mode) => {
        if (failOpen && candidate === path && mode === 'w') {
          failOpen = false
          throw new Error('injected target open failure')
        }
        return open(candidate, mode)
      }
      module.FS.close = (handle) => {
        if (failClose) {
          failClose = false
          throw new Error('injected target close failure')
        }
        return close(handle)
      }

      await t.exception.all(
        () => hydrateFile(module, path),
        /injected target open failure/,
        `target failure surfaced ${iteration + 1}`
      )
      t.is(readerState.cancelCount, 1, `reader cancelled ${iteration + 1}`)
      t.is(readerState.releaseCount, 1, `reader released ${iteration + 1}`)

      failClose = true
      await t.exception.all(
        () => hydrateFile(module, path),
        /injected target close failure/,
        `close failure surfaced ${iteration + 1}`
      )
      t.is(readerState.releaseCount, 2, `reader released after close failure ${iteration + 1}`)

      t.ok(await hydrateFile(module, path), `same-path retry hydrated ${iteration + 1}`)
      t.alike(module.FS.bytes(path), bytes, `retry bytes ${iteration + 1}`)
      t.is(readerState.releaseCount, 3, `retry reader released ${iteration + 1}`)
    }
  } finally {
    if (mountedDescriptor) {
      Object.defineProperty(globalThis, MOUNTED_FILES_KEY, mountedDescriptor)
    } else {
      delete globalThis[MOUNTED_FILES_KEY]
    }
  }
})

test('mounted browser files reject traversal before touching MEMFS 20x', async (t) => {
  const mountedDescriptor = Object.getOwnPropertyDescriptor(globalThis, MOUNTED_FILES_KEY)
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/mounted-${iteration}/../sentinel.bin`
      mounted.set(path, fileBytes('sentinel.bin', Uint8Array.of(iteration)))
      const module = { FS: memoryFs() }
      module.FS.set('/sentinel.bin', Uint8Array.of(9, iteration))
      let openCalls = 0
      const open = module.FS.open
      module.FS.open = (...args) => {
        openCalls++
        return open(...args)
      }

      await t.exception.all(
        () => hydrateFile(module, path),
        /Invalid OPFS path/,
        `mounted traversal rejected ${iteration + 1}`
      )
      t.is(openCalls, 0, `MEMFS was not opened ${iteration + 1}`)
      t.alike(
        module.FS.bytes('/sentinel.bin'),
        Uint8Array.of(9, iteration),
        `sentinel untouched ${iteration + 1}`
      )
    }
  } finally {
    if (mountedDescriptor) {
      Object.defineProperty(globalThis, MOUNTED_FILES_KEY, mountedDescriptor)
    } else {
      delete globalThis[MOUNTED_FILES_KEY]
    }
  }
})

test('browser checkpoint hydration ignores incomplete directories 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/checkpoint-recovery-${iteration}`
      const complete = `${base}/pause_checkpoint_step_00000001`
      const partial = `${base}/pause_checkpoint_step_00000002`
      await opfsWrite(root, `${complete}/model.gguf`, Uint8Array.of(1, iteration))
      await opfsWrite(root, `${complete}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
      await opfsWrite(root, `${partial}/model.gguf`, Uint8Array.of(2, iteration))

      const module = { FS: memoryFs() }
      module.FS.set(`${partial}/model.gguf`, Uint8Array.of(9, iteration))
      t.ok(await hydrateCheckpointTree(module, base), `checkpoint root ${iteration + 1}`)
      t.ok(module.FS.exists(`${complete}/model.gguf`), `complete restored ${iteration + 1}`)
      t.is(module.FS.exists(`${partial}/model.gguf`), false, `partial skipped ${iteration + 1}`)
      t.is(
        module.FS.exists(`${complete}/${CHECKPOINT_COMPLETE_FILE}`),
        false,
        `marker stays outside MEMFS ${iteration + 1}`
      )

      module.FS.set(`${partial}/model.gguf`, Uint8Array.of(3, iteration))
      await persistCompletedTree(module, partial)
      const restarted = { FS: memoryFs() }
      await hydrateCheckpointTree(restarted, base)
      t.alike(
        restarted.FS.bytes(`${partial}/model.gguf`),
        Uint8Array.of(3, iteration),
        `completed tree restored ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('invalid and orphan checkpoint generations preserve pending MEMFS state 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/invalid-generations-${iteration}`
      await opfsWrite(
        root,
        `${checkpointRoot}/pause_checkpoint_step_malformed/${CHECKPOINT_COMPLETE_FILE}`,
        generationMarkerBytes('../escape')
      )
      await opfsWrite(
        root,
        `${checkpointRoot}/pause_checkpoint_step_missing/${CHECKPOINT_COMPLETE_FILE}`,
        generationMarkerBytes('.qvac-data-missing')
      )
      await opfsWrite(
        root,
        `${checkpointRoot}/pause_checkpoint_step_orphan/.qvac-data-orphan/state.bin`,
        Uint8Array.of(7, iteration)
      )
      const module = { FS: memoryFs() }
      const sentinel = `${checkpointRoot}/pause_checkpoint_step_pending/state.bin`
      module.FS.set(sentinel, Uint8Array.of(9, iteration))

      t.ok(await hydrateCheckpointTree(module, checkpointRoot), `root scanned ${iteration + 1}`)
      t.alike(
        module.FS.bytes(sentinel),
        Uint8Array.of(9, iteration),
        `pending state preserved ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint replacement preserves the prior generation on failure 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/atomic-checkpoints-${iteration}`
      const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
      const modelPath = `${checkpoint}/model.gguf`
      const markerPath = `${checkpoint}/${CHECKPOINT_COMPLETE_FILE}`
      const oldBytes = Uint8Array.of(1, iteration)
      const newBytes = Uint8Array.of(2, iteration)
      await opfsWrite(root, modelPath, oldBytes)
      await opfsWrite(root, markerPath, CHECKPOINT_COMPLETE_BYTES)
      await opfsWrite(
        root,
        `${checkpoint}/.qvac-data-orphan/model.gguf`,
        Uint8Array.of(99, iteration)
      )
      const directory = await opfsDirectory(root, checkpoint, false)
      directory.failDescendantFile = { enabled: true, error: fsError('QuotaExceededError') }

      const module = { FS: memoryFs() }
      module.FS.set(modelPath, newBytes)
      await t.exception.all(
        () => persistCompletedTree(module, checkpoint),
        /QuotaExceededError/,
        `checkpoint write failed ${iteration + 1}`
      )
      t.alike(
        directory.children.get(CHECKPOINT_COMPLETE_FILE).bytes,
        CHECKPOINT_COMPLETE_BYTES,
        `old marker preserved ${iteration + 1}`
      )

      t.ok(
        await hydrateCheckpointTree(module, checkpointRoot),
        `same-module recovery scanned ${iteration + 1}`
      )
      t.alike(
        module.FS.bytes(modelPath),
        oldBytes,
        `same-module old bytes restored ${iteration + 1}`
      )
      const restarted = { FS: memoryFs() }
      t.ok(
        await hydrateCheckpointTree(restarted, checkpointRoot),
        `restart recovery scanned ${iteration + 1}`
      )
      t.alike(
        restarted.FS.bytes(modelPath),
        oldBytes,
        `restart old bytes restored ${iteration + 1}`
      )

      module.FS.set(modelPath, newBytes)
      await persistCompletedTree(module, checkpoint)
      t.ok(directory.children.get(CHECKPOINT_COMPLETE_FILE), `retry marked ${iteration + 1}`)
      t.absent(directory.children.get('.qvac-data-orphan'), `orphan removed ${iteration + 1}`)
      const recovered = { FS: memoryFs() }
      await hydrateCheckpointTree(recovered, checkpointRoot)
      t.alike(recovered.FS.bytes(modelPath), newBytes, `retry bytes ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint markers cannot survive incomplete commits 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/marker-checkpoints-${iteration}`
      const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
      const modelPath = `${checkpoint}/model.gguf`
      const module = { FS: memoryFs() }
      module.FS.set(modelPath, Uint8Array.of(7, iteration))
      const directory = await opfsDirectory(root, checkpoint)
      const getFileHandle = directory.getFileHandle.bind(directory)
      let markerFailure = null
      directory.getFileHandle = async (name, options) => {
        const handle = await getFileHandle(name, options)
        if (name === CHECKPOINT_COMPLETE_FILE && markerFailure) {
          handle[markerFailure] = fsError('QuotaExceededError')
          markerFailure = null
        }
        return handle
      }

      for (const failure of ['failCreateWritable', 'failClose']) {
        markerFailure = failure
        await t.exception.all(
          () => persistCompletedTree(module, checkpoint),
          /QuotaExceededError/,
          `${failure} surfaced ${iteration + 1}`
        )
        t.absent(
          directory.children.get(CHECKPOINT_COMPLETE_FILE),
          `${failure} marker removed ${iteration + 1}`
        )
        const restarted = { FS: memoryFs() }
        await hydrateCheckpointTree(restarted, checkpointRoot)
        t.is(
          restarted.FS.exists(modelPath),
          false,
          `${failure} checkpoint refused ${iteration + 1}`
        )
      }

      await persistCompletedTree(module, checkpoint)
      const marker = directory.children.get(CHECKPOINT_COMPLETE_FILE)
      t.ok(marker.bytes.byteLength > 5, `valid marker committed ${iteration + 1}`)
      const recovered = { FS: memoryFs() }
      await hydrateCheckpointTree(recovered, checkpointRoot)
      t.alike(
        recovered.FS.bytes(modelPath),
        Uint8Array.of(7, iteration),
        `checkpoint recovered ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint persistence is optional without OPFS 20x', async (t) => {
  const environment = installNavigator(undefined)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      t.is(
        await persistCompletedTree({}, `/checkpoints-${iteration}`),
        false,
        `no persistence ${iteration + 1}`
      )
    }
  } finally {
    environment.restore()
  }
})

test('missing checkpoint trees never receive completion markers 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/missing-checkpoints-${iteration}/checkpoint_step_1`
      const module = { FS: memoryFs() }
      module.FS.set(`${path}/sentinel.bin`, Uint8Array.of(iteration))
      const source = { FS: memoryFs() }
      t.is(await persistCompletedTree(source, path), false, `missing ${iteration + 1}`)
      const directory = await opfsDirectory(root, `/missing-checkpoints-${iteration}`, false).catch(
        () => null
      )
      t.is(directory, null, `no marker directory ${iteration + 1}`)
      t.is(
        await hydrateCheckpointTree(module, `/missing-checkpoints-${iteration}`),
        false,
        `missing hydrate source ${iteration + 1}`
      )
      t.ok(module.FS.exists(`${path}/sentinel.bin`), `MEMFS preserved ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('missing MEMFS checkpoint sources preserve existing durable checkpoints 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/durable-checkpoints-${iteration}`
      const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
      const modelPath = `${checkpoint}/model.gguf`
      const markerPath = `${checkpoint}/${CHECKPOINT_COMPLETE_FILE}`
      const bytes = Uint8Array.of(8, iteration)
      await opfsWrite(root, modelPath, bytes)
      await opfsWrite(root, markerPath, CHECKPOINT_COMPLETE_BYTES)

      t.is(
        await persistCompletedTree({ FS: memoryFs() }, checkpoint),
        false,
        `missing source refused ${iteration + 1}`
      )
      const directory = await opfsDirectory(root, checkpoint, false)
      t.alike(
        directory.children.get(CHECKPOINT_COMPLETE_FILE).bytes,
        CHECKPOINT_COMPLETE_BYTES,
        `marker preserved ${iteration + 1}`
      )
      const restarted = { FS: memoryFs() }
      await hydrateCheckpointTree(restarted, checkpointRoot)
      t.alike(restarted.FS.bytes(modelPath), bytes, `old checkpoint restored ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint helpers reject traversal before mutating MEMFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const invalid = `/checkpoints-${iteration}/../cache`
      const checkpoint = `${invalid}/pause_checkpoint_step_1/state.bin`
      for (const operation of [
        (module) => hydrateCheckpointTree(module, invalid),
        (module) => removeMatchingDirectories(module, invalid, 'pause_checkpoint_step_')
      ]) {
        const module = { FS: memoryFs() }
        module.FS.set(checkpoint, Uint8Array.of(iteration))
        let failure = null
        try {
          await operation(module)
        } catch (error) {
          failure = error
        }
        t.ok(failure instanceof TypeError, `traversal rejected ${iteration + 1}`)
        t.ok(module.FS.exists(checkpoint), `sentinel untouched ${iteration + 1}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

function fitValidationEngine() {
  const mounted = new Map()
  let result = '{}'
  return {
    FS: {
      filesystems: { WORKERFS: { stream_ops: { read() {} } } },
      mkdirTree() {},
      mount(_type, { files }, mountpoint) {
        for (const file of files) mounted.set(`${mountpoint}/${file.name}`, file)
      },
      unmount(mountpoint) {
        for (const path of mounted.keys()) {
          if (path.startsWith(`${mountpoint}/`)) mounted.delete(path)
        }
      },
      rmdir() {}
    },
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_validate_fit') {
        return (async () => {
          // Mirrors binding.cpp: the cpu load returns before the model is
          // read, the other reasons after the config is validated.
          const file = mounted.get(args[0])
          const config = JSON.parse(args[1])
          if (config.device === 'cpu') return 1
          const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
          if (header.byteLength < 8 || String.fromCharCode(...header.slice(0, 4)) !== 'GGUF') {
            result = JSON.stringify({ error: 'invalid GGUF header', code: 'INVALID_ARGUMENT' })
            return -1
          }
          if (config.ctx_size === 'not-a-number') {
            result = JSON.stringify({ error: 'invalid ctx_size', code: 'INVALID_ARGUMENT' })
            return -1
          }
          if (config.lora) return 2
          if (config.fit === 'off') return 4
          return 0
        })()
      }
      if (name === 'qvac_web_result') return result
      return 0
    }
  }
}

test('browser assessFit validates through the engine and reports unknown', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  binding._setEngineFactoryForTest(fitValidationEngine)
  try {
    mounted.set(
      '/models/model.gguf',
      fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))
    )
    const result = await binding.assessFit({
      modelPath: '/models/model.gguf',
      config: { ctx_size: '256' }
    })
    t.alike(result, {
      status: 'unknown',
      devices: [],
      stats: {},
      reason: 'device-memory-unavailable'
    })

    for (const [config, reason] of [
      [{ device: 'cpu' }, 'cpu-load'],
      [{ lora: '/models/model.gguf' }, 'lora-adapter'],
      [{ fit: 'off' }, 'fit-disabled']
    ]) {
      t.alike(
        await binding.assessFit({ modelPath: '/models/model.gguf', config }),
        { status: 'unknown', devices: [], stats: {}, reason },
        reason
      )
    }

    for (const bytes of [Uint8Array.of(71, 71, 85, 70), Uint8Array.of(66, 65, 68, 33)]) {
      mounted.set('/models/bad.gguf', fileBytes('bad.gguf', bytes))
      await t.exception.all(
        () => binding.assessFit({ modelPath: '/models/bad.gguf' }),
        /invalid GGUF header/
      )
    }
    await t.exception.all(
      () => binding.assessFit({ modelPath: '/models/model.gguf', marginBytes: Infinity }),
      /non-negative finite number/
    )
    await t.exception.all(
      () =>
        binding.assessFit({
          modelPath: '/models/model.gguf',
          config: { ctx_size: 'not-a-number' }
        }),
      /invalid ctx_size/
    )
    for (const value of [256, null, true]) {
      await t.exception.all(
        () => binding.assessFit({ modelPath: '/models/model.gguf', config: { ctx_size: value } }),
        /config.ctx_size must be a string/
      )
    }
  } finally {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('assessFit releases an engine no model uses and shares a loaded one 20x', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/models/model.gguf', fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))]
  ])
  let loads = 0
  binding._setEngineFactoryForTest((options) => {
    loads++
    const module = fitValidationEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, ...rest) {
      if (name === 'qvac_web_create') return 1
      return ccall.call(this, name, ...rest)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      loads = 0
      await binding.assessFit({ modelPath: '/models/model.gguf' })
      await binding.assessFit({ modelPath: '/models/model.gguf' })
      t.is(loads, 2, `each idle fit had its own engine ${iteration + 1}`)
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      await binding.assessFit({ modelPath: '/models/model.gguf' })
      t.is(loads, 3, `a fit beside a loaded model shares its engine ${iteration + 1}`)
      t.ok(handle.engine, `the model keeps it ${iteration + 1}`)
      await binding.destroyInstance(handle)
    }
  } finally {
    globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('browser assessFit checks every asset path before starting an engine 20x', async (t) => {
  let factoryCalls = 0
  binding._setEngineFactoryForTest(() => {
    factoryCalls++
    throw new Error('no WebGPU adapter')
  })
  const cases = [
    [{ modelPath: 'relative.gguf' }, /absolute OPFS path, got: relative\.gguf/],
    [{ modelPath: '/models/m-00002-of-00002.gguf' }, /must be loaded from its first shard/],
    [
      { modelPath: '/models/model.gguf', config: { lora: 'adapter.gguf' } },
      /absolute OPFS path, got: adapter\.gguf/
    ],
    [
      { modelPath: '/models/model.gguf', config: { 'spec-draft-model': 'draft.gguf' } },
      /absolute OPFS path, got: draft\.gguf/
    ]
  ]
  for (let iteration = 0; iteration < 20; iteration++) {
    for (const [request, message] of cases) {
      await t.exception.all(() => binding.assessFit(request), message)
    }
    t.is(factoryCalls, 0, `no engine started ${iteration + 1}`)
  }
})

test('browser assessFit retires an engine whose temporary mount cannot be cleaned 20x', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  mounted.set(
    '/models/model.gguf',
    fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))
  )
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      let factoryCalls = 0
      binding._setEngineFactoryForTest(() => {
        factoryCalls++
        const engine = fitValidationEngine()
        if (factoryCalls === 1) {
          engine.FS.unmount = () => {
            throw new Error('injected unmount failure')
          }
        }
        return engine
      })
      await t.exception.all(
        () => binding.assessFit({ modelPath: '/models/model.gguf' }),
        /injected unmount failure/,
        `cleanup failure surfaced ${iteration + 1}`
      )
      t.alike(
        await binding.assessFit({ modelPath: '/models/model.gguf' }),
        { status: 'unknown', devices: [], stats: {}, reason: 'device-memory-unavailable' },
        `fresh engine succeeds ${iteration + 1}`
      )
      t.is(factoryCalls, 2, `failed engine retired ${iteration + 1}`)
    }
  } finally {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

function finetuneEngine(options) {
  return {
    FS: memoryFs(),
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        if (params.learningRate === null) throw new TypeError('learningRate must be a number')
        return new Promise((resolve) => {
          const poll = () => {
            const mode = options.qvacCancelMode(args[0], args[1])
            if (mode === 0) return setTimeout(poll, 0)
            options.qvacEmit(
              args[0],
              args[1],
              'JobEnded',
              JSON.stringify({ op: 'finetune', status: 'PAUSED' })
            )
            options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
            resolve(0)
          }
          options.qvacEmit(
            args[0],
            args[1],
            'FinetuneProgress',
            JSON.stringify({ stats: { global_steps: 1 } })
          )
          poll()
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
}

function cancellingFinetuneEngine(options) {
  let nextHandle = 1
  return {
    FS: memoryFs(),
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_finetune') {
        return new Promise((resolve) => {
          options.qvacEmit(
            args[0],
            args[1],
            'FinetuneProgress',
            JSON.stringify({ stats: { global_steps: 1 } })
          )
          const poll = () => {
            if (options.qvacCancelMode(args[0], args[1]) === 0) return setTimeout(poll, 0)
            options.qvacEmit(
              args[0],
              args[1],
              'JobEnded',
              JSON.stringify({ op: 'finetune', status: 'PAUSED' })
            )
            options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
            resolve(0)
          }
          poll()
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
}

test('no-save finetune termination removes stale pause checkpoints 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(cancellingFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const callbackFailure of [false, true]) {
        const suffix = `${callbackFailure ? 'callback' : 'direct'}-${iteration}`
        const checkpointRoot = `/terminal-cancel-${suffix}`
        const pause = `${checkpointRoot}/pause_checkpoint_step_1`
        await opfsWrite(root, `${pause}/state.bin`, Uint8Array.of(1, iteration))
        await opfsWrite(root, `${pause}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
        const handle = binding.createInstance({}, { path: '', config: {} }, (_owner, event) => {
          if (callbackFailure && event === 'FinetuneProgress') {
            throw new Error('progress callback failed')
          }
        })
        await binding.activate(handle)
        const id = await binding.finetune(handle, {
          trainDatasetDir: `/terminal-train-${suffix}.jsonl`,
          outputParametersDir: `/terminal-output-${suffix}`,
          checkpointSaveDir: checkpointRoot
        })
        if (!callbackFailure) await binding.cancelJob(handle, id)
        await eventually(() => binding.activeJobs(handle) === 0)

        const checkpointDirectory = await opfsDirectory(root, checkpointRoot, false)
        t.absent(
          checkpointDirectory.children.get('pause_checkpoint_step_1'),
          `durable pause removed ${suffix}`
        )
        t.absent(
          handle.engine.module.FS.exists(`${pause}/state.bin`),
          `MEMFS pause removed ${suffix}`
        )
        await binding.destroyInstance(handle)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('unload preserves a resumable pause checkpoint while cancelling active finetune 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(cancellingFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/unload-cancel-${iteration}`
      const pause = `${checkpointRoot}/pause_checkpoint_step_1`
      const state = Uint8Array.of(7, iteration)
      await opfsWrite(root, `${pause}/state.bin`, state)
      await opfsWrite(root, `${pause}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      await binding.finetune(handle, {
        trainDatasetDir: `/unload-train-${iteration}.jsonl`,
        outputParametersDir: `/unload-output-${iteration}`,
        checkpointSaveDir: checkpointRoot
      })

      await binding.destroyInstance(handle)

      const checkpointDirectory = await opfsDirectory(root, checkpointRoot, false)
      const retainedPause = checkpointDirectory.children.get('pause_checkpoint_step_1')
      t.ok(retainedPause, `durable pause retained ${iteration + 1}`)
      t.alike(
        retainedPause.children.get('state.bin').bytes,
        state,
        `durable pause content retained ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('public pause keeps the pause checkpoint and a full cancel clears it 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(cancellingFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const [savePauseCheckpoint, retained] of [
        [1, true],
        [0, false]
      ]) {
        const checkpointRoot = `/public-pause-${savePauseCheckpoint}-${iteration}`
        const pause = `${checkpointRoot}/pause_checkpoint_step_1`
        await opfsWrite(root, `${pause}/state.bin`, Uint8Array.of(7, iteration))
        await opfsWrite(root, `${pause}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
        const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
        await binding.activate(handle)
        await binding.finetune(handle, {
          trainDatasetDir: `/public-pause-train-${iteration}.jsonl`,
          outputParametersDir: `/public-pause-output-${iteration}`,
          checkpointSaveDir: checkpointRoot
        })

        await binding.cancel(handle, savePauseCheckpoint)

        const directory = await opfsDirectory(root, checkpointRoot, false)
        t.is(
          !!directory.children.get('pause_checkpoint_step_1'),
          retained,
          `cancel(${savePauseCheckpoint}) pause checkpoint retained=${retained} ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser finetune rejects unsafe persistent paths before admission 20x', async (t) => {
  binding._setEngineFactoryForTest(finetuneEngine)
  const keys = [
    'trainDatasetDir',
    'outputParametersDir',
    'checkpointSaveDir',
    'evalDatasetPath',
    'chatTemplatePath'
  ]
  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    for (const key of keys) {
      for (const unsafe of [`/unsafe-${iteration}/../escape`, `/unsafe-${iteration}/..\0suffix`]) {
        const params = {
          trainDatasetDir: `/train-${iteration}.jsonl`,
          outputParametersDir: `/output-${iteration}`,
          checkpointSaveDir: `/checkpoints-${iteration}`,
          [key]: unsafe
        }
        let failure = null
        try {
          await binding.finetune(handle, params)
        } catch (error) {
          failure = error
        }
        t.ok(failure instanceof TypeError, `${key} rejected ${iteration + 1}`)
        t.is(binding.activeJobs(handle), 0, `${key} not admitted ${iteration + 1}`)
        t.is(handle.files.checkpointSaveDir, null, `${key} has no side effect ${iteration + 1}`)
      }
    }
    for (const value of [null, 0, false]) {
      let failure = null
      try {
        await binding.finetune(handle, {
          trainDatasetDir: `/train-${iteration}.jsonl`,
          outputParametersDir: `/output-${iteration}`,
          checkpointSaveDir: value
        })
      } catch (error) {
        failure = error
      }
      t.ok(failure instanceof TypeError, `checkpoint type ${String(value)} rejected`)
      t.is(binding.activeJobs(handle), 0, `checkpoint type not admitted ${String(value)}`)
      t.is(
        handle.files.checkpointSaveDir,
        null,
        `checkpoint type has no side effect ${String(value)}`
      )
    }
    await binding.destroyInstance(handle)
  }
})

test('browser finetune rejects null and non-finite numeric options 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const value of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
        const events = []
        const handle = binding.createInstance(
          {},
          { path: '', projectionPath: '', config: {} },
          (_owner, event, _data, error) => events.push({ event, error })
        )
        await binding.activate(handle)
        await binding.finetune(handle, {
          trainDatasetDir: `/numeric-train-${iteration}.jsonl`,
          outputParametersDir: `/numeric-output-${iteration}`,
          learningRate: value
        })
        await eventually(() => binding.activeJobs(handle) === 0)
        t.is(events.at(-1).event, 'Error', `${String(value)} rejected ${iteration + 1}`)
        t.ok(
          events.at(-1).error instanceof TypeError,
          `${String(value)} type error ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser binding retries only failed exact checkpoint callbacks 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(checkpointRetryEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/binding-checkpoints-${iteration}`

      const success = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(success)
      await binding.finetune(success, {
        trainDatasetDir: `/binding-train-success-${iteration}.jsonl`,
        outputParametersDir: `/binding-output-success-${iteration}`,
        checkpointSaveDir: `${base}/success`,
        checkpointKind: 'checkpoint'
      })
      await eventually(() => binding.activeJobs(success) === 0)
      const successDirectory = await opfsDirectory(root, `${base}/success/checkpoint_step_1`, false)
      const successState = committedDirectory(successDirectory).children.get('state.bin')
      t.is(successState.createWritableCount, 1, `successful callback written once ${iteration + 1}`)
      await binding.destroyInstance(success)
      t.is(
        successState.createWritableCount,
        1,
        `successful callback not rewritten ${iteration + 1}`
      )

      const periodicPath = `${base}/retry/checkpoint_step_1`
      await opfsWrite(root, `${periodicPath}/state.bin`, Uint8Array.of(0))
      const periodicDirectory = await opfsDirectory(root, periodicPath, false)
      periodicDirectory.failDescendantFile = {
        enabled: true,
        error: fsError('QuotaExceededError')
      }
      const periodic = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(periodic)
      await binding.finetune(periodic, {
        trainDatasetDir: `/binding-train-retry-${iteration}.jsonl`,
        outputParametersDir: `/binding-output-retry-${iteration}`,
        checkpointSaveDir: `${base}/retry`,
        checkpointKind: 'checkpoint'
      })
      await eventually(() => binding.activeJobs(periodic) === 0)
      await binding.destroyInstance(periodic)
      t.ok(
        committedDirectory(periodicDirectory),
        `failed periodic callback retried ${iteration + 1}`
      )

      const pausePath = `${base}/cancel/pause_checkpoint_step_1`
      await opfsWrite(root, `${pausePath}/state.bin`, Uint8Array.of(0))
      const pauseDirectory = await opfsDirectory(root, pausePath, false)
      pauseDirectory.failDescendantFile = {
        enabled: true,
        error: fsError('QuotaExceededError')
      }
      const pause = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(pause)
      await binding.finetune(pause, {
        trainDatasetDir: `/binding-train-cancel-${iteration}.jsonl`,
        outputParametersDir: `/binding-output-cancel-${iteration}`,
        checkpointSaveDir: `${base}/cancel`,
        checkpointKind: 'pause_checkpoint'
      })
      await eventually(() => binding.activeJobs(pause) === 0)
      await binding.cancel(pause, 0)
      await binding.destroyInstance(pause)
      const cancelRoot = await opfsDirectory(root, `${base}/cancel`, false)
      t.absent(
        cancelRoot.children.get('pause_checkpoint_step_1'),
        `cancelled failed pause forgotten ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('a later finetune retries pending checkpoints before hydrating the same root 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(checkpointRetryEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/same-root-retry-${iteration}`
      const firstPath = `${checkpointRoot}/checkpoint_step_1`
      await opfsWrite(root, `${firstPath}/state.bin`, Uint8Array.of(0))
      const firstDirectory = await opfsDirectory(root, firstPath, false)
      firstDirectory.failDescendantFile = {
        enabled: true,
        error: fsError('QuotaExceededError')
      }
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      await binding.finetune(handle, {
        trainDatasetDir: `/same-root-train-${iteration}.jsonl`,
        outputParametersDir: `/same-root-output-1-${iteration}`,
        checkpointSaveDir: checkpointRoot,
        checkpointKind: 'checkpoint',
        checkpointStep: 1
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      await binding.finetune(handle, {
        trainDatasetDir: `/same-root-train-${iteration}.jsonl`,
        outputParametersDir: `/same-root-output-2-${iteration}`,
        checkpointSaveDir: checkpointRoot,
        checkpointKind: 'checkpoint',
        checkpointStep: 2
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      await binding.destroyInstance(handle)
      for (const step of [1, 2]) {
        const directory = await opfsDirectory(
          root,
          `${checkpointRoot}/checkpoint_step_${step}`,
          false
        )
        t.ok(committedDirectory(directory), `checkpoint ${step} durable ${iteration + 1}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint callback rejects unsafe paths without poisoning unload 20x', async (t) => {
  let callbacks
  binding._setEngineFactoryForTest((options) => {
    callbacks = options
    return checkpointRetryEngine(options)
  })
  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    for (const unsafe of [
      `/callback-${iteration}/../escape`,
      `/callback-${iteration}/..\0suffix/escape`
    ]) {
      await t.exception.all(
        () => callbacks.qvacPersistPath(handle.native, unsafe),
        /Invalid OPFS path/,
        `unsafe callback rejected ${iteration + 1}`
      )
    }
    await binding.destroyInstance(handle)
    t.pass(`unload succeeds ${iteration + 1}`)
  }
})

test('failed pause-checkpoint deletion is retried before unload 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(checkpointRetryEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/cleanup-retry-${iteration}`
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      await binding.finetune(handle, {
        trainDatasetDir: `/cleanup-train-${iteration}.jsonl`,
        outputParametersDir: `/cleanup-output-${iteration}`,
        checkpointSaveDir: checkpointRoot,
        checkpointKind: 'pause_checkpoint'
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      const directory = await opfsDirectory(root, checkpointRoot, false)
      directory.failRemove = fsError('QuotaExceededError')
      await t.exception.all(
        () => binding.cancel(handle, 0),
        /QuotaExceededError/,
        `cleanup failure surfaced ${iteration + 1}`
      )
      directory.failRemove = null
      const module = handle.engine.module
      const destroyCallsBefore = module.destroyCalls
      await binding.destroyInstance(handle)
      t.absent(
        directory.children.get('pause_checkpoint_step_1'),
        `unload retried pause deletion ${iteration + 1}`
      )
      t.is(module.destroyCalls, destroyCallsBefore + 1, `native destroyed once ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

function failingAfterCancelFinetuneEngine(options) {
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    result: '{}',
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        const checkpoint = `${params.checkpointSaveDir}/pause_checkpoint_step_1`
        module.FS.set(`${checkpoint}/state.bin`, Uint8Array.of(1))
        return options.qvacPersistPath(args[0], checkpoint).then(
          () =>
            new Promise((resolve) => {
              const poll = () => {
                if (options.qvacCancelMode(args[0], args[1]) === 0) return setTimeout(poll, 0)
                module.result = JSON.stringify({ code: 'INVALID_ARGUMENT', error: 'finetune boom' })
                options.qvacEmit(args[0], args[1], 'Error', module.result)
                resolve(-1)
              }
              poll()
            })
        )
      }
      if (name === 'qvac_web_result') return module.result
      return 0
    }
  }
  return module
}

test('a cancelled finetune that fails keeps its error when checkpoint cleanup fails 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(failingAfterCancelFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/failed-cleanup-${iteration}`
      const errors = []
      const handle = binding.createInstance(
        {},
        { path: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      await binding.finetune(handle, {
        trainDatasetDir: `/failed-cleanup-train-${iteration}.jsonl`,
        outputParametersDir: `/failed-cleanup-output-${iteration}`,
        checkpointSaveDir: checkpointRoot
      })
      let directory = null
      for (
        let attempt = 0;
        attempt < 100 && !directory?.children.get('pause_checkpoint_step_1');
        attempt++
      ) {
        directory = await opfsDirectory(opfs.root, checkpointRoot, false).catch(() => null)
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      t.ok(
        directory?.children.get('pause_checkpoint_step_1'),
        `checkpoint in OPFS ${iteration + 1}`
      )
      directory.failRemove = fsError('QuotaExceededError')
      const warnings = []
      binding.setLogger((priority, message) => {
        if (priority === 1) warnings.push(message)
      })
      let cancelError = null
      try {
        await binding.cancel(handle, 0).catch((error) => {
          cancelError = error
        })
        await eventually(() => binding.activeJobs(handle) === 0)
      } finally {
        binding.releaseLogger()
      }
      t.is(errors.length, 1, `one error ${iteration + 1}`)
      t.ok(/finetune boom/.test(errors[0]?.message), `finetune error kept ${iteration + 1}`)
      t.ok(
        warnings.some((message) => message.includes(checkpointRoot)),
        `failed cleanup logged ${iteration + 1}`
      )
      t.is(cancelError?.name, 'QuotaExceededError', `cancel reports its cleanup ${iteration + 1}`)
      directory.failRemove = null
      await binding.destroyInstance(handle)
      t.absent(
        directory.children.get('pause_checkpoint_step_1'),
        `unload retried the cleanup ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

function failingCheckpointFinetuneEngine(options) {
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    result: '{}',
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        const checkpoint = `${params.checkpointSaveDir}/checkpoint_step_1`
        module.FS.set(`${checkpoint}/state.bin`, Uint8Array.of(args[0]))
        return options
          .qvacPersistPath(args[0], checkpoint)
          .catch(() => {})
          .then(() => {
            module.result = JSON.stringify({ code: 'INVALID_ARGUMENT', error: 'finetune boom' })
            options.qvacEmit(args[0], args[1], 'Error', module.result)
            return -1
          })
      }
      if (name === 'qvac_web_result') return module.result
      return 0
    }
  }
  return module
}

test('a failed finetune keeps its error when its checkpoint cannot be written 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(failingCheckpointFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/failed-checkpoint-${iteration}`
      await opfsWrite(opfs.root, `${checkpointRoot}/checkpoint_step_1/state.bin`, Uint8Array.of(0))
      const directory = await opfsDirectory(opfs.root, `${checkpointRoot}/checkpoint_step_1`, false)
      // Every file created under it fails, so the retry at the terminal fails too.
      directory.failDescendantFile = {
        get enabled() {
          return true
        },
        set enabled(_value) {},
        error: fsError('QuotaExceededError')
      }
      const errors = []
      const handle = binding.createInstance(
        {},
        { path: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      const warnings = []
      binding.setLogger((priority, message) => {
        if (priority === 1) warnings.push(message)
      })
      try {
        await binding.finetune(handle, {
          trainDatasetDir: `/failed-checkpoint-train-${iteration}.jsonl`,
          outputParametersDir: `/failed-checkpoint-output-${iteration}`,
          checkpointSaveDir: checkpointRoot
        })
        await eventually(() => binding.activeJobs(handle) === 0)
      } finally {
        binding.releaseLogger()
      }
      t.is(errors.length, 1, `one error ${iteration + 1}`)
      t.ok(/finetune boom/.test(errors[0]?.message), `finetune error kept ${iteration + 1}`)
      t.ok(
        warnings.some((message) => message.includes(`${checkpointRoot}/checkpoint_step_1`)),
        `failed checkpoint write logged ${iteration + 1}`
      )
      await t.exception.all(
        () => binding.destroyInstance(handle),
        /QuotaExceededError/,
        `unload reports the checkpoint ${iteration + 1}`
      )
      directory.failDescendantFile = null
      await binding.destroyInstance(handle)
      t.ok(committedDirectory(directory), `checkpoint written at unload ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

function completedFinetuneEngine(options) {
  const module = {
    FS: memoryFs(),
    persistedPaths: [],
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        module.FS.set(`${params.outputParametersDir}/adapter.gguf`, Uint8Array.of(7, 8, 9))
        module.FS.set(
          `${params.checkpointSaveDir}/pause_checkpoint_step_1/state.bin`,
          Uint8Array.of(1, 2, 3)
        )
        module.FS.set(
          `${params.checkpointSaveDir}/checkpoint_step_2/state.bin`,
          Uint8Array.of(4, 5, 6)
        )
        const periodic = `${params.checkpointSaveDir}/checkpoint_step_2`
        module.persistedPaths.push(periodic)
        return options.qvacPersistPath(args[0], periodic).then(() => {
          module.FS.unlink(`${params.checkpointSaveDir}/pause_checkpoint_step_1/state.bin`)
          module.FS.rmdir(`${params.checkpointSaveDir}/pause_checkpoint_step_1`)
          options.qvacEmit(
            args[0],
            args[1],
            'JobEnded',
            JSON.stringify({ op: 'finetune', status: 'COMPLETED' })
          )
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

function checkpointRetryEngine(options) {
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    destroyCalls: 0,
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_destroy') {
        module.destroyCalls++
        return 0
      }
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        const checkpoint = `${params.checkpointSaveDir}/${params.checkpointKind}_step_${params.checkpointStep ?? 1}`
        module.FS.set(`${checkpoint}/state.bin`, Uint8Array.of(args[0]))
        module.FS.set(`${params.outputParametersDir}/adapter.gguf`, Uint8Array.of(args[0]))
        return options.qvacPersistPath(args[0], checkpoint).then(() => {
          options.qvacEmit(
            args[0],
            args[1],
            'JobEnded',
            JSON.stringify({ op: 'finetune', status: 'PAUSED' })
          )
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

function persistenceOrderingEngine(options, cooperative = false) {
  const submitted = new Map()
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    runCalls: 0,
    finetuneCalls: 0,
    destroyCalls: 0,
    discardCalls: 0,
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_destroy') {
        module.destroyCalls++
        return 0
      }
      if (name === 'qvac_web_supports_cooperative') return cooperative ? 1 : 0
      if (name === 'qvac_web_validate' || name === 'qvac_web_validate_batch') return 0
      if (name === 'qvac_web_run') {
        const messages = JSON.parse(args[2])
        module.runCalls++
        for (const cacheKey of new Set(
          messages.map((message) => message.cacheKey).filter(Boolean)
        )) {
          module.FS.set(cacheKey, Uint8Array.of(module.runCalls))
        }
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_submit') {
        submitted.set(args[0], { id: args[1], messages: JSON.parse(args[3]) })
        return 0
      }
      if (name === 'qvac_web_step') {
        const pending = submitted.get(args[0])
        if (!pending) return 0
        submitted.delete(args[0])
        module.runCalls++
        for (const cacheKey of new Set(
          pending.messages.map((message) => message.cacheKey).filter(Boolean)
        )) {
          module.FS.set(cacheKey, Uint8Array.of(module.runCalls))
        }
        options.qvacEmit(args[0], pending.id, 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_active_slots') return submitted.has(args[0]) ? 1 : 0
      if (name === 'qvac_web_discard_cache' || name === 'qvac_web_cache_request') {
        if (name === 'qvac_web_discard_cache' || args[3] === 1) module.discardCalls++
        return 0
      }
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        module.finetuneCalls++
        module.FS.set(
          `${params.outputParametersDir}/adapter.gguf`,
          Uint8Array.of(module.finetuneCalls)
        )
        options.qvacEmit(
          args[0],
          args[1],
          'JobEnded',
          JSON.stringify({ op: 'finetune', status: 'COMPLETED' })
        )
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

function cacheLifecycleEngine(options) {
  const states = new Map()
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    baseHydrated: new Set(),
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') {
        const handle = nextHandle++
        states.set(handle, { current: null, writes: 0 })
        return handle
      }
      if (name === 'qvac_web_validate' || name === 'qvac_web_validate_batch') return 0
      if (name === 'qvac_web_run') {
        const state = states.get(args[0])
        const message = JSON.parse(args[2])[0]
        if (message.baseCacheKey && module.FS.exists(message.baseCacheKey)) {
          module.baseHydrated.add(message.baseCacheKey)
        }
        if (state.current?.cacheKey && !state.current.ephemeral) {
          state.writes++
          module.FS.set(state.current.cacheKey, Uint8Array.of(state.writes))
        }
        state.current = { cacheKey: message.cacheKey, ephemeral: message.ephemeral === true }
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_save_cache') {
        const state = states.get(args[0])
        state.writes++
        module.FS.set(args[1], Uint8Array.of(state.writes))
        return 0
      }
      if (name === 'qvac_web_flush_caches') {
        const state = states.get(args[0])
        if (state.current?.cacheKey && !state.current.ephemeral) {
          state.writes++
          module.FS.set(state.current.cacheKey, Uint8Array.of(state.writes))
        }
        return 0
      }
      if (name === 'qvac_web_destroy') {
        states.delete(args[0])
        return 0
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

function failedCacheJobEngine(options, cooperative, callbackFailure) {
  let result = '{}'
  return {
    FS: memoryFs(),
    saveCalls: 0,
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_validate') return 0
      if (name === 'qvac_web_run') {
        if (callbackFailure) {
          options.qvacEmit(args[0], args[1], 'Output', 'token')
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        }
        result = JSON.stringify({ code: 'INVALID_ARGUMENT', error: 'run failed' })
        options.qvacEmit(args[0], args[1], 'Error', result)
        return -1
      }
      if (name === 'qvac_web_submit' && cooperative) {
        result = JSON.stringify({ code: 'INVALID_ARGUMENT', error: 'submit failed' })
        return -1
      }
      if (name === 'qvac_web_save_cache') {
        this.saveCalls++
        return 0
      }
      if (name === 'qvac_web_destroy') return 0
      if (name === 'qvac_web_result') return result
      return 0
    }
  }
}

function idleCooperativeCacheEngine(options) {
  const cacheOperations = new Map()
  const inferenceJobs = new Map()
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    order: [],
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_cache_request') {
        cacheOperations.set(`${args[0]}:${args[1]}`, {
          path: args[2],
          discard: args[3] === 1,
          complete: false
        })
        return 0
      }
      if (name === 'qvac_web_submit') {
        inferenceJobs.set(args[0], args[1])
        return 0
      }
      if (name === 'qvac_web_step') {
        for (const operation of cacheOperations.values()) {
          if (operation.complete) continue
          operation.complete = true
          module.order.push(operation.discard ? 'discard' : 'save')
          if (!operation.discard) module.FS.set(operation.path, Uint8Array.of(5))
        }
        for (const [handle, id] of inferenceJobs) {
          module.order.push('run')
          options.qvacEmit(handle, id, 'JobEnded', '{}')
          inferenceJobs.delete(handle)
        }
        return 0
      }
      if (name === 'qvac_web_cache_poll') {
        const key = `${args[0]}:${args[1]}`
        const operation = cacheOperations.get(key)
        if (!operation?.complete) return 1
        cacheOperations.delete(key)
        return 0
      }
      if (name === 'qvac_web_active_slots') return inferenceJobs.has(args[0]) ? 1 : 0
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        module.order.push('finetune')
        module.FS.set(`${params.outputParametersDir}/adapter.gguf`, Uint8Array.of(9))
        options.qvacEmit(
          args[0],
          args[1],
          'JobEnded',
          JSON.stringify({ op: 'finetune', status: 'COMPLETED' })
        )
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_destroy') {
        module.order.push('destroy')
        return 0
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

test('cooperative saveCache waits for a cache request that suspends, then persists 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest((options) => {
    const module = idleCooperativeCacheEngine(options)
    const ccall = module.ccall
    module.ccall = (name, returnType, types, args) => {
      if (name !== 'qvac_web_cache_request') return ccall(name, returnType, types, args)
      module.order.push('cache request started')
      return new Promise((resolve) =>
        setTimeout(() => {
          const status = ccall(name, returnType, types, args)
          module.order.push('cache request finished')
          resolve(status)
        }, 5)
      )
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const handle = binding.createInstance({}, { path: '', config: { parallel: 2 } }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      await binding.saveCache(handle, `/suspend-save-${iteration}/saved.bin`)
      t.alike(
        module.order.slice(0, 3),
        ['cache request started', 'cache request finished', 'save'],
        `the save waited for the suspended request ${iteration + 1}`
      )
      const directory = root.children.get(`suspend-save-${iteration}`)
      t.alike(
        directory?.children.get('saved.bin')?.bytes,
        Uint8Array.of(5),
        `persisted ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('failed browser jobs that wrote nothing leave no durable cache 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (const scenario of [
      { cooperative: false, callbackFailure: true },
      { cooperative: true, callbackFailure: false }
    ]) {
      for (let iteration = 0; iteration < 20; iteration++) {
        binding._setEngineFactoryForTest((options) =>
          failedCacheJobEngine(options, scenario.cooperative, scenario.callbackFailure)
        )
        const directoryPath = `/failed-cache-${scenario.cooperative}-${iteration}`
        const path = `${directoryPath}/state.bin`
        const events = []
        const handle = binding.createInstance(
          {},
          { path: '', config: { parallel: scenario.cooperative ? 2 : 1 } },
          (_owner, event) => {
            events.push(event)
            if (scenario.callbackFailure && event === 'Output') throw new Error('listener failed')
          }
        )
        await binding.activate(handle)
        const admission = binding.runJob(
          handle,
          [{ type: 'text', input: 'prompt', cacheKey: path, generationParams: {} }],
          false
        )
        if (scenario.cooperative) {
          await t.exception.all(
            () => admission,
            /submit failed/,
            `submit rejection ${iteration + 1}`
          )
        } else {
          await admission
          await eventually(() => binding.activeJobs(handle) === 0)
          t.alike(events, ['Output', 'Error'], `callback failure terminal ${iteration + 1}`)
        }
        // Native decides whether a failed request wrote its conversation, so
        // unload still checks the path; nothing was written here.
        t.ok(handle.files.cachePaths.has(path), `failed path checked at unload ${iteration + 1}`)
        await binding.destroyInstance(handle)
        let directory = null
        try {
          directory = await opfsDirectory(root, directoryPath, false)
        } catch (error) {
          if (error.name !== 'NotFoundError') throw error
        }
        t.absent(directory?.children.get('state.bin'), `no durable cache ${iteration + 1}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('failed browser jobs preserve previously tracked durable caches 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      binding._setEngineFactoryForTest((options) => failedCacheJobEngine(options, false, true))
      const directoryPath = `/tracked-failed-cache-${iteration}`
      const path = `${directoryPath}/state.bin`
      const bytes = Uint8Array.of(8, iteration)
      await opfsWrite(root, path, bytes)
      const handle = binding.createInstance({}, { path: '', config: {} }, (_owner, event) => {
        if (event === 'Output') throw new Error('listener failed')
      })
      await binding.activate(handle)
      handle.engine.module.FS.set(path, bytes)
      handle.files.cachePaths.add(path)
      handle.engine.files.hydratedPaths.add(path)
      await binding.runJob(
        handle,
        [{ type: 'text', input: 'prompt', cacheKey: path, generationParams: {} }],
        false
      )
      await eventually(() => binding.activeJobs(handle) === 0)
      t.ok(handle.files.cachePaths.has(path), `tracked path retained ${iteration + 1}`)
      await binding.destroyInstance(handle)
      const directory = await opfsDirectory(root, directoryPath, false)
      t.alike(
        directory.children.get('state.bin').bytes,
        bytes,
        `durable bytes retained ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('idle cooperative cache operations complete and preserve control order 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(idleCooperativeCacheEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const handle = binding.createInstance({}, { path: '', config: { parallel: 2 } }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      const base = `/idle-cache-${iteration}`

      const save = binding.saveCache(handle, `${base}/saved.bin`)
      const finetune = binding.finetune(handle, {
        trainDatasetDir: `${base}/train.jsonl`,
        outputParametersDir: `${base}/output`,
        checkpointSaveDir: `${base}/checkpoints`
      })
      await t.exception.all(
        () =>
          binding.runJob(handle, [
            { type: 'text', input: 'must not overtake', generationParams: {} }
          ]),
        /already set or being processed/,
        `later run rejected ${iteration + 1}`
      )
      await save
      const finetuneId = await finetune
      t.ok(finetuneId, `finetune admitted ${iteration + 1}`)
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(
        module.order.slice(0, 2),
        ['save', 'finetune'],
        `save before finetune ${iteration + 1}`
      )

      module.FS.set(`${base}/discard.bin`, Uint8Array.of(iteration))
      await opfsWrite(root, `${base}/discard.bin`, Uint8Array.of(iteration))
      await binding.discardCache(handle, `${base}/discard.bin`)
      t.ok(module.order.includes('discard'), `idle discard stepped ${iteration + 1}`)

      const secondSave = binding.saveCache(handle, `${base}/cancelled-after-save.bin`)
      const cancelled = binding.cancel(handle)
      const laterRun = binding.runJob(handle, [
        { type: 'text', input: 'started after cancel', generationParams: {} }
      ])
      await Promise.all([secondSave, cancelled, laterRun])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(module.order.slice(-2), ['save', 'run'], `cancel snapshot preserved ${iteration + 1}`)

      const finalSave = binding.saveCache(handle, `${base}/unload-after-save.bin`)
      const unloaded = binding.destroyInstance(handle)
      await Promise.all([finalSave, unloaded])
      t.alike(module.order.slice(-2), ['save', 'destroy'], `unload follows cache ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('immediate unload waits for deferred browser activation 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const gate = deferred()
    const module = {
      FS: memoryFs(),
      destroyCalls: 0,
      ccall(name) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_destroy') this.destroyCalls++
        if (name === 'qvac_web_result') return '{}'
        return 0
      }
    }
    binding._setEngineFactoryForTest(async () => {
      await gate.promise
      return module
    })
    const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
    const activated = binding.activate(handle)
    const destroyed = binding.destroyInstance(handle)
    gate.resolve()
    await activated
    await destroyed
    t.is(module.destroyCalls, 1, `native destroyed ${iteration + 1}`)
    t.is(handle.native, 0, `native handle cleared ${iteration + 1}`)
    t.is(handle.engine, null, `engine released ${iteration + 1}`)
    t.is(handle.mounts.length, 0, `mounts released ${iteration + 1}`)
  }
})

test('browser cache persistence separates writable, base, and ephemeral paths 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(cacheLifecycleEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/cache-contract-${iteration}`
      const basePath = `${base}/base.bin`
      const firstPath = `${base}/first.bin`
      const secondPath = `${base}/second.bin`
      const ephemeralPath = `${base}/ephemeral.bin`
      const explicitPath = `${base}/explicit.bin`
      await opfsWrite(root, basePath, Uint8Array.of(7))
      await opfsWrite(root, ephemeralPath, Uint8Array.of(8))
      await opfsWrite(root, explicitPath, Uint8Array.of(9))
      const directory = await opfsDirectory(root, base, false)
      const baseFile = directory.children.get('base.bin')
      const ephemeralFile = directory.children.get('ephemeral.bin')
      const explicitFile = directory.children.get('explicit.bin')
      baseFile.failWrite = fsError('QuotaExceededError')
      ephemeralFile.failWrite = fsError('QuotaExceededError')
      explicitFile.failWrite = fsError('QuotaExceededError')

      const normal = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(normal)
      await binding.runJob(
        normal,
        [
          {
            type: 'text',
            input: 'first',
            cacheKey: firstPath,
            baseCacheKey: basePath,
            generationParams: {}
          }
        ],
        false
      )
      await eventually(() => binding.activeJobs(normal) === 0)
      t.ok(normal.engine.module.baseHydrated.has(basePath), `base hydrated ${iteration + 1}`)
      t.is(baseFile.createWritableCount, 0, `base never persisted ${iteration + 1}`)
      await binding.runJob(
        normal,
        [{ type: 'text', input: 'second', cacheKey: secondPath, generationParams: {} }],
        false
      )
      await eventually(() => binding.activeJobs(normal) === 0)
      const firstFile = directory.children.get('first.bin')
      t.ok(firstFile?.bytes.byteLength > 0, `previous key persisted on switch ${iteration + 1}`)
      await binding.destroyInstance(normal)
      const secondFile = directory.children.get('second.bin')
      t.ok(secondFile?.bytes.byteLength > 0, `active key flushed before unload ${iteration + 1}`)
      t.is(baseFile.createWritableCount, 0, `base untouched on unload ${iteration + 1}`)

      const ephemeral = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(ephemeral)
      await binding.runJob(
        ephemeral,
        [
          {
            type: 'text',
            input: 'ephemeral',
            cacheKey: ephemeralPath,
            ephemeral: true,
            generationParams: {}
          }
        ],
        false
      )
      await eventually(() => binding.activeJobs(ephemeral) === 0)
      await binding.destroyInstance(ephemeral)
      t.is(ephemeralFile.createWritableCount, 0, `ephemeral never auto-persisted ${iteration + 1}`)

      const explicit = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(explicit)
      await binding.runJob(
        explicit,
        [
          {
            type: 'text',
            input: 'explicit',
            cacheKey: explicitPath,
            ephemeral: true,
            generationParams: {}
          }
        ],
        false
      )
      await eventually(() => binding.activeJobs(explicit) === 0)
      t.is(
        explicitFile.createWritableCount,
        0,
        `explicit path initially memory-only ${iteration + 1}`
      )
      explicitFile.failWrite = null
      await binding.saveCache(explicit, explicitPath)
      t.ok(explicitFile.createWritableCount > 0, `explicit save persists ${iteration + 1}`)
      await binding.destroyInstance(explicit)
    }
  } finally {
    opfs.restore()
  }
})

function destroyPersistenceEngine() {
  return {
    FS: memoryFs(),
    destroyCalls: 0,
    failFlush: false,
    lastError: '{}',
    ccall(name) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_flush_caches' && this.failFlush) {
        this.failFlush = false
        this.lastError = JSON.stringify({ code: 'InvalidArgument', error: 'flush failed' })
        return -1
      }
      if (name === 'qvac_web_destroy') this.destroyCalls++
      if (name === 'qvac_web_result') return this.lastError
      return 0
    }
  }
}

test('browser unload retries when the native cache flush fails 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(destroyPersistenceEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/native-flush-${iteration}/state.bin`
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      const destroyCallsBefore = module.destroyCalls
      module.FS.set(path, Uint8Array.of(6, iteration))
      module.failFlush = true
      handle.files.cachePaths.add(path)

      await t.exception.all(
        () => binding.destroyInstance(handle),
        /flush failed/,
        `native flush failure surfaced ${iteration + 1}`
      )
      t.is(module.destroyCalls, destroyCallsBefore, `native retained ${iteration + 1}`)
      t.ok(handle.engine, `engine retained ${iteration + 1}`)

      await binding.destroyInstance(handle)
      t.is(module.destroyCalls, destroyCallsBefore + 1, `destroyed after retry ${iteration + 1}`)
      const directory = await opfsDirectory(root, `/native-flush-${iteration}`, false)
      t.alike(
        directory.children.get('state.bin').bytes,
        Uint8Array.of(6, iteration),
        `materialized cache persisted ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

function rolledBackKeyEngine(options) {
  return {
    FS: memoryFs(),
    destroyCalls: 0,
    lastError: '{}',
    ccall(name, _result, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_run') {
        // A first request cancelled during prompt evaluation ends without
        // committing state, so native saveCache finds nothing for the key.
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return Promise.resolve(0)
      }
      if (name === 'qvac_web_save_cache') {
        this.lastError = JSON.stringify({
          code: '[ LLM :: InvalidArgument ]',
          error: `saveCache: no conversation is cached under '${args[1]}'`
        })
        return -1
      }
      if (name === 'qvac_web_destroy') this.destroyCalls++
      if (name === 'qvac_web_result') return this.lastError
      return 0
    }
  }
}

test('unload skips a cache key whose first request committed nothing 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  let engine
  binding._setEngineFactoryForTest((options) => (engine = rolledBackKeyEngine(options)))
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const key = `/rolled-back-${iteration}/a.bin`
      await binding.runJob(handle, [{ role: 'user', content: 'hi', cacheKey: key }])
      await eventually(() => handle.files.cachePaths.has(key))
      t.ok(handle.files.cachePaths.has(key), `key tracked ${iteration + 1}`)

      const destroys = engine.destroyCalls
      await binding.destroyInstance(handle)
      t.is(engine.destroyCalls, destroys + 1, `native instance destroyed ${iteration + 1}`)
      t.is(handle.native, 0, `handle released ${iteration + 1}`)
      t.is(
        await opfsDirectory(root, `rolled-back-${iteration}`, false).catch(() => null),
        null,
        `no cache file written ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('discard drops runtime cache state but preserves its durable file 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      for (let iteration = 0; iteration < 20; iteration++) {
        const directoryPath = `/discard-${cooperative ? 'cooperative' : 'legacy'}-${iteration}`
        const path = `${directoryPath}/state.bin`
        await opfsWrite(root, path, Uint8Array.of(1, iteration))
        const directory = await opfsDirectory(root, directoryPath, false)
        const handle = binding.createInstance(
          {},
          { path: '', config: { parallel: cooperative ? '2' : '1' } },
          () => {}
        )
        await binding.activate(handle)
        const module = handle.engine.module
        const discardCallsBefore = module.discardCalls
        module.FS.set(path, Uint8Array.of(2, iteration))
        // As a run that wrote the key records it.
        handle.files.cachePaths.add(path)
        handle.engine.files.hydratedPaths.add(path)
        await binding.discardCache(handle, path)
        t.is(
          module.discardCalls,
          discardCallsBefore + 1,
          `native discarded ${cooperative} ${iteration + 1}`
        )
        t.is(
          handle.files.cachePaths.size,
          1,
          `unload still copies it ${cooperative} ${iteration + 1}`
        )
        t.ok(
          handle.engine.files.hydratedPaths.has(path),
          `memory copy still current ${cooperative} ${iteration + 1}`
        )
        t.alike(
          module.FS.bytes(path),
          Uint8Array.of(2, iteration),
          `memory copy kept, as natively ${cooperative} ${iteration + 1}`
        )
        t.alike(
          directory.children.get('state.bin').bytes,
          Uint8Array.of(1, iteration),
          `durable cache preserved ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
        t.alike(
          directory.children.get('state.bin').bytes,
          Uint8Array.of(2, iteration),
          `unload copies the kept file, as the native disk keeps it ${iteration + 1}`
        )

        const reloaded = binding.createInstance(
          {},
          { path: '', config: { parallel: cooperative ? '2' : '1' } },
          () => {}
        )
        await binding.activate(reloaded)
        await binding.runJob(
          reloaded,
          [
            {
              type: 'text',
              input: 'reload',
              baseCacheKey: path,
              generationParams: {}
            }
          ],
          false
        )
        await eventually(() => binding.activeJobs(reloaded) === 0)
        t.alike(
          reloaded.engine.module.FS.bytes(path),
          Uint8Array.of(2, iteration),
          `reload reads it from OPFS ${cooperative} ${iteration + 1}`
        )
        await binding.destroyInstance(reloaded)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('discard of a directory key leaves its contents, as natively 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      for (let iteration = 0; iteration < 20; iteration++) {
        const path = `/discard-directory-${cooperative ? 'cooperative' : 'legacy'}-${iteration}`
        const sentinel = `${path}/sentinel.bin`
        await opfsWrite(root, sentinel, Uint8Array.of(1, iteration))
        const directory = await opfsDirectory(root, path, false)
        const handle = binding.createInstance(
          {},
          { path: '', config: { parallel: cooperative ? '2' : '1' } },
          () => {}
        )
        await binding.activate(handle)
        const module = handle.engine.module
        module.FS.set(sentinel, Uint8Array.of(2, iteration))
        await binding.discardCache(handle, path)
        t.is(handle.files.cachePaths.size, 0, `not tracked ${cooperative} ${iteration + 1}`)
        t.alike(
          directory.children.get('sentinel.bin').bytes,
          Uint8Array.of(1, iteration),
          `durable sentinel preserved ${cooperative} ${iteration + 1}`
        )
        t.alike(
          module.FS.bytes(sentinel),
          Uint8Array.of(2, iteration),
          `MEMFS sentinel preserved ${cooperative} ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('unload retries every cache path after the first persistence failure 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const firstPath = `/retry-cache-${iteration}/first.bin`
      const secondPath = `/retry-cache-${iteration}/second.bin`
      await opfsWrite(root, firstPath, Uint8Array.of(0))
      await opfsWrite(root, secondPath, Uint8Array.of(0))
      const directory = await opfsDirectory(root, `/retry-cache-${iteration}`, false)
      const firstFile = directory.children.get('first.bin')
      const secondFile = directory.children.get('second.bin')
      firstFile.failWrite = fsError('QuotaExceededError')
      const events = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => events.push({ event, error })
      )
      await binding.activate(handle)
      const callsBefore = handle.engine.module.runCalls
      await binding.runJob(
        handle,
        [
          { type: 'text', input: 'first', cacheKey: firstPath, generationParams: {} },
          { type: 'text', input: 'second', cacheKey: secondPath, generationParams: {} }
        ],
        false
      )
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(events.at(-1).event, 'Error', `persistence error surfaced ${iteration + 1}`)
      t.alike(secondFile.bytes, Uint8Array.of(0), `later path initially pending ${iteration + 1}`)

      firstFile.failWrite = null
      await binding.destroyInstance(handle)
      const expected = Uint8Array.of(callsBefore + 1)
      t.alike(firstFile.bytes, expected, `first path retried ${iteration + 1}`)
      t.alike(secondFile.bytes, expected, `later path retried ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('unsafe cache paths never dispatch, mutate MEMFS, or poison unload 20x', async (t) => {
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  for (let iteration = 0; iteration < 20; iteration++) {
    const events = []
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      (_owner, event, _data, error) => events.push({ event, error })
    )
    await binding.activate(handle)
    const module = handle.engine.module
    const callsBefore = module.runCalls
    module.FS.set('/sentinel.bin', Uint8Array.of(9, iteration))
    for (const unsafe of [
      `/unsafe-cache-${iteration}/../sentinel.bin`,
      `/unsafe-cache-${iteration}/..\0suffix/sentinel.bin`
    ]) {
      await t.exception.all(
        () =>
          binding.runJob(
            handle,
            [{ type: 'text', input: 'unsafe', cacheKey: unsafe, generationParams: {} }],
            false
          ),
        /Invalid OPFS path/,
        `unsafe cache rejected ${iteration + 1}`
      )
      t.is(binding.activeJobs(handle), 0, `unsafe cache not admitted ${iteration + 1}`)
      t.is(module.runCalls, callsBefore, `native call not dispatched ${iteration + 1}`)
      t.alike(
        module.FS.bytes('/sentinel.bin'),
        Uint8Array.of(9, iteration),
        `sentinel untouched ${iteration + 1}`
      )
    }
    t.is(events.length, 0, `no callback emitted ${iteration + 1}`)
    await binding.destroyInstance(handle)
    t.pass(`unload succeeds ${iteration + 1}`)
  }
})

test('unload retries finetune output persistence before destroying native state 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const output = `/retry-finetune-${iteration}`
      const adapter = `${output}/adapter.gguf`
      await opfsWrite(root, adapter, Uint8Array.of(0))
      const directory = await opfsDirectory(root, output, false)
      const destination = directory.children.get('adapter.gguf')
      destination.failWrite = fsError('QuotaExceededError')
      const events = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => events.push({ event, error })
      )
      await binding.activate(handle)
      const module = handle.engine.module
      const destroyCallsBefore = module.destroyCalls
      const finetuneCallsBefore = module.finetuneCalls
      await binding.finetune(handle, {
        trainDatasetDir: `/retry-finetune-train-${iteration}.jsonl`,
        outputParametersDir: output,
        checkpointSaveDir: `/retry-finetune-checkpoints-${iteration}`
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(events.at(-1).event, 'Error', `finetune persistence failed ${iteration + 1}`)

      destination.failWrite = null
      await binding.destroyInstance(handle)
      t.alike(
        destination.bytes,
        Uint8Array.of(finetuneCallsBefore + 1),
        `finetune output retried ${iteration + 1}`
      )
      t.is(module.destroyCalls, destroyCallsBefore + 1, `destroyed once ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('unload fails while a pending finetune output is missing from memory 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const output = `/missing-finetune-${iteration}`
      const adapter = `${output}/adapter.gguf`
      await opfsWrite(root, adapter, Uint8Array.of(0))
      const directory = await opfsDirectory(root, output, false)
      const destination = directory.children.get('adapter.gguf')
      destination.failWrite = fsError('QuotaExceededError')
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      await binding.finetune(handle, {
        trainDatasetDir: `/missing-finetune-train-${iteration}.jsonl`,
        outputParametersDir: output,
        checkpointSaveDir: `/missing-finetune-checkpoints-${iteration}`
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      destination.failWrite = null
      const bytes = module.FS.bytes(adapter)
      module.FS.unlink(adapter)
      module.FS.rmdir(output)
      await t.exception(
        () => binding.destroyInstance(handle),
        /Pending finetune output is unavailable/,
        `unload reports it ${iteration + 1}`
      )
      module.FS.set(adapter, bytes)
      await binding.destroyInstance(handle)
      t.alike(destination.bytes, bytes, `the retry copies it ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser terminal persistence owns shared MEMFS across handles 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      for (let iteration = 0; iteration < 20; iteration++) {
        const cacheKey = `/ordered-${cooperative ? 'cooperative' : 'legacy'}-${iteration}/cache.bin`
        await opfsWrite(root, cacheKey, Uint8Array.of(0))
        const directory = await opfsDirectory(
          root,
          `/ordered-${cooperative ? 'cooperative' : 'legacy'}-${iteration}`,
          false
        )
        const destination = directory.children.get('cache.bin')
        const gate = deferred()
        destination.writeGate = gate.promise
        const config = { parallel: cooperative ? '2' : '1' }
        const first = binding.createInstance({}, { path: '', projectionPath: '', config }, () => {})
        const second = binding.createInstance(
          {},
          { path: '', projectionPath: '', config },
          () => {}
        )
        await binding.activate(first)
        await binding.activate(second)
        const module = first.engine.module
        const runCallsBefore = module.runCalls

        await binding.runJob(
          first,
          [{ type: 'text', input: '[]', cacheKey, generationParams: {} }],
          false
        )
        await eventually(() => destination.activeWritables === 1)
        let admitted = false
        const secondAdmission = binding
          .runJob(second, [{ type: 'text', input: '[]', cacheKey, generationParams: {} }], false)
          .then((value) => {
            admitted = true
            return value
          })
        await new Promise((resolve) => setTimeout(resolve, 0))
        t.is(
          module.runCalls,
          runCallsBefore + 1,
          `next native call blocked ${cooperative} ${iteration + 1}`
        )
        t.is(admitted, false, `next admission queued ${cooperative} ${iteration + 1}`)

        destination.writeGate = null
        gate.resolve()
        await secondAdmission
        await eventually(() => binding.activeJobs(first) === 0 && binding.activeJobs(second) === 0)
        t.is(
          module.runCalls,
          runCallsBefore + 2,
          `both native calls completed ${cooperative} ${iteration + 1}`
        )
        t.alike(
          destination.bytes,
          Uint8Array.of(runCallsBefore + 2),
          `final bytes are not mixed ${iteration + 1}`
        )
        await binding.destroyInstance(first)
        await binding.destroyInstance(second)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser finetune stays exclusive through final persistence 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const output = `/ordered-finetune-${iteration}`
      const adapter = `${output}/adapter.gguf`
      await opfsWrite(root, adapter, Uint8Array.of(0))
      const directory = await opfsDirectory(root, output, false)
      const destination = directory.children.get('adapter.gguf')
      const gate = deferred()
      destination.writeGate = gate.promise
      const first = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      const second = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(first)
      await binding.activate(second)
      const module = first.engine.module
      const finetuneCallsBefore = module.finetuneCalls
      const params = {
        trainDatasetDir: `/ordered-train-${iteration}.jsonl`,
        outputParametersDir: output,
        checkpointSaveDir: `/ordered-checkpoints-${iteration}`
      }
      const firstId = await binding.finetune(first, params)
      await eventually(() => destination.activeWritables === 1)
      await t.exception.all(
        () => binding.runJob(first, [{ type: 'text', input: '[]', generationParams: {} }]),
        /already set or being processed/,
        `run remains exclusive ${iteration + 1}`
      )
      t.is(await binding.finetune(first, params), false, `second finetune blocked ${iteration + 1}`)

      const secondId = await binding.finetune(second, params)
      await new Promise((resolve) => setTimeout(resolve, 0))
      t.is(
        module.finetuneCalls,
        finetuneCallsBefore + 1,
        `cross-handle native call blocked ${iteration + 1}`
      )
      destination.writeGate = null
      gate.resolve()
      await binding.cancelJob(first, firstId, 1)
      await binding.cancelJob(second, secondId, 1)
      t.is(
        module.finetuneCalls,
        finetuneCallsBefore + 2,
        `cross-handle finetune completed ${iteration + 1}`
      )

      const nextId = await binding.finetune(first, params)
      t.ok(Number.isInteger(nextId), `finetune admitted after persistence ${iteration + 1}`)
      await binding.cancelJob(first, nextId, 1)
      t.alike(
        destination.bytes,
        Uint8Array.of(finetuneCallsBefore + 3),
        `final adapter bytes ${iteration + 1}`
      )
      await binding.destroyInstance(first)
      await binding.destroyInstance(second)
    }
  } finally {
    opfs.restore()
  }
})

test('browser unload retries persistence before destroying native state 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(destroyPersistenceEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/unload-cache-${iteration}/state.bin`
      await opfsWrite(root, path, Uint8Array.of(1, iteration))
      const directory = await opfsDirectory(root, `unload-cache-${iteration}`, false)
      const destination = directory.children.get('state.bin')
      destination.failWrite = fsError('QuotaExceededError')

      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      const destroyCallsBefore = module.destroyCalls
      module.FS.set(path, Uint8Array.of(2, iteration))
      handle.files.cachePaths.add(path)

      let failure = null
      try {
        await binding.destroyInstance(handle)
      } catch (error) {
        failure = error
      }
      t.is(failure && failure.name, 'QuotaExceededError', `failure surfaced ${iteration + 1}`)
      t.is(module.destroyCalls, destroyCallsBefore, `native retained before retry ${iteration + 1}`)
      t.is(handle.native, 1, `native id retained before retry ${iteration + 1}`)
      t.ok(handle.engine, `engine retained before retry ${iteration + 1}`)
      const other = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(other)
      t.is(other.engine.module, module, `engine kept for the retry ${iteration + 1}`)

      destination.failWrite = null
      await binding.destroyInstance(handle)
      t.is(
        module.destroyCalls,
        destroyCallsBefore + 1,
        `native destroyed exactly once ${iteration + 1}`
      )
      t.is(handle.native, 0, `native id cleared ${iteration + 1}`)
      t.is(handle.engine, null, `engine released ${iteration + 1}`)
      t.alike(destination.bytes, Uint8Array.of(2, iteration), `cache persisted ${iteration + 1}`)
      await binding.destroyInstance(other)
      t.ok(await nextEngineIsFresh(module), `engine released after the retry ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser finetune admission, pause, cancel, and terminal ordering hold 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(finetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const events = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, data, error, id) => events.push({ event, data, error, id })
      )
      await binding.activate(handle)
      const id = await binding.finetune(handle, {
        trainDatasetDir: `/train-${iteration}.jsonl`,
        outputParametersDir: `/output-${iteration}`,
        checkpointSaveDir: `/checkpoints-${iteration}`
      })
      await t.exception.all(
        () => binding.runJob(handle, [{ type: 'text', input: '[]', generationParams: {} }]),
        /already set or being processed/,
        `exclusive admission ${iteration + 1}`
      )

      const pause = iteration % 2 === 0
      await binding.cancelJob(handle, id, pause ? 1 : 0)
      t.is(binding.activeJobs(handle), 0, `active jobs cleared ${iteration + 1}`)
      t.is(events[0].event, 'FinetuneProgress', `progress precedes terminal ${iteration + 1}`)
      await opfsWrite(
        root,
        `/checkpoints-${iteration}/pause_checkpoint_step_1/state.bin`,
        Uint8Array.of(iteration)
      )
      if (pause) {
        t.alike(
          events.slice(1).map(({ event }) => event),
          ['JobEnded', 'JobEnded'],
          `pause terminal order ${iteration + 1}`
        )
        t.is(events[1].data.status, 'PAUSED', `pause status ${iteration + 1}`)
        await binding.destroyInstance(handle)
        const checkpoints = await opfsDirectory(root, `/checkpoints-${iteration}`, false)
        t.ok(
          checkpoints.children.get('pause_checkpoint_step_1'),
          `unload preserves pause checkpoint ${iteration + 1}`
        )
      } else {
        t.alike(
          events.slice(1).map(({ event }) => event),
          ['JobEnded', 'JobEnded'],
          `cancel terminal order ${iteration + 1}`
        )
        t.is(events[1].data.status, 'PAUSED', `cancel resolves paused ${iteration + 1}`)
        handle.engine.module.FS.set(
          `/checkpoints-${iteration}/pause_checkpoint_step_1/state.bin`,
          Uint8Array.of(iteration)
        )
        await binding.cancel(handle, 0)
        const checkpoints = await opfsDirectory(root, `/checkpoints-${iteration}`, false)
        t.absent(
          checkpoints.children.get('pause_checkpoint_step_1'),
          `explicit cancel removes pause checkpoint ${iteration + 1}`
        )
        t.is(
          handle.engine.module.FS.exists(
            `/checkpoints-${iteration}/pause_checkpoint_step_1/state.bin`
          ),
          false,
          `explicit cancel removes memory checkpoint ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('browser finetune rejects a queued single-request admission 20x', async (t) => {
  binding._setEngineFactoryForTest(finetuneEngine)
  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    const admission = binding.runJob(handle, [{ type: 'text', input: '[]', generationParams: {} }])
    t.is(
      await binding.finetune(handle, {
        trainDatasetDir: `/queued-train-${iteration}.txt`,
        outputParametersDir: `/queued-output-${iteration}`
      }),
      false,
      `queued admission blocks finetuning ${iteration + 1}`
    )
    const { id } = await admission
    await binding.cancelJob(handle, id)
    await binding.destroyInstance(handle)
  }
})

test('completed browser finetune removes stale pause checkpoints but keeps periodic ones 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointSaveDir = `/completed-checkpoints-${iteration}`
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const id = await binding.finetune(handle, {
        trainDatasetDir: `/completed-train-${iteration}.txt`,
        outputParametersDir: `/completed-output-${iteration}`,
        checkpointSaveDir
      })
      await binding.cancelJob(handle, id, 1)
      const checkpoints = await opfsDirectory(root, checkpointSaveDir, false)
      t.absent(
        checkpoints.children.get('pause_checkpoint_step_1'),
        `completed pause checkpoint removed ${iteration + 1}`
      )
      t.ok(
        checkpoints.children.get('checkpoint_step_2'),
        `completed periodic checkpoint kept ${iteration + 1}`
      )
      t.alike(
        handle.engine.module.persistedPaths.slice(-1),
        [`${checkpointSaveDir}/checkpoint_step_2`],
        `periodic callback persists exact step ${iteration + 1}`
      )
      t.ok(
        checkpoints.children.get('checkpoint_step_2').children.get(CHECKPOINT_COMPLETE_FILE),
        `periodic checkpoint marked complete ${iteration + 1}`
      )
      t.is(
        handle.engine.module.FS.exists(`${checkpointSaveDir}/pause_checkpoint_step_1`),
        false,
        `completed memory pause checkpoint absent ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('a failed cooperative step leaves a queued finetune to finish once 20x', async (t) => {
  const root = new DirectoryHandle()
  const environment = installNavigator({
    storage: { getDirectory: () => new Promise((r) => setTimeout(() => r(root), 3)) }
  })
  let overlaps = 0
  let handleRef = null
  binding._setEngineFactoryForTest((options) => {
    const ops = new Map()
    const module = {
      FS: memoryFs(),
      finetuneCalls: 0,
      ccall(name, _returnType, _types, args) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_cache_request') {
          ops.set(args[1], { path: args[2], complete: false })
          return 0
        }
        if (name === 'qvac_web_step') {
          let completed = false
          for (const op of ops.values()) {
            if (op.complete) continue
            op.complete = true
            module.FS.set(op.path, Uint8Array.of(1))
            completed = true
          }
          return new Promise((resolve) =>
            setTimeout(() => {
              if (!completed) {
                if (handleRef && handleRef.finetuneJobId !== null) overlaps++
                resolve(-1)
              } else resolve(0)
            }, 15)
          )
        }
        if (name === 'qvac_web_cache_poll') {
          const op = ops.get(args[1])
          if (!op?.complete) return 1
          ops.delete(args[1])
          return 0
        }
        if (name === 'qvac_web_active_slots') return 0
        if (name === 'qvac_web_finetune') {
          const params = JSON.parse(args[2])
          module.finetuneCalls++
          module.FS.set(`${params.outputParametersDir}/adapter.gguf`, Uint8Array.of(9))
          options.qvacEmit(
            args[0],
            args[1],
            'JobEnded',
            JSON.stringify({ op: 'finetune', status: 'COMPLETED' })
          )
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        }
        if (name === 'qvac_web_result') return JSON.stringify({ error: 'step failed' })
        return 0
      }
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const events = []
      const handle = binding.createInstance(
        {},
        { path: '', config: { parallel: 2 } },
        (_owner, type, _data, error) => events.push([type, error?.message])
      )
      handleRef = handle
      await binding.activate(handle)
      const base = `/ft-${iteration}`
      await opfsWrite(root, `${base}/train.jsonl`, Uint8Array.of(1))
      const save = binding.saveCache(handle, `${base}/saved.bin`)
      const finetune = binding.finetune(handle, {
        trainDatasetDir: `${base}/train.jsonl`,
        outputParametersDir: `${base}/output`,
        checkpointSaveDir: `${base}/checkpoints`
      })
      await save
      t.ok(await finetune, 'admitted')
      await eventually(() => binding.activeJobs(handle) === 0)
      await new Promise((r) => setTimeout(r, 50))
      t.alike(
        events.map((e) => e[0]),
        ['JobEnded', 'JobEnded'],
        `finetune terminals ${iteration} ${JSON.stringify(events)}`
      )
      t.is(handle.engine.module.finetuneCalls, 1, 'finetune ran once')
      await binding.destroyInstance(handle)
    }
    t.ok(overlaps > 0, 'a step failed while the finetune was live')
  } finally {
    environment.restore()
  }
})

// Replaces globalThis.navigator (removes it for undefined) until restore().
function installNavigator(value) {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  if (value === undefined) delete globalThis.navigator
  else Object.defineProperty(globalThis, 'navigator', { configurable: true, value })
  return {
    restore() {
      if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
      else delete globalThis.navigator
    }
  }
}

function installOpfsRoot() {
  const root = new DirectoryHandle()
  const environment = installNavigator({
    storage: { getDirectory: () => Promise.resolve(root) }
  })
  return { root, restore: environment.restore }
}

test('a failed write for another cache key fails only its own requests 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/isolated-cache-${iteration}/key.bin`
      const events = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => events.push({ event, error })
      )
      await binding.activate(handle)
      const module = handle.engine.module
      async function run(input, key) {
        const prompt = { type: 'text', input, generationParams: {} }
        if (key) prompt.cacheKey = key
        const start = events.length
        await binding.runJob(handle, [prompt], false)
        await eventually(() => binding.activeJobs(handle) === 0)
        return events.slice(start).filter(({ event }) => event === 'Error')
      }

      t.alike(await run('keyed', cacheKey), [], `keyed run persists ${iteration + 1}`)
      const directory = await opfsDirectory(opfs.root, `/isolated-cache-${iteration}`, false)
      const file = directory.children.get('key.bin')
      file.failWrite = fsError('QuotaExceededError')
      const failed = await run('keyed again', cacheKey)
      t.is(failed.length, 1, `own key failure reported ${iteration + 1}`)
      t.is(failed[0]?.error?.name, 'QuotaExceededError', `own key error ${iteration + 1}`)
      const pending = Uint8Array.of(module.runCalls)
      const warnings = []
      binding.setLogger((priority, message) => {
        if (priority === 1) warnings.push(message)
      })
      try {
        for (let unkeyed = 0; unkeyed < 2; unkeyed++) {
          t.alike(await run('unkeyed', null), [], `unkeyed run ${unkeyed} ${iteration + 1}`)
        }
      } finally {
        binding.releaseLogger()
      }
      t.ok(
        warnings.length > 0 && warnings.every((message) => message.includes(cacheKey)),
        `retried write is logged ${iteration + 1}`
      )

      await t.exception.all(
        () => binding.destroyInstance(handle),
        /QuotaExceededError/,
        `unload reports the pending key ${iteration + 1}`
      )
      file.failWrite = null
      await binding.destroyInstance(handle)
      t.alike(file.bytes, pending, `pending key persisted ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('a failed request keeps its own error when its cache write also fails 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_run' && JSON.parse(args[2])[0].input === 'boom') {
        module.runCalls++
        module.FS.set(JSON.parse(args[2])[0].cacheKey, Uint8Array.of(module.runCalls))
        module.result = JSON.stringify({ code: 'INVALID_ARGUMENT', error: 'engine boom' })
        options.qvacEmit(args[0], args[1], 'Error', module.result)
        return -1
      }
      if (name === 'qvac_web_result') return module.result
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directoryPath = `/failed-own-write-${iteration}`
      const cacheKey = `${directoryPath}/key.bin`
      const errors = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      async function run(input) {
        await binding.runJob(handle, [{ type: 'text', input, cacheKey, generationParams: {} }])
        await eventually(() => binding.activeJobs(handle) === 0)
      }
      await run('keyed')
      const file = (await opfsDirectory(opfs.root, directoryPath, false)).children.get('key.bin')
      file.failWrite = fsError('QuotaExceededError')
      const warnings = []
      binding.setLogger((priority, message) => {
        if (priority === 1) warnings.push(message)
      })
      try {
        await run('boom')
      } finally {
        binding.releaseLogger()
      }
      const written = Uint8Array.of(handle.engine.module.runCalls)
      t.is(errors.length, 1, `one error ${iteration + 1}`)
      t.ok(/engine boom/.test(errors[0]?.message), `engine error kept ${iteration + 1}`)
      t.ok(
        warnings.some((message) => message.includes(cacheKey)),
        `failed write logged ${iteration + 1}`
      )
      await t.exception.all(
        () => binding.destroyInstance(handle),
        /QuotaExceededError/,
        `unload reports the write ${iteration + 1}`
      )
      file.failWrite = null
      await binding.destroyInstance(handle)
      t.alike(file.bytes, written, `failed request's write persisted ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('a failed finetune keeps its own error when its output write also fails 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_finetune') {
        module.finetuneCalls++
        module.FS.set(
          `${JSON.parse(args[2]).outputParametersDir}/adapter.gguf`,
          Uint8Array.of(module.finetuneCalls)
        )
        module.result = JSON.stringify({ code: 'INVALID_ARGUMENT', error: 'finetune boom' })
        options.qvacEmit(args[0], args[1], 'Error', module.result)
        return -1
      }
      if (name === 'qvac_web_result') return module.result
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const output = `/failed-finetune-${iteration}`
      await opfsWrite(opfs.root, `${output}/adapter.gguf`, Uint8Array.of(0))
      const file = (await opfsDirectory(opfs.root, output, false)).children.get('adapter.gguf')
      file.failWrite = fsError('QuotaExceededError')
      const errors = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      const warnings = []
      binding.setLogger((priority, message) => {
        if (priority === 1) warnings.push(message)
      })
      try {
        await binding.finetune(handle, {
          trainDatasetDir: '/failed-finetune-train.jsonl',
          outputParametersDir: output,
          checkpointSaveDir: `/failed-finetune-checkpoints-${iteration}`
        })
        await eventually(() => binding.activeJobs(handle) === 0)
      } finally {
        binding.releaseLogger()
      }
      const written = Uint8Array.of(handle.engine.module.finetuneCalls)
      t.is(errors.length, 1, `one error ${iteration + 1}`)
      t.ok(/finetune boom/.test(errors[0]?.message), `finetune error kept ${iteration + 1}`)
      t.ok(
        warnings.some((message) => message.includes(output)),
        `failed write logged ${iteration + 1}`
      )
      await t.exception.all(
        () => binding.destroyInstance(handle),
        /QuotaExceededError/,
        `unload reports the write ${iteration + 1}`
      )
      file.failWrite = null
      await binding.destroyInstance(handle)
      t.alike(file.bytes, written, `failed finetune's output persisted ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

// The last unload releases the engine, so the next load gets a fresh one.
async function nextEngineIsFresh(module) {
  const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
  await binding.activate(handle).catch(() => {})
  const fresh = handle.engine.module !== module
  await binding.destroyInstance(handle)
  return fresh
}

test('a fatal engine error while preparing a cache save or unload flush retires the engine 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let run = 0; run < 40; run++) {
      const iteration = run >> 1
      const cooperative = run % 2 === 1
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      const label = `${cooperative} ${iteration + 1}`
      const config = { parallel: cooperative ? 2 : 1 }
      const saver = binding.createInstance({}, { path: '', projectionPath: '', config }, () => {})
      await binding.activate(saver)
      const module = saver.engine.module
      const mkdirTree = module.FS.mkdirTree
      const failDirectory = `/fatal-save-${label.replace(' ', '-')}`
      module.FS.mkdirTree = (path) => {
        if (path === failDirectory) throw new WebAssembly.RuntimeError('aborted')
        return mkdirTree(path)
      }
      await t.exception(
        () => binding.saveCache(saver, `${failDirectory}/conv.bin`),
        /aborted/,
        `save reports the abort ${label}`
      )
      t.ok(saver.failure, `save retires the engine ${label}`)
      await binding.destroyInstance(saver)
      t.ok(await nextEngineIsFresh(module), `next load after save is fresh ${label}`)

      const unloader = binding.createInstance(
        {},
        { path: '', projectionPath: '', config },
        () => {}
      )
      await binding.activate(unloader)
      const unloadModule = unloader.engine.module
      const unloadMkdirTree = unloadModule.FS.mkdirTree
      const unloadDirectory = `/fatal-unload-${label.replace(' ', '-')}`
      unloadModule.FS.mkdirTree = (path) => {
        if (path === unloadDirectory) throw new WebAssembly.RuntimeError('aborted')
        return unloadMkdirTree(path)
      }
      unloader.files.cachePaths.add(`${unloadDirectory}/conv.bin`)
      const unloadError = await binding.destroyInstance(unloader).then(
        () => null,
        (error) => error
      )
      t.is(unloadError, null, `unload completes ${label}`)
      t.ok(unloader.failure, `unload flush retires the engine ${label}`)
      t.ok(await nextEngineIsFresh(unloadModule), `next load after unload is fresh ${label}`)
    }
  } finally {
    opfs.restore()
  }
})

test('the last unload releases the engine and the next load restores caches from OPFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    let previous = null
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/memory-release/key-${iteration}.bin`
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      if (previous) {
        t.not(module, previous.module, `fresh engine ${iteration + 1}`)
        t.absent(module.FS.exists(previous.cacheKey), `starts empty ${iteration + 1}`)
        await binding.runJob(handle, [
          { type: 'text', input: 'hi', baseCacheKey: previous.cacheKey, generationParams: {} }
        ])
        await eventually(() => binding.activeJobs(handle) === 0)
        t.alike(
          module.FS.bytes(previous.cacheKey),
          previous.bytes,
          `restored from OPFS ${iteration + 1}`
        )
      }
      await binding.runJob(handle, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      const bytes = module.FS.bytes(cacheKey)
      await binding.destroyInstance(handle)
      t.is(handle.engine, null, `released ${iteration + 1}`)
      previous = { module, cacheKey, bytes }
    }
  } finally {
    opfs.restore()
  }
})

test('unload keeps the engine and its files while another model is loaded 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/memory-shared/key-${iteration}.bin`
      const first = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      const second = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(first)
      await binding.activate(second)
      const module = first.engine.module
      t.is(second.engine.module, module, `one engine ${iteration + 1}`)
      for (const handle of [first, second]) {
        await binding.runJob(
          handle,
          [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }],
          false
        )
        await eventually(() => binding.activeJobs(handle) === 0)
      }
      await binding.destroyInstance(first)
      t.ok(module.FS.exists(cacheKey), `kept for the loaded model ${iteration + 1}`)
      await binding.destroyInstance(second)
      t.ok(await nextEngineIsFresh(module), `released with the last model ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test("unload keeps another loaded model's snapshot directory 20x", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/ckpt-${iteration}`
      for (const [index, [key, value, directory]] of [
        ['cache_checkpoint_dir', base, base],
        ['cache-checkpoint-dir', base, base],
        ['cache_checkpoint_dir', `.${base}`, base],
        ['cache_checkpoint_dir', `./other/..${base}/.`, base],
        ['cache_checkpoint_dir', base.slice(1), base],
        ['cache_checkpoint_dir', 1000 + iteration, `/${1000 + iteration}`],
        ['cache_checkpoint_dir', null, '/null'],
        ['cache_checkpoint_dir', '.', '']
      ].entries()) {
        const snapshotOwner = binding.createInstance(
          {},
          {
            path: '',
            projectionPath: '',
            config: { cache_checkpoint_storage: 'disk', [key]: value }
          },
          () => {}
        )
        const other = binding.createInstance(
          {},
          { path: '', projectionPath: '', config: {} },
          () => {}
        )
        await binding.activate(snapshotOwner)
        await binding.activate(other)
        const module = other.engine.module
        const snapshots = `${directory}/${snapshotStoreName(iteration)}`
        const snapshot = `${snapshots}/seq-0.bin`
        module.FS.set(snapshot, Uint8Array.of(1))
        await t.exception.all(
          () =>
            binding.finetune(other, {
              trainDatasetDir: `/ckpt-train-${index}-${iteration}.jsonl`,
              outputParametersDir: `${snapshots}/adapter`
            }),
          /is inside a model's snapshot folder/,
          `${key} ${value} output into the snapshot folder is refused ${iteration + 1}`
        )
        // The other model writes its finetune output to the snapshot base or
        // beside the snapshot folder.
        const output = directory === '' ? `/root-output-${iteration}` : directory
        await binding.finetune(other, {
          trainDatasetDir: `/ckpt-train-${index}-${iteration}.jsonl`,
          outputParametersDir: iteration % 2 === 0 ? output : `${output}/adapter`
        })
        await eventually(() => binding.activeJobs(other) === 0)
        await binding.destroyInstance(other)
        t.ok(module.FS.exists(snapshot), `${key} ${value} snapshot kept ${iteration + 1}`)
        t.absent(
          opfsHasName(opfs.root, 'qvac_llamacpp_'),
          `${key} ${value} snapshot stays out of OPFS ${iteration + 1}`
        )
        await binding.destroyInstance(snapshotOwner)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('a finetune output retried at unload leaves snapshots out of OPFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directory = `/retry-snapshots-${iteration}`
      const owner = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
        },
        () => {}
      )
      const errors = []
      const other = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(owner)
      await binding.activate(other)
      const module = other.engine.module
      module.FS.set(`${directory}/${snapshotStoreName(iteration)}/seq-0.bin`, Uint8Array.of(1))
      const output = await opfsDirectory(opfs.root, directory)
      output.failDescendantFile = { enabled: true, error: fsError('QuotaExceededError') }
      await binding.finetune(other, {
        trainDatasetDir: `/retry-train-${iteration}.jsonl`,
        outputParametersDir: directory
      })
      await eventually(() => binding.activeJobs(other) === 0)
      t.is(errors[0]?.name, 'QuotaExceededError', `terminal write failed ${iteration + 1}`)
      await binding.destroyInstance(other)
      t.ok(output.children.has('adapter.gguf'), `unload wrote the output ${iteration + 1}`)
      t.absent(
        opfsHasName(opfs.root, 'qvac_llamacpp_'),
        `snapshot stays out of OPFS ${iteration + 1}`
      )
      await binding.destroyInstance(owner)
    }
  } finally {
    opfs.restore()
  }
})

test('cache keys and finetune paths inside a snapshot folder are refused 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let run = 0; run < 40; run++) {
      const iteration = run >> 1
      const cooperative = run % 2 === 1
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      const directory = `/refused-snapshots-${cooperative}-${iteration}`
      const store = `${directory}/${snapshotStoreName(iteration)}`
      const errors = []
      const handle = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: {
            cache_checkpoint_storage: 'disk',
            cache_checkpoint_dir: directory,
            parallel: cooperative ? 2 : 1
          }
        },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      const module = handle.engine.module
      module.FS.set(`${store}/seq-0.bin`, Uint8Array.of(1))
      for (const key of ['cacheKey', 'baseCacheKey']) {
        errors.length = 0
        await binding
          .runJob(handle, [
            { type: 'text', input: 'hi', [key]: `${store}/conv.bin`, generationParams: {} }
          ])
          .catch((error) => errors.push(error))
        await eventually(() => binding.activeJobs(handle) === 0)
        t.ok(
          /is inside a model's snapshot folder/.test(errors[0]?.message),
          `${key} ${cooperative} ${iteration + 1}`
        )
      }
      for (const operation of ['saveCache', 'discardCache']) {
        await t.exception.all(
          () => binding[operation](handle, `${store}/conv.bin`),
          /is inside a model's snapshot folder/,
          `${operation} ${cooperative} ${iteration + 1}`
        )
      }
      for (const key of [
        'trainDatasetDir',
        'evalDatasetPath',
        'chatTemplatePath',
        'outputParametersDir',
        'checkpointSaveDir'
      ]) {
        await t.exception.all(
          () =>
            binding.finetune(handle, {
              trainDatasetDir: `/refused-train-${iteration}.jsonl`,
              outputParametersDir: `/refused-output-${iteration}`,
              [key]: `${store}/${key}`
            }),
          /is inside a model's snapshot folder/,
          `${key} ${cooperative} ${iteration + 1}`
        )
      }
      t.ok(
        module.FS.exists(`${store}/seq-0.bin`),
        `snapshot untouched ${cooperative} ${iteration + 1}`
      )

      // Only the folder mkdtemp makes is private: a user file beside it with a
      // similar name is an ordinary cache key.
      const userKey = `${directory}/qvac_llamacpp_user.bin`
      errors.length = 0
      await binding.runJob(handle, [
        { type: 'text', input: 'hi', cacheKey: userKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(errors.length, 0, `similar name runs ${cooperative} ${iteration + 1}`)
      const opfsDirectoryHandle = await opfsDirectory(opfs.root, directory, false)
      t.ok(
        opfsDirectoryHandle.children.has('qvac_llamacpp_user.bin'),
        `similar name persisted ${cooperative} ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('a directory cache key is refused and nothing in it is copied or freed 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => {
        const module = persistenceOrderingEngine(options, cooperative)
        // As natively, the engine cannot write a conversation over a directory.
        const set = module.FS.set
        module.FS.set = function (path, bytes) {
          if (module.FS.exists(path) && !module.FS.isFile(module.FS.stat(path).mode)) return
          return set.call(this, path, bytes)
        }
        return module
      })
      for (let iteration = 0; iteration < 20; iteration++) {
        for (const around of ['base', 'parent']) {
          const label = `${cooperative} ${around} ${iteration + 1}`
          const parent = `/directory-key-${cooperative}-${around}-${iteration}`
          const directory = `${parent}/snapshots`
          const cacheKey = around === 'base' ? directory : parent
          const userFile = `${cacheKey}/user.bin`
          const snapshot = `${directory}/${snapshotStoreName(iteration)}/seq-0.bin`
          const owner = binding.createInstance(
            {},
            {
              path: '',
              projectionPath: '',
              config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
            },
            () => {}
          )
          const errors = []
          const other = binding.createInstance(
            {},
            { path: '', projectionPath: '', config: { parallel: cooperative ? 2 : 1 } },
            (_owner, event, _data, error) => {
              if (event === 'Error') errors.push(error)
            }
          )
          await binding.activate(owner)
          await binding.activate(other)
          const module = owner.engine.module
          module.FS.set(snapshot, Uint8Array.of(1))
          module.FS.set(userFile, Uint8Array.of(2))
          for (const key of ['cacheKey', 'baseCacheKey']) {
            errors.length = 0
            await binding
              .runJob(other, [{ type: 'text', input: 'hi', [key]: cacheKey, generationParams: {} }])
              .catch((error) => errors.push(error))
            await eventually(() => binding.activeJobs(other) === 0)
            t.ok(/Cannot keep a cache file/.test(errors[0]?.message), `${key} refused ${label}`)
          }
          await t.exception.all(
            () => binding.saveCache(other, cacheKey),
            /Cannot keep a cache file/,
            `saveCache refused ${label}`
          )
          t.is(other.files.cachePaths.size, 0, `not tracked ${label}`)
          await binding.destroyInstance(other)
          t.absent(opfsHasName(opfs.root, 'user.bin'), `user file not copied ${label}`)
          t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), `snapshots not copied ${label}`)
          t.alike(module.FS.bytes(userFile), Uint8Array.of(2), `user file kept ${label}`)
          t.alike(module.FS.bytes(snapshot), Uint8Array.of(1), `snapshot kept ${label}`)
          await binding.destroyInstance(owner)
        }
      }
    }
  } finally {
    opfs.restore()
  }
})

test('a cache key that is a directory only in OPFS is refused and unload completes 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      for (let iteration = 0; iteration < 20; iteration++) {
        const label = `${cooperative} ${iteration + 1}`
        const cacheKey = `/opfs-directory-${cooperative}-${iteration}`
        await opfsWrite(opfs.root, `${cacheKey}/inside.bin`, Uint8Array.of(iteration))
        const errors = []
        const handle = binding.createInstance(
          {},
          { path: '', projectionPath: '', config: { parallel: cooperative ? 2 : 1 } },
          (_owner, event, _data, error) => {
            if (event === 'Error') errors.push(error)
          }
        )
        await binding.activate(handle)
        for (const key of ['cacheKey', 'baseCacheKey']) {
          errors.length = 0
          await binding
            .runJob(handle, [{ type: 'text', input: 'hi', [key]: cacheKey, generationParams: {} }])
            .catch((error) => errors.push(error))
          await eventually(() => binding.activeJobs(handle) === 0)
          t.ok(/Cannot keep a cache file/.test(errors[0]?.message), `${key} refused ${label}`)
        }
        await t.exception.all(
          () => binding.saveCache(handle, cacheKey),
          /Cannot keep a cache file/,
          `saveCache refused ${label}`
        )
        t.is(handle.files.cachePaths.size, 0, `not tracked ${label}`)
        await binding.destroyInstance(handle)
        t.is(handle.engine, null, `unload completes ${label}`)
        const directory = await opfsDirectory(opfs.root, cacheKey, false)
        t.alike(directory.children.get('inside.bin').bytes, Uint8Array.of(iteration), label)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('a cache key under a file, in memory or in OPFS, is refused and unload completes 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const where of ['opfs', 'memory']) {
        const label = `${where} ${iteration + 1}`
        const file = `/blocking-${where}-${iteration}`
        const cacheKey = `${file}/conv.bin`
        const errors = []
        const handle = binding.createInstance(
          {},
          { path: '', config: {} },
          (_owner, event, _data, error) => {
            if (event === 'Error') errors.push(error)
          }
        )
        await binding.activate(handle)
        if (where === 'opfs') await opfsWrite(opfs.root, file, Uint8Array.of(iteration))
        else handle.engine.module.FS.set(file, Uint8Array.of(iteration))
        await binding.runJob(handle, [
          { type: 'text', input: 'hi', cacheKey, generationParams: {} }
        ])
        await eventually(() => binding.activeJobs(handle) === 0)
        t.ok(/Cannot keep a cache file/.test(errors[0]?.message), `run refused ${label}`)
        await t.exception.all(
          () => binding.saveCache(handle, cacheKey),
          /Cannot keep a cache file/,
          `saveCache refused ${label}`
        )
        t.is(handle.files.cachePaths.size, 0, `not tracked ${label}`)
        await binding.destroyInstance(handle)
        t.is(handle.engine, null, `unload completes ${label}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test("a crashed engine's unload never releases the newer engine other models use 20x", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, ...rest) {
      if (name === 'qvac_web_run' && module.crash) {
        throw Object.assign(new Error('aborted'), { name: 'RuntimeError' })
      }
      return ccall.call(this, name, ...rest)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const crashed = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(crashed)
      const dead = crashed.engine.module
      dead.crash = true
      await binding
        .runJob(crashed, [{ type: 'text', input: 'hi', generationParams: {} }])
        .catch(() => {})
      await eventually(() => binding.activeJobs(crashed) === 0)
      t.ok(crashed.failure, `engine crashed ${iteration + 1}`)
      const loaded = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(loaded)
      const live = loaded.engine.module
      t.not(live, dead, `a new engine ${iteration + 1}`)
      await binding.destroyInstance(crashed)
      const next = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(next)
      t.is(next.engine.module, live, `the next load shares it ${iteration + 1}`)
      await binding.destroyInstance(loaded)
      await binding.destroyInstance(next)
    }
  } finally {
    opfs.restore()
  }
})

test("an unloaded model's snapshots stay out of OPFS while another model keeps the engine 20x", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directory = `/snapshot-owner-${iteration}`
      const owner = binding.createInstance(
        {},
        {
          path: '',
          config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
        },
        () => {}
      )
      const other = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(owner)
      await binding.activate(other)
      const module = owner.engine.module
      module.FS.set(`${directory}/${snapshotStoreName(iteration)}/seq-0.bin`, Uint8Array.of(1))
      await binding.destroyInstance(owner)
      await binding.finetune(other, {
        trainDatasetDir: `/snapshot-owner-train-${iteration}.jsonl`,
        outputParametersDir: directory
      })
      await eventually(() => binding.activeJobs(other) === 0)
      await binding.destroyInstance(other)
      t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), `snapshots stay out ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('cache persistence copies only the cache file, never a directory at its path 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options))
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/replaced-key-${iteration}`
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      await binding.runJob(handle, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(handle.files.cachePaths.size, 1, `tracked ${iteration + 1}`)
      module.FS.unlink(cacheKey)
      module.FS.set(`${cacheKey}/inside.bin`, Uint8Array.of(iteration))
      await binding.runJob(handle, [{ type: 'text', input: 'hi', generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.absent(opfsHasName(opfs.root, 'inside.bin'), `run terminal ${iteration + 1}`)
      await binding.destroyInstance(handle)
      t.absent(opfsHasName(opfs.root, 'inside.bin'), `unload ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('a checkpoint around a snapshot folder leaves the snapshots out of OPFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpoints = `/checkpoint-snapshots-${iteration}`
      // The model keeps its snapshots inside the folder a checkpoint commits.
      const directory = `${checkpoints}/checkpoint_step_2`
      const handle = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
        },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      module.FS.set(`${directory}/${snapshotStoreName(iteration)}/seq-0.bin`, Uint8Array.of(1))
      await binding.finetune(handle, {
        trainDatasetDir: `/checkpoint-snapshots-train-${iteration}.jsonl`,
        outputParametersDir: `/checkpoint-snapshots-output-${iteration}`,
        checkpointSaveDir: checkpoints
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      const committed = await opfsDirectory(opfs.root, directory, false)
      t.ok(opfsHasName(committed, 'state.bin'), `checkpoint committed ${iteration + 1}`)
      t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), `snapshot stays out ${iteration + 1}`)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('finetune on a model whose load crashed the engine reports the terminated engine 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, ...rest) {
      if (name === 'qvac_web_create') throw new WebAssembly.RuntimeError('aborted')
      return ccall.call(this, name, ...rest)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await t.exception.all(() => binding.activate(handle), /aborted/, `load ${iteration + 1}`)
      await t.exception.all(
        () =>
          binding.finetune(handle, {
            trainDatasetDir: `/crashed-${iteration}/train.jsonl`,
            outputParametersDir: `/crashed-${iteration}/out`
          }),
        /engine terminated/,
        `finetune ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('a snapshot directory inside a pause checkpoint folder is refused at load 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpoints = `/pause-snapshots-${iteration}`
      const pause = `${checkpoints}/pause_checkpoint_step_00000001`
      for (const directory of [pause, `${pause}/snapshots`, `.${pause}/./snapshots`]) {
        const handle = binding.createInstance(
          {},
          {
            path: '',
            projectionPath: '',
            config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
          },
          () => {}
        )
        await t.exception.all(
          () => binding.activate(handle),
          /cache_checkpoint_dir must not be inside a pause_checkpoint_step_\* folder/,
          `${directory} ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
      }
      // Beside a pause checkpoint folder is allowed.
      const handle = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: checkpoints }
        },
        () => {}
      )
      await binding.activate(handle)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('another model never restores an older OPFS copy over an unpersisted cache 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/unpersisted-${iteration}/conv.bin`
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(99))
      const file = (
        await opfsDirectory(opfs.root, `/unpersisted-${iteration}`, false)
      ).children.get('conv.bin')
      const writer = binding.createInstance({}, { path: '', config: {} }, () => {})
      const reader = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(writer)
      await binding.activate(reader)
      const module = writer.engine.module
      file.failWrite = fsError('QuotaExceededError')
      await binding.runJob(writer, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(writer) === 0)
      const newer = module.FS.bytes(cacheKey)
      t.unlike(newer, Uint8Array.of(99), `writer has newer state ${iteration + 1}`)
      t.alike(file.bytes, Uint8Array.of(99), `its copy to OPFS failed ${iteration + 1}`)
      await binding.runJob(reader, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(reader) === 0)
      t.alike(module.FS.bytes(cacheKey), newer, `reader keeps the newer state ${iteration + 1}`)
      await binding.saveCache(reader, cacheKey).catch(() => {})
      t.alike(module.FS.bytes(cacheKey), newer, `a save keeps the newer state ${iteration + 1}`)
      file.failWrite = null
      await binding.destroyInstance(reader)
      await binding.destroyInstance(writer)
      t.alike(file.bytes, newer, `unload writes the newer state ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test("another model's discard keeps a shared cache in memory and restorable 20x", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const persisted of [true, false]) {
        const directory = `/shared-discard-${persisted}-${iteration}`
        const cacheKey = `${directory}/conv.bin`
        await opfsWrite(opfs.root, cacheKey, Uint8Array.of(99))
        const file = (await opfsDirectory(opfs.root, directory, false)).children.get('conv.bin')
        const writer = binding.createInstance({}, { path: '', config: {} }, () => {})
        const other = binding.createInstance({}, { path: '', config: {} }, () => {})
        await binding.activate(writer)
        await binding.activate(other)
        const module = writer.engine.module
        if (!persisted) file.failWrite = fsError('QuotaExceededError')
        await binding.runJob(writer, [
          { type: 'text', input: 'hi', cacheKey, generationParams: {} }
        ])
        await eventually(() => binding.activeJobs(writer) === 0)
        const newer = module.FS.bytes(cacheKey)
        await binding.discardCache(other, cacheKey)
        t.alike(module.FS.bytes(cacheKey), newer, `${persisted} discard keeps it ${iteration + 1}`)
        await binding.runJob(other, [
          { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
        ])
        await eventually(() => binding.activeJobs(other) === 0)
        t.alike(module.FS.bytes(cacheKey), newer, `${persisted} next run reads it ${iteration + 1}`)
        file.failWrite = null
        await binding.destroyInstance(other)
        await binding.destroyInstance(writer)
        t.alike(file.bytes, newer, `${persisted} unload writes it ${iteration + 1}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test("a model's own discard keeps the cache file for its queued run 20x", async (t) => {
  const opfs = installOpfsRoot()
  let seen = []
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options, true)
    const ccall = module.ccall
    const pending = new Map()
    module.stepping = false
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_submit') pending.set(args[0], JSON.parse(args[3]))
      // Holds the queued run until the test lets the engine step.
      if (name === 'qvac_web_step' && !module.stepping) return 0
      if (name === 'qvac_web_step' && pending.has(args[0])) {
        for (const message of pending.get(args[0])) {
          if (message.baseCacheKey) seen.push(module.FS.exists(message.baseCacheKey))
        }
        pending.delete(args[0])
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      seen = []
      const cacheKey = `/own-discard-${iteration}/conv.bin`
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(9))
      const handle = binding.createInstance({}, { path: '', config: { parallel: 2 } }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      module.stepping = false
      await binding.runJob(handle, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await binding.discardCache(handle, cacheKey)
      module.stepping = true
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(seen, [true], `queued run reads the cache ${iteration + 1}`)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('after its own discard a model reads its newer cache, not an older OPFS copy 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directory = `/own-discard-newer-${iteration}`
      const cacheKey = `${directory}/conv.bin`
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(99))
      const file = (await opfsDirectory(opfs.root, directory, false)).children.get('conv.bin')
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      file.failWrite = fsError('QuotaExceededError')
      await binding.runJob(handle, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      const newer = module.FS.bytes(cacheKey)
      await binding.discardCache(handle, cacheKey)
      await binding.runJob(handle, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(module.FS.bytes(cacheKey), newer, `newer cache read ${iteration + 1}`)
      file.failWrite = null
      await binding.destroyInstance(handle)
      t.alike(file.bytes, newer, `unload copies the kept file ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('a cache key no request wrote is restored when OPFS has it later 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options)
    const ccall = module.ccall
    module.failRuns = true
    module.ccall = function (name, returnType, types, args) {
      if (name !== 'qvac_web_run' || !module.failRuns) {
        return ccall.call(this, name, returnType, types, args)
      }
      options.qvacEmit(args[0], args[1], 'Error', JSON.stringify({ error: 'run failed' }))
      return 0
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/unwritten-${iteration}/conv.bin`
      const first = binding.createInstance({}, { path: '', config: {} }, () => {})
      const second = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(first)
      await binding.activate(second)
      const module = first.engine.module
      module.failRuns = true
      await binding.runJob(first, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(first) === 0)
      t.absent(module.FS.exists(cacheKey), `nothing written ${iteration + 1}`)
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(42, iteration))
      module.failRuns = false
      await binding.runJob(second, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(second) === 0)
      t.alike(module.FS.bytes(cacheKey), Uint8Array.of(42, iteration), `restored ${iteration + 1}`)
      await binding.destroyInstance(second)
      await binding.destroyInstance(first)
    }
  } finally {
    opfs.restore()
  }
})

test("a peer's discard keeps a cache another model's queued run reads 20x", async (t) => {
  const opfs = installOpfsRoot()
  let seen = []
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options, true)
    const ccall = module.ccall
    const pending = new Map()
    module.stepping = false
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_submit') pending.set(args[0], JSON.parse(args[3]))
      // Holds the queued run until the test lets the engine step.
      if (name === 'qvac_web_step' && !module.stepping) return 0
      if (name === 'qvac_web_step' && pending.has(args[0])) {
        for (const message of pending.get(args[0])) {
          if (message.baseCacheKey) seen.push(module.FS.exists(message.baseCacheKey))
        }
        pending.delete(args[0])
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      seen = []
      const cacheKey = `/queued-read-${iteration}/conv.bin`
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(9))
      const holder = binding.createInstance({}, { path: '', config: {} }, () => {})
      const reader = binding.createInstance({}, { path: '', config: { parallel: 2 } }, () => {})
      await binding.activate(holder)
      await binding.activate(reader)
      await binding.runJob(holder, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(holder) === 0)
      const module = holder.engine.module
      module.stepping = false
      await binding.runJob(reader, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await binding.discardCache(holder, cacheKey)
      module.stepping = true
      await eventually(() => binding.activeJobs(reader) === 0)
      t.alike(seen, [true], `queued run reads the cache ${iteration + 1}`)
      await binding.destroyInstance(reader)
      await binding.destroyInstance(holder)
    }
  } finally {
    opfs.restore()
  }
})

test("a finetune input never replaces another model's unpersisted cache 20x", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directory = `/claimed-input-${iteration}`
      const cacheKey = `${directory}/conv.bin`
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(99))
      const file = (await opfsDirectory(opfs.root, directory, false)).children.get('conv.bin')
      const writer = binding.createInstance({}, { path: '', config: {} }, () => {})
      const trainer = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(writer)
      await binding.activate(trainer)
      const module = writer.engine.module
      file.failWrite = fsError('QuotaExceededError')
      await binding.runJob(writer, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(writer) === 0)
      const newer = module.FS.bytes(cacheKey)
      await binding.finetune(trainer, {
        trainDatasetDir: `/claimed-input-train-${iteration}.jsonl`,
        evalDatasetPath: cacheKey,
        outputParametersDir: `/claimed-input-out-${iteration}`
      })
      await eventually(() => binding.activeJobs(trainer) === 0)
      t.alike(module.FS.bytes(cacheKey), newer, `newer copy kept ${iteration + 1}`)
      file.failWrite = null
      await binding.destroyInstance(trainer)
      await binding.destroyInstance(writer)
      t.alike(file.bytes, newer, `unload writes it ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('cache calls before load report that the model is not loaded 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      for (const operation of ['saveCache', 'discardCache']) {
        await t.exception.all(
          () => binding[operation](handle, `/not-loaded-${iteration}/conv.bin`),
          /Model is not loaded/,
          `${operation} ${iteration + 1}`
        )
      }
    }
  } finally {
    opfs.restore()
  }
})

test('cache calls after unload report that the model is not loaded 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directory = `/unloaded-snapshots-${iteration}`
      const config = { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
      const other = binding.createInstance({}, { path: '', projectionPath: '', config }, () => {})
      const handle = binding.createInstance({}, { path: '', projectionPath: '', config }, () => {})
      await binding.activate(other)
      await binding.activate(handle)
      await binding.destroyInstance(handle)
      for (const operation of ['saveCache', 'discardCache']) {
        await t.exception.all(
          () => binding[operation](handle, `${directory}/${snapshotStoreName(iteration)}/conv.bin`),
          /Model is not loaded/,
          `${operation} ${iteration + 1}`
        )
      }
      await binding.destroyInstance(other)
    }
  } finally {
    opfs.restore()
  }
})

test("cancelJob during a paused finetune's persistence keeps the pause checkpoint 20x", async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(cancellingFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/cancel-during-pause-${iteration}`
      const pause = `${checkpointRoot}/pause_checkpoint_step_1`
      const output = `/cancel-during-pause-out-${iteration}`
      await opfsWrite(root, `${pause}/state.bin`, Uint8Array.of(7, iteration))
      await opfsWrite(root, `${pause}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
      await opfsWrite(root, `${output}/adapter.gguf`, Uint8Array.of(1))
      const outputFile = (await opfsDirectory(root, output, false)).children.get('adapter.gguf')
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const id = await binding.finetune(handle, {
        trainDatasetDir: `/cancel-during-pause-train-${iteration}.jsonl`,
        outputParametersDir: output,
        checkpointSaveDir: checkpointRoot
      })
      await eventually(() => handle.engine.module.FS.exists(`${pause}/state.bin`))
      handle.engine.module.FS.set(`${output}/adapter.gguf`, Uint8Array.of(2, iteration))
      const gate = deferred()
      outputFile.writeGate = gate.promise
      const paused = binding.cancel(handle, 1)
      await eventually(() => outputFile.activeWritables > 0)
      const cancelled = binding.cancelJob(handle, id)
      gate.resolve()
      await paused
      await cancelled
      outputFile.writeGate = null
      const directory = await opfsDirectory(root, checkpointRoot, false)
      t.ok(
        directory.children.get('pause_checkpoint_step_1'),
        `pause checkpoint kept ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('unload releases the engine of a model whose native load failed 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = persistenceOrderingEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, ...rest) {
      if (name === 'qvac_web_create') return -1
      return ccall.call(this, name, ...rest)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const train = `/failed-load-${iteration}/train.jsonl`
      const cacheKey = `/failed-load-${iteration}/conv.bin`
      await opfsWrite(opfs.root, train, Uint8Array.of(1, 2, 3))
      await opfsWrite(opfs.root, cacheKey, Uint8Array.of(4, 5, 6))
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await t.exception.all(
        () => binding.activate(handle),
        undefined,
        `load fails ${iteration + 1}`
      )
      const module = handle.engine.module
      await t.exception.all(
        () =>
          binding.finetune(handle, {
            trainDatasetDir: train,
            outputParametersDir: `/failed-load-out-${iteration}`
          }),
        /Model is not loaded/,
        `finetune refused ${iteration + 1}`
      )
      t.absent(module.FS.exists(train), `refused finetune reads nothing ${iteration + 1}`)
      await binding.runJob(handle, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.ok(module.FS.exists(cacheKey), `run read the cache key ${iteration + 1}`)
      await binding.destroyInstance(handle)
      t.ok(await nextEngineIsFresh(module), `engine released ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test("unload copies a finetune's outputs and checkpoints to OPFS, then releases the engine 20x", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const train = `/memory-finetune-${iteration}/train.jsonl`
      const output = `/memory-finetune-${iteration}/adapter`
      const checkpoints = `/memory-finetune-${iteration}/checkpoints`
      await opfsWrite(opfs.root, train, Uint8Array.of(1, 2, 3))
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      await binding.finetune(handle, {
        trainDatasetDir: train,
        outputParametersDir: output,
        checkpointSaveDir: checkpoints
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      t.ok(module.FS.exists(train), `dataset in memory while loaded ${iteration + 1}`)
      t.ok(module.FS.exists(`${output}/adapter.gguf`), `adapter in memory ${iteration + 1}`)
      await binding.destroyInstance(handle)
      t.ok(await nextEngineIsFresh(module), `engine released ${iteration + 1}`)
      const adapter = await opfsDirectory(opfs.root, output, false)
      t.ok(adapter.children.get('adapter.gguf'), `adapter in OPFS ${iteration + 1}`)
      const periodic = await opfsDirectory(opfs.root, `${checkpoints}/checkpoint_step_2`, false)
      t.ok(committedDirectory(periodic), `checkpoint in OPFS ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

function finetuneInputEngine(options) {
  const module = persistenceOrderingEngine(options)
  const ccall = module.ccall
  module.finetuneInputs = []
  module.ccall = function (name, returnType, types, args) {
    if (name === 'qvac_web_finetune') {
      const params = JSON.parse(args[2])
      module.finetuneInputs.push({
        checkpointSaveDir: params.checkpointSaveDir,
        dataset: module.FS.bytes(params.trainDatasetDir) ?? null,
        probes: (module.probePaths ?? []).map((path) => module.FS.bytes(path) ?? null)
      })
    }
    return ccall.call(this, name, returnType, types, args)
  }
  return module
}

test('a finetune input removed from OPFS is missing for the next run 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneInputEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const dataset = `/removed-input-${iteration}/train.txt`
      await opfsWrite(opfs.root, dataset, Uint8Array.of(1, 2))
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      const before = module.finetuneInputs.length
      for (const run of ['first', 'second']) {
        if (run === 'second') {
          const directory = await opfsDirectory(opfs.root, `/removed-input-${iteration}`, false)
          await directory.removeEntry('train.txt')
        }
        const id = await binding.finetune(handle, {
          trainDatasetDir: dataset,
          outputParametersDir: `/removed-input-out-${iteration}-${run}`,
          checkpointSaveDir: `/removed-input-checkpoints-${iteration}`
        })
        t.ok(Number.isInteger(id), `${run} admitted ${iteration + 1}`)
        await eventually(() => module.finetuneInputs.length === before + (run === 'first' ? 1 : 2))
        await eventually(() => binding.activeJobs(handle) === 0)
      }
      t.alike(
        module.finetuneInputs.slice(before).map(({ dataset }) => dataset),
        [Uint8Array.of(1, 2), null],
        `second run sees the dataset missing ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('checkpoint restore loads only pause checkpoints and keeps other files under checkpointSaveDir 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneInputEngine)
  try {
    let previous = null
    for (let iteration = 0; iteration < 20; iteration++) {
      const run = `/input-in-checkpoints-${iteration}`
      const checkpoint = `${run}/pause_checkpoint_step_1`
      const periodic = `${run}/checkpoint_step_1`
      const cache = `${run}/session.bin`
      await opfsWrite(opfs.root, `${run}/train.txt`, Uint8Array.of(3, iteration))
      await opfsWrite(opfs.root, `${checkpoint}/state.bin`, Uint8Array.of(1))
      await opfsWrite(
        opfs.root,
        `${checkpoint}/${CHECKPOINT_COMPLETE_FILE}`,
        CHECKPOINT_COMPLETE_BYTES
      )
      await opfsWrite(opfs.root, `${periodic}/state.bin`, Uint8Array.of(2))
      await opfsWrite(
        opfs.root,
        `${periodic}/${CHECKPOINT_COMPLETE_FILE}`,
        CHECKPOINT_COMPLETE_BYTES
      )
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      t.not(module, previous, `a fresh engine restores the pause checkpoint ${iteration + 1}`)
      previous = module
      module.FS.set(cache, Uint8Array.of(5, iteration))
      module.probePaths = [`${checkpoint}/state.bin`, `${periodic}/state.bin`, cache]
      const before = module.finetuneInputs.length
      await binding.finetune(handle, {
        trainDatasetDir: `${run}/train.txt`,
        outputParametersDir: `${run}-out`,
        checkpointSaveDir: run
      })
      await eventually(() => module.finetuneInputs.length === before + 1)
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(
        module.finetuneInputs[before].dataset,
        Uint8Array.of(3, iteration),
        `dataset present after restore ${iteration + 1}`
      )
      t.alike(
        module.finetuneInputs[before].probes,
        [Uint8Array.of(1), null, Uint8Array.of(5, iteration)],
        `engine sees the pause checkpoint and the cache, not the periodic checkpoint ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('browser finetune defaults checkpoints to the native ./checkpoints in OPFS', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneInputEngine)
  try {
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    const module = handle.engine.module
    const before = module.finetuneInputs.length
    await binding.finetune(handle, {
      trainDatasetDir: '/default-checkpoints/train.txt',
      outputParametersDir: '/default-checkpoints/out'
    })
    await eventually(() => module.finetuneInputs.length === before + 1)
    await eventually(() => binding.activeJobs(handle) === 0)
    t.is(module.finetuneInputs[before].checkpointSaveDir, '/checkpoints')
    await binding.destroyInstance(handle)
  } finally {
    opfs.restore()
  }
})

test('browser assessFit hands the engine the mounted asset paths 20x', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  const header = Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0])
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/fit/model.gguf', fileBytes('model.gguf', header)],
    ['/fit/a,b.gguf', fileBytes('a,b.gguf', header)],
    ['/fit/draft.gguf', fileBytes('draft.gguf', header)]
  ])
  const calls = []
  binding._setEngineFactoryForTest(() => {
    const engine = fitValidationEngine()
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_validate_fit') calls.push(args)
      return ccall.call(this, name, returnType, types, args)
    }
    return engine
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const result = await binding.assessFit({
        modelPath: '/fit/model.gguf',
        config: { lora: '/fit/a,b.gguf', spec_draft_model: '/fit/draft.gguf', ctx_size: '256' }
      })
      t.alike(result, {
        status: 'unknown',
        devices: [],
        stats: {},
        reason: 'lora-adapter'
      })
      const [modelPath, configJson] = calls.pop()
      const config = JSON.parse(configJson)
      t.ok(/^\/qvac-files\/\d+\/model\.gguf$/.test(modelPath), modelPath)
      t.ok(/^"\/qvac-files\/\d+\/a,b\.gguf"$/.test(config.lora), config.lora)
      t.ok(
        /^\/qvac-files\/\d+\/draft\.gguf$/.test(config.spec_draft_model),
        config.spec_draft_model
      )
      t.is(config.ctx_size, '256')
    }
  } finally {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('browser CPU assessFit checks only the model, as natively 20x', async (t) => {
  const opfs = installOpfsRoot()
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/fit/model.gguf', fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))]
  ])
  const calls = []
  binding._setEngineFactoryForTest(() => {
    const engine = fitValidationEngine()
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      calls.push(name)
      return ccall.call(this, name, returnType, types, args)
    }
    return engine
  })
  try {
    // Companion files that do not exist yet, as before a download.
    const config = {
      device: 'cpu',
      lora: '/fit/missing-adapter.gguf',
      spec_draft_model: '/fit/missing-draft.gguf'
    }
    for (let iteration = 0; iteration < 20; iteration++) {
      t.alike(
        await binding.assessFit({ modelPath: '/fit/model.gguf', config }).catch((error) => error),
        { status: 'unknown', devices: [], stats: {}, reason: 'cpu-load' },
        `cpu-load without companions ${iteration + 1}`
      )
      for (const [request, label] of [
        [{ modelPath: '/fit/missing-model.gguf', config }, 'missing model still rejects'],
        [
          { modelPath: '/fit/model.gguf', config: { ...config, device: 'gpu' } },
          'a GPU load still needs its adapter'
        ]
      ]) {
        const error = await binding.assessFit(request).then(
          () => null,
          (rejection) => rejection
        )
        t.is(error?.name, 'NotFoundError', `${label} ${iteration + 1}`)
      }
    }
    t.absent(calls.includes('qvac_web_validate_fit'), 'no GPU load reached the engine')
  } finally {
    opfs.restore()
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

function checkpointListingEngine(options) {
  const module = persistenceOrderingEngine(options)
  const ccall = module.ccall
  module.checkpointListings = []
  module.ccall = function (name, returnType, types, args) {
    if (name === 'qvac_web_finetune') {
      const { checkpointSaveDir } = JSON.parse(args[2])
      let names = []
      try {
        names = module.FS.readdir(checkpointSaveDir).filter((entry) => !entry.startsWith('.'))
      } catch {}
      module.checkpointListings.push(names)
    }
    return ccall.call(this, name, returnType, types, args)
  }
  return module
}

test('cancel cleans the checkpoints of the run it cancelled, not a later one 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(checkpointListingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const pause = `/cancel-later-b-${iteration}/pause_checkpoint_step_00000003`
      await opfsWrite(opfs.root, `${pause}/state.bin`, Uint8Array.of(3))
      await opfsWrite(opfs.root, `${pause}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      const run = (name) => ({
        trainDatasetDir: `/cancel-later-${name}-${iteration}/train.txt`,
        outputParametersDir: `/cancel-later-${name}-${iteration}/out`,
        checkpointSaveDir: `/cancel-later-${name}-${iteration}`
      })
      await binding.finetune(handle, run('a'))
      await eventually(() => binding.activeJobs(handle) === 0)
      const before = module.checkpointListings.length

      const cancelled = binding.cancel(handle)
      await binding.finetune(handle, run('b'))
      await cancelled
      await eventually(() => module.checkpointListings.length === before + 1)
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(
        module.checkpointListings[before],
        ['pause_checkpoint_step_00000003'],
        `later run keeps its pause checkpoint ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('single-slot runs and cache saves keep their call order 20x', async (t) => {
  const opfs = installOpfsRoot()
  const calls = []
  binding._setEngineFactoryForTest((options) => {
    const engine = persistenceOrderingEngine(options)
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_run') {
        calls.push(JSON.parse(args[2])[0].input)
        return new Promise((resolve) => setTimeout(resolve, 5)).then(() =>
          ccall.call(this, name, returnType, types, args)
        )
      }
      if (name === 'qvac_web_save_cache') {
        calls.push('save')
        engine.FS.set(args[1], Uint8Array.of(calls.length))
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return engine
  })
  try {
    const errors = []
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      (_owner, event, _data, error) => {
        if (event === 'Error') errors.push(error)
      }
    )
    await binding.activate(handle)
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/order-cache-${iteration}/state.bin`
      const start = calls.length
      await binding.runJob(handle, [{ type: 'text', input: 'run1' }])
      const second = binding.runJob(handle, [{ type: 'text', input: 'run2' }], false)
      const saved = binding.saveCache(handle, cacheKey)
      const third = binding.runJob(handle, [{ type: 'text', input: 'run3' }], false)
      await Promise.all([second, saved, third])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.alike(calls.slice(start), ['run1', 'run2', 'save', 'run3'], `iteration ${iteration + 1}`)
    }
    t.alike(errors, [], 'every run completed')
    await binding.destroyInstance(handle)
  } finally {
    opfs.restore()
  }
})

function unloadFlushEngine(options) {
  let current = null
  return {
    FS: memoryFs(),
    ccall(name, _result, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_run') {
        const message = JSON.parse(args[2])[0]
        // The first turn of a conversation reaches its file; later turns stay
        // in memory until a save or an unload flush. Native records whether
        // the conversation is ephemeral when it admits the request.
        if (!this.FS.exists(message.cacheKey)) this.FS.set(message.cacheKey, Uint8Array.of(1))
        current = { cacheKey: message.cacheKey, ephemeral: message.ephemeral === true, dirty: true }
        options.qvacEmit(args[0], args[1], 'Output', 'token')
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return Promise.resolve(0)
      }
      // Native unload writes conversations with unsaved turns, never
      // ephemeral ones; destroying runs it again.
      if (name === 'qvac_web_flush_caches' || name === 'qvac_web_destroy') {
        if (current?.dirty && !current.ephemeral) {
          this.FS.set(current.cacheKey, Uint8Array.of(name === 'qvac_web_destroy' ? 4 : 3))
          current.dirty = false
        }
        return 0
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
}

test('unload saves the latest turn but never an ephemeral one, even when it failed 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(unloadFlushEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const [ephemeral, failed, expected] of [
        [false, false, 3],
        [false, true, 3],
        [true, false, 1],
        [true, true, 1]
      ]) {
        const directory = `unload-flush-${ephemeral}-${failed}-${iteration}`
        const key = `/${directory}/a.bin`
        let failing = false
        const handle = binding.createInstance({}, { path: '', config: {} }, (_owner, event) => {
          if (failing && event === 'Output') throw new Error('listener failed')
        })
        await binding.activate(handle)
        await binding.runJob(handle, [{ role: 'user', content: 'one', cacheKey: key }])
        await eventually(() => binding.activeJobs(handle) === 0)
        failing = failed
        await binding.runJob(handle, [{ role: 'user', content: 'two', cacheKey: key, ephemeral }])
        await eventually(() => binding.activeJobs(handle) === 0)
        await binding.destroyInstance(handle)
        const saved = (await opfsDirectory(opfs.root, directory, false)).children.get('a.bin')
        t.alike(
          saved.bytes,
          Uint8Array.of(expected),
          `ephemeral ${ephemeral}, failed ${failed}: ${iteration + 1}`
        )
      }
    }
  } finally {
    opfs.restore()
  }
})

test('unload saves a conversation whose only request failed 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(unloadFlushEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const directory = `unload-flush-only-failed-${iteration}`
      const handle = binding.createInstance({}, { path: '', config: {} }, (_owner, event) => {
        if (event === 'Output') throw new Error('listener failed')
      })
      await binding.activate(handle)
      await binding.runJob(handle, [
        { role: 'user', content: 'one', cacheKey: `/${directory}/a.bin` }
      ])
      await eventually(() => binding.activeJobs(handle) === 0)
      await binding.destroyInstance(handle)
      const saved = (await opfsDirectory(opfs.root, directory, false)).children.get('a.bin')
      t.alike(saved.bytes, Uint8Array.of(3), `saved: ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

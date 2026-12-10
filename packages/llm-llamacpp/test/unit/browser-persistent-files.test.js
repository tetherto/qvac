'use strict'

const test = require('brittle')
const { persistCompletedTree } = require('../../browser/checkpoint-files.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const {
  hydrateFile,
  pathParts,
  persistFile,
  persistTree
} = require('../../browser/persistent-files.js')
const {
  DirectoryHandle,
  FileHandle,
  fileBytes,
  fsError,
  installNavigator,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName
} = require('../mocks/browser-opfs.js')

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

test('tree and checkpoint persistence leave skipped paths out of OPFS', async (t) => {
  const opfs = installOpfsRoot()
  try {
    const module = { FS: memoryFs() }
    const skip = (path) => path.split('/').some((name) => name.startsWith('qvac_llamacpp_'))
    for (const [label, persist, root] of [
      ['tree', persistTree, '/skip-tree'],
      ['checkpoint', persistCompletedTree, '/skip-checkpoint']
    ]) {
      module.FS.set(`${root}/adapter.gguf`, Uint8Array.of(1))
      module.FS.set(`${root}/${snapshotStoreName(0)}/seq-0.bin`, Uint8Array.of(1))
      t.ok(await persist(module, root, skip), `${label} persisted`)
      const directory = await opfsDirectory(opfs.root, root, false)
      t.ok(opfsHasName(directory, 'adapter.gguf'), `${label} output copied`)
      t.absent(opfsHasName(directory, 'qvac_llamacpp_'), `${label} skips`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser persistence maps relative and absolute paths safely', async (t) => {
  const opfs = installOpfsRoot()
  try {
    const relative = 'cache/session.bin'
    const absolute = '/absolute/session.bin'
    const relativeBytes = Uint8Array.of(0, 1, 2)
    const absoluteBytes = Uint8Array.of(0, 3, 4)
    const module = { FS: memoryFs() }
    module.FS.set(relative, relativeBytes)
    module.FS.set(absolute, absoluteBytes)
    await persistFile(module, relative)
    await persistFile(module, absolute)

    const restored = { FS: memoryFs() }
    t.ok(await hydrateFile(restored, relative), 'relative hydrate')
    t.ok(await hydrateFile(restored, absolute), 'absolute hydrate')
    t.alike(restored.FS.bytes(relative), relativeBytes, 'relative bytes')
    t.alike(restored.FS.bytes(absolute), absoluteBytes, 'absolute bytes')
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

test('browser persistence copies to OPFS only when either side changed', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const path = '/unchanged/session.bin'
    const module = { FS: memoryFs() }
    module.FS.set(path, Uint8Array.of(1, 2))
    await persistFile(module, path)
    const directory = await opfsDirectory(root, 'unchanged', false)
    const handle = directory.children.get('session.bin')
    t.is(handle.createWritableCount, 1, 'first copy written')

    await persistFile(module, path)
    await persistTree(module, path)
    t.is(handle.createWritableCount, 1, 'unchanged copy skipped')

    const source = module.FS.open(path, 'r')
    module.FS.write(source, Uint8Array.of(9), 0, 1, 0)
    module.FS.close(source)
    await persistFile(module, path)
    t.is(handle.createWritableCount, 2, 'in-place MEMFS write copied')
    t.alike(handle.bytes, Uint8Array.of(9, 2), 'new bytes copied')

    module.FS.set(path, Uint8Array.of(9, 2))
    await persistFile(module, path)
    t.is(handle.createWritableCount, 3, 'replaced MEMFS file copied')

    await opfsWrite(root, path, Uint8Array.of(7, 7, 7))
    await persistFile(module, path)
    const replaced = directory.children.get('session.bin')
    t.alike(replaced.bytes, Uint8Array.of(9, 2), 'external OPFS change overwritten')

    await directory.removeEntry('session.bin')
    await persistFile(module, path)
    t.alike(
      directory.children.get('session.bin')?.bytes,
      Uint8Array.of(9, 2),
      'deleted OPFS file rewritten'
    )

    const restored = { FS: memoryFs() }
    t.ok(await hydrateFile(restored, path), 'hydrated')
    const hydratedHandle = directory.children.get('session.bin')
    const writes = hydratedHandle.createWritableCount
    await persistFile(restored, path)
    t.is(hydratedHandle.createWritableCount, writes, 'hydrated copy skipped')
  } finally {
    opfs.restore()
  }
})

test('browser persistence keeps a committed copy and recopies when its metadata is unreadable or fresh', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const path = '/metadata/session.bin'
    const bytes = Uint8Array.of(4, 5)
    const module = { FS: memoryFs() }
    module.FS.set(path, bytes)
    const directory = await opfsDirectory(root, 'metadata')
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
    t.alike(handle.bytes, bytes, 'committed copy kept')
    await persistFile(module, path)
    t.is(handle.createWritableCount, 2, 'unrecorded copy written again')
    await persistFile(module, path)
    t.is(handle.createWritableCount, 2, 'recorded copy skipped')

    const stat = module.FS.stat
    const fresh = Date.now() + 60_000
    module.FS.stat = (candidate) => ({ ...stat(candidate), mtime: fresh })
    module.FS.set(path, Uint8Array.of(6, 6))
    await persistFile(module, path)
    await persistFile(module, path)
    t.is(handle.createWritableCount, 4, 'fresh source not recorded')
    module.FS.stat = stat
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

test('mounted browser files reject traversal before touching MEMFS', async (t) => {
  const mountedDescriptor = Object.getOwnPropertyDescriptor(globalThis, MOUNTED_FILES_KEY)
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  try {
    const path = '/mounted/../sentinel.bin'
    mounted.set(path, fileBytes('sentinel.bin', Uint8Array.of(1)))
    const module = { FS: memoryFs() }
    module.FS.set('/sentinel.bin', Uint8Array.of(9))
    let openCalls = 0
    const open = module.FS.open
    module.FS.open = (...args) => {
      openCalls++
      return open(...args)
    }

    await t.exception.all(
      () => hydrateFile(module, path),
      /Invalid OPFS path/,
      'mounted traversal rejected'
    )
    t.is(openCalls, 0, 'MEMFS was not opened')
    t.alike(module.FS.bytes('/sentinel.bin'), Uint8Array.of(9), 'sentinel untouched')
  } finally {
    if (mountedDescriptor) {
      Object.defineProperty(globalThis, MOUNTED_FILES_KEY, mountedDescriptor)
    } else {
      delete globalThis[MOUNTED_FILES_KEY]
    }
  }
})

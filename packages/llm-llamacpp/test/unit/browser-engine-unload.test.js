'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const {
  nextEngineIsFresh,
  persistenceOrderingEngine
} = require('./helpers/browser-engine-fixtures.js')
const {
  deferred,
  eventually,
  fsError,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName
} = require('./helpers/browser-files-fixtures.js')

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

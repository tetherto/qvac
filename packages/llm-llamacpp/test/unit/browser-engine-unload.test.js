'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { nextEngineIsFresh, persistenceOrderingEngine } = require('../mocks/browser-engine.js')
const {
  deferred,
  eventually,
  fsError,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName,
  writeCommittedCheckpoint
} = require('../mocks/browser-opfs.js')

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

test('unload skips a cache key whose first request committed nothing', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  let engine
  binding._setEngineFactoryForTest((options) => (engine = rolledBackKeyEngine(options)))
  try {
    const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
    await binding.activate(handle)
    const key = '/rolled-back/a.bin'
    await binding.runJob(handle, [{ role: 'user', content: 'hi', cacheKey: key }])
    await eventually(() => handle.files.cachePaths.has(key))
    t.ok(handle.files.cachePaths.has(key), 'key tracked')

    const destroys = engine.destroyCalls
    await binding.destroyInstance(handle)
    t.is(engine.destroyCalls, destroys + 1, 'native instance destroyed')
    t.is(handle.native, 0, 'handle released')
    t.is(
      await opfsDirectory(root, 'rolled-back', false).catch(() => null),
      null,
      'no cache file written'
    )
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
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const cooperative of [false, true]) {
        binding._setEngineFactoryForTest((options) =>
          persistenceOrderingEngine(options, cooperative)
        )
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
    }
  } finally {
    opfs.restore()
  }
})

test('a fatal engine error in file work outside a native call retires the engine', async (t) => {
  const opfs = installOpfsRoot()
  const aborted = () => {
    throw new WebAssembly.RuntimeError('aborted')
  }
  // Each row traps one engine filesystem call on a path only its step uses.
  const cases = [
    ['run hydration', false],
    ['run hydration', true],
    ['run terminal copy', false],
    ['run terminal copy', true],
    ['cache save hydration', false],
    ['cache save hydration', true],
    ['cache save copy', false],
    ['cache path probe', false],
    ['hydration cleanup', false],
    ['hydration close', false],
    ['copy close', false],
    ['run file probe', false],
    ['another key copy', false],
    ['finetune preparation', false],
    ['cancel cleanup', false],
    ['unload pending write', false]
  ]
  try {
    for (const [work, cooperative] of cases) {
      const label = `${work} ${cooperative}`
      const directory = `/fatal-${work.replaceAll(' ', '-')}-${cooperative}`
      const key = `${directory}/conv.bin`
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: { parallel: cooperative ? 2 : 1 } },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      // `once` fails only the first matching call, as a transient fault would.
      const trap = (name, path, once = false) => {
        const original = module.FS[name]
        let armed = true
        module.FS[name] = (target, ...rest) => {
          if (target !== path || !armed) return original(target, ...rest)
          if (once) armed = false
          return aborted()
        }
      }
      if (work === 'run hydration' || work === 'cache save hydration') {
        // Hydration creates the folder of a key that has an OPFS copy.
        await opfsWrite(opfs.root, key, Uint8Array.of(1))
        trap('mkdirTree', directory)
      } else if (work === 'run terminal copy' || work === 'cache save copy') {
        trap('open', key)
        if (work === 'cache save copy') module.FS.set(key, Uint8Array.of(2))
      } else if (work === 'hydration cleanup' || work === 'hydration close') {
        // An ordinary write failure, then a fatal error in its cleanup.
        await opfsWrite(opfs.root, key, Uint8Array.of(1))
        const write = module.FS.write
        module.FS.write = (stream, ...rest) => {
          if (stream.path === key) throw new Error('disk full')
          return write(stream, ...rest)
        }
        if (work === 'hydration cleanup') trap('unlink', key)
        else {
          const close = module.FS.close
          module.FS.close = (stream) => (stream.path === key ? aborted() : close(stream))
        }
      } else if (work === 'copy close') {
        // An OPFS quota failure while copying, then a fatal close of the source.
        await opfsWrite(opfs.root, key, Uint8Array.of(1))
        const destination = await opfsDirectory(opfs.root, directory, false)
        destination.children.get('conv.bin').failWrite = fsError('QuotaExceededError')
        const ccall = module.ccall
        module.ccall = (name, ...rest) => {
          const result = ccall(name, ...rest)
          if (name === 'qvac_web_run') {
            const close = module.FS.close
            module.FS.close = (stream) => (stream.path === key ? aborted() : close(stream))
          }
          return result
        }
      } else if (work === 'cache path probe') {
        trap('stat', directory, true)
      } else if (work === 'run file probe') {
        // The probe after the native run is the first stat of the key it wrote.
        const ccall = module.ccall
        module.ccall = (name, ...rest) => {
          const result = ccall(name, ...rest)
          if (name === 'qvac_web_run') trap('stat', key, true)
          return result
        }
      } else if (work === 'another key copy') {
        // A failed copy of another key is only logged, unless it is fatal.
        const other = `${directory}/other.bin`
        await binding.runJob(handle, [
          { type: 'text', input: 'hi', cacheKey: other, generationParams: {} }
        ])
        await eventually(() => binding.activeJobs(handle) === 0)
        module.FS.set(other, Uint8Array.of(3))
        trap('open', other)
      }
      if (
        work.startsWith('run') ||
        work.startsWith('hydration') ||
        work === 'copy close' ||
        work === 'another key copy'
      ) {
        await binding
          .runJob(handle, [{ type: 'text', input: 'hi', cacheKey: key, generationParams: {} }])
          .catch(() => {})
      } else if (work.startsWith('cache save') || work === 'cache path probe') {
        await binding.saveCache(handle, key).catch(() => {})
      } else if (work === 'finetune preparation') {
        trap('mkdirTree', directory)
        await binding.finetune(handle, {
          trainDatasetDir: '/fatal-train.jsonl',
          outputParametersDir: `${directory}/out`
        })
      } else if (work === 'cancel cleanup') {
        await binding.finetune(handle, {
          trainDatasetDir: '/fatal-cancel-train.jsonl',
          outputParametersDir: `${directory}/out`,
          checkpointSaveDir: directory
        })
        await eventually(() => binding.activeJobs(handle) === 0)
        trap('readdir', directory)
        await binding.cancel(handle, 0).catch(() => {})
      }
      await eventually(() => binding.activeJobs(handle) === 0)
      if (work === 'unload pending write') {
        handle.files.pendingFinetunePaths.add(directory)
        trap('stat', directory)
        const unloadError = await binding.destroyInstance(handle).then(
          () => null,
          (error) => error
        )
        t.is(unloadError, null, `${label}: unload completes`)
      }
      t.ok(handle.failure, `${label} retires the engine`)
      // Asserted above; a regression that keeps the engine fails this row there,
      // not by an unload rejection aborting the file.
      if (work !== 'unload pending write') await binding.destroyInstance(handle).catch(() => {})
      t.ok(await nextEngineIsFresh(module), `${label}: the next load is fresh`)
    }
  } finally {
    opfs.restore()
  }
})

test('cancel after the engine was retired still clears the pause checkpoint from OPFS', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    const checkpoints = '/retired-cancel'
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    const module = handle.engine.module
    await binding.finetune(handle, {
      trainDatasetDir: '/retired-cancel-train.jsonl',
      outputParametersDir: '/retired-cancel-out',
      checkpointSaveDir: checkpoints
    })
    await eventually(() => binding.activeJobs(handle) === 0)
    await writeCommittedCheckpoint(opfs.root, `${checkpoints}/pause_checkpoint_step_1`, {
      'state.bin': Uint8Array.of(1)
    })
    // Retire the engine, and make its filesystem fail as a dead one would.
    module.FS.mkdirTree = () => {
      throw new WebAssembly.RuntimeError('aborted')
    }
    await binding.saveCache(handle, '/retired-cancel-key/conv.bin').catch(() => {})
    t.ok(handle.failure, 'engine retired')
    module.FS.readdir = () => {
      throw new WebAssembly.RuntimeError('aborted')
    }
    const cancelError = await binding.cancel(handle, 0).then(
      () => null,
      (error) => error
    )
    t.is(cancelError, null, 'cancel completes')
    const directory = await opfsDirectory(opfs.root, checkpoints, false)
    t.absent(
      directory.children.get('pause_checkpoint_step_1'),
      'pause checkpoint cleared from OPFS'
    )
    await binding.destroyInstance(handle)
  } finally {
    opfs.restore()
  }
})

test('a fatal error copying a checkpoint during finetuning retires the engine', async (t) => {
  const opfs = installOpfsRoot()
  const checkpoint = '/fatal-checkpoint/checkpoint_step_1'
  // As the web glue does, a failed copy reaches native as -1, not as the error.
  binding._setEngineFactoryForTest((options) => {
    const module = {
      FS: memoryFs(),
      ccall(name, _returnType, _types, args) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_finetune') {
          module.FS.set(`${checkpoint}/state.bin`, Uint8Array.of(1))
          return options.qvacPersistPath(args[0], checkpoint).then(
            () => 0,
            () => {
              const error = JSON.stringify({ error: 'Unable to persist the checkpoint' })
              options.qvacEmit(args[0], args[1], 'Error', error)
              return -1
            }
          )
        }
        if (name === 'qvac_web_result') return '{}'
        return 0
      }
    }
    // Only the first copy fails: the copy retried at the run's end succeeds.
    const stat = module.FS.stat
    let failed = false
    module.FS.stat = (path) => {
      if (path === checkpoint && !failed) {
        failed = true
        throw new WebAssembly.RuntimeError('aborted')
      }
      return stat(path)
    }
    return module
  })
  try {
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    const module = handle.engine.module
    await binding.finetune(handle, {
      trainDatasetDir: '/fatal-checkpoint-train.jsonl',
      outputParametersDir: '/fatal-checkpoint-out',
      checkpointSaveDir: '/fatal-checkpoint'
    })
    await eventually(() => binding.activeJobs(handle) === 0)
    t.ok(handle.failure, 'the engine is retired')
    await binding.destroyInstance(handle)
    t.ok(await nextEngineIsFresh(module), 'the next load is fresh')
  } finally {
    opfs.restore()
  }
})

test('the last unload releases the engine and the next load restores caches from OPFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  const config = { path: '', projectionPath: '', config: {} }
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/memory-release/key-${iteration}.bin`
      const writer = binding.createInstance({}, config, () => {})
      await binding.activate(writer)
      const written = writer.engine.module
      await binding.runJob(writer, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(writer) === 0)
      const bytes = written.FS.bytes(cacheKey)
      await binding.destroyInstance(writer)
      t.is(writer.engine, null, `released ${iteration + 1}`)

      const reader = binding.createInstance({}, config, () => {})
      await binding.activate(reader)
      const module = reader.engine.module
      t.not(module, written, `fresh engine ${iteration + 1}`)
      t.absent(module.FS.exists(cacheKey), `starts empty ${iteration + 1}`)
      await binding.runJob(reader, [
        { type: 'text', input: 'hi', baseCacheKey: cacheKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(reader) === 0)
      t.alike(module.FS.bytes(cacheKey), bytes, `restored from OPFS ${iteration + 1}`)
      await binding.destroyInstance(reader)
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

test("unload keeps another loaded model's snapshot directory", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    const base = '/ckpt'
    const configs = [
      ['cache_checkpoint_dir', base, base],
      ['cache-checkpoint-dir', base, base],
      ['cache_checkpoint_dir', `.${base}`, base],
      ['cache_checkpoint_dir', `./other/..${base}/.`, base],
      ['cache_checkpoint_dir', base.slice(1), base],
      ['cache_checkpoint_dir', 1000, '/1000'],
      ['cache_checkpoint_dir', null, '/null'],
      ['cache_checkpoint_dir', '.', '']
    ]
    let row = 0
    for (const [key, value, directory] of configs) {
      // The other model writes its finetune output to the snapshot base or
      // beside the snapshot folder.
      for (const into of ['base', 'adapter']) {
        const label = `${key} ${value} ${into}`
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
        const snapshots = `${directory}/${snapshotStoreName(row++)}`
        const snapshot = `${snapshots}/seq-0.bin`
        module.FS.set(snapshot, Uint8Array.of(1))
        await t.exception.all(
          () =>
            binding.finetune(other, {
              trainDatasetDir: `/ckpt-train-${row}.jsonl`,
              outputParametersDir: `${snapshots}/adapter`
            }),
          /is inside a model's snapshot folder/,
          `${label}: output into the snapshot folder is refused`
        )
        const output = directory === '' ? '/root-output' : directory
        await binding.finetune(other, {
          trainDatasetDir: `/ckpt-train-${row}.jsonl`,
          outputParametersDir: into === 'base' ? output : `${output}/adapter`
        })
        await eventually(() => binding.activeJobs(other) === 0)
        await binding.destroyInstance(other)
        t.ok(module.FS.exists(snapshot), `${label}: snapshot kept`)
        t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), `${label}: snapshot stays out of OPFS`)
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

test("an unloaded model's snapshots stay out of OPFS while another model keeps the engine", async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    const directory = '/snapshot-owner'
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
    module.FS.set(`${directory}/${snapshotStoreName(0)}/seq-0.bin`, Uint8Array.of(1))
    await binding.destroyInstance(owner)
    await binding.finetune(other, {
      trainDatasetDir: '/snapshot-owner-train.jsonl',
      outputParametersDir: directory
    })
    await eventually(() => binding.activeJobs(other) === 0)
    await binding.destroyInstance(other)
    t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), 'snapshots stay out')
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

test('unload saves the latest turn but never an ephemeral one, even when it failed', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(unloadFlushEngine)
  try {
    for (const [ephemeral, failed, expected] of [
      [false, false, 3],
      [false, true, 3],
      [true, false, 1],
      [true, true, 1]
    ]) {
      const directory = `unload-flush-${ephemeral}-${failed}`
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
      t.alike(saved.bytes, Uint8Array.of(expected), `ephemeral ${ephemeral}, failed ${failed}`)
    }
  } finally {
    opfs.restore()
  }
})

test('unload saves a conversation whose only request failed', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(unloadFlushEngine)
  try {
    const directory = 'unload-flush-only-failed'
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
    t.alike(saved.bytes, Uint8Array.of(3), 'saved')
  } finally {
    opfs.restore()
  }
})

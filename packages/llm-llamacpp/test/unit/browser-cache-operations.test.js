'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { persistenceOrderingEngine } = require('../mocks/browser-engine.js')
const {
  eventually,
  fsError,
  installNavigator,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsWrite,
  snapshotStoreName
} = require('../mocks/browser-opfs.js')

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

test('browser cache persistence separates writable, base, and ephemeral paths', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(cacheLifecycleEngine)
  try {
    const base = '/cache-contract'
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
    t.ok(normal.engine.module.baseHydrated.has(basePath), 'base hydrated')
    t.is(baseFile.createWritableCount, 0, 'base never persisted')
    await binding.runJob(
      normal,
      [{ type: 'text', input: 'second', cacheKey: secondPath, generationParams: {} }],
      false
    )
    await eventually(() => binding.activeJobs(normal) === 0)
    const firstFile = directory.children.get('first.bin')
    t.ok(firstFile?.bytes.byteLength > 0, 'previous key persisted on switch')
    await binding.destroyInstance(normal)
    const secondFile = directory.children.get('second.bin')
    t.ok(secondFile?.bytes.byteLength > 0, 'active key flushed before unload')
    t.is(baseFile.createWritableCount, 0, 'base untouched on unload')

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
    t.is(ephemeralFile.createWritableCount, 0, 'ephemeral never auto-persisted')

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
    t.is(explicitFile.createWritableCount, 0, 'explicit path initially memory-only')
    explicitFile.failWrite = null
    await binding.saveCache(explicit, explicitPath)
    t.ok(explicitFile.createWritableCount > 0, 'explicit save persists')
    await binding.destroyInstance(explicit)
  } finally {
    opfs.restore()
  }
})

test('without OPFS an ephemeral cache key is admitted and a persistent one is refused', async (t) => {
  const environment = installNavigator(undefined)
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
    await binding.activate(handle)
    const message = {
      type: 'text',
      input: 'hi',
      cacheKey: '/no-opfs/conv.bin',
      generationParams: {}
    }
    const admission = await binding
      .runJob(handle, [{ ...message, ephemeral: true }])
      .catch((error) => error)
    t.is(admission.accepted, true, 'ephemeral key admitted')
    await eventually(() => binding.activeJobs(handle) === 0)
    t.alike(handle.engine.module.FS.bytes('/no-opfs/conv.bin'), Uint8Array.of(1), 'run wrote it')
    await t.exception.all(
      () => binding.runJob(handle, [message]),
      /Persistent browser cache keys require OPFS/,
      'persistent key refused'
    )
    await binding.destroyInstance(handle)
  } finally {
    environment.restore()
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

test('discard of a directory key leaves its contents, as natively', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (const cooperative of [false, true]) {
      const label = cooperative ? 'cooperative' : 'legacy'
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      const path = `/discard-directory-${label}`
      const sentinel = `${path}/sentinel.bin`
      await opfsWrite(root, sentinel, Uint8Array.of(1))
      const directory = await opfsDirectory(root, path, false)
      const handle = binding.createInstance(
        {},
        { path: '', config: { parallel: cooperative ? '2' : '1' } },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      module.FS.set(sentinel, Uint8Array.of(2))
      await binding.discardCache(handle, path)
      t.is(handle.files.cachePaths.size, 0, `not tracked ${label}`)
      t.alike(
        directory.children.get('sentinel.bin').bytes,
        Uint8Array.of(1),
        `durable sentinel preserved ${label}`
      )
      t.alike(module.FS.bytes(sentinel), Uint8Array.of(2), `MEMFS sentinel preserved ${label}`)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('cache calls before load report that the model is not loaded', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
    for (const operation of ['saveCache', 'discardCache']) {
      await t.exception.all(
        () => binding[operation](handle, '/not-loaded/conv.bin'),
        /Model is not loaded/,
        operation
      )
    }
  } finally {
    opfs.restore()
  }
})

test('cache calls after unload report that the model is not loaded', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    const directory = '/unloaded-snapshots'
    const config = { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
    const other = binding.createInstance({}, { path: '', projectionPath: '', config }, () => {})
    const handle = binding.createInstance({}, { path: '', projectionPath: '', config }, () => {})
    await binding.activate(other)
    await binding.activate(handle)
    await binding.destroyInstance(handle)
    for (const operation of ['saveCache', 'discardCache']) {
      await t.exception.all(
        () => binding[operation](handle, `${directory}/${snapshotStoreName(0)}/conv.bin`),
        /Model is not loaded/,
        operation
      )
    }
    await binding.destroyInstance(other)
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

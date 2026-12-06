'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { persistenceOrderingEngine } = require('./helpers/browser-engine-fixtures.js')
const {
  deferred,
  eventually,
  fsError,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsWrite
} = require('./helpers/browser-files-fixtures.js')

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

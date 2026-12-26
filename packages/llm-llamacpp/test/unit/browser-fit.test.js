'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { fileBytes, installOpfsRoot } = require('../mocks/browser-opfs.js')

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
          // Mirrors binding.cpp and fitUnknownReason (FitLoadParams.hpp): the
          // config is validated, then the reason is put in qvac_web_result().
          // binding.browser.js answers a cpu load itself.
          const file = mounted.get(args[0])
          const config = JSON.parse(args[1])
          const [, , hasMinCtx, minCtx, hasMargin, margin] = args
          const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
          if (header.byteLength < 8 || String.fromCharCode(...header.slice(0, 4)) !== 'GGUF') {
            result = JSON.stringify({ error: 'invalid GGUF header', code: 'INVALID_ARGUMENT' })
            return -1
          }
          if (config.ctx_size === 'not-a-number') {
            result = JSON.stringify({ error: 'invalid ctx_size', code: 'INVALID_ARGUMENT' })
            return -1
          }
          const answer = (reason) => {
            result = JSON.stringify({ reason })
            return 0
          }
          if (config.lora) return answer('lora-adapter')
          for (const [has, value, key, unit] of [
            [hasMinCtx, minCtx, 'minCtxSize', 'count'],
            [hasMargin, margin, 'marginBytes', 'byte count']
          ]) {
            if (has && (!Number.isFinite(value) || value < 0)) {
              const error = `assessFit: ${key} must be a non-negative ${unit}`
              result = JSON.stringify({ error, code: 'INVALID_ARGUMENT' })
              return -1
            }
          }
          if (config.fit === 'off') return answer('fit-disabled')
          return answer('measurement-failed')
        })()
      }
      if (name === 'qvac_web_result') return result
      return 0
    }
  }
}

test('a fatal error while assessFit mounts retires the engine for loaded models', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  binding._setEngineFactoryForTest(fitValidationEngine)
  try {
    mounted.set(
      '/models/model.gguf',
      fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))
    )
    const loaded = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(loaded)
    loaded.engine.module.FS.mount = () => {
      throw new WebAssembly.RuntimeError('aborted')
    }
    await t.exception(
      () => binding.assessFit({ modelPath: '/models/model.gguf' }),
      /aborted/,
      'assessFit reports the abort'
    )
    t.ok(loaded.failure, 'the loaded model sees the engine retired')
    await binding.destroyInstance(loaded)
  } finally {
    globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('a fatal error while unmounting retires the engine', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  binding._setEngineFactoryForTest(fitValidationEngine)
  const abort = () => {
    throw new WebAssembly.RuntimeError('aborted')
  }
  try {
    mounted.set(
      '/models/model.gguf',
      fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))
    )
    // After assessFit: the loaded model sees the engine retired.
    const loaded = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(loaded)
    loaded.engine.module.FS.unmount = abort
    await t.exception(
      () => binding.assessFit({ modelPath: '/models/model.gguf' }),
      /aborted/,
      'assessFit reports the abort'
    )
    t.ok(loaded.failure, 'assessFit unmount retires the engine')
    await binding.destroyInstance(loaded)

    // At unload: the unload completes on the retired engine.
    const model = binding.createInstance(
      {},
      { path: '/models/model.gguf', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(model)
    model.engine.module.FS.unmount = abort
    const unloadError = await binding.destroyInstance(model).then(
      () => null,
      (error) => error
    )
    t.is(unloadError, null, 'unload completes')
    t.ok(model.failure, 'unload unmount retires the engine')
  } finally {
    globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('a fatal error in mount cleanup is not hidden by the failure before it', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  const mounted = new Map()
  globalThis[MOUNTED_FILES_KEY] = mounted
  binding._setEngineFactoryForTest(fitValidationEngine)
  const gguf = Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0])
  try {
    mounted.set('/models/model.gguf', fileBytes('model.gguf', gguf))
    mounted.set('/models/projector.gguf', fileBytes('projector.gguf', gguf))

    // A failed mount, then a fatal removal of its folder.
    const peer = binding.createInstance({}, { path: '', projectionPath: '', config: {} }, () => {})
    await binding.activate(peer)
    peer.engine.module.FS.mount = () => {
      throw new Error('mount failed')
    }
    peer.engine.module.FS.rmdir = () => {
      throw new WebAssembly.RuntimeError('aborted')
    }
    await t.exception(
      () => binding.assessFit({ modelPath: '/models/model.gguf' }),
      /aborted/,
      'assessFit reports the abort'
    )
    t.ok(peer.failure, 'the peer model sees the engine retired')
    await binding.destroyInstance(peer)

    // A failed unmount, then a fatal one.
    const model = binding.createInstance(
      {},
      { path: '/models/model.gguf', projectionPath: '/models/projector.gguf', config: {} },
      () => {}
    )
    await binding.activate(model)
    let unmounts = 0
    model.engine.module.FS.unmount = () => {
      unmounts++
      if (unmounts === 1) throw new Error('unmount failed')
      throw new WebAssembly.RuntimeError('aborted')
    }
    const unloadError = await binding.destroyInstance(model).then(
      () => null,
      (error) => error
    )
    t.is(unmounts, 2, 'both mounts were unmounted')
    t.is(unloadError, null, 'unload completes')
    t.ok(model.failure, 'unload retires the engine')

    // A failed unmount, then a fatal removal of the next mount's folder.
    const other = binding.createInstance(
      {},
      { path: '/models/model.gguf', projectionPath: '/models/projector.gguf', config: {} },
      () => {}
    )
    await binding.activate(other)
    let failedUnmount = false
    other.engine.module.FS.unmount = () => {
      if (failedUnmount) return
      failedUnmount = true
      throw new Error('unmount failed')
    }
    other.engine.module.FS.rmdir = () => {
      throw new WebAssembly.RuntimeError('aborted')
    }
    const otherError = await binding.destroyInstance(other).then(
      () => null,
      (error) => error
    )
    t.is(otherError, null, 'unload after a fatal removal completes')
    t.ok(other.failure, 'a fatal removal retires the engine')
  } finally {
    globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('browser assessFit hands the engine the budget and returns its reason as is', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/models/model.gguf', fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))]
  ])
  const calls = []
  binding._setEngineFactoryForTest(() => {
    const engine = fitValidationEngine()
    engine.ccall = (name, _returnType, _types, args) => {
      if (name === 'qvac_web_validate_fit') {
        calls.push(args.slice(2))
        return 0
      }
      // A reason the browser has never heard of, as a future native one.
      if (name === 'qvac_web_result') return JSON.stringify({ reason: 'some-new-reason' })
      return 0
    }
    return engine
  })
  try {
    for (const [request, budget] of [
      [{}, [0, 0, 0, 0]],
      [{ minCtxSize: 512, marginBytes: 0 }, [1, 512, 1, 0]],
      [{ minCtxSize: -1, marginBytes: Infinity }, [1, -1, 1, Infinity]],
      // As natively, null reads as absent.
      [{ minCtxSize: null, marginBytes: null, config: null }, [0, 0, 0, 0]]
    ]) {
      const result = await binding
        .assessFit({ modelPath: '/models/model.gguf', ...request })
        .catch((error) => error)
      t.alike(
        result,
        { status: 'unknown', devices: [], stats: {}, reason: 'some-new-reason' },
        `reason passed through ${JSON.stringify(budget)}`
      )
      t.alike(calls.pop(), budget, `budget handed over as is ${JSON.stringify(budget)}`)
    }
  } finally {
    globalThis[MOUNTED_FILES_KEY] = previous
  }
})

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
      reason: 'measurement-failed'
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
      /marginBytes must be a non-negative byte count/
    )
    t.alike(
      await binding
        .assessFit({
          modelPath: '/models/model.gguf',
          marginBytes: -1,
          config: { device: 'cpu' }
        })
        .catch((error) => error),
      { status: 'unknown', devices: [], stats: {}, reason: 'cpu-load' },
      'a cpu load is answered before its budget is checked'
    )
    // The order of the reasons and the budget is fitUnknownReason's, tested in
    // test_fit_unknown_reason.cpp; here the engine's verdict is passed through.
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

test('browser assessFit rejects an invalid asset path before the engine validates it', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/models/model.gguf', fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))]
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
    for (const [request, message] of [
      [{ modelPath: 'relative.gguf' }, /absolute OPFS path, got: relative\.gguf/],
      [{ modelPath: '/models/m-00002-of-00002.gguf' }, /must be loaded from its first shard/],
      [
        { modelPath: '/models/model.gguf', config: { 'spec-draft-model': 'draft.gguf' } },
        /absolute OPFS path, got: draft\.gguf/
      ]
    ]) {
      await t.exception.all(() => binding.assessFit(request), message, JSON.stringify(request))
    }
    t.absent(calls.includes('qvac_web_validate_fit'), 'no invalid path reached the engine')
  } finally {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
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
        { status: 'unknown', devices: [], stats: {}, reason: 'measurement-failed' },
        `fresh engine succeeds ${iteration + 1}`
      )
      t.is(factoryCalls, 2, `failed engine retired ${iteration + 1}`)
    }
  } finally {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('assessFit queued behind a fatal engine error runs on a fresh engine 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const fitCalls = []
    let loads = 0
    binding._setEngineFactoryForTest(() => {
      const engine = loads++
      return {
        FS: {
          filesystems: { WORKERFS: { stream_ops: { read() {} } } },
          mkdirTree() {},
          mount() {},
          unmount() {},
          rmdir() {}
        },
        ccall(name) {
          if (name === 'qvac_web_create') return 1
          if (name === 'qvac_web_run') throw new WebAssembly.RuntimeError('aborted')
          if (name === 'qvac_web_validate_fit') fitCalls.push(engine)
          if (name === 'qvac_web_result') return '{}'
          return 0
        }
      }
    })
    const handle = binding.createInstance({}, {}, () => {})
    await binding.activate(handle)
    const run = binding.runJob(handle, [{ type: 'text', input: '[]' }])
    const previous = globalThis[MOUNTED_FILES_KEY]
    globalThis[MOUNTED_FILES_KEY] = new Map([
      ['/models/model.gguf', { name: 'model.gguf', size: 0 }]
    ])
    const fit = await binding.assessFit({ modelPath: '/models/model.gguf' }).finally(() => {
      globalThis[MOUNTED_FILES_KEY] = previous
    })
    t.is(fit.status, 'unknown', `fit answered ${iteration + 1}`)
    t.alike(fitCalls, [1], `fit never reaches the dead engine ${iteration + 1}`)
    await run.catch(() => {})
    await binding.destroyInstance(handle)
  }
})

test('browser assessFit hands the engine the mounted asset paths', async (t) => {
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
    const result = await binding.assessFit({
      modelPath: '/fit/model.gguf',
      config: {
        device: 'gpu',
        lora: '/fit/a,b.gguf',
        'spec-type': 'draft-dflash',
        spec_draft_model: '/fit/draft.gguf',
        ctx_size: '256'
      }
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
    t.is(config.lora, '"/fit/a,b.gguf"', 'the adapter is named, not opened')
    t.ok(/^\/qvac-files\/\d+\/draft\.gguf$/.test(config.spec_draft_model), config.spec_draft_model)
    t.is(config.ctx_size, '256')
  } finally {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('browser assessFit names a LoRA adapter that is not downloaded yet, as natively', async (t) => {
  const opfs = installOpfsRoot()
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/fit/model.gguf', fileBytes('model.gguf', Uint8Array.from([71, 71, 85, 70, 3, 0, 0, 0]))]
  ])
  const configs = []
  binding._setEngineFactoryForTest(() => {
    const engine = fitValidationEngine()
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_validate_fit') configs.push(JSON.parse(args[1]))
      return ccall.call(this, name, returnType, types, args)
    }
    return engine
  })
  try {
    // Native neither opens nor parses the adapter path.
    for (const [lora, passed] of [
      ['/fit/missing-adapter.gguf', '/fit/missing-adapter.gguf'],
      ['adapter.gguf', 'adapter.gguf'],
      ['/fit/adapter-00002-of-00003.gguf', '/fit/adapter-00002-of-00003.gguf'],
      [',', '","']
    ]) {
      t.alike(
        await binding
          .assessFit({ modelPath: '/fit/model.gguf', config: { device: 'gpu', lora } })
          .catch((error) => error),
        { status: 'unknown', devices: [], stats: {}, reason: 'lora-adapter' },
        lora
      )
      t.is(configs.pop()?.lora, passed, `${lora} reaches the engine unmounted`)
    }
  } finally {
    opfs.restore()
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

test('browser CPU assessFit checks only the model, as natively', async (t) => {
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
      'spec-type': 'draft-dflash',
      spec_draft_model: '/fit/missing-draft.gguf'
    }
    t.alike(
      await binding.assessFit({ modelPath: '/fit/model.gguf', config }).catch((error) => error),
      { status: 'unknown', devices: [], stats: {}, reason: 'cpu-load' },
      'cpu-load without companions'
    )
    for (const [request, label] of [
      [{ modelPath: '/fit/missing-model.gguf', config }, 'missing model still rejects'],
      [
        { modelPath: '/fit/model.gguf', config: { ...config, device: 'gpu' } },
        'a GPU load still needs its draft model'
      ]
    ]) {
      const error = await binding.assessFit(request).then(
        () => null,
        (rejection) => rejection
      )
      t.is(error?.name, 'NotFoundError', `${label}`)
    }
    t.absent(calls.includes('qvac_web_validate_fit'), 'no GPU load reached the engine')
  } finally {
    opfs.restore()
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  }
})

'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const {
  completedFinetuneEngine,
  finetuneEngine,
  nextEngineIsFresh,
  persistenceOrderingEngine
} = require('../mocks/browser-engine.js')
const {
  committedDirectory,
  deferred,
  eventually,
  fsError,
  installOpfsRoot,
  opfsDirectory,
  opfsWrite,
  writeCommittedCheckpoint
} = require('../mocks/browser-opfs.js')

test('browser finetune rejects unsafe persistent paths before admission', async (t) => {
  binding._setEngineFactoryForTest(finetuneEngine)
  const keys = [
    'trainDatasetDir',
    'outputParametersDir',
    'checkpointSaveDir',
    'evalDatasetPath',
    'chatTemplatePath'
  ]
  const handle = binding.createInstance({}, { path: '', projectionPath: '', config: {} }, () => {})
  await binding.activate(handle)
  for (const key of keys) {
    for (const unsafe of ['/unsafe/../escape', '/unsafe/..\0suffix']) {
      const label = `${key}=${JSON.stringify(unsafe)}`
      const params = {
        trainDatasetDir: '/train.jsonl',
        outputParametersDir: '/output',
        checkpointSaveDir: '/checkpoints',
        [key]: unsafe
      }
      let failure = null
      try {
        await binding.finetune(handle, params)
      } catch (error) {
        failure = error
      }
      t.ok(failure instanceof TypeError, `${label} rejected`)
      t.is(binding.activeJobs(handle), 0, `${label} not admitted`)
      t.is(handle.files.checkpointSaveDir, null, `${label} has no side effect`)
    }
  }
  for (const value of [0, false]) {
    let failure = null
    try {
      await binding.finetune(handle, {
        trainDatasetDir: '/train.jsonl',
        outputParametersDir: '/output',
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
  // As natively, an invalid parameter is refused even while the model is busy.
  const opfs = installOpfsRoot()
  try {
    await binding.finetune(handle, { trainDatasetDir: '/busy.jsonl', outputParametersDir: '/busy' })
    t.is(binding.activeJobs(handle), 1, 'model busy')
    await t.exception.all(
      () => binding.finetune(handle, { trainDatasetDir: '/train.jsonl', outputParametersDir: '' }),
      /outputParametersDir must be a non-empty string/,
      'busy model still refuses an invalid parameter'
    )
    t.is(
      await binding.finetune(handle, {
        trainDatasetDir: '/train.jsonl',
        outputParametersDir: '/o'
      }),
      false,
      'busy model declines a valid finetune'
    )
    await binding.cancel(handle, 0)
  } finally {
    opfs.restore()
  }
  await binding.destroyInstance(handle)
})

test('browser finetune reads a null optional path as unset and refuses a null required one', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneEngine)
  try {
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    await t.exception.all(
      () => binding.finetune(handle, { trainDatasetDir: null, outputParametersDir: '/null-out' }),
      /trainDatasetDir must be a non-empty string/,
      'a null required path is refused'
    )
    // As natively, null leaves an optional path unset.
    const id = await binding
      .finetune(handle, {
        trainDatasetDir: '/null-train.jsonl',
        outputParametersDir: '/null-out',
        checkpointSaveDir: null,
        evalDatasetPath: null,
        chatTemplatePath: null
      })
      .catch((error) => error)
    t.ok(Number.isInteger(id), 'null optional paths admitted')
    if (Number.isInteger(id)) {
      t.is(handle.files.checkpointSaveDir, '/checkpoints', 'the default checkpoint folder')
      await eventually(() => handle.engine.module.finetuneParams.length === 1)
      const params = handle.engine.module.finetuneParams[0]
      t.is(params.checkpointSaveDir, '/checkpoints', 'the engine gets the default folder')
      t.is(params.evalDatasetPath, null, 'the engine reads a null eval dataset as unset')
      t.is(params.chatTemplatePath, null, 'the engine reads a null chat template as unset')
      await binding.cancel(handle, 0)
    }
    await binding.destroyInstance(handle)
  } finally {
    opfs.restore()
  }
})

test('browser finetune reads a null numeric option as unset and rejects non-finite ones', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneEngine)
  try {
    // As natively, null is unset: it reaches the engine, which uses the default.
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    const id = await binding.finetune(handle, {
      trainDatasetDir: '/numeric-train.jsonl',
      outputParametersDir: '/numeric-output',
      learningRate: null
    })
    t.ok(Number.isInteger(id), 'null admitted')
    await eventually(() => handle.engine.module.finetuneParams.length === 1)
    t.is(handle.engine.module.finetuneParams[0].learningRate, null, 'null forwarded')
    await binding.cancel(handle, 0)
    await binding.destroyInstance(handle)
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const events = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => events.push({ event, error })
      )
      await binding.activate(handle)
      await binding.finetune(handle, {
        trainDatasetDir: '/numeric-train.jsonl',
        outputParametersDir: '/numeric-output',
        learningRate: value
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(events.at(-1).event, 'Error', `${String(value)} rejected`)
      t.ok(events.at(-1).error instanceof TypeError, `${String(value)} type error`)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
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
      await binding.finetune(first, params)
      await eventually(() => destination.activeWritables === 1)
      await t.exception.all(
        () => binding.runJob(first, [{ type: 'text', input: '[]', generationParams: {} }]),
        /already set or being processed/,
        `run remains exclusive ${iteration + 1}`
      )
      t.is(await binding.finetune(first, params), false, `second finetune blocked ${iteration + 1}`)

      await binding.finetune(second, params)
      await new Promise((resolve) => setTimeout(resolve, 0))
      t.is(
        module.finetuneCalls,
        finetuneCallsBefore + 1,
        `cross-handle native call blocked ${iteration + 1}`
      )
      destination.writeGate = null
      gate.resolve()
      await binding.cancel(first, 1)
      await binding.cancel(second, 1)
      t.is(
        module.finetuneCalls,
        finetuneCallsBefore + 2,
        `cross-handle finetune completed ${iteration + 1}`
      )

      const nextId = await binding.finetune(first, params)
      t.ok(Number.isInteger(nextId), `finetune admitted after persistence ${iteration + 1}`)
      await binding.cancel(first, 1)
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

test('checkpoint restore loads only pause checkpoints and keeps other files under checkpointSaveDir', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(finetuneInputEngine)
  try {
    const run = '/input-in-checkpoints'
    const checkpoint = `${run}/pause_checkpoint_step_1`
    const periodic = `${run}/checkpoint_step_1`
    const cache = `${run}/session.bin`
    await opfsWrite(opfs.root, `${run}/train.txt`, Uint8Array.of(3))
    await writeCommittedCheckpoint(opfs.root, checkpoint, { 'state.bin': Uint8Array.of(1) })
    await writeCommittedCheckpoint(opfs.root, periodic, { 'state.bin': Uint8Array.of(2) })
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      () => {}
    )
    await binding.activate(handle)
    const module = handle.engine.module
    t.absent(module.FS.exists(checkpoint), 'the pause checkpoint is restored from OPFS')
    module.FS.set(cache, Uint8Array.of(5))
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
      Uint8Array.of(3),
      'dataset present after restore'
    )
    t.alike(
      module.finetuneInputs[before].probes,
      [Uint8Array.of(1), null, Uint8Array.of(5)],
      'engine sees the pause checkpoint and the cache, not the periodic checkpoint'
    )
    await binding.destroyInstance(handle)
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

test('a fatal error while persisting is reported over a failing progress listener', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = completedFinetuneEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_finetune') {
        options.qvacEmit(args[0], args[1], 'FinetuneProgress', '{}')
        const open = module.FS.open
        module.FS.open = function (path, ...rest) {
          if (String(path).endsWith('adapter.gguf')) {
            throw new WebAssembly.RuntimeError('aborted')
          }
          return open.call(this, path, ...rest)
        }
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    const errors = []
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      (_owner, event, _data, error) => {
        if (event === 'FinetuneProgress') throw new Error('listener failed')
        if (event === 'Error') errors.push(error)
      }
    )
    await binding.activate(handle)
    await binding.finetune(handle, {
      trainDatasetDir: '/fatal-persist-train.txt',
      outputParametersDir: '/fatal-persist-output',
      checkpointSaveDir: '/fatal-persist-checkpoints'
    })
    await eventually(() => errors.length > 0)
    t.ok(errors[0] instanceof WebAssembly.RuntimeError, errors[0]?.message)
  } finally {
    opfs.restore()
  }
})

test('a fatal native finetune error is reported over a failing progress listener', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = completedFinetuneEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_finetune') {
        options.qvacEmit(args[0], args[1], 'FinetuneProgress', '{}')
        return Promise.reject(new WebAssembly.RuntimeError('unreachable'))
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    const errors = []
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      (_owner, event, _data, error) => {
        if (event === 'FinetuneProgress') throw new Error('listener failed')
        if (event === 'Error') errors.push(error)
      }
    )
    await binding.activate(handle)
    await binding.finetune(handle, {
      trainDatasetDir: '/fatal-native-train.txt',
      outputParametersDir: '/fatal-native-output',
      checkpointSaveDir: '/fatal-native-checkpoints'
    })
    await eventually(() => errors.length > 0)
    t.ok(errors[0] instanceof WebAssembly.RuntimeError, errors[0]?.message)
  } finally {
    opfs.restore()
  }
})

test('a finetune that completes and then traps reports the retired engine, not success', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => {
    const module = completedFinetuneEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, returnType, types, args) {
      const result = ccall.call(this, name, returnType, types, args)
      if (name !== 'qvac_web_finetune') return result
      return result.then(() => {
        throw new WebAssembly.RuntimeError('unreachable')
      })
    }
    return module
  })
  try {
    const terminals = []
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      (_owner, event, data, error) => {
        if (event === 'JobEnded' || event === 'Error') terminals.push({ event, data, error })
      }
    )
    await binding.activate(handle)
    await binding.finetune(handle, {
      trainDatasetDir: '/retired-train.txt',
      outputParametersDir: '/retired-output',
      checkpointSaveDir: '/retired-checkpoints'
    })
    await eventually(() => terminals.length > 0)
    t.ok(handle.failure, 'engine retired')
    t.alike(
      terminals.map(({ event }) => event),
      ['Error'],
      'no COMPLETED for an adapter that never reached OPFS'
    )
    t.is(terminals[0].error, handle.failure)
  } finally {
    opfs.restore()
  }
})

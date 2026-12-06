'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const {
  CHECKPOINT_COMPLETE_BYTES,
  CHECKPOINT_COMPLETE_FILE
} = require('../../browser/checkpoint-files.js')
const {
  completedFinetuneEngine,
  finetuneEngine,
  nextEngineIsFresh,
  persistenceOrderingEngine
} = require('./helpers/browser-engine-fixtures.js')
const {
  committedDirectory,
  deferred,
  eventually,
  fsError,
  installOpfsRoot,
  opfsDirectory,
  opfsWrite
} = require('./helpers/browser-files-fixtures.js')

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

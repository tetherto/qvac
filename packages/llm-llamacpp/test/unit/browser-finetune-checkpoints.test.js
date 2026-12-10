'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { CHECKPOINT_COMPLETE_FILE } = require('../../browser/checkpoint-files.js')
const { completedFinetuneEngine, persistenceOrderingEngine } = require('../mocks/browser-engine.js')
const {
  committedDirectory,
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

test('browser checkpoint callback rejects unsafe paths without poisoning unload', async (t) => {
  let callbacks
  binding._setEngineFactoryForTest((options) => {
    callbacks = options
    return checkpointRetryEngine(options)
  })
  const handle = binding.createInstance({}, { path: '', projectionPath: '', config: {} }, () => {})
  await binding.activate(handle)
  for (const unsafe of ['/callback/../escape', '/callback/..\0suffix/escape']) {
    await t.exception.all(
      () => callbacks.qvacPersistPath(handle.native, unsafe),
      /Invalid OPFS path/,
      `unsafe callback rejected: ${JSON.stringify(unsafe)}`
    )
  }
  await binding.destroyInstance(handle)
  t.pass('unload succeeds')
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

test('a pause checkpoint whose copy and deletion failed is not copied again before unload 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(checkpointRetryEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/uncopied-cleanup-${iteration}`
      await opfsWrite(root, `${checkpointRoot}/pause_checkpoint_step_1/state.bin`, Uint8Array.of(0))
      const pauseDirectory = await opfsDirectory(
        root,
        `${checkpointRoot}/pause_checkpoint_step_1`,
        false
      )
      // Every copy of the pause checkpoint fails until the job has ended.
      let copiesFail = true
      pauseDirectory.failDescendantFile = {
        get enabled() {
          return copiesFail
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
      await binding.finetune(handle, {
        trainDatasetDir: `/uncopied-cleanup-train-${iteration}.jsonl`,
        outputParametersDir: `/uncopied-cleanup-output-${iteration}`,
        checkpointSaveDir: checkpointRoot,
        checkpointKind: 'pause_checkpoint'
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      copiesFail = false
      t.ok(
        errors.some((error) => /QuotaExceededError/.test(error?.message)),
        `checkpoint copy failure reported ${iteration + 1}`
      )
      const directory = await opfsDirectory(root, checkpointRoot, false)
      directory.failRemove = fsError('NoModificationAllowedError')
      await t.exception.all(
        () => binding.cancel(handle, 0),
        /NoModificationAllowedError/,
        `cleanup failure surfaced ${iteration + 1}`
      )
      directory.failRemove = null
      await binding.destroyInstance(handle)
      t.absent(
        directory.children.get('pause_checkpoint_step_1'),
        `unload removed the pause checkpoint ${iteration + 1}`
      )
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
      await binding.finetune(handle, {
        trainDatasetDir: `/completed-train-${iteration}.txt`,
        outputParametersDir: `/completed-output-${iteration}`,
        checkpointSaveDir
      })
      await binding.cancel(handle, 1)
      const checkpoints = await opfsDirectory(root, checkpointSaveDir, false)
      t.absent(
        checkpoints.children.get('pause_checkpoint_step_1'),
        `completed pause checkpoint removed ${iteration + 1}`
      )
      t.ok(
        checkpoints.children.get('checkpoint_step_2'),
        `completed periodic checkpoint kept ${iteration + 1}`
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

test('a completed finetune whose output write fails leaves no pause checkpoint to resume 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  const resumed = []
  binding._setEngineFactoryForTest((options) => {
    const module = completedFinetuneEngine(options)
    const ccall = module.ccall
    module.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_finetune') {
        const { checkpointSaveDir } = JSON.parse(args[2])
        resumed.push(module.FS.exists(`${checkpointSaveDir}/pause_checkpoint_step_1/state.bin`))
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return module
  })
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointSaveDir = `/failed-output-checkpoints-${iteration}`
      const output = `/failed-output-${iteration}`
      await writeCommittedCheckpoint(root, `${checkpointSaveDir}/pause_checkpoint_step_1`, {
        'state.bin': Uint8Array.of(0)
      })
      await opfsWrite(root, `${output}/adapter.gguf`, Uint8Array.of(0))
      const adapter = (await opfsDirectory(root, output, false)).children.get('adapter.gguf')
      adapter.failWrite = fsError('QuotaExceededError')
      const errors = []
      const first = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(first)
      resumed.length = 0
      await binding.finetune(first, {
        trainDatasetDir: `/failed-output-train-${iteration}.txt`,
        outputParametersDir: output,
        checkpointSaveDir
      })
      await eventually(() => binding.activeJobs(first) === 0)
      t.ok(
        errors.some((error) => /QuotaExceededError/.test(error?.message)),
        `output write failure reported ${iteration + 1}`
      )
      const checkpoints = await opfsDirectory(root, checkpointSaveDir, false)
      t.absent(
        checkpoints.children.get('pause_checkpoint_step_1'),
        `pause checkpoint removed ${iteration + 1}`
      )
      const second = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        () => {}
      )
      await binding.activate(second)
      await binding.finetune(second, {
        trainDatasetDir: `/failed-output-train-${iteration}.txt`,
        outputParametersDir: `${output}-second`,
        checkpointSaveDir
      })
      await eventually(() => binding.activeJobs(second) === 0)
      t.alike(resumed, [true, false], `another handle starts fresh ${iteration + 1}`)
      await binding.destroyInstance(second)
      adapter.failWrite = null
      await binding.destroyInstance(first)
      t.alike(adapter.bytes, Uint8Array.of(7, 8, 9), `output persisted at unload ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('a completed finetune output is persisted at unload while pause cleanup keeps failing 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointSaveDir = `/stuck-cleanup-checkpoints-${iteration}`
      const output = `/stuck-cleanup-output-${iteration}`
      await writeCommittedCheckpoint(root, `${checkpointSaveDir}/pause_checkpoint_step_1`, {
        'state.bin': Uint8Array.of(0)
      })
      await opfsWrite(root, `${output}/adapter.gguf`, Uint8Array.of(0))
      const adapter = (await opfsDirectory(root, output, false)).children.get('adapter.gguf')
      adapter.failWrite = fsError('QuotaExceededError')
      const checkpoints = await opfsDirectory(root, checkpointSaveDir, false)
      checkpoints.failRemove = fsError('NoModificationAllowedError')
      const errors = []
      const handle = binding.createInstance(
        {},
        { path: '', projectionPath: '', config: {} },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      await binding.finetune(handle, {
        trainDatasetDir: `/stuck-cleanup-train-${iteration}.txt`,
        outputParametersDir: output,
        checkpointSaveDir
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      t.ok(
        errors.some((error) => /QuotaExceededError/.test(error?.message)),
        `output error kept ${iteration + 1}`
      )
      adapter.failWrite = null
      await t.exception.all(
        () => binding.destroyInstance(handle),
        /NoModificationAllowedError/,
        `unload reports the cleanup ${iteration + 1}`
      )
      t.alike(adapter.bytes, Uint8Array.of(7, 8, 9), `output persisted ${iteration + 1}`)
      checkpoints.failRemove = null
      await binding.destroyInstance(handle)
      t.absent(
        checkpoints.children.get('pause_checkpoint_step_1'),
        `pause checkpoint removed ${iteration + 1}`
      )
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

'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const {
  CHECKPOINT_COMPLETE_BYTES,
  CHECKPOINT_COMPLETE_FILE
} = require('../../browser/checkpoint-files.js')
const {
  finetuneEngine,
  persistenceOrderingEngine
} = require('./helpers/browser-engine-fixtures.js')
const {
  DirectoryHandle,
  deferred,
  eventually,
  installNavigator,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsWrite
} = require('./helpers/browser-files-fixtures.js')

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

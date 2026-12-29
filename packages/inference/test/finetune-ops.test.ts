import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import test from 'brittle'
import { AbortController } from 'bare-abort-controller'
import {
  clearRegistry,
  registerModel,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import {
  cancelFinetune,
  clearFinetuneRuntimeState,
  finetune as finetuneOp,
  getFinetuneState,
  getFinetuneStateFromCheckpoints,
  pauseFinetune,
  startFinetune
} from '@/plugins/builtin/llamacpp-completion/ops/finetune'
import { getRequestRegistry } from '@/runtime/index'
import { ModelType } from '@/schemas'
import { CompletionFailedError, ModelNotFoundError } from '@/errors'
import { openTestSessions } from './fixtures/sessions'

function createTempCheckpointDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'finetune-op-test-'))
}

function createPauseCheckpointDir(baseDir: string, step: number) {
  const checkpointDir = path.join(baseDir, `pause_checkpoint_step_${String(step).padStart(8, '0')}`)
  fs.mkdirSync(checkpointDir, { recursive: true })
  fs.writeFileSync(path.join(checkpointDir, 'metadata.txt'), 'epoch=0\n')
  return checkpointDir
}

function cleanupCheckpointDir(baseDir: string) {
  fs.rmSync(baseDir, { recursive: true, force: true })
}

test('finetune state: a pause checkpoint whose save was interrupted does not count', async (t) => {
  const checkpointDir = createTempCheckpointDir()
  t.teardown(() => cleanupCheckpointDir(checkpointDir))
  const options = { checkpointSaveDir: checkpointDir } as Parameters<
    typeof getFinetuneStateFromCheckpoints
  >[0]
  const interrupted = path.join(checkpointDir, 'pause_checkpoint_step_00000009')
  fs.mkdirSync(interrupted)
  fs.writeFileSync(path.join(interrupted, 'model.gguf'), 'partial')
  t.is(await getFinetuneStateFromCheckpoints(options), 'IDLE')

  createPauseCheckpointDir(checkpointDir, 5)
  t.is(await getFinetuneStateFromCheckpoints(options), 'PAUSED')
})

test('startFinetune: propagates busy rejection from model.finetune()', async (t) => {
  clearRegistry()
  const modelId = 'finetune-busy-model'
  const busyError = new CompletionFailedError(
    `Model "${modelId}" already has an active job; pause or wait for it to finish before starting finetuning`
  )

  registerModel(modelId, {
    model: {
      finetune: async function () {
        throw busyError
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/busy-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  let caughtError: unknown

  try {
    await startFinetune({
      type: 'finetune',
      modelId,
      operation: 'start',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out'
      }
    })
  } catch (error) {
    caughtError = error
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }

  t.is(caughtError, busyError)
  t.ok(caughtError instanceof CompletionFailedError)
})

test('getFinetuneStateFromCheckpoints: reports paused when any pause checkpoint exists', async (t) => {
  const checkpointDir = createTempCheckpointDir()

  try {
    createPauseCheckpointDir(checkpointDir, 7)

    const state = await getFinetuneStateFromCheckpoints({
      trainDatasetDir: '/tmp/train.jsonl',
      validation: { type: 'none' },
      outputParametersDir: '/tmp/out',
      checkpointSaveDir: checkpointDir
    })

    t.is(state, 'PAUSED')
  } finally {
    cleanupCheckpointDir(checkpointDir)
  }
})

test('startFinetune: rejects explicit start when a pause checkpoint exists', async (t) => {
  clearRegistry()
  const modelId = 'finetune-start-paused-model'
  const checkpointDir = createTempCheckpointDir()
  let finetuneCalls = 0

  createPauseCheckpointDir(checkpointDir, 4)

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        throw new Error('finetune should not be called for explicit start')
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/start-paused-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  let caughtError: unknown

  try {
    await startFinetune({
      type: 'finetune',
      modelId,
      operation: 'start',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out',
        checkpointSaveDir: checkpointDir
      }
    })
  } catch (error) {
    caughtError = error
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }

  t.is(finetuneCalls, 0)
  t.ok(caughtError instanceof CompletionFailedError)
})

test('startFinetune: rejects explicit resume when no pause checkpoint exists', async (t) => {
  clearRegistry()
  const modelId = 'finetune-resume-idle-model'
  const checkpointDir = createTempCheckpointDir()
  let finetuneCalls = 0

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        throw new Error('finetune should not be called for idle resume')
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/resume-idle-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  let caughtError: unknown

  try {
    await startFinetune({
      type: 'finetune',
      modelId,
      operation: 'resume',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out',
        checkpointSaveDir: checkpointDir
      }
    })
  } catch (error) {
    caughtError = error
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }

  t.is(finetuneCalls, 0)
  t.ok(caughtError instanceof CompletionFailedError)
})

test('getFinetuneState: returns idle when no pause checkpoint exists', async (t) => {
  clearRegistry()
  const modelId = 'finetune-state-idle-model'
  const checkpointDir = createTempCheckpointDir()

  registerModel(modelId, {
    model: {
      finetune: async function () {
        throw new Error('finetune should not be called for getState')
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/state-idle-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const result = await getFinetuneState({
      type: 'finetune',
      modelId,
      operation: 'getState',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out',
        checkpointSaveDir: checkpointDir
      }
    })

    t.is(result.status, 'IDLE')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }
})

test('getFinetuneState: returns running while finetune is active', async (t) => {
  clearRegistry()
  const modelId = 'finetune-state-running-model'
  const checkpointDir = createTempCheckpointDir()
  let resolveAwait:
    | ((value: {
        op: 'finetune'
        status: 'COMPLETED'
        stats: {
          global_steps: number
          epochs_completed: number
        }
      }) => void)
    | null = null

  registerModel(modelId, {
    model: {
      finetune: async function () {
        return {
          on() {
            return this
          },
          removeListener() {
            return this
          },
          await() {
            return new Promise((resolve) => {
              resolveAwait = resolve
            })
          }
        }
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/state-running-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const startPromise = startFinetune({
      type: 'finetune',
      modelId,
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out',
        checkpointSaveDir: checkpointDir
      }
    })

    const result = await getFinetuneState({
      type: 'finetune',
      modelId,
      operation: 'getState',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out',
        checkpointSaveDir: checkpointDir
      }
    })

    t.is(result.status, 'RUNNING')

    // Yield to let startFinetune reach model.finetune().await() and set resolveAwait.
    await new Promise<void>((r) => setTimeout(r, 0))
    resolveAwait!({
      op: 'finetune',
      status: 'COMPLETED',
      stats: {
        global_steps: 1,
        epochs_completed: 1
      }
    })

    await startPromise
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }
})

test('finetune: omitted operation preserves automatic addon behavior', async (t) => {
  clearRegistry()
  const modelId = 'finetune-auto-model'
  const checkpointDir = createTempCheckpointDir()
  let finetuneCalls = 0
  let receivedCheckpointDir: string | undefined

  createPauseCheckpointDir(checkpointDir, 9)

  registerModel(modelId, {
    model: {
      finetune: async function (options: { checkpointSaveDir?: string }) {
        finetuneCalls++
        receivedCheckpointDir = options.checkpointSaveDir

        return {
          on() {
            return this
          },
          removeListener() {
            return this
          },
          async await() {
            return {
              op: 'finetune' as const,
              status: 'COMPLETED' as const,
              stats: {
                global_steps: 9,
                epochs_completed: 1
              }
            }
          }
        }
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/auto-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const result = await finetuneOp({
      type: 'finetune',
      modelId,
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out',
        checkpointSaveDir: checkpointDir
      }
    })

    t.is(result.status, 'COMPLETED')
    t.is(finetuneCalls, 1)
    t.is(receivedCheckpointDir, checkpointDir)
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }
})

test('startFinetune: detaches progress listeners after completion', async (t) => {
  clearRegistry()
  const modelId = 'finetune-listener-model'
  const seenSteps: number[] = []
  const progress = {
    is_train: true,
    loss: 0.9,
    loss_uncertainty: null,
    accuracy: 0.8,
    accuracy_uncertainty: null,
    global_steps: 2,
    current_epoch: 0,
    current_batch: 2,
    total_batches: 4,
    elapsed_ms: 800,
    eta_ms: 1200
  }

  type ProgressListener = (value: typeof progress) => void
  let registeredListener: ProgressListener | null = null
  let removeListenerCalls = 0
  const handle = {
    on(event: 'stats', cb: ProgressListener) {
      t.is(event, 'stats')
      registeredListener = cb
      return handle
    },
    removeListener(event: 'stats', cb: ProgressListener) {
      t.is(event, 'stats')
      t.is(cb, registeredListener)
      removeListenerCalls++
      return handle
    },
    async await() {
      registeredListener?.(progress)
      return {
        op: 'finetune' as const,
        status: 'COMPLETED' as const,
        stats: {
          global_steps: 2,
          epochs_completed: 1
        }
      }
    }
  }

  registerModel(modelId, {
    model: {
      finetune: async function () {
        return handle
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/listener-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const result = await startFinetune(
      {
        type: 'finetune',
        modelId,
        operation: 'start',
        options: {
          trainDatasetDir: '/tmp/train.jsonl',
          validation: { type: 'none' },
          outputParametersDir: '/tmp/out'
        }
      },
      (update) => {
        seenSteps.push(update.globalSteps)
      }
    )

    t.alike(seenSteps, [2])
    t.is(result.status, 'COMPLETED')
    t.alike(result.stats, {
      globalSteps: 2,
      epochsCompleted: 1
    })
    t.is(removeListenerCalls, 1)
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('pauseFinetune: a finetune queued behind an active reader is not global-paused and does not later start', async (t) => {
  clearRegistry()
  const modelId = 'finetune-pause-queued-model'
  let pauseCalls = 0
  let finetuneCalls = 0

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        return {
          on: () => {},
          removeListener: () => {},
          await: async () => ({ status: 'COMPLETED', stats: {} })
        }
      },
      pause: async function () {
        pauseCalls++
      },
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/pause-queued-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  // A completion "reader" holds the shared per-model lane; the exclusive finetune
  // must queue behind it (never admitted).
  const reader = await getRequestRegistry().begin({
    requestId: 'reader-1',
    kind: 'completion',
    modelId
  })

  try {
    const ftPromise = startFinetune({
      type: 'finetune',
      modelId,
      operation: 'start',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out'
      }
    })
    // Let the finetune reach the exclusive-lane wait behind the reader.
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    // Pause while the finetune is only queued: it must NOT invoke the addon-global
    // pause (which cancels the active reader), and the finetune must not start once
    // the reader releases.
    const pauseResult = await pauseFinetune(modelId)
    t.is(
      pauseResult.status,
      'CANCELLED',
      'queued-only pause reports cancellation because no resumable checkpoint exists'
    )
    t.is(
      pauseCalls,
      0,
      'no addon-global pause while the finetune is only queued (would kill the reader)'
    )

    // Release the reader; the queued-then-paused finetune must not start.
    await reader[Symbol.asyncDispose]()
    const ftResult = await ftPromise
    t.is(ftResult.status, 'CANCELLED', 'queued finetune does not start after a pause')
    t.is(finetuneCalls, 0, 'model.finetune() never ran for the queued-then-paused finetune')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('pauseFinetune: with no finetune running never invokes the addon-global pause', async (t) => {
  clearRegistry()
  const modelId = 'finetune-pause-none-model'
  let pauseCalls = 0

  registerModel(modelId, {
    model: {
      finetune: async function () {
        throw new Error('finetune should not run')
      },
      pause: async function () {
        pauseCalls++
      },
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/pause-none-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const result = await pauseFinetune(modelId)
    t.is(result.status, 'PAUSED')
    t.is(pauseCalls, 0, 'no addon-global pause when no finetune is running')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('pauseFinetune: an admitted finetune is paused through model.pause()', async (t) => {
  clearRegistry()
  const modelId = 'finetune-pause-admitted-model'
  let pauseCalls = 0
  let finetuneCalls = 0
  let resolveAwait: ((value: { status: string; stats: object }) => void) | null = null

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        return {
          on: () => {},
          removeListener: () => {},
          await: () =>
            new Promise((resolve) => {
              resolveAwait = resolve
            })
        }
      },
      pause: async function () {
        pauseCalls++
        resolveAwait?.({ status: 'PAUSED', stats: {} })
      },
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/pause-admitted-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const startPromise = startFinetune({
      type: 'finetune',
      modelId,
      operation: 'start',
      options: {
        trainDatasetDir: '/tmp/train.jsonl',
        validation: { type: 'none' },
        outputParametersDir: '/tmp/out'
      }
    })
    await new Promise<void>((r) => setTimeout(r, 20))

    const pauseResult = await pauseFinetune(modelId)
    t.is(pauseResult.status, 'PAUSED')
    t.is(pauseCalls, 1, 'admitted finetune is paused via model.pause()')

    const startResult = await startPromise
    t.is(startResult.status, 'PAUSED')
    t.is(finetuneCalls, 1)
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('startFinetune: rejects a second finetune while one is already running', async (t) => {
  clearRegistry()
  const modelId = 'finetune-reject-second-model'
  let finetuneCalls = 0
  let resolveAwait: (value: { status: string; stats: object }) => void = () => {}

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        return {
          on: () => {},
          removeListener: () => {},
          await: () =>
            new Promise<{ status: string; stats: object }>((resolve) => {
              resolveAwait = resolve
            })
        }
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/reject-second-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  const options = {
    trainDatasetDir: '/tmp/train.jsonl',
    validation: { type: 'none' as const },
    outputParametersDir: '/tmp/out'
  }

  try {
    const activePromise = startFinetune({ type: 'finetune', modelId, operation: 'start', options })
    await new Promise<void>((r) => setTimeout(r, 20))

    let secondError: unknown
    try {
      await startFinetune({ type: 'finetune', modelId, operation: 'start', options })
    } catch (error) {
      secondError = error
    }
    t.ok(
      secondError instanceof CompletionFailedError,
      'a second finetune while one is active is rejected'
    )
    t.is(finetuneCalls, 1, 'the second finetune never reached the addon')

    // Let the first finish so the model frees.
    resolveAwait({ status: 'COMPLETED', stats: {} })
    t.is((await activePromise).status, 'COMPLETED')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('startFinetune: rejects a second finetune while the first is pausing', async (t) => {
  clearRegistry()
  const modelId = 'finetune-reject-during-pause-model'
  let finetuneCalls = 0
  let resolveActiveAwait: ((value: { status: string; stats: object }) => void) | null = null
  let releaseNativePause = () => {}
  let markPauseEntered = () => {}
  const pauseEntered = new Promise<void>((resolve) => {
    markPauseEntered = resolve
  })

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        return {
          on: () => {},
          removeListener: () => {},
          await: () =>
            new Promise((resolve) => {
              resolveActiveAwait = resolve
            })
        }
      },
      pause: async function () {
        // Adversarial ordering: the admitted finetune's handle settles BEFORE the
        // native pause resolves. This clears the runtime ref while pause is still in
        // flight, so the pausing barrier (not the ref) must reject a new finetune.
        markPauseEntered()
        resolveActiveAwait?.({ status: 'PAUSED', stats: {} })
        await new Promise<void>((resolve) => {
          releaseNativePause = resolve
        })
      },
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/reject-during-pause-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  const options = {
    trainDatasetDir: '/tmp/train.jsonl',
    validation: { type: 'none' as const },
    outputParametersDir: '/tmp/out'
  }

  try {
    const activePromise = startFinetune({ type: 'finetune', modelId, operation: 'start', options })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    const pausePromise = pauseFinetune(modelId)
    await pauseEntered
    // The admitted finetune has already unwound (its runtime ref is cleared), but the
    // native pause has not settled — the barrier must still reject a new finetune.
    t.is((await activePromise).status, 'PAUSED')

    let secondError: unknown
    try {
      await startFinetune({ type: 'finetune', modelId, operation: 'start', options })
    } catch (error) {
      secondError = error
    }
    t.ok(
      secondError instanceof CompletionFailedError,
      'a second finetune during pause is rejected by the barrier even after the handle settled'
    )
    t.is(finetuneCalls, 1, 'the second finetune never reached the addon')

    releaseNativePause()
    t.is((await pausePromise).status, 'PAUSED')
  } finally {
    releaseNativePause()
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('pauseFinetune: an unloaded model still raises ModelNotFoundError', async (t) => {
  clearRegistry()
  const modelId = 'finetune-pause-unloaded-model'
  unregisterModel(modelId)

  let caughtError: unknown
  try {
    await pauseFinetune(modelId)
  } catch (error) {
    caughtError = error
  }

  t.ok(caughtError instanceof ModelNotFoundError)
})

test('startFinetune: revalidates checkpoint state after the exclusive-lane wait', async (t) => {
  clearRegistry()
  const checkpointDir = createTempCheckpointDir()
  const modelId = 'finetune-revalidate-model'
  const options = {
    trainDatasetDir: '/tmp/train.jsonl',
    validation: { type: 'none' as const },
    outputParametersDir: '/tmp/out',
    checkpointSaveDir: checkpointDir
  }
  let finetuneCalls = 0

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        return {
          on: () => {},
          removeListener: () => {},
          await: async () => ({ status: 'COMPLETED', stats: {} })
        }
      },
      pause: async () => {},
      cancel: async () => {}
    } as unknown as AnyModel,
    path: '/tmp/revalidate-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  // A completion reader holds the shared lane; the exclusive finetune queues behind
  // it (a valid 'start' at its pre-admission check — checkpoint dir empty ⇒ IDLE).
  const reader = await getRequestRegistry().begin({
    requestId: 'reader-1',
    kind: 'completion',
    modelId
  })

  try {
    const ftPromise = startFinetune({ type: 'finetune', modelId, operation: 'start', options })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    // A peer pauses the model while the finetune waits — the state it validated
    // against is now stale: a paused checkpoint appears, so 'start' is disallowed.
    createPauseCheckpointDir(checkpointDir, 5)

    // Release the reader; the finetune is admitted and must re-validate before
    // model.finetune() runs.
    await reader[Symbol.asyncDispose]()

    let ftError: unknown = null
    try {
      await ftPromise
    } catch (error) {
      ftError = error
    }
    t.ok(
      ftError instanceof CompletionFailedError,
      'finetune rejects on re-validation because the checkpoint state changed while it queued'
    )
    t.is(finetuneCalls, 0, 'model.finetune never ran; the finetune was rejected before native work')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }
})

// A finetune belongs to the session that started it. These tests pin who may
// stop it: that session and the owner, nobody else.

function registerStoppableModel(modelId: string) {
  const calls = { pause: 0, cancel: 0, finetune: 0 }
  let settle: ((value: { status: string; stats: object }) => void) | null = null
  registerModel(modelId, {
    model: {
      finetune: async function () {
        calls.finetune++
        return {
          on: () => {},
          removeListener: () => {},
          await: () =>
            new Promise((resolve) => {
              settle = resolve
            })
        }
      },
      pause: async function () {
        calls.pause++
        settle?.({ status: 'PAUSED', stats: {} })
      },
      cancel: async function () {
        calls.cancel++
        settle?.({ status: 'CANCELLED', stats: {} })
      }
    } as unknown as AnyModel,
    path: '/tmp/stoppable-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })
  return calls
}

const stopOptions = {
  trainDatasetDir: '/tmp/train.jsonl',
  validation: { type: 'none' as const },
  outputParametersDir: '/tmp/out'
}

test('pauseFinetune: another session cannot pause a session finetune, its own session can', async (t) => {
  clearRegistry()
  const modelId = 'finetune-pause-other-session'
  openTestSessions(t, 'A', 'B')
  const calls = registerStoppableModel(modelId)

  try {
    const running = startFinetune({
      type: 'finetune',
      modelId,
      operation: 'start',
      options: stopOptions,
      sessionId: 'A'
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    const other = await pauseFinetune(modelId, 'B')
    t.is(other.status, 'RUNNING', "session B's pause reports the finetune still running")
    t.is(calls.pause, 0, 'the addon was not paused')

    const own = await pauseFinetune(modelId, 'A')
    t.is(own.status, 'PAUSED')
    t.is(calls.pause, 1)
    t.is((await running).status, 'PAUSED')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('cancelFinetune: another session cannot cancel a session finetune, the owner can', async (t) => {
  clearRegistry()
  const modelId = 'finetune-cancel-other-session'
  openTestSessions(t, 'A', 'B')
  const calls = registerStoppableModel(modelId)

  try {
    const running = finetuneOp({
      type: 'finetune',
      modelId,
      operation: 'start',
      options: stopOptions,
      sessionId: 'A'
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    const other = await finetuneOp({
      type: 'finetune',
      modelId,
      operation: 'cancel',
      sessionId: 'B'
    })
    t.is(other.status, 'RUNNING', "session B's cancel reports the finetune still running")
    t.is(calls.cancel, 0, 'the addon was not cancelled')

    const owner = await cancelFinetune(modelId)
    t.is(owner.status, 'CANCELLED', 'the owner may cancel any session finetune')
    t.is((await running).status, 'CANCELLED')
    t.is(calls.cancel, 1)
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('cancelFinetune: an owner invoke keeps the owner as the job session whatever the params name', async (t) => {
  clearRegistry()
  const modelId = 'finetune-owner-invoke-session'
  openTestSessions(t, 'X')
  const calls = registerStoppableModel(modelId)

  try {
    const running = finetuneOp(
      { type: 'finetune', modelId, operation: 'start', options: stopOptions, sessionId: 'X' },
      undefined,
      { signal: new AbortController().signal, requestId: 'invoke-1', sessionId: undefined }
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    const named = await finetuneOp({ type: 'finetune', modelId, operation: 'cancel' }, undefined, {
      signal: new AbortController().signal,
      requestId: 'invoke-x',
      sessionId: 'X'
    })
    t.is(named.status, 'RUNNING', 'the session the params named does not own the job')
    t.is(calls.cancel, 0)

    t.is((await cancelFinetune(modelId)).status, 'CANCELLED', 'the owner stops its own job')
    t.is((await running).status, 'CANCELLED')
    t.is(calls.cancel, 1)
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('cancelFinetune: a session invoke stops as its own session whatever the params name', async (t) => {
  clearRegistry()
  const modelId = 'finetune-session-invoke-stop'
  openTestSessions(t, 'A', 'B')
  const calls = registerStoppableModel(modelId)
  const invokeAs = (sessionId: string) => ({
    signal: new AbortController().signal,
    requestId: `invoke-${sessionId}`,
    sessionId
  })

  try {
    const running = finetuneOp(
      { type: 'finetune', modelId, operation: 'start', options: stopOptions },
      undefined,
      invokeAs('A')
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    for (const operation of ['pause', 'cancel'] as const) {
      const other = await finetuneOp(
        { type: 'finetune', modelId, operation },
        undefined,
        invokeAs('B')
      )
      t.is(other.status, 'RUNNING', `session B's ${operation} without a params session is refused`)
    }
    t.is(calls.pause + calls.cancel, 0, 'the addon was not stopped')

    const own = await finetuneOp(
      { type: 'finetune', modelId, operation: 'cancel' },
      undefined,
      invokeAs('A')
    )
    t.is(own.status, 'CANCELLED')
    t.is((await running).status, 'CANCELLED')
  } finally {
    unregisterModel(modelId)
    clearRegistry()
  }
})

test('startFinetune: under an invoke, a broad cancel from its session during the first checkpoint read stops it, 20x', async (t) => {
  openTestSessions(t, 'A')
  for (let round = 0; round < 20; round++) {
    clearRegistry()
    const modelId = `finetune-invoke-broad-cancel-${round}`
    const checkpointDir = createTempCheckpointDir()
    createPauseCheckpointDir(checkpointDir, 2)
    let finetuneCalls = 0
    registerModel(modelId, {
      model: {
        finetune: async function () {
          finetuneCalls++
          throw new Error('finetune reached')
        },
        pause: async function () {},
        cancel: async function () {}
      } as unknown as AnyModel,
      path: '/tmp/invoke-broad-cancel-model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    })
    const readdir = fs.promises.readdir
    let reads = 0
    fs.promises.readdir = (async (...args: Parameters<typeof readdir>) => {
      reads++
      if (reads === 1) getRequestRegistry().cancel({ modelId, kind: 'finetune', sessionId: 'A' })
      return readdir(...args)
    }) as typeof readdir
    try {
      const result = await finetuneOp(
        {
          type: 'finetune',
          modelId,
          operation: 'resume',
          options: {
            trainDatasetDir: '/tmp/train.jsonl',
            validation: { type: 'none' as const },
            outputParametersDir: '/tmp/out',
            checkpointSaveDir: checkpointDir
          }
        },
        undefined,
        { signal: new AbortController().signal, requestId: `invoke-A-${round}`, sessionId: 'A' }
      )
      t.is(result.status, 'CANCELLED', `round ${round}: cancelled`)
      t.is(finetuneCalls, 0, `round ${round}: training never started`)
    } finally {
      fs.promises.readdir = readdir
      unregisterModel(modelId)
      clearRegistry()
      cleanupCheckpointDir(checkpointDir)
    }
  }
})

test('startFinetune: an unload during the first checkpoint read stops it before training, 20x', async (t) => {
  for (let round = 0; round < 20; round++) {
    clearRegistry()
    const modelId = `finetune-unload-prevalidation-${round}`
    const checkpointDir = createTempCheckpointDir()
    createPauseCheckpointDir(checkpointDir, 2)
    let finetuneCalls = 0
    registerModel(modelId, {
      model: {
        finetune: async function () {
          finetuneCalls++
          throw new Error('finetune reached')
        },
        pause: async function () {},
        cancel: async function () {}
      } as unknown as AnyModel,
      path: '/tmp/unload-prevalidation-model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    })
    const readdir = fs.promises.readdir
    let reads = 0
    fs.promises.readdir = (async (...args: Parameters<typeof readdir>) => {
      reads++
      // The unload drains the model while the finetune has not begun yet.
      if (reads === 1) await getRequestRegistry().withModelDraining(modelId, async () => {})
      return readdir(...args)
    }) as typeof readdir
    try {
      const result = await startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      })
      t.is(result.status, 'CANCELLED', `round ${round}: cancelled`)
      t.is(finetuneCalls, 0, `round ${round}: the unloaded model was not trained`)
    } finally {
      fs.promises.readdir = readdir
      unregisterModel(modelId)
      clearRegistry()
      cleanupCheckpointDir(checkpointDir)
    }
  }
})

test('startFinetune: a finetune unloaded during its first checkpoint read cannot hide the next run on the model, 20x', async (t) => {
  for (let round = 0; round < 20; round++) {
    clearRegistry()
    const modelId = `finetune-stale-release-${round}`
    const checkpointDir = createTempCheckpointDir()
    createPauseCheckpointDir(checkpointDir, 2)
    let finishTraining: () => void = () => {}
    let training: () => void = () => {}
    const trainingStarted = new Promise<void>((resolve) => {
      training = resolve
    })
    registerModel(modelId, {
      model: {
        finetune: async function () {
          training()
          return {
            on: () => {},
            removeListener: () => {},
            await: () =>
              new Promise((resolve) => {
                finishTraining = () => resolve({ status: 'COMPLETED', stats: {} })
              })
          }
        },
        pause: async function () {},
        cancel: async function () {}
      } as unknown as AnyModel,
      path: '/tmp/stale-release-model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    })
    const readdir = fs.promises.readdir
    let reads = 0
    let second: Promise<unknown> | undefined
    fs.promises.readdir = (async (...args: Parameters<typeof readdir>) => {
      reads++
      if (reads === 1) {
        // An unload, as unloadModel runs it, while this first finetune has not begun;
        // then the model is back and a second finetune starts training on it.
        await getRequestRegistry().withModelDraining(modelId, async () => {
          clearFinetuneRuntimeState(modelId)
        })
        second = startFinetune({
          type: 'finetune',
          modelId,
          operation: 'resume',
          options: stateOptions(checkpointDir)
        })
        await Promise.race([
          trainingStarted,
          second.then(
            () => {},
            (error: unknown) => {
              throw error
            }
          )
        ])
      }
      return readdir(...args)
    }) as typeof readdir
    try {
      const first = await startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      })
      t.is(first.status, 'CANCELLED', `round ${round}: the unloaded finetune stopped`)
      // A third start must be refused at once: the second finetune is still training.
      const third = startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      })
      const refused = await Promise.race([
        third.then(
          () => null,
          (error: unknown) => error
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve('not refused'), 300))
      ])
      t.ok(
        refused instanceof CompletionFailedError &&
          /already has an active finetune/.test(String(refused)),
        `round ${round}: the second finetune still counts as running`
      )
      finishTraining()
      await second
      if (refused === 'not refused') {
        // It queued behind the second instead; let it finish too.
        await new Promise<void>((resolve) => setTimeout(resolve, 50))
        finishTraining()
        await third.catch(() => {})
      }
    } finally {
      fs.promises.readdir = readdir
      unregisterModel(modelId)
      clearRegistry()
      cleanupCheckpointDir(checkpointDir)
    }
  }
})

const stateOptions = (checkpointSaveDir: string) => ({
  trainDatasetDir: '/tmp/train.jsonl',
  validation: { type: 'none' as const },
  outputParametersDir: '/tmp/out',
  checkpointSaveDir
})

test('getFinetuneStateFromCheckpoints: a missing checkpoint directory is idle', async (t) => {
  const checkpointDir = createTempCheckpointDir()
  cleanupCheckpointDir(checkpointDir)

  t.is(await getFinetuneStateFromCheckpoints(stateOptions(checkpointDir)), 'IDLE')
})

test('getFinetuneStateFromCheckpoints: a checkpoint path that is a file fails', async (t) => {
  const checkpointDir = createTempCheckpointDir()
  const filePath = path.join(checkpointDir, 'not-a-directory')
  fs.writeFileSync(filePath, 'x')

  try {
    await t.exception(
      getFinetuneStateFromCheckpoints(stateOptions(filePath)),
      /Failed to inspect finetune checkpoints/
    )
  } finally {
    cleanupCheckpointDir(checkpointDir)
  }
})

test('startFinetune: a rejected explicit operation leaves the model idle and startable', async (t) => {
  clearRegistry()
  const modelId = 'finetune-rejected-operation-model'
  const checkpointDir = createTempCheckpointDir()
  let finetuneCalls = 0

  registerModel(modelId, {
    model: {
      finetune: async function () {
        finetuneCalls++
        throw new Error('finetune reached')
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/rejected-operation-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    await t.exception(
      startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      }),
      /no paused finetune checkpoint to resume/
    )

    const state = await getFinetuneState({
      type: 'finetune',
      modelId,
      operation: 'getState',
      options: stateOptions(checkpointDir)
    })
    t.is(state.status, 'IDLE')

    await t.exception(
      startFinetune({ type: 'finetune', modelId, options: stateOptions(checkpointDir) }),
      /finetune reached/
    )
    t.is(finetuneCalls, 1)
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }
})

test('getFinetuneState: an explicit resume is running as soon as it is called', async (t) => {
  clearRegistry()
  const modelId = 'finetune-resume-running-model'
  const checkpointDir = createTempCheckpointDir()
  let resolveAwait: ((value: unknown) => void) | null = null

  createPauseCheckpointDir(checkpointDir, 2)
  registerModel(modelId, {
    model: {
      finetune: async function () {
        return {
          on() {
            return this
          },
          removeListener() {
            return this
          },
          await() {
            return new Promise((resolve) => {
              resolveAwait = resolve
            })
          }
        }
      },
      pause: async function () {},
      cancel: async function () {}
    } as unknown as AnyModel,
    path: '/tmp/resume-running-model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })

  try {
    const startPromise = startFinetune({
      type: 'finetune',
      modelId,
      operation: 'resume',
      options: stateOptions(checkpointDir)
    })

    const result = await getFinetuneState({
      type: 'finetune',
      modelId,
      operation: 'getState',
      options: stateOptions(checkpointDir)
    })
    t.is(result.status, 'RUNNING')

    while (!resolveAwait) await new Promise<void>((resolve) => setTimeout(resolve, 1))
    ;(resolveAwait as (value: unknown) => void)({
      op: 'finetune',
      status: 'COMPLETED',
      stats: { global_steps: 1, epochs_completed: 1 }
    })
    await startPromise
  } finally {
    unregisterModel(modelId)
    clearRegistry()
    cleanupCheckpointDir(checkpointDir)
  }
})

test('startFinetune: a cancel during the admitted re-validation stops before training, 20x', async (t) => {
  for (let round = 0; round < 20; round++) {
    clearRegistry()
    const modelId = `finetune-cancel-revalidation-${round}`
    const checkpointDir = createTempCheckpointDir()
    createPauseCheckpointDir(checkpointDir, 2)
    let finetuneCalls = 0
    registerModel(modelId, {
      model: {
        finetune: async function () {
          finetuneCalls++
          throw new Error('finetune reached')
        },
        pause: async function () {},
        cancel: async function () {}
      } as unknown as AnyModel,
      path: '/tmp/cancel-revalidation-model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    })
    const readdir = fs.promises.readdir
    let reads = 0
    fs.promises.readdir = (async (...args: Parameters<typeof readdir>) => {
      reads++
      // The second read is the re-validation, after the finetune is admitted.
      if (reads === 2) await cancelFinetune(modelId)
      return readdir(...args)
    }) as typeof readdir
    try {
      const result = await startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      })
      t.is(result.status, 'CANCELLED', `round ${round}: cancelled`)
      t.is(finetuneCalls, 0, `round ${round}: training never started`)
    } finally {
      fs.promises.readdir = readdir
      unregisterModel(modelId)
      clearRegistry()
      cleanupCheckpointDir(checkpointDir)
    }
  }
})

test('startFinetune: a broad cancel during the first checkpoint read stops before training, 20x', async (t) => {
  for (let round = 0; round < 20; round++) {
    clearRegistry()
    const modelId = `finetune-broad-cancel-prevalidation-${round}`
    const checkpointDir = createTempCheckpointDir()
    createPauseCheckpointDir(checkpointDir, 2)
    let finetuneCalls = 0
    registerModel(modelId, {
      model: {
        finetune: async function () {
          finetuneCalls++
          throw new Error('finetune reached')
        },
        pause: async function () {},
        cancel: async function () {}
      } as unknown as AnyModel,
      path: '/tmp/broad-cancel-prevalidation-model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    })
    const readdir = fs.promises.readdir
    let reads = 0
    fs.promises.readdir = (async (...args: Parameters<typeof readdir>) => {
      reads++
      // The first read comes before the request begins in the registry.
      if (reads === 1) {
        getRequestRegistry().cancel({ modelId, kind: 'finetune', allSessions: true })
      }
      return readdir(...args)
    }) as typeof readdir
    try {
      const result = await startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      })
      t.is(result.status, 'CANCELLED', `round ${round}: cancelled`)
      t.is(finetuneCalls, 0, `round ${round}: training never started`)
    } finally {
      fs.promises.readdir = readdir
      unregisterModel(modelId)
      clearRegistry()
      cleanupCheckpointDir(checkpointDir)
    }
  }
})

test('startFinetune: a pause during the admitted re-validation cancels before training, 20x', async (t) => {
  for (let round = 0; round < 20; round++) {
    clearRegistry()
    const modelId = `finetune-pause-revalidation-${round}`
    const checkpointDir = createTempCheckpointDir()
    createPauseCheckpointDir(checkpointDir, 2)
    let finetuneCalls = 0
    let pauseCalls = 0
    registerModel(modelId, {
      model: {
        finetune: async function () {
          finetuneCalls++
          throw new Error('finetune reached')
        },
        pause: async function () {
          pauseCalls++
        },
        cancel: async function () {}
      } as unknown as AnyModel,
      path: '/tmp/pause-revalidation-model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    })
    const readdir = fs.promises.readdir
    let reads = 0
    let paused: unknown
    fs.promises.readdir = (async (...args: Parameters<typeof readdir>) => {
      reads++
      // The second read is the re-validation, after the finetune is admitted.
      if (reads === 2) paused = await pauseFinetune(modelId)
      return readdir(...args)
    }) as typeof readdir
    try {
      const result = await startFinetune({
        type: 'finetune',
        modelId,
        operation: 'resume',
        options: stateOptions(checkpointDir)
      })
      t.alike(paused, { type: 'finetune', status: 'CANCELLED' }, `round ${round}: nothing trained`)
      t.is(result.status, 'CANCELLED', `round ${round}: the start reports it`)
      t.is(pauseCalls, 0, `round ${round}: no pause of a job that does not exist`)
      t.is(finetuneCalls, 0, `round ${round}: training never started`)
    } finally {
      fs.promises.readdir = readdir
      unregisterModel(modelId)
      clearRegistry()
      cleanupCheckpointDir(checkpointDir)
    }
  }
})

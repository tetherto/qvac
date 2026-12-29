import {
  completion,
  getLastRuntimeExit,
  getReadiness,
  loggingStream,
  openSession,
  watchReadiness,
  WorkerCrashedError,
  type Readiness
} from '@qvac/sdk'
import { type Expectation, type TestResult } from '@qvac/test-suite'
import { AbstractModelExecutor } from '../abstract-model-executor.js'
import {
  workerCrashMemoryKill,
  workerCrashNativeFault,
  workerCrashTests
} from '../../../../../catalog/worker-crash-tests.js'
import { findBareChildren, waitForBareChildren } from '../../../utils/bare-worker.js'

interface Params {
  signal: NodeJS.Signals
  exitReason: string
  prompt: string
  expectedAnswerContains: string
  generationParams: Record<string, unknown>
}

const STEP_TIMEOUT_MS = 20_000
const EXIT_TIMEOUT_MS = 60_000
/** The replacement starts and loads every model again. */
const RESTORE_TIMEOUT_MS = 60_000

function within<T>(promise: Promise<T>, what: string, timeoutMs = STEP_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not happen within ${timeoutMs}ms`)),
      timeoutMs
    )
  })
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.constructor.name}(name=${error.name}, message=${error.message})`
  }
  return `non-Error: ${String(error)}`
}

async function firstState(
  watch: AsyncGenerator<Readiness>,
  reached: (readiness: Readiness) => boolean
): Promise<Readiness> {
  for (;;) {
    const { value, done } = await watch.next()
    if (done) throw new Error('the readiness watch ended')
    if (reached(value)) return value
  }
}

/**
 * The worker process of this consumer is ended by a signal while a model is
 * loaded and a stream, a readiness watch and a session are open. The stream
 * fails with the crash. The model, the watch and the session continue on the
 * worker that replaces it.
 */
export class WorkerCrashExecutor extends AbstractModelExecutor<typeof workerCrashTests> {
  pattern = /^worker-crash-/

  protected handlers = {
    [workerCrashNativeFault.testId]: this.workerEndedBySignal.bind(this),
    [workerCrashMemoryKill.testId]: this.workerEndedBySignal.bind(this)
  } as never

  async workerEndedBySignal(params: Params, _expectation: Expectation): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('llm')
    const before = await getReadiness()
    const workers = findBareChildren(process.pid)
    if (workers.length !== 1) {
      return {
        passed: false,
        output: `Expected exactly one Bare worker before the crash, found ${workers.length} (${workers.join(', ')})`
      }
    }

    const session = openSession({ name: 'e2e-worker-crash' })
    const stream = loggingStream({ id: 'e2e-worker-crash' })
    const stopWatching = new AbortController()
    const watch = watchReadiness({ signal: stopWatching.signal }) as AsyncGenerator<Readiness>
    try {
      return await this.crashWorker(params, modelId, before, workers[0]!, session, stream, watch)
    } catch (error) {
      return { passed: false, output: describeError(error) }
    } finally {
      stopWatching.abort()
      await session.close().catch(() => {})
      await stream.return?.(undefined).catch(() => {})
    }
  }

  private async crashWorker(
    params: Params,
    modelId: string,
    before: Readiness,
    crashed: number,
    session: ReturnType<typeof openSession>,
    stream: ReturnType<typeof loggingStream>,
    watch: AsyncGenerator<Readiness>
  ): Promise<TestResult> {
    await session.opened
    const streamEnd = stream.next().then(
      () => undefined,
      (error: unknown) => error
    )
    await within(
      firstState(watch, () => true),
      'the first readiness state'
    )
    // The worker has opened the stream once it answers a later request.
    await session.heartbeat()

    process.kill(crashed, params.signal)
    // On Linux a process can outlive a fault by over 20 s with a model loaded, probably while its
    // core is dumped. Its connection stays open until then, so no client can report the loss.
    const left = await waitForBareChildren(
      process.pid,
      (pids) => !pids.includes(crashed),
      EXIT_TIMEOUT_MS
    )
    if (left.includes(crashed)) {
      return {
        passed: false,
        output: `worker ${crashed} still runs ${EXIT_TIMEOUT_MS}ms after ${params.signal}`
      }
    }

    const streamError = await within(streamEnd, 'the open stream ending')
    if (!(streamError instanceof WorkerCrashedError)) {
      return {
        passed: false,
        output: `the open stream did not throw WorkerCrashedError: ${describeError(streamError)}`
      }
    }
    if (streamError.recoverable !== true) {
      return { passed: false, output: 'the crash was not reported as recoverable' }
    }
    // Windows ends a process with an exit code and no signal.
    if (process.platform !== 'win32' && streamError.exitSignal !== params.signal) {
      return {
        passed: false,
        output: `the crash names signal ${String(streamError.exitSignal)}, expected ${params.signal}`
      }
    }

    const { runtime: stopped } = await within(
      firstState(watch, (readiness) => readiness.runtime.state === 'stopped'),
      'the stopped readiness state'
    )
    if (
      stopped.reason !== 'runtime-crashed' ||
      stopped.recoverable !== true ||
      stopped.runtimeId !== before.runtime.runtimeId
    ) {
      return {
        passed: false,
        output: `the readiness watch reported ${JSON.stringify(stopped)}, expected a stopped, recoverable runtime ${before.runtime.runtimeId} with reason runtime-crashed`
      }
    }
    const { runtime: replacement } = await within(
      firstState(
        watch,
        ({ runtime, models }) =>
          runtime.runtimeId !== before.runtime.runtimeId &&
          models.some((model) => model.modelId === modelId && model.state === 'ready')
      ),
      'the model becoming ready on another runtime',
      RESTORE_TIMEOUT_MS
    )

    await session.heartbeat()
    const text = await completion({
      modelId,
      history: [{ role: 'user', content: params.prompt }],
      stream: false,
      generationParams: params.generationParams as never
    }).text
    if (!text.toUpperCase().includes(params.expectedAnswerContains)) {
      return { passed: false, output: `the model did not answer after the crash: ${text}` }
    }

    const exit = await getLastRuntimeExit()
    if (
      exit?.reason !== params.exitReason ||
      !exit.models.some((model) => model.modelId === modelId)
    ) {
      return {
        passed: false,
        output: `the last exit is ${JSON.stringify(exit)}, expected reason ${params.exitReason} and model ${modelId}`
      }
    }

    const workers = await waitForBareChildren(
      process.pid,
      (pids) => pids.length === 1 && pids[0] !== crashed,
      STEP_TIMEOUT_MS
    )
    if (workers.length !== 1 || workers[0] === crashed) {
      return {
        passed: false,
        output: `Expected one new Bare worker after the crash, had ${crashed} and now have ${workers.join(', ') || 'none'}`
      }
    }

    return {
      passed: true,
      output:
        `worker ${crashed} ended by ${params.signal}: runtime ${replacement.runtimeId} on worker ` +
        `${workers[0]} replaced ${before.runtime.runtimeId} with model ${modelId} and session ${session.sessionId}`
    }
  }
}

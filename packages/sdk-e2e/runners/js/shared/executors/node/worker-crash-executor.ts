import {
  getReadiness,
  loggingStream,
  openSession,
  SessionInvalidatedError,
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
}

const STEP_TIMEOUT_MS = 20_000

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not happen within ${STEP_TIMEOUT_MS}ms`)),
      STEP_TIMEOUT_MS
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

/**
 * The worker process of this consumer is ended by a signal while a stream, a
 * readiness watch and a session are open. The consumer keeps running, each of
 * the three reports the crash, and the next call starts another worker.
 */
export class WorkerCrashExecutor extends AbstractModelExecutor<typeof workerCrashTests> {
  pattern = /^worker-crash-/

  protected handlers = {
    [workerCrashNativeFault.testId]: this.workerEndedBySignal.bind(this),
    [workerCrashMemoryKill.testId]: this.workerEndedBySignal.bind(this)
  } as never

  async workerEndedBySignal(params: Params, _expectation: Expectation): Promise<TestResult> {
    const before = await getReadiness()
    const workers = findBareChildren(process.pid)
    if (workers.length !== 1) {
      return {
        passed: false,
        output: `Expected exactly one Bare worker before the crash, found ${workers.length} (${workers.join(', ')})`
      }
    }
    const crashed = workers[0]!

    const session = openSession({ name: 'e2e-worker-crash' })
    const stream = loggingStream({ id: 'e2e-worker-crash' })
    let watchEnded = false
    let finished = false
    try {
      return await this.crashWorker(params, before, crashed, session, stream, {
        ended: () => watchEnded || finished,
        markEnded: () => {
          watchEnded = true
        }
      })
    } finally {
      finished = true
      await session.close().catch(() => {})
      await stream.return?.(undefined).catch(() => {})
    }
  }

  private async crashWorker(
    params: Params,
    before: Readiness,
    crashed: number,
    session: ReturnType<typeof openSession>,
    stream: ReturnType<typeof loggingStream>,
    watchState: { ended: () => boolean; markEnded: () => void }
  ): Promise<TestResult> {
    await session.opened
    const streamEnd = stream.next().then(
      () => undefined,
      (error: unknown) => error
    )
    const states: Readiness[] = []
    const watch = (async () => {
      try {
        for await (const readiness of watchReadiness()) states.push(readiness)
      } finally {
        watchState.markEnded()
      }
    })()
    watch.catch(() => {})
    // The worker has opened the stream and the watch once it answers a later request.
    await session.heartbeat()
    await within(
      (async () => {
        while (states.length === 0 && !watchState.ended()) {
          await new Promise<void>((resolve) => setTimeout(resolve, 50))
        }
      })(),
      'the first readiness state'
    )
    if (states.length === 0) {
      const error = await watch.then(
        () => undefined,
        (failure: unknown) => failure
      )
      return {
        passed: false,
        output: `the readiness watch ended before its first state: ${error === undefined ? 'no error' : describeError(error)}`
      }
    }

    process.kill(crashed, params.signal)
    // Every model the consumer had loaded went with the worker.
    this.resources.forgetAll()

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

    try {
      await within(watch, 'the readiness watch ending')
    } catch (error) {
      return { passed: false, output: `the readiness watch threw: ${describeError(error)}` }
    }
    const last = states[states.length - 1]!.runtime
    if (
      last.state !== 'stopped' ||
      last.reason !== 'runtime-crashed' ||
      last.recoverable !== true ||
      last.runtimeId !== before.runtime.runtimeId
    ) {
      return {
        passed: false,
        output: `the readiness watch ended with ${JSON.stringify(last)}, expected a stopped, recoverable runtime ${before.runtime.runtimeId} with reason runtime-crashed`
      }
    }

    try {
      await session.heartbeat()
      return { passed: false, output: 'a session of the ended worker still accepted a call' }
    } catch (error) {
      if (!(error instanceof SessionInvalidatedError) || error.reason !== 'crashed') {
        return {
          passed: false,
          output: `expected SessionInvalidatedError with reason crashed, got ${describeError(error)}`
        }
      }
    }

    const after = await getReadiness()
    if (after.runtime.state !== 'active' || after.runtime.runtimeId === before.runtime.runtimeId) {
      return {
        passed: false,
        output: `the call after the crash reported ${JSON.stringify(after.runtime)}, expected an active runtime other than ${before.runtime.runtimeId}`
      }
    }
    const replacement = await waitForBareChildren(
      process.pid,
      (pids) => pids.length === 1 && pids[0] !== crashed,
      STEP_TIMEOUT_MS
    )
    if (replacement.length !== 1 || replacement[0] === crashed) {
      return {
        passed: false,
        output: `Expected one new Bare worker after the crash, had ${crashed} and now have ${replacement.join(', ') || 'none'}`
      }
    }

    const next = openSession({ name: 'e2e-after-worker-crash' })
    try {
      await next.heartbeat()
    } finally {
      await next.close().catch(() => {})
    }

    return {
      passed: true,
      output:
        `worker ${crashed} ended by ${params.signal}: the stream, the readiness watch and the session ` +
        `reported the crash, and runtime ${after.runtime.runtimeId} on worker ${replacement[0]} replaced ` +
        `${before.runtime.runtimeId}`
    }
  }
}

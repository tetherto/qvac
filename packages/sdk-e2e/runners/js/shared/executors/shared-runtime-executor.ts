import {
  CAPABILITY_CONTRACTS,
  capabilityPermissions,
  getLoadedModelInfo,
  mintSessionToken
} from '@qvac/sdk'
import { type Expectation, type TestResult } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import {
  sharedRuntimeTests,
  sharedRuntimeTwoCallers
} from '../../../../catalog/shared-runtime-tests.js'

interface Params {
  prompt: string
  expectedAnswerContains: string
}

export type CallerEvent = Record<string, unknown> & { event: string }

const EVENT_TIMEOUT_MS = 45_000

/** The events one caller has reported, read in the order they arrived. */
export class CallerEvents {
  private readonly events: CallerEvent[] = []
  private readonly waiting: Array<() => void> = []
  private ended = false

  /** `describe` names the caller and adds what it printed besides events, for a failure message. */
  constructor(private readonly describe: () => string) {}

  push(event: CallerEvent): void {
    this.events.push(event)
    this.wake()
  }

  /** The caller has stopped and reports nothing more. */
  end(): void {
    this.ended = true
    this.wake()
  }

  get hasEnded(): boolean {
    return this.ended
  }

  private wake(): void {
    for (const resolve of this.waiting.splice(0)) resolve()
  }

  async next(expected: string): Promise<CallerEvent> {
    const deadline = Date.now() + EVENT_TIMEOUT_MS
    while (this.events.length === 0) {
      if (this.ended || Date.now() > deadline) {
        throw new Error(`${this.describe()} reported no "${expected}" event`)
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250)
        this.waiting.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    const event = this.events.shift()!
    if (event.event !== expected) {
      throw new Error(
        `${this.describe()} reported ${JSON.stringify(event)} instead of "${expected}"`
      )
    }
    return event
  }
}

/** Code outside the runtime owner that connects with a session descriptor. */
export interface Caller {
  /** Sends one line: a JSON object `{ prompt }` to run a completion with, or `CLOSE`. */
  send(line: string): void
  /** The next event the caller reports, which must be `expected`. */
  next(expected: string): Promise<CallerEvent>
  stop(): void | Promise<void>
}

/**
 * The claims of the shared-runtime tests. A subclass supplies the callers: a
 * process where the platform has them, a second worklet inside a mobile app.
 */
export abstract class SharedRuntimeExecutor extends AbstractModelExecutor<
  typeof sharedRuntimeTests
> {
  pattern = /^shared-runtime-/

  protected handlers = {
    [sharedRuntimeTwoCallers.testId]: this.twoCallers.bind(this)
  } as never

  /** Starts a caller and hands it the descriptor. */
  protected abstract startCaller(modelId: string, descriptor: string): Caller

  /**
   * Whether a caller is a process of its own. Such a caller reports, in its
   * `closed` event, how many worker processes it started.
   */
  protected abstract readonly callersAreProcesses: boolean

  /** Worker processes of this process, or null where a worker is not a process. */
  protected countOwnWorkers(): number | null {
    return null
  }

  // The owner loads one model. Two callers connect with a token each: one may run
  // completions and does so on the owner's model; the other has an empty grant and is refused.
  async twoCallers(params: Params, _expectation: Expectation): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('llm')
    const leasesBefore = (await getLoadedModelInfo({ modelId })).leaseCount
    const workersBefore = this.countOwnWorkers()
    const callers: Caller[] = []
    const completionPermissions = capabilityPermissions(CAPABILITY_CONTRACTS.completion)
    // What the caller with an empty grant lacks for its completion.
    const streamPermission = completionPermissions.find((p) => p.endsWith('/completionStream'))

    try {
      const allowedAccess = await mintSessionToken({
        name: 'e2e-allowed',
        grant: completionPermissions
      })
      const refusedAccess = await mintSessionToken({ name: 'e2e-refused', grant: [] })
      if (allowedAccess.runtimeId !== refusedAccess.runtimeId) {
        return { passed: false, output: 'the two tokens name different runtimes' }
      }

      const allowed = this.startCaller(modelId, allowedAccess.descriptor)
      callers.push(allowed)
      const refused = this.startCaller(modelId, refusedAccess.descriptor)
      callers.push(refused)

      const allowedConnected = await allowed.next('connected')
      const refusedConnected = await refused.next('connected')
      if (
        allowedConnected['sessionId'] !== allowedAccess.sessionId ||
        refusedConnected['sessionId'] !== refusedAccess.sessionId
      ) {
        return {
          passed: false,
          output:
            `a caller did not get the session of its token: ` +
            `${JSON.stringify(allowedConnected)} / ${JSON.stringify(refusedConnected)}`
        }
      }

      // Both callers are connected at the same time when the calls are made.
      allowed.send(JSON.stringify({ prompt: params.prompt }))
      refused.send(JSON.stringify({ prompt: params.prompt }))
      const answer = await allowed.next('completion')
      const refusal = await refused.next('completion')

      const text = typeof answer['text'] === 'string' ? answer['text'] : ''
      if (!text.toUpperCase().includes(params.expectedAnswerContains)) {
        return {
          passed: false,
          output: `the granted caller did not get an answer from the owner's model: ${JSON.stringify(answer)}`
        }
      }
      const refusalError = refusal['error'] as Record<string, unknown> | undefined
      if (
        refusalError?.['className'] !== 'CapabilityNotGrantedError' ||
        refusalError['required'] !== streamPermission
      ) {
        return {
          passed: false,
          output: `the caller with an empty grant was not refused: ${JSON.stringify(refusal)}`
        }
      }

      if (this.countOwnWorkers() !== workersBefore) {
        return { passed: false, output: 'the owner started another worker for the callers' }
      }

      allowed.send('CLOSE')
      refused.send('CLOSE')
      const allowedClosed = await allowed.next('closed')
      const refusedClosed = await refused.next('closed')
      if (
        this.callersAreProcesses &&
        (allowedClosed['workers'] !== 0 || refusedClosed['workers'] !== 0)
      ) {
        return { passed: false, output: 'a caller process started a worker of its own' }
      }

      // A used token opens nothing: the runtime answers a second connection with a refusal.
      const reused = this.startCaller(modelId, allowedAccess.descriptor)
      callers.push(reused)
      const failure = (await reused.next('failed'))['error'] as Record<string, unknown>
      if (failure['className'] !== 'SessionTokenRejectedError') {
        return {
          passed: false,
          output: `a used token was not refused: ${JSON.stringify(failure)}`
        }
      }

      const leasesAfter = (await getLoadedModelInfo({ modelId })).leaseCount
      if (leasesAfter !== leasesBefore) {
        return {
          passed: false,
          output: `the callers changed the model's leases: ${leasesBefore} -> ${leasesAfter}`
        }
      }

      return {
        passed: true,
        output:
          `two callers connected to runtime ${allowedAccess.runtimeId}; the granted one completed ` +
          `on the owner's model, the other was refused with CapabilityNotGrantedError`
      }
    } finally {
      for (const caller of callers) await caller.stop()
    }
  }
}

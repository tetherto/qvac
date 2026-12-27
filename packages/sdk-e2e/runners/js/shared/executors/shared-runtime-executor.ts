import {
  CAPABILITY_CONTRACTS,
  capabilityPermissions,
  getLoadedModelInfo,
  mintSessionToken
} from '@qvac/sdk'
import { type Expectation, type TestResult } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import {
  sharedRuntimeReplaced,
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
  /**
   * Sends one line: `CLOSE`, or a JSON object: `{ prompt }` runs a completion,
   * `{ watch: true }` opens a readiness watch, `{ heartbeat: true }` makes one
   * call, and `{ connect }` connects again with that descriptor.
   */
  send(line: string): void
  /** The next event the caller reports, which must be `expected`. */
  next(expected: string): Promise<CallerEvent>
  stop(): void | Promise<void>
}

/**
 * The claims of the shared-runtime tests. A subclass starts the callers, each
 * a process of its own. A runtime on iOS or Android refuses session tokens,
 * so the mobile consumer has no subclass.
 */
export abstract class SharedRuntimeExecutor extends AbstractModelExecutor<
  typeof sharedRuntimeTests
> {
  pattern = /^shared-runtime-/

  protected handlers = {
    [sharedRuntimeTwoCallers.testId]: this.twoCallers.bind(this),
    [sharedRuntimeReplaced.testId]: this.runtimeReplaced.bind(this)
  } as never

  /**
   * Starts a caller and hands it the descriptor. The caller reports, in its
   * `closed` event, how many worker processes it started.
   */
  protected abstract startCaller(modelId: string, descriptor: string): Caller

  /** Worker processes of this process. */
  protected abstract countOwnWorkers(): number

  /** Ends the runtime of this process without warning, as a crash does. */
  protected abstract endOwnRuntime(): Promise<void>

  // A caller is connected when the owner's runtime ends. Its watch and its next call report the
  // loss. The owner's next call starts a replacement, which refuses a descriptor of the first
  // runtime and accepts one minted on itself, from the same caller process.
  async runtimeReplaced(_params: unknown, _expectation: Expectation): Promise<TestResult> {
    const callers: Caller[] = []
    try {
      const first = await mintSessionToken({ name: 'e2e-first-runtime', grant: [] })
      const unused = await mintSessionToken({ name: 'e2e-first-runtime-unused', grant: [] })

      const caller = this.startCaller('none', first.descriptor)
      callers.push(caller)
      const connected = await caller.next('connected')
      if (connected['runtimeId'] !== first.runtimeId) {
        return {
          passed: false,
          output: `the caller's session names runtime ${String(connected['runtimeId'])}, the owner's token ${first.runtimeId}`
        }
      }
      caller.send(JSON.stringify({ watch: true }))
      await caller.next('watching')

      await this.endOwnRuntime()
      // Every model the owner had loaded went with the runtime.
      this.resources.forgetAll()

      const stopped = await caller.next('stopped')
      if (
        stopped['reason'] !== 'runtime-disconnected' ||
        stopped['recoverable'] !== false ||
        stopped['runtimeId'] !== first.runtimeId
      ) {
        return {
          passed: false,
          output: `the caller's readiness watch ended with ${JSON.stringify(stopped)}, expected a runtime ${first.runtimeId} that stopped with reason runtime-disconnected and is not recoverable`
        }
      }
      caller.send(JSON.stringify({ heartbeat: true }))
      const lost = (await caller.next('heartbeat'))['error'] as Record<string, unknown> | undefined
      if (lost?.['className'] !== 'SessionInvalidatedError' || lost['reason'] !== 'disconnected') {
        return {
          passed: false,
          output: `a call on the lost session was not refused as disconnected: ${JSON.stringify(lost)}`
        }
      }

      // The owner's next call starts the replacement.
      const second = await mintSessionToken({ name: 'e2e-second-runtime', grant: [] })
      if (second.runtimeId === first.runtimeId) {
        return { passed: false, output: `the replacement kept runtime id ${first.runtimeId}` }
      }

      caller.send(JSON.stringify({ connect: unused.descriptor }))
      const stale = (await caller.next('connectFailed'))['error'] as Record<string, unknown>
      if (
        stale['className'] !== 'EndpointConnectFailedError' &&
        stale['className'] !== 'SessionTokenRejectedError'
      ) {
        return {
          passed: false,
          output: `an unused descriptor of the first runtime was not refused: ${JSON.stringify(stale)}`
        }
      }

      caller.send(JSON.stringify({ connect: second.descriptor }))
      const reconnected = await caller.next('connected')
      if (
        reconnected['runtimeId'] !== second.runtimeId ||
        reconnected['sessionId'] !== second.sessionId
      ) {
        return {
          passed: false,
          output: `the caller did not get the session of the replacement's token: ${JSON.stringify(reconnected)}`
        }
      }
      caller.send(JSON.stringify({ heartbeat: true }))
      const answered = await caller.next('heartbeat')
      if (answered['error'] !== undefined) {
        return {
          passed: false,
          output: `a call on the replacement failed: ${JSON.stringify(answered['error'])}`
        }
      }

      caller.send('CLOSE')
      if ((await caller.next('closed'))['workers'] !== 0) {
        return { passed: false, output: 'the caller process started a worker of its own' }
      }

      return {
        passed: true,
        output:
          `the caller lost runtime ${first.runtimeId} with reason runtime-disconnected, was refused ` +
          `with ${String(stale['className'])} for a descriptor of that runtime, and connected to its ` +
          `replacement ${second.runtimeId} with a new one`
      }
    } finally {
      for (const caller of callers) await caller.stop()
    }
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
      if (allowedClosed['workers'] !== 0 || refusedClosed['workers'] !== 0) {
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

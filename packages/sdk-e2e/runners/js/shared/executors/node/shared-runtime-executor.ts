import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import readline from 'node:readline'
import { getLoadedModelInfo, mintSessionToken } from '@qvac/sdk'
import { type Expectation, type TestResult } from '@qvac/test-suite'
import { AbstractModelExecutor } from '../abstract-model-executor.js'
import {
  sharedRuntimeTests,
  sharedRuntimeTwoCallers
} from '../../../../../catalog/shared-runtime-tests.js'
import { findBareChildren } from '../../../utils/bare-worker.js'

interface Params {
  prompt: string
  expectedAnswerContains: string
}

type CallerEvent = Record<string, unknown> & { event: string }

const EVENT_TIMEOUT_MS = 45_000

const callerScriptPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'utils',
  'shared-runtime-caller.js'
)

/** A caller process and the events it has printed. */
class Caller {
  readonly child: ChildProcess
  private readonly events: CallerEvent[] = []
  private readonly waiting: Array<() => void> = []
  private readonly stderr: string[] = []
  private exited = false

  constructor(modelId: string, descriptor: string) {
    this.child = spawn(process.execPath, [callerScriptPath, modelId], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: process.env['NODE_ENV'] ?? 'test' }
    })
    this.child.stderr!.on('data', (chunk: Buffer) => this.stderr.push(chunk.toString()))
    readline.createInterface({ input: this.child.stdout! }).on('line', (line) => {
      try {
        this.events.push(JSON.parse(line) as CallerEvent)
      } catch {
        // Not one of the caller's own lines.
      }
      this.wake()
    })
    this.child.once('exit', () => {
      this.exited = true
      this.wake()
    })
    // The descriptor travels on stdin, where no other process can read it.
    this.send(descriptor)
  }

  private wake(): void {
    for (const resolve of this.waiting.splice(0)) resolve()
  }

  send(line: string): void {
    this.child.stdin!.write(`${line}\n`)
  }

  /** The next event the caller prints, in order. */
  async next(expected: string): Promise<CallerEvent> {
    const deadline = Date.now() + EVENT_TIMEOUT_MS
    while (this.events.length === 0) {
      if (this.exited || Date.now() > deadline) {
        throw new Error(
          `caller ${this.child.pid} printed no "${expected}" event. stderr: ${this.stderr.join('')}`
        )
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
        `caller ${this.child.pid} printed ${JSON.stringify(event)} instead of "${expected}". ` +
          `stderr: ${this.stderr.join('')}`
      )
    }
    return event
  }

  kill(): void {
    if (!this.exited) this.child.kill('SIGKILL')
  }
}

export class SharedRuntimeExecutor extends AbstractModelExecutor<typeof sharedRuntimeTests> {
  pattern = /^shared-runtime-/

  protected handlers = {
    [sharedRuntimeTwoCallers.testId]: this.twoCallers.bind(this)
  } as never

  // The owner loads one model. Two other processes connect with a token each: one may run
  // completions and does so on the owner's model; the other has an empty grant and is refused.
  async twoCallers(params: Params, _expectation: Expectation): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('llm')
    const leasesBefore = (await getLoadedModelInfo({ modelId })).leaseCount
    const workersBefore = findBareChildren(process.pid).length
    const callers: Caller[] = []

    try {
      const allowedAccess = await mintSessionToken({
        name: 'e2e-allowed',
        grant: ['completion/completionStream']
      })
      const refusedAccess = await mintSessionToken({ name: 'e2e-refused', grant: [] })
      if (allowedAccess.runtimeId !== refusedAccess.runtimeId) {
        return { passed: false, output: 'the two tokens name different runtimes' }
      }

      const allowed = new Caller(modelId, allowedAccess.descriptor)
      const refused = new Caller(modelId, refusedAccess.descriptor)
      callers.push(allowed, refused)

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
        refusalError['required'] !== 'completion/completionStream'
      ) {
        return {
          passed: false,
          output: `the caller with an empty grant was not refused: ${JSON.stringify(refusal)}`
        }
      }

      if (findBareChildren(process.pid).length !== workersBefore) {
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
      const reused = new Caller(modelId, allowedAccess.descriptor)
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
          `two processes connected to runtime ${allowedAccess.runtimeId}; the granted one completed ` +
          `on the owner's model, the other was refused with CapabilityNotGrantedError`
      }
    } finally {
      for (const caller of callers) caller.kill()
    }
  }
}

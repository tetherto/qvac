import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import RPC from 'bare-rpc'
import { decodeUtf8 } from '@/utils/encoding'
import { createWorkerPortStream, type WorkerPort } from '@/utils/worker-port-stream'

// A browser worker that holds each duplex session open, echoes back what the
// page writes on it, and counts the sessions it sees closed.
class FakeWorker extends EventTarget {
  static instances: FakeWorker[] = []

  readonly server: RPC
  terminated = false
  closedSessions = 0
  private closeWaiters: Array<() => void> = []
  private workerMessageListener: ((event: MessageEvent) => void) | undefined

  constructor() {
    super()
    FakeWorker.instances.push(this)

    const workerPort: WorkerPort = {
      postMessage: (message) => {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: message })))
      },
      addEventListener: (_type, listener) => {
        this.workerMessageListener = listener
      }
    }
    this.server = new RPC(createWorkerPortStream(workerPort), (req: RPC.IncomingRequest) => {
      // A duplex request carries no request data.
      if (!req.data || req.data.length === 0) {
        this.echo(req)
        return
      }
      req.reply(JSON.stringify({ success: true }), 'utf8')
    })
  }

  sessionClosed(): Promise<void> {
    return new Promise((resolve) => this.closeWaiters.push(resolve))
  }

  postMessage(message: unknown): void {
    // A terminated worker receives nothing, as in a browser.
    if (this.terminated) return
    if (message instanceof Uint8Array) {
      queueMicrotask(() =>
        this.workerMessageListener?.(new MessageEvent('message', { data: message }))
      )
      return
    }
    const control = message as { type?: string; id?: number }
    if (control.type !== 'qvac:close') return
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent('message', { data: { type: 'qvac:control-result', id: control.id } })
      )
    )
  }

  terminate(): void {
    this.terminated = true
  }

  private echo(req: RPC.IncomingRequest): void {
    const requestStream = req.createRequestStream()
    const responseStream = req.createResponseStream()
    // The page destroying the session ends both streams with an error.
    requestStream.on('error', () => {})
    responseStream.on('error', () => {})
    responseStream.on('close', () => {
      this.closedSessions++
      for (const resolve of this.closeWaiters.splice(0)) resolve()
    })
    // One line per chunk, as a profiled session yields whole lines only.
    requestStream.on('data', (chunk: Uint8Array) => {
      responseStream.write(decodeUtf8(chunk) + '\n', 'utf8')
    })
  }
}

Object.defineProperty(globalThis, 'Worker', {
  value: FakeWorker,
  configurable: true,
  writable: true
})

const browserRPC = await import('@/client/rpc/browser-rpc-client')
mock.module('#rpc', { namedExports: browserRPC })
const { duplex, close } = await import('@/client/rpc/rpc-client')
const { getWorkerLifeSignal } = browserRPC

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`HUNG: ${what}`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

function describeOutcome(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`
  return JSON.stringify(value)
}

for (const profiled of [false, true]) {
  test(`destroying a browser duplex session mid-read ends that session only (profiling=${profiled})`, async () => {
    const options = { profiling: { enabled: profiled } }
    const destroyed = await duplex({ type: 'loggingStream', id: 'duplex' }, options)
    const other = await duplex({ type: 'loggingStream', id: 'duplex' }, options)
    const worker = FakeWorker.instances.at(-1)!
    const workers = FakeWorker.instances.length
    const lifeSignal = getWorkerLifeSignal()

    // Each session first receives the echo of its own request.
    const responses = destroyed.responseStream[Symbol.asyncIterator]()
    const otherResponses = other.responseStream[Symbol.asyncIterator]()
    await within(responses.next(), 2000, 'no echo on the first session')
    await within(otherResponses.next(), 2000, 'no echo on the second session')

    const read = responses.next()
    const otherRead = otherResponses.next()
    const closed = worker.sessionClosed()
    // What a TTS or transcribe session's destroy() does.
    destroyed.requestStream.destroy()
    destroyed.responseStream.destroy()

    const result = await within(
      read.catch((error: unknown) => error),
      2000,
      'the destroyed read did not end'
    )
    assert.ok(
      !(result instanceof Error) && (result as IteratorResult<unknown>).done,
      `the destroyed read ends without an error; got ${describeOutcome(result)}`
    )
    await within(closed, 2000, 'the worker did not see the destroyed session closed')

    other.requestStream.write(new TextEncoder().encode('still open'))
    const echoed = await within(otherRead, 2000, 'the other session got no reply')
    assert.ok(String(echoed.value).includes('still open'), 'the other session still works')
    assert.equal(getWorkerLifeSignal(), lifeSignal, 'the worker is the same one')
    assert.equal(lifeSignal?.aborted, false, 'the worker is not stopped')
    assert.equal(worker.terminated, false, 'the worker is not terminated')
    assert.equal(FakeWorker.instances.length, workers, 'no new worker was started')

    other.responseStream.destroy()
    await close()
  })
}

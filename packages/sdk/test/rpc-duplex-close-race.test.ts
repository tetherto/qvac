import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { Readable } from 'bare-stream'
import { WorkerShutdownError } from '@/utils/errors-client'

let life: AbortController | null = new AbortController()
let openSession: (session: unknown) => void = () => {}

mock.module('#rpc', {
  namedExports: {
    getRPC: async () => ({}),
    close: mock.fn(async () => {}),
    createDuplexSession: () =>
      new Promise((resolve) => {
        openSession = resolve
      }),
    getWorkerLifeSignal: () => life?.signal ?? null,
    notifyChannelClosed: mock.fn(),
    mountBrowserFile: mock.fn(),
    mountBrowserFiles: mock.fn(),
    releaseBrowserMounts: mock.fn(),
    isConnectionRetired: () => false
  }
})

const { duplex } = await import('@/client/rpc/rpc-client')

test('a duplex session that opens as close begins ends with the close instead of hanging, 20x', async () => {
  for (let iteration = 0; iteration < 20; iteration++) {
    life = new AbortController()
    const opening = duplex({ type: 'heartbeat' } as never)
    await new Promise<void>((resolve) => setImmediate(resolve))
    // close begins: the worker's life ends and the next one has not started.
    const closing = life
    life = null
    closing.abort(new WorkerShutdownError())
    // A response stream that never ends, as from a terminated worker.
    openSession({ requestStream: new Readable(), responseStream: new Readable() })
    const session = await opening
    const outcome = await Promise.race([
      (async () => {
        for await (const _chunk of session.responseStream) {
          // never yields
        }
        return 'ended'
      })().catch((error: unknown) =>
        error instanceof WorkerShutdownError ? 'refused' : String(error)
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 500))
    ])
    assert.equal(outcome, 'refused', `iteration ${iteration}`)
  }
})

test('a response stream pulled again after a close between chunks ends with the close, 20x', async () => {
  for (let iteration = 0; iteration < 20; iteration++) {
    life = new AbortController()
    const opening = duplex({ type: 'heartbeat' } as never)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const responseStream = new Readable()
    responseStream.push('first')
    openSession({ requestStream: new Readable(), responseStream })
    const session = await opening
    const chunks = session.responseStream[Symbol.asyncIterator]()
    await chunks.next()
    // The caller holds the first chunk while close runs; no end frame follows.
    const closing = life
    life = null
    closing.abort(new WorkerShutdownError())
    const outcome = await Promise.race([
      chunks.next().then(
        () => 'yielded',
        (error: unknown) => (error instanceof WorkerShutdownError ? 'refused' : String(error))
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 500))
    ])
    assert.equal(outcome, 'refused', `iteration ${iteration}`)
  }
})

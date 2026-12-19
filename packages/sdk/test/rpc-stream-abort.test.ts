import test from 'brittle'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Response } from '@qvac/inference/surface'
import { OperationTimeoutError } from '@/utils/withTimeout'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Read when the RPC client module loads.
process.env['QVAC_WORKER_PATH'] = path.resolve(__dirname, 'fixtures/stream-close-worker.mjs')

async function load() {
  const { send, stream, duplex, close } = await import('@/client/rpc/rpc-client')
  const { loggingStream } = await import('@/client/api/logging-stream')
  const { subscribeServerLogs } = await import('@/client/api/subscribe-logs')
  const { SDK_ALL_LOG_ID } = await import('@/logging')
  return { send, stream, duplex, close, loggingStream, subscribeServerLogs, SDK_ALL_LOG_ID }
}

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`HUNG: ${what}`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

type LogResponse = Response & { message: string }

function describeOutcome(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`
  return JSON.stringify(value)
}

// The fixture reports stream open/close on this probe stream.
const probeController = new AbortController()
let probe: AsyncGenerator<Response> | undefined
let probeRead: Promise<IteratorResult<Response>> | undefined

async function nextReport(): Promise<string> {
  if (!probe) {
    const { stream } = await load()
    probe = stream({ type: 'loggingStream', id: 'probe' }, { signal: probeController.signal })
    probeRead = probe.next()
  }
  const result = await within(probeRead!, 5000, 'no report from the worker')
  probeRead = probe.next()
  return (result.value as LogResponse).message
}

test('aborting a stream() parked on a quiet id ends it and closes the request on the worker', async function (t) {
  t.timeout(30_000)
  const { stream } = await load()

  const controller = new AbortController()
  const read = stream({ type: 'loggingStream', id: 'quiet' }, { signal: controller.signal }).next()
  t.is(await nextReport(), 'opened:quiet', 'the worker holds the stream open')

  controller.abort()

  const result = await within(read, 2000, 'the pending read did not end on abort')
  t.ok(result.done, 'the pending read ends without an error and without another entry')
  t.is(await nextReport(), 'closed:quiet', 'the worker sees the stream closed')
})

test('a send() that times out cancels the request on the worker', async function (t) {
  t.timeout(30_000)
  const { send } = await load()

  await t.exception(
    send({ type: 'heartbeat' }, { timeout: 100 }),
    OperationTimeoutError as unknown as new () => Error
  )
  t.is(await nextReport(), 'cancelled:heartbeat', 'the worker sees the request cancelled')
})

test('a stream() delivers responses until it is aborted', async function (t) {
  t.timeout(30_000)
  const { stream } = await load()

  const controller = new AbortController()
  const responses = stream({ type: 'loggingStream', id: 'chatty' }, { signal: controller.signal })
  const first = await within(responses.next(), 5000, 'no entry from the worker')
  t.is((first.value as LogResponse).message, 'hello', 'the entry arrives')
  t.is(await nextReport(), 'opened:chatty', 'the worker holds the stream open')

  controller.abort()

  t.ok((await within(responses.next(), 2000, 'the read did not end')).done, 'the next read ends')
  t.is(await nextReport(), 'closed:chatty', 'the worker sees the stream closed')
})

test('a stream() aborted mid-chunk yields nothing more from that chunk', async function (t) {
  t.timeout(30_000)
  const { stream } = await load()

  const controller = new AbortController()
  const responses = stream({ type: 'loggingStream', id: 'pair' }, { signal: controller.signal })
  const first = await within(responses.next(), 5000, 'no entry from the worker')
  t.is((first.value as LogResponse).message, 'first', 'the first entry of the chunk arrives')
  t.is(await nextReport(), 'opened:pair', 'the worker holds the stream open')

  controller.abort()

  t.ok((await responses.next()).done, 'the second entry of the same chunk is not yielded')
  t.is(await nextReport(), 'closed:pair', 'the worker sees the stream closed')
})

test('a stream() with an aborted signal sends nothing', async function (t) {
  t.timeout(30_000)
  const { stream } = await load()

  const controller = new AbortController()
  controller.abort()
  const never = stream({ type: 'loggingStream', id: 'never' }, { signal: controller.signal })
  t.ok((await never.next()).done, 'the stream ends at once')

  const marker = new AbortController()
  const read = stream({ type: 'loggingStream', id: 'marker' }, { signal: marker.signal }).next()
  t.is(await nextReport(), 'opened:marker', 'the next stream the worker sees is the later one')
  marker.abort()
  await read
  t.is(await nextReport(), 'closed:marker', 'the worker sees the stream closed')
})

test('loggingStream passes its signal to the RPC stream', async function (t) {
  t.timeout(30_000)
  const { loggingStream } = await load()

  const controller = new AbortController()
  const read = loggingStream({ id: 'model-a' }, { signal: controller.signal }).next()
  t.is(await nextReport(), 'opened:model-a', 'the worker holds the stream open')

  controller.abort()

  t.ok((await within(read, 2000, 'loggingStream did not end on abort')).done, 'the stream ends')
  t.is(await nextReport(), 'closed:model-a', 'the worker sees the stream closed')
})

test('the unsubscribe from subscribeServerLogs closes the stream without another entry', async function (t) {
  t.timeout(30_000)
  const { subscribeServerLogs, SDK_ALL_LOG_ID } = await load()

  const unsubscribe = subscribeServerLogs(() => {})
  t.is(await nextReport(), `opened:${SDK_ALL_LOG_ID}`, 'the global stream is open on the worker')

  unsubscribe()

  t.is(await nextReport(), `closed:${SDK_ALL_LOG_ID}`, 'the worker sees it closed')
})

for (const profiled of [false, true]) {
  test(`leaving a duplex session's responses early closes it without an uncaught error (profiling=${profiled})`, async function (t) {
    t.timeout(30_000)
    const { duplex } = await load()

    const uncaught: unknown[] = []
    const onUncaught = (error: unknown) => uncaught.push(error)
    process.on('uncaughtException', onUncaught)
    t.teardown(() => {
      process.off('uncaughtException', onUncaught)
    })

    const session = await duplex(
      { type: 'loggingStream', id: 'duplex' },
      { profiling: { enabled: profiled } }
    )
    t.is(await nextReport(), 'opened:duplex', 'the worker holds the session open')

    for await (const chunk of session.responseStream) {
      t.ok(chunk.toString().includes('loggingStream'), 'the worker echoes the request back')
      break
    }

    t.is(await nextReport(), 'closed:duplex', 'the worker sees the session closed')
    t.alike(uncaught, [], 'no uncaught error')
  })

  test(`destroying a duplex session mid-read ends that session only (profiling=${profiled})`, async function (t) {
    t.timeout(30_000)
    const { duplex } = await load()
    const { getWorkerLifeSignal } = await import('#rpc')
    const options = { profiling: { enabled: profiled } }

    const destroyed = await duplex({ type: 'loggingStream', id: 'duplex' }, options)
    t.is(await nextReport(), 'opened:duplex', 'the worker holds the first session open')
    const other = await duplex({ type: 'loggingStream', id: 'duplex' }, options)
    t.is(await nextReport(), 'opened:duplex', 'the worker holds the second session open')
    const lifeSignal = getWorkerLifeSignal()

    // Each session first receives the echo of its own request.
    const responses = destroyed.responseStream[Symbol.asyncIterator]()
    const otherResponses = other.responseStream[Symbol.asyncIterator]()
    await within(responses.next(), 2000, 'no echo on the first session')
    await within(otherResponses.next(), 2000, 'no echo on the second session')

    const read = responses.next()
    const otherRead = otherResponses.next()
    // What a TTS or transcribe session's destroy() does.
    destroyed.requestStream.destroy()
    destroyed.responseStream.destroy()

    const result = await within(
      read.catch((error: unknown) => error),
      2000,
      'the destroyed read did not end'
    )
    t.ok(
      !(result instanceof Error) && (result as IteratorResult<unknown>).done,
      `the destroyed read ends without an error; got ${describeOutcome(result)}`
    )
    t.is(await nextReport(), 'closed:duplex', 'the worker sees the destroyed session closed')

    other.requestStream.write(Buffer.from('still open'))
    const echoed = await within(otherRead, 2000, 'the other session got no reply')
    t.ok(String(echoed.value).includes('still open'), 'the other session still works')
    t.is(getWorkerLifeSignal(), lifeSignal, 'the worker is the same one')
    t.absent(lifeSignal?.aborted, 'the worker is not stopped')

    other.responseStream.destroy()
    t.is(await nextReport(), 'closed:duplex', 'the worker sees the other session closed')
  })

  test(`destroying a duplex session inside its for await body ends the loop (profiling=${profiled})`, async function (t) {
    t.timeout(30_000)
    const { duplex } = await load()
    const { getWorkerLifeSignal } = await import('#rpc')

    const session = await duplex(
      { type: 'loggingStream', id: 'duplex' },
      { profiling: { enabled: profiled } }
    )
    t.is(await nextReport(), 'opened:duplex', 'the worker holds the session open')
    const lifeSignal = getWorkerLifeSignal()

    let chunks = 0
    const loop = (async () => {
      for await (const chunk of session.responseStream) {
        chunks++
        t.ok(chunk.toString().includes('loggingStream'), 'the worker echoes the request back')
        // No read is pending here: the loop pulls again only after this body.
        session.requestStream.destroy()
        session.responseStream.destroy()
      }
    })()

    const result = await within(
      loop.catch((error: unknown) => error),
      2000,
      'the loop did not end after destroy()'
    )
    t.is(
      result,
      undefined,
      `the next pull is done, without an error; got ${describeOutcome(result)}`
    )
    t.is(chunks, 1, 'no chunk arrives after destroy()')
    t.is(await nextReport(), 'closed:duplex', 'the worker sees the session closed')
    t.is(getWorkerLifeSignal(), lifeSignal, 'the worker is the same one')
    t.absent(lifeSignal?.aborted, 'the worker is not stopped')
  })

  for (const afterFirst of [false, true]) {
    test(`stream timeout closes a stalled ${afterFirst ? 'later' : 'first'} read (profiling=${profiled})`, async function (t) {
      t.timeout(10_000)
      const { stream } = await load()
      const controller = new AbortController()
      const id = afterFirst ? 'chatty' : 'quiet'
      const responses = stream(
        { type: 'loggingStream', id },
        { timeout: 100, signal: controller.signal, profiling: { enabled: profiled } }
      )
      let read = responses.next()
      if (afterFirst) {
        t.is(((await within(read, 5000, 'no first entry')).value as LogResponse).message, 'hello')
        read = responses.next()
      }
      const outcome = read.then(
        () => undefined,
        (error: unknown) => error
      )
      try {
        t.is(await nextReport(), `opened:${id}`, 'the worker has an open request')
        const error = await within(outcome, 1000, 'the streaming timeout did not fire').catch(
          (reason: unknown) => reason
        )
        t.ok(
          error instanceof OperationTimeoutError,
          'the read fails as a timeout, not a worker crash'
        )
        if (!(error instanceof OperationTimeoutError)) controller.abort()
        t.is(await nextReport(), `closed:${id}`, 'the worker sees the timed-out stream close')
      } finally {
        controller.abort()
        await outcome
        await responses.return(undefined)
      }
    })
  }
}

test('close the worker', { hook: true }, async function () {
  const { close } = await load()
  probeController.abort()
  // Let the pending probe read end before close() rejects it.
  await probeRead
  await close()
  delete process.env['QVAC_WORKER_PATH']
})

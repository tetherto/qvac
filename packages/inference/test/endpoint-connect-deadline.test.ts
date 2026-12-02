import test from 'brittle'
import { Duplex } from 'bare-stream'
import { connectEndpoint } from '@/endpoint/connect'
import { EndpointConnectFailedError } from '@/errors'

// `connectEndpoint` completes or fails within its timeout, whatever the peer
// does. The streams here stand in for a socket whose peer stays silent.

const DESCRIPTOR = {
  address: '/unused',
  token: new Uint8Array(32),
  runtimeId: 'runtime-a'
}

const TIMEOUT_MS = 150

type Stream = Parameters<typeof connectEndpoint>[0]

function silentStream(options: { connected: boolean }): {
  stream: Stream
  destroyed: () => boolean
} {
  let destroyed = false
  const duplex = new Duplex({
    write(_data: unknown, _encoding: unknown, callback: (error?: Error | null) => void) {
      callback(null)
    },
    read() {},
    destroy(_error: unknown, callback: (error?: Error | null) => void) {
      destroyed = true
      callback(null)
    }
  } as never)
  // `pending` is the socket property that is true until the connection is made.
  ;(duplex as unknown as { pending: boolean }).pending = !options.connected
  return { stream: duplex as unknown as Stream, destroyed: () => destroyed }
}

async function failureOf(work: Promise<unknown>): Promise<{ error: unknown; elapsedMs: number }> {
  const start = Date.now()
  try {
    await work
  } catch (error) {
    return { error, elapsedMs: Date.now() - start }
  }
  throw new Error('expected the connection to fail')
}

test('a peer that never answers hello fails the connection at the timeout', async (t) => {
  const { stream, destroyed } = silentStream({ connected: true })
  const { error, elapsedMs } = await failureOf(
    connectEndpoint(stream, DESCRIPTOR, { timeout: TIMEOUT_MS })
  )
  t.ok(error instanceof EndpointConnectFailedError)
  t.ok(
    elapsedMs >= TIMEOUT_MS - 20 && elapsedMs < TIMEOUT_MS + 1000,
    `failed after ${elapsedMs} ms`
  )
  t.ok(destroyed(), 'the socket is destroyed')
})

test('a socket that never connects fails the connection at the timeout', async (t) => {
  const { stream, destroyed } = silentStream({ connected: false })
  const { error, elapsedMs } = await failureOf(
    connectEndpoint(stream, DESCRIPTOR, { timeout: TIMEOUT_MS })
  )
  t.ok(error instanceof EndpointConnectFailedError)
  t.ok(
    elapsedMs >= TIMEOUT_MS - 20 && elapsedMs < TIMEOUT_MS + 1000,
    `failed after ${elapsedMs} ms`
  )
  t.ok(destroyed(), 'the socket is destroyed')
})

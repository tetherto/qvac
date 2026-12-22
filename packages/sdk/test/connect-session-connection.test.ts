import test from 'brittle'
import net from 'node:net'
import RPC from 'bare-rpc'
import { ENDPOINT_CLOSE_TIMEOUT_MS, type Readiness } from '@qvac/inference/surface'
import { connectionSessionRecord } from '@/client/connect-session'
import { duplex, stream } from '@/client/rpc/rpc-client'
import { createSessionHandle } from '@/client/session'
import {
  bindSession,
  createSessionRecord,
  resetSessionRegistry,
  type SessionRecord
} from '@/client/session-registry'
import { SessionInvalidatedError } from '@/utils/errors-client'
import { EndpointConnectionLostError } from '@/utils/errors-server'

// A session from `connectSession()` after its handshake, against an in-process
// listener in place of the runtime: `heartbeat` is answered, a request with no
// data is a two-way echo, `loggingStream` opens a response stream that stays
// open, and any other request is never answered. The listener ends its side
// of a connection when the caller ends its own only when `allowHalfOpen` is
// false, as the runtime's listener does.

interface Listener {
  port: number
  /** The listener's side of each connection, in the order they were accepted. */
  served: net.Socket[]
  close(): Promise<void>
}

function onRequest(req: RPC.IncomingRequest): void {
  if (!req.data || req.data.length === 0) {
    const input = req.createRequestStream()
    const output = req.createResponseStream()
    input.on('error', () => {})
    output.on('error', () => {})
    input.on('data', (chunk: Buffer) => output.write(chunk))
    return
  }
  const request = JSON.parse(req.data.toString()) as {
    type: string
    id?: string
    sessionId?: string
  }
  if (request.type === 'heartbeat') {
    req.reply(JSON.stringify({ type: 'heartbeat', number: 1 }), 'utf-8')
  } else if (request.type === 'loggingStream' && request.id === 'burst') {
    void writeBurst(req.createResponseStream())
  } else if (request.type === 'loggingStream') {
    req.createResponseStream().on('error', () => {})
  } else if (request.type === 'watchReadiness') {
    const output = req.createResponseStream()
    output.on('error', () => {})
    if (request.sessionId === SILENT_WATCH_SESSION) return
    output.write(JSON.stringify({ type: 'watchReadiness', readiness: READY }) + '\n')
  }
}

const RUNTIME_ID = 'runtime-a'
/** A session whose readiness watch the listener opens and never writes to. */
const SILENT_WATCH_SESSION = 'silent-watch'

const READY: Readiness = {
  runtime: { runtimeId: RUNTIME_ID, state: 'active' },
  capabilities: [{ id: 'embedding', version: 1, state: 'ready', modelIds: ['model-a'] }],
  models: [
    { modelId: 'model-a', runtimeId: RUNTIME_ID, modelType: 'embed', state: 'ready', changedAt: 1 }
  ]
}

const BURST_LINES = 20

// Writes each line in its own turn of the event loop, so the caller reads them one at a time.
async function writeBurst(output: ReturnType<RPC.IncomingRequest['createResponseStream']>) {
  output.on('error', () => {})
  for (let line = 0; line < BURST_LINES; line++) {
    output.write(JSON.stringify({ type: 'heartbeat', number: line }) + '\n')
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
  }
  output.end()
}

async function startListener(t: { teardown(fn: () => unknown): void }, allowHalfOpen = false) {
  const served: net.Socket[] = []
  const server = net.createServer({ allowHalfOpen }, (socket) => {
    served.push(socket)
    socket.on('error', () => {})
    new RPC(socket, onRequest)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const listener: Listener = {
    port: (server.address() as net.AddressInfo).port,
    served,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of served) socket.destroy()
        server.close(() => resolve())
      })
  }
  t.teardown(async () => {
    resetSessionRegistry()
    await listener.close()
  })
  return listener
}

async function connect(listener: Listener, sessionId = 'connected-session') {
  const socket = net.connect(listener.port, '127.0.0.1')
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
  const rpc = new RPC(socket, () => {})
  const record = connectionSessionRecord(socket, rpc, sessionId)
  return { socket, record, session: createSessionHandle(record, undefined, [], RUNTIME_ID) }
}

/** Options of a call made as the session, as the handle stamps them. */
function asSession(record: SessionRecord): { sessionId: string } {
  const options = { sessionId: record.sessionId }
  bindSession(options, record)
  return options
}

const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error
  )

const tick = (ms = 50) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`HUNG: ${what}`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

test('close() resolves only once the connection has closed', async function (t) {
  const listener = await startListener(t, true)
  const { session } = await connect(listener)
  t.is((await session.heartbeat()).type, 'heartbeat')

  let settled = false
  const closing = session.close().then(() => {
    settled = true
  })
  const served = listener.served[0]!
  await new Promise<void>((resolve) => served.once('end', () => resolve()))
  await tick()
  t.absent(settled, 'close() waits while the runtime still has the connection open')

  served.end()
  await within(closing, 2000, 'close() after the runtime ended the connection')
  t.ok(settled, 'close() resolves when the connection has closed')
})

test('close() closes the socket itself when the runtime never ends its side', async function (t) {
  const listener = await startListener(t, true)
  const { socket, session } = await connect(listener)

  const started = Date.now()
  await within(session.close(), ENDPOINT_CLOSE_TIMEOUT_MS + 1000, 'close()')
  t.ok(Date.now() - started >= ENDPOINT_CLOSE_TIMEOUT_MS - 50, 'close() waited for the runtime')
  t.ok(socket.destroyed, 'the socket is closed')
})

test('destroying or aborting one stream leaves the session and its connection working', async function (t) {
  const listener = await startListener(t)
  const { record, session } = await connect(listener)

  const call = await duplex({ type: 'loggingStream', id: 'echo' }, asSession(record))
  const responses = call.responseStream[Symbol.asyncIterator]()
  await within(responses.next(), 2000, 'the first echoed chunk')
  const pending = failureOf(responses.next())
  call.responseStream.destroy()
  const destroyed = await within(pending, 2000, 'the read pending on the destroyed stream')
  t.absent(
    destroyed instanceof EndpointConnectionLostError,
    'the destroyed stream does not report a lost connection'
  )
  t.is(record.ended, undefined, 'the session has not ended')
  t.is((await session.heartbeat()).type, 'heartbeat', 'a later call runs')

  const controller = new AbortController()
  const read = stream(
    { type: 'loggingStream', id: 'held' },
    {
      ...asSession(record),
      signal: controller.signal
    }
  ).next()
  await tick()
  controller.abort()
  t.ok((await within(read, 2000, 'the aborted stream')).done, 'the aborted stream ends')
  t.is((await session.heartbeat()).type, 'heartbeat', 'and a call after it runs')

  await within(session.close(), 2000, 'close() after a destroyed stream')
  t.ok(listener.served[0]!.destroyed, 'close() ends the connection')
})

test('a stream holds one connection-loss listener at a time and none once it ends', async function (t) {
  const listener = await startListener(t)
  const { record } = await connect(listener)
  const connection = record.connection!
  let active = 0
  let most = 0
  let added = 0
  const counted = createSessionRecord(record.sessionId, Promise.resolve(), {
    rpc: connection.rpc,
    end: () => connection.end(),
    onLost(onLoss) {
      added++
      active++
      most = Math.max(most, active)
      const remove = connection.onLost(onLoss)
      return () => {
        active--
        remove()
      }
    }
  })

  let lines = 0
  for await (const _ of stream({ type: 'loggingStream', id: 'burst' }, asSession(counted))) {
    void _
    lines++
  }
  t.is(lines, BURST_LINES, 'every line arrives')
  t.ok(added > 1, 'the stream was read more than once')
  t.is(most, 1, 'at most one listener at a time')
  t.is(active, 0, 'no listener is left once the stream ends')
})

test('requests in flight when the connection drops fail with EndpointConnectionLostError', async function (t) {
  const listener = await startListener(t)
  const first = await connect(listener, 'first')
  const second = await connect(listener, 'second')

  const reply = failureOf(first.session.getRuntimeCapabilities())
  const streamed = failureOf(
    stream({ type: 'loggingStream', id: 'held' }, asSession(first.record)).next()
  )
  const other = failureOf(second.session.getRuntimeCapabilities())
  await tick()
  await listener.close()

  const [replyError, streamError, otherError] = await within(
    Promise.all([reply, streamed, other]),
    2000,
    'the requests in flight'
  )
  t.ok(replyError instanceof EndpointConnectionLostError, 'a pending reply')
  t.ok(streamError instanceof EndpointConnectionLostError, 'a pending stream read')
  t.ok(otherError instanceof EndpointConnectionLostError, 'the request of another connection')

  for (const { session } of [first, second]) {
    const later = await session.heartbeat().catch((error: unknown) => error)
    t.ok(later instanceof SessionInvalidatedError, 'a later call fails locally')
    t.is((later as InstanceType<typeof SessionInvalidatedError>).reason, 'disconnected')
  }
})

test('a readiness watch whose connection drops ends as stopped with reason runtime-disconnected', async function (t) {
  const listener = await startListener(t)
  const { session } = await connect(listener)
  t.is(session.runtimeId, RUNTIME_ID, 'the handle names the runtime it is connected to')

  const states: Readiness[] = []
  const watching = (async () => {
    for await (const readiness of session.watchReadiness()) {
      states.push(readiness)
      if (states.length === 1) void listener.close()
    }
  })()
  await within(watching, 2000, 'the watch after the connection dropped')

  t.is(states.length, 2, 'the state the runtime sent, then the stopped one')
  const last = states[1]!
  t.is(last.runtime.state, 'stopped')
  t.is(last.runtime.reason, 'runtime-disconnected')
  t.is(last.runtime.recoverable, false, 'this caller needs a new descriptor')
  t.is(last.runtime.runtimeId, RUNTIME_ID, 'the stopped state names the runtime that was lost')
  t.is(last.models[0]?.state, 'unloaded')
  t.is(last.models[0]?.reason, 'runtime-disconnected')
  t.alike(last.capabilities[0]?.modelIds, [], 'no capability is ready')
})

test('a readiness watch whose connection drops before its first state ends as stopped', async function (t) {
  const listener = await startListener(t)
  const { session } = await connect(listener, SILENT_WATCH_SESSION)

  const states: Readiness[] = []
  const watching = (async () => {
    for await (const readiness of session.watchReadiness()) states.push(readiness)
  })()
  await new Promise<void>((resolve) => setTimeout(resolve, 50))
  void listener.close()
  await within(watching, 2000, 'the watch after the connection dropped')

  t.is(states.length, 1, 'only the stopped state')
  t.is(states[0]!.runtime.state, 'stopped')
  t.is(states[0]!.runtime.reason, 'runtime-disconnected')
  t.is(states[0]!.runtime.recoverable, false)
  t.is(states[0]!.runtime.runtimeId, RUNTIME_ID)
})

test('close() twice: the second is refused and a later call fails as closed', async function (t) {
  const listener = await startListener(t)
  const { session } = await connect(listener)

  const closing = session.close()
  const again = await failureOf(session.close())
  await within(closing, 2000, 'the first close()')
  t.ok(again instanceof SessionInvalidatedError, 'a close() during the first is refused')
  t.is((again as InstanceType<typeof SessionInvalidatedError>).reason, 'closed')
  const after = await failureOf(within(session.close(), 2000, 'a close() after the first'))
  t.ok(after instanceof SessionInvalidatedError, 'a close() after the first is refused')

  const call = await session.heartbeat().catch((error: unknown) => error)
  t.ok(call instanceof SessionInvalidatedError, 'a call after close() fails locally')
  t.is((call as InstanceType<typeof SessionInvalidatedError>).reason, 'closed')
})

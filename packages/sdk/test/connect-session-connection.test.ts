import test from 'brittle'
import net from 'node:net'
import RPC from 'bare-rpc'
import { connectionSessionRecord } from '@/client/connect-session'
import { createSessionHandle } from '@/client/session'
import { resetSessionRegistry } from '@/client/session-registry'

// A session from `connectSession()` after its handshake, against an in-process
// listener that serves the session's requests the way the runtime does:
// `heartbeat` is answered, a request with no data is a two-way echo. The
// listener ends its side of a connection only when `allowHalfOpen` is false,
// as the runtime's listener does.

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
  const request = JSON.parse(req.data.toString()) as { type: string }
  if (request.type === 'heartbeat') {
    req.reply(JSON.stringify({ type: 'heartbeat', number: 1 }), 'utf-8')
  }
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
  return { socket, record, session: createSessionHandle(record, undefined, []) }
}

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

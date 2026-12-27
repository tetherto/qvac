import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import Pipe from 'bare-pipe'
import RPC from 'bare-rpc'
import { connectSession, LOG_ID, type EndpointSession } from '@/index'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import { serveCallerConnection } from '@/endpoint/caller-connection'
import {
  ENDPOINT_CLOSE_TIMEOUT_MS,
  ENDPOINT_HELLO,
  ENDPOINT_PROTOCOL,
  encodeSessionDescriptor
} from '@/endpoint/protocol'
import { ERROR_CODES } from '@/schemas/errors'
import { handleCloseSession } from '@/handlers/session'
import { clearPlugins, registerPlugin } from '@/plugins'
import {
  addModelLease,
  getModelIdsLeasedBy,
  registerModel,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import { getRuntimeId } from '@/runtime/runtime-id'
import { clearSessions, isSessionOpen } from '@/runtime/session-registry'
import { clearSessionTokens, issueSessionToken } from '@/runtime/session-tokens'
import type { Request } from '@/schemas/index'
import { ModelType } from '@/schemas'
import { makeEndpointPlugin } from './fixtures/endpoint-plugin'

// The runtime's side of caller connections in this process: a pipe server that
// serves each connection with `serveCallerConnection`, as the runtime's
// listener does, and callers that connect to it with the Bare client.

interface Runtime {
  address: string
  /** Connections the runtime still counts, as the listener's slots. */
  open(): number
  connect(grant?: string[]): Promise<EndpointSession>
}

async function startRuntime(
  t: {
    teardown(fn: () => unknown, options?: { order?: number }): void
  },
  allowHalfOpen = false
): Promise<Runtime> {
  // Requests are served only once a plugin is registered.
  clearPlugins()
  registerPlugin(makeEndpointPlugin(() => {}))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const address = path.join(dir, 'rt')
  let open = 0
  const served: Pipe[] = []
  const server = Pipe.createServer({ allowHalfOpen }, (pipe) => {
    open++
    served.push(pipe)
    serveCallerConnection(pipe, {
      address,
      crypto: bareEndpointCrypto,
      onClosed: () => open--
    })
  })
  await new Promise<void>((resolve) => server.listen(address, () => resolve()))
  const sessions: EndpointSession[] = []
  t.teardown(async () => {
    for (const session of sessions) await session.close()
    for (const pipe of served) pipe.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
    clearSessionTokens()
    clearSessions()
    clearPlugins()
  })
  return {
    address,
    open: () => open,
    async connect(grant = []) {
      const { token } = issueSessionToken({ grant })
      const descriptor = encodeSessionDescriptor({ address, token, runtimeId: getRuntimeId() })
      const session = await connectSession(descriptor, { timeoutMs: 2000 })
      sessions.push(session)
      return session
    }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function waitUntil(condition: () => boolean, what: string, timeoutMs = 2000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

const heartbeat = { type: 'heartbeat' } as unknown as Request
const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error as { name?: string; constructor?: { name?: string } }
  )

test('the owner closing a minted session ends its caller connection', async (t) => {
  const runtime = await startRuntime(t)
  const session = await runtime.connect()
  await session.request(heartbeat)
  t.is(runtime.open(), 1)

  await handleCloseSession({ type: 'closeSession', sessionId: session.sessionId })
  await within(session.closed, 2000, 'the connection to end')
  t.pass('the connection ends')
  await waitUntil(() => runtime.open() === 0, 'the runtime to free the slot')
  t.pass('the runtime frees the connection slot')

  const later = await failureOf(session.request(heartbeat))
  t.is(later?.constructor?.name, 'EndpointConnectionLostError', 'a later call fails')
})

test('an ended caller connection closes its session and releases its leases', async (t) => {
  const runtime = await startRuntime(t)
  const session = await runtime.connect()
  const modelId = `caller-lease-${Date.now()}`
  registerModel(modelId, {
    model: { load: async () => {}, unload: () => {} } as unknown as AnyModel,
    path: '/models/model.gguf',
    config: {},
    modelType: ModelType.llamacppCompletion
  })
  t.teardown(() => {
    unregisterModel(modelId)
  })
  addModelLease(modelId, session.sessionId)
  t.alike(getModelIdsLeasedBy(session.sessionId), [modelId])

  await session.close()
  await waitUntil(
    () => !isSessionOpen(session.sessionId) && getModelIdsLeasedBy(session.sessionId).length === 0,
    'the runtime to close the session'
  )
  t.pass('the session is closed and its lease released')
  t.is(runtime.open(), 0, 'and its slot is free')
})

test('a caller connection ending mid-request leaves the other connections working', async (t) => {
  const runtime = await startRuntime(t)
  const leaving = await runtime.connect(['runtime/loggingStream'])
  const staying = await runtime.connect(['runtime/loggingStream'])

  const drain = async (session: EndpointSession) => {
    for await (const _ of session.stream({
      type: 'loggingStream',
      id: LOG_ID
    } as unknown as Request)) {
      void _
    }
  }
  const pending = failureOf(drain(leaving))
  let otherEnded = false
  drain(staying).then(
    () => (otherEnded = true),
    () => (otherEnded = true)
  )
  await sleep(50)

  await leaving.close()
  const lost = await within(pending, 2000, 'the stream of the ended connection')
  t.is(lost?.constructor?.name, 'EndpointConnectionLostError', 'its own stream fails')
  await waitUntil(() => !isSessionOpen(leaving.sessionId), 'the session to close')

  t.ok(isSessionOpen(staying.sessionId), 'the other session stays open')
  t.is(
    ((await staying.request(heartbeat)) as { type?: string }).type,
    'heartbeat',
    'the other connection answers'
  )
  t.is(runtime.open(), 1, 'the other connection keeps its slot')
  t.absent(otherEnded, 'the stream of the other connection keeps running')
})

test('a hello of this version with missing fields is refused with the protocol error', async (t) => {
  const runtime = await startRuntime(t)
  const pipe = Pipe.createConnection(runtime.address)
  t.teardown(() => pipe.destroy())
  const rpc = new RPC(pipe, () => {})
  const req = rpc.request(0)
  req.send(
    JSON.stringify({ type: ENDPOINT_HELLO, protocol: ENDPOINT_PROTOCOL, version: 1 }),
    'utf-8'
  )
  const reply = JSON.parse(String(await req.reply('utf-8'))) as {
    type?: string
    code?: number
    typedFields?: { offered?: string }
  }
  t.is(reply.type, 'error')
  t.is(reply.code, ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE)
  t.is(reply.typedFields?.offered, 'unreadable')
})

test('close() closes the socket itself when the runtime never ends its side', async (t) => {
  const runtime = await startRuntime(t, true)
  const session = await runtime.connect()
  const started = Date.now()
  await within(session.close(), ENDPOINT_CLOSE_TIMEOUT_MS + 1000, 'close()')
  t.ok(Date.now() - started >= ENDPOINT_CLOSE_TIMEOUT_MS - 50, 'close() waited for the runtime')
  await within(session.closed, 1000, 'the socket to close')
  t.pass('the socket is closed')
})

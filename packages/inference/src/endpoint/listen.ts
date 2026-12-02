import Pipe from 'bare-pipe'
import RPC from 'bare-rpc'
import c from 'compact-encoding'
import { send } from '@/dispatch'
import {
  EndpointProtocolIncompatibleError,
  RPCUnknownRequestTypeError,
  SessionEndpointUnavailableError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { prepareEndpointAddress, releaseEndpointAddress } from '@/endpoint/address'
import {
  ENDPOINT_COMMAND,
  ENDPOINT_PROTOCOL_VERSIONS,
  framingOfCommand,
  helloRequestEncoding,
  helloResponseEncoding
} from '@/endpoint/protocol'
import { serveRequest } from '@/endpoint/serve'
import { getRuntimeId } from '@/runtime/runtime-id'
import { registerSessionEndpoint } from '@/runtime/session-endpoint'
import { isSessionOpen, onSessionClose } from '@/runtime/session-registry'
import { redeemSessionToken } from '@/runtime/session-tokens'

const logger = getEngineLogger()

/** A connection that has not completed `hello` within this time is closed. */
export const HELLO_TIMEOUT_MS = 5000
/** Connections open at once, with or without a session. Further ones are closed on accept. */
export const MAX_ENDPOINT_CONNECTIONS = 16

// How long a connection whose session closed may take to send its last reply.
const CLOSE_FLUSH_MS = 1000

interface Listener {
  server: Pipe.PipeServer
  address: string
  connections: Set<Pipe>
}

let listener: Listener | null = null
let opening: Promise<string> | null = null
// Set while the engine shuts down: sessions are dropped by the engine then, so
// a connection that ends must not send a `closeSession` of its own.
let shuttingDown = false

/**
 * Lets the runtime in this process accept session connections. Nothing listens
 * until the owner mints the first token.
 */
export function enableSessionEndpoint(): void {
  registerSessionEndpoint({ listen: ensureListening, close: closeListener })
}

function ensureListening(): Promise<string> {
  if (listener) return Promise.resolve(listener.address)
  opening ??= openListener().finally(() => {
    opening = null
  })
  return opening
}

async function openListener(): Promise<string> {
  const address = prepareEndpointAddress(getRuntimeId())
  const connections = new Set<Pipe>()
  const server = Pipe.createServer({ allowHalfOpen: false }, (pipe) => accept(pipe, connections))
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      // `ownerOnly` restricts the socket or named pipe to the current user
      // before any client can connect.
      server.listen({ path: address, ownerOnly: true }, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (cause) {
    throw new SessionEndpointUnavailableError(`cannot listen on ${address}`, cause)
  }
  server.on('error', (error) => logger.warn('Session endpoint listener error:', error))
  listener = { server, address, connections }
  logger.info(`Session endpoint listening on ${address}`)
  return address
}

async function closeListener(): Promise<void> {
  const closing = listener
  if (!closing) return
  listener = null
  shuttingDown = true
  try {
    for (const pipe of closing.connections) pipe.destroy()
    await new Promise<void>((resolve) => closing.server.close(() => resolve()))
    releaseEndpointAddress(closing.address)
    logger.info('Session endpoint closed')
  } finally {
    shuttingDown = false
  }
}

/**
 * The error a request is answered with when no response of the wire contract
 * fits: a failed `hello`, or a command outside the contract. bare-rpc sends
 * the `message` and `code` of an error a handler throws; the connecting side
 * maps the code back to a typed error.
 */
function rpcFailure(error: unknown): Error {
  const failure = new Error(error instanceof Error ? error.message : String(error)) as Error & {
    code: string
  }
  failure.code = error instanceof Error ? error.name : 'REQUEST_FAILED'
  return failure
}

function accept(pipe: Pipe, connections: Set<Pipe>): void {
  if (connections.size >= MAX_ENDPOINT_CONNECTIONS) {
    pipe.destroy()
    return
  }
  connections.add(pipe)

  let sessionId: string | undefined
  let helloSeen = false
  let inFlight = 0
  let sessionClosed = false
  let stopWatchingSession = () => {}
  const helloTimer = setTimeout(() => pipe.destroy(), HELLO_TIMEOUT_MS)

  // Ends the connection once the replies already written have been sent.
  const finish = () => {
    const forced = setTimeout(() => pipe.destroy(), CLOSE_FLUSH_MS)
    pipe.once('close', () => clearTimeout(forced))
    pipe.end()
  }

  pipe.on('error', (error) => logger.debug('Session connection error:', error))
  pipe.on('close', () => {
    connections.delete(pipe)
    clearTimeout(helloTimer)
    stopWatchingSession()
    if (sessionId === undefined || shuttingDown || !isSessionOpen(sessionId)) return
    // Runs as the owner: cancels the session's requests and releases its leases.
    send({ type: 'closeSession', sessionId }).catch((error: unknown) => {
      logger.warn(`Closing session ${sessionId} after its connection ended failed:`, error)
    })
  })

  new RPC(pipe, async (req) => {
    if (req.command === ENDPOINT_COMMAND.hello) {
      // One `hello` per connection. A failed one leaves the connection without
      // a session; the timer above closes it.
      if (helloSeen) return pipe.destroy()
      helloSeen = true
      try {
        const hello = c.decode(helloRequestEncoding, req.data ?? new Uint8Array(0))
        if (!ENDPOINT_PROTOCOL_VERSIONS.includes(hello.protocol)) {
          throw new EndpointProtocolIncompatibleError(hello.protocol, ENDPOINT_PROTOCOL_VERSIONS)
        }
        const session = redeemSessionToken(hello.token)
        sessionId = session.id
        clearTimeout(helloTimer)
        stopWatchingSession = onSessionClose(session.id, () => {
          sessionClosed = true
          if (inFlight === 0) finish()
        })
        logger.info(`Session ${session.id} connected${hello.client ? ` from ${hello.client}` : ''}`)
        req.reply(
          c.encode(helloResponseEncoding, {
            protocol: hello.protocol,
            sessionId: session.id,
            grant: session.grant ? [...session.grant] : [],
            runtimeId: getRuntimeId()
          }) as never
        )
      } catch (error) {
        throw rpcFailure(error)
      }
      return
    }

    if (sessionId === undefined) return pipe.destroy()

    const framing = framingOfCommand(req.command)
    if (framing === undefined) {
      throw rpcFailure(new RPCUnknownRequestTypeError(`command ${req.command}`))
    }

    inFlight++
    try {
      await serveRequest(req, { caller: { sessionId }, framing })
    } finally {
      inFlight--
      if (sessionClosed && inFlight === 0) finish()
    }
  })
}

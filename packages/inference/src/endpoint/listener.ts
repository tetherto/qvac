import Pipe from 'bare-pipe'
import { SessionEndpointUnavailableError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { prepareEndpointAddress, releaseEndpointAddress } from '@/endpoint/address'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import { MAX_ENDPOINT_CONNECTIONS } from '@/endpoint/protocol'
import {
  refuseCallerConnection,
  serveCallerConnection,
  type ServedCallerConnection
} from '@/endpoint/caller-connection'
import { getRuntimeId } from '@/runtime/runtime-id'
import { isRuntimeOpen } from '@/runtime/lifecycle'
import type { SessionEndpoint } from '@/runtime/session-endpoint'

const logger = getEngineLogger()

interface Listening {
  server: Pipe.PipeServer
  address: string
  connections: Set<ServedCallerConnection>
  refusals: Set<ServedCallerConnection>
}

let listening: Listening | null = null
let opening: Promise<string> | null = null

const closedError = () =>
  new SessionEndpointUnavailableError('the runtime is closing or has closed')

async function open(): Promise<string> {
  const address = prepareEndpointAddress(getRuntimeId())
  const connections = new Set<ServedCallerConnection>()
  const refusals = new Set<ServedCallerConnection>()
  const server = Pipe.createServer({ allowHalfOpen: false }, (pipe) => {
    if (connections.size >= MAX_ENDPOINT_CONNECTIONS) {
      if (refusals.size >= MAX_ENDPOINT_CONNECTIONS) {
        pipe.destroy()
        return
      }
      const refusal = refuseCallerConnection(pipe, { onClosed: () => refusals.delete(refusal) })
      refusals.add(refusal)
      return
    }
    const connection = serveCallerConnection(pipe, {
      address,
      crypto: bareEndpointCrypto,
      onClosed: () => connections.delete(connection)
    })
    connections.add(connection)
  })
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
  // The runtime started closing while the listener started: nothing may listen after it closed.
  if (!isRuntimeOpen()) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    releaseEndpointAddress(address)
    throw closedError()
  }
  server.on('error', (error) => logger.warn('Session endpoint listener error:', error))
  listening = { server, address, connections, refusals }
  logger.info(`Session endpoint listening on ${address}`)
  return address
}

/**
 * Starts the runtime's listener for callers in other processes, if it is not
 * running, and returns its address: a Unix domain socket, or a named pipe on
 * Windows, that only the current user can connect to. Nothing listens until
 * the owner mints the first session token.
 *
 * @throws {SessionEndpointUnavailableError} On iOS and Android, when the
 *   listener cannot start, or when the runtime is closing or has closed.
 */
function listenForSessions(): Promise<string> {
  if (!isRuntimeOpen()) return Promise.reject(closedError())
  if (listening) return Promise.resolve(listening.address)
  opening ??= open().finally(() => {
    opening = null
  })
  return opening
}

/**
 * Engine shutdown: ends every caller connection and stops listening. From the
 * start of the shutdown until the next start of the runtime, no listener starts.
 */
async function closeSessionListener(): Promise<void> {
  // A listener that a mint is starting closes itself, as the runtime is no longer open.
  if (opening) await opening.catch(() => {})
  const closing = listening
  if (!closing) return
  listening = null
  // The engine drops every session itself when it shuts down, so the
  // connections end without closing their sessions one by one.
  for (const connection of closing.connections) connection.abandon()
  for (const refusal of closing.refusals) refusal.abandon()
  await new Promise<void>((resolve) => closing.server.close(() => resolve()))
  releaseEndpointAddress(closing.address)
  logger.info('Session endpoint closed')
}

/** The listener, for the package's entry modules to register with `registerSessionEndpoint`. */
export const socketSessionEndpoint: SessionEndpoint = {
  listen: listenForSessions,
  close: closeSessionListener
}

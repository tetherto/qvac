import RPC from 'bare-rpc'
import c from 'compact-encoding'
import { AbortController, type AbortSignal } from 'bare-abort-controller'
import {
  EndpointConnectFailedError,
  EndpointConnectionLostError,
  EndpointProtocolIncompatibleError,
  SessionTokenRejectedError
} from '@/errors/index'
import {
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_PROTOCOL_VERSIONS,
  HELLO_COMMAND,
  helloRequestEncoding,
  helloResponseEncoding,
  parseSessionDescriptor,
  type SessionDescriptor
} from '@/endpoint/protocol'

// The connecting side of the session endpoint. It imports no native module and
// no engine, so it loads on Node as well as on Bare. The host opens the socket
// with its own platform's module and passes it in.

export {
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_PROTOCOL_VERSIONS,
  parseSessionDescriptor,
  type SessionDescriptor
}

/** Connecting and `hello` together complete or fail within this time. */
export const ENDPOINT_CONNECT_TIMEOUT_MS = 5000

type RpcStream = ConstructorParameters<typeof RPC>[0]

export interface ConnectEndpointOptions {
  /** Milliseconds for connecting and `hello` together. */
  timeout?: number | undefined
  /** Label of this client in the runtime's logs. */
  client?: string | undefined
}

export interface EndpointConnection {
  /** Sends requests of the wire contract. Every one runs as `sessionId`. */
  readonly rpc: RPC
  readonly sessionId: string
  /** The permissions the runtime owner gave the session. */
  readonly grant: readonly string[]
  readonly runtimeId: string
  /**
   * Aborts when the connection ends, with an `EndpointConnectionLostError` as
   * its reason. A caller rejects its pending and later calls with that reason.
   */
  readonly lost: AbortSignal
  /** Ends the connection. The runtime closes the session when it sees that. */
  close(): void
}

function waitForConnect(stream: RpcStream): Promise<void> {
  const socket = stream as unknown as {
    pending?: boolean
    once(event: string, listener: (...args: unknown[]) => void): unknown
  }
  if (socket.pending === false) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve())
    socket.once('error', (error) => reject(error))
    socket.once('close', () => reject(new Error('the socket closed before it connected')))
  })
}

function helloError(error: unknown): Error {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'SESSION_TOKEN_REJECTED') return new SessionTokenRejectedError(error)
  if (code === 'ENDPOINT_PROTOCOL_INCOMPATIBLE') {
    return new EndpointProtocolIncompatibleError(
      ENDPOINT_PROTOCOL_VERSION,
      ENDPOINT_PROTOCOL_VERSIONS,
      error
    )
  }
  return new EndpointConnectFailedError(
    error instanceof Error ? error.message : String(error),
    error
  )
}

/**
 * Completes a session connection over `stream`: waits for it to connect, sends
 * `hello` with the descriptor's token and returns the session the runtime
 * opened for it. On any failure the stream is destroyed.
 *
 * @throws {SessionTokenRejectedError} When the runtime does not accept the token.
 * @throws {EndpointProtocolIncompatibleError} When the runtime does not speak
 *   this protocol version.
 * @throws {EndpointConnectFailedError} When the socket does not connect,
 *   `hello` gets no answer in time, or a different runtime answered.
 */
export async function connectEndpoint(
  stream: RpcStream,
  descriptor: SessionDescriptor,
  options: ConnectEndpointOptions = {}
): Promise<EndpointConnection> {
  const timeout = options.timeout ?? ENDPOINT_CONNECT_TIMEOUT_MS
  const socket = stream as unknown as {
    on(event: string, listener: (...args: unknown[]) => void): unknown
    destroy(): void
  }
  const lost = new AbortController()
  let closedHere = false
  // An `error` event without a listener is thrown as an uncaught exception.
  socket.on('error', () => {})
  // A socket that allows half-open connections stays open for writing after
  // the runtime has gone. The runtime never ends only its sending side, so the
  // end of its data is the end of the connection.
  socket.on('end', () => socket.destroy())
  socket.on('close', () => {
    lost.abort(new EndpointConnectionLostError(closedHere ? 'session-closed' : 'runtime-lost'))
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new EndpointConnectFailedError(`no answer within ${timeout} ms`)),
      timeout
    )
  })

  try {
    await Promise.race([
      waitForConnect(stream).catch((error: unknown) => {
        throw new EndpointConnectFailedError(
          error instanceof Error ? error.message : String(error),
          error
        )
      }),
      deadline
    ])

    const rpc = new RPC(stream)
    const hello = rpc.request(HELLO_COMMAND)
    hello.send(
      c.encode(helloRequestEncoding, {
        protocol: ENDPOINT_PROTOCOL_VERSION,
        token: descriptor.token,
        client: options.client ?? ''
      }) as never
    )
    const reply = await Promise.race([
      hello.reply().catch((error: unknown) => {
        throw helloError(error)
      }),
      deadline
    ])
    const answer = c.decode(helloResponseEncoding, reply as unknown as Uint8Array)
    if (answer.runtimeId !== descriptor.runtimeId) {
      throw new EndpointConnectFailedError('a different runtime answered at this address')
    }

    return {
      rpc,
      sessionId: answer.sessionId,
      grant: Object.freeze([...answer.grant]),
      runtimeId: answer.runtimeId,
      lost: lost.signal,
      close() {
        closedHere = true
        socket.destroy()
      }
    }
  } catch (error) {
    closedHere = true
    socket.destroy()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

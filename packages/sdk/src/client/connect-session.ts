import RPC from 'bare-rpc'
import {
  ENDPOINT_CONNECT_TIMEOUT_MS,
  EndpointConnectFailedError,
  handshakeAsCaller,
  parseSessionDescriptor
} from '@qvac/inference/surface'
import { endpointCrypto, openEndpointSocket } from '#rpc'
import { createSessionHandle, type QvacSession } from '@/client/session'
import { createSessionRecord, endSession } from '@/client/session-registry'

export interface ConnectSessionOptions {
  /** Label of this program in the runtime's logs. */
  client?: string
  /**
   * Connecting, with the handshake, fails with `EndpointConnectFailedError`
   * (reason `timeout`) after this many milliseconds. Default 5000.
   */
  timeoutMs?: number
}

type EndpointSocket = Awaited<ReturnType<typeof openEndpointSocket>>

interface Connection {
  socket: EndpointSocket
  rpc: RPC
  session: Awaited<ReturnType<typeof handshakeAsCaller>>
}

/**
 * Opens the socket and runs the handshake within `timeoutMs`. When the time
 * runs out or the handshake fails, the socket is destroyed, including one that
 * opens after the time ran out: that one is destroyed before the handshake, so
 * it opens no session and leaves the token unused.
 */
async function openConnection(
  parsed: ReturnType<typeof parseSessionDescriptor>,
  timeoutMs: number,
  client: string | undefined
): Promise<Connection> {
  let abandoned = false
  let socket: EndpointSocket | undefined
  const attempt = (async (): Promise<Connection> => {
    const opened = await openEndpointSocket(parsed.address)
    if (abandoned) {
      opened.destroy()
      throw new EndpointConnectFailedError('timeout', 'the socket opened after the time limit')
    }
    socket = opened
    // A Node socket is a duplex stream as bare-rpc reads it; only its type differs.
    const rpc = new RPC(opened as never, () => {})
    const session = await handshakeAsCaller(rpc, parsed, endpointCrypto, client)
    return { socket: opened, rpc, session }
  })()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new EndpointConnectFailedError('timeout', `no session within ${timeoutMs} ms`))
    }, timeoutMs)
  })
  try {
    return await Promise.race([attempt, timeout])
  } catch (error) {
    abandoned = true
    socket?.destroy()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Opens the session a runtime owner minted `descriptor` for, on that owner's
 * runtime, without starting a worker in this process. The handle has the
 * methods of `openSession()`'s handle and the grant the owner chose; the
 * operations that only the owner may call are refused by the runtime.
 *
 * The session ends when `session.close()` runs, when this process exits, or
 * when the runtime goes away. A call in flight when the connection ends fails
 * with `EndpointConnectionLostError`; a later call fails with
 * `SessionInvalidatedError` (reason `disconnected`).
 *
 * @param descriptor - The text the owner's `mintSessionToken()` returned.
 * @throws {SessionTokenRejectedError} When the token is unknown, expired or
 *   already used.
 * @throws {EndpointProtocolIncompatibleError} When the descriptor or the
 *   runtime uses a protocol version this SDK does not speak.
 * @throws {EndpointConnectFailedError} When nothing listens at the address,
 *   the handshake takes longer than `timeoutMs`, or the process at the address
 *   is not the runtime that minted the token.
 * @throws {SessionConnectUnavailableError} In React Native JavaScript and on
 *   Bare, which connect with `connectSession` of `@qvac/inference`.
 *
 * @example
 * ```typescript
 * // In the caller process, with the descriptor the owner handed over:
 * const session = await connectSession(descriptor)
 * const { embedding } = await session.embed({ modelId, text: 'hello' })
 * await session.close()
 * ```
 */
export async function connectSession(
  descriptor: string,
  options: ConnectSessionOptions = {}
): Promise<QvacSession> {
  const parsed = parseSessionDescriptor(descriptor)
  const {
    socket: connection,
    rpc,
    session
  } = await openConnection(parsed, options.timeoutMs ?? ENDPOINT_CONNECT_TIMEOUT_MS, options.client)
  const record = createSessionRecord(session.sessionId, Promise.resolve(), {
    rpc,
    end: () => connection.end()
  })
  connection.on('error', () => {})
  connection.once('close', () => endSession(record, 'disconnected'))
  return createSessionHandle(record, undefined, session.grant)
}

import type RPC from 'bare-rpc'
import {
  ENDPOINT_CLOSE_TIMEOUT_MS,
  ENDPOINT_CONNECT_TIMEOUT_MS,
  openCallerConnection,
  parseSessionDescriptor
} from '@qvac/inference/surface'
import { endpointCrypto, openEndpointSocket } from '#rpc'
import { createSessionHandle, type QvacSession } from '@/client/session'
import { createSessionRecord, endSession, type SessionRecord } from '@/client/session-registry'

export interface ConnectSessionOptions {
  /** Label of this program in the runtime's logs. */
  client?: string
  /**
   * Connecting, with the handshake, fails with `EndpointConnectFailedError`
   * (reason `timeout`) after this many milliseconds. Default 5000.
   */
  timeoutMs?: number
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
 *   runtime uses a protocol version this SDK does not speak, or either cannot
 *   be read (`offered` is `unreadable`).
 * @throws {EndpointConnectFailedError} When nothing listens at the address,
 *   the handshake takes longer than `timeoutMs`, the runtime already holds its
 *   maximum number of caller connections (reason `capacity`, recoverable), or
 *   the process at the address is not the runtime that minted the token.
 * @throws {SessionConnectUnavailableError} In React Native JavaScript, in a
 *   browser, and on Bare, which connects with `connectSession` of `@qvac/inference`.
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
  } = await openCallerConnection(parsed, {
    openSocket: openEndpointSocket,
    crypto: endpointCrypto,
    timeoutMs: options.timeoutMs ?? ENDPOINT_CONNECT_TIMEOUT_MS,
    client: options.client
  })
  const record = connectionSessionRecord(connection, rpc, session.sessionId)
  return createSessionHandle(record, undefined, session.grant, session.runtimeId)
}

/** The socket of a caller connection, as `#rpc` opens it. */
export interface EndpointSocket {
  end(): void
  destroy(): void
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'close', listener: () => void): unknown
}

/**
 * The record of a session over a connection whose handshake has finished. The
 * session ends when the connection closes.
 */
export function connectionSessionRecord(
  socket: EndpointSocket,
  rpc: RPC,
  sessionId: string
): SessionRecord {
  let markClosed = () => {}
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve
  })
  const lostListeners = new Set<() => void>()
  let lost = false
  const record = createSessionRecord(sessionId, Promise.resolve(), {
    rpc,
    end: async () => {
      socket.end()
      // A runtime that never ends its side would hold close() forever.
      let timer: ReturnType<typeof setTimeout> | undefined
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          socket.destroy()
          resolve()
        }, ENDPOINT_CLOSE_TIMEOUT_MS)
      })
      await Promise.race([closed, limit])
      clearTimeout(timer)
    },
    onLost(listener) {
      if (lost) {
        listener()
        return () => {}
      }
      lostListeners.add(listener)
      return () => {
        lostListeners.delete(listener)
      }
    }
  })
  // An errored socket closes next, but the requests in flight fail on the
  // error already, so the session ends there.
  const onLost = () => {
    endSession(record, 'disconnected')
    if (lost) return
    lost = true
    for (const listener of lostListeners) listener()
    lostListeners.clear()
  }
  socket.on('error', onLost)
  socket.once('close', () => {
    onLost()
    markClosed()
  })
  return record
}

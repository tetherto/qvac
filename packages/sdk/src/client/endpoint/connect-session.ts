import { connectEndpoint, parseSessionDescriptor } from '@qvac/inference/connect'
import { openEndpointSocket } from '#rpc'
import { createSessionHandle, type QvacSession } from '@/client/session'
import { createSessionRecord, endSession, isSessionEnded } from '@/client/session-registry'

export interface ConnectSessionOptions {
  /**
   * Milliseconds for connecting and being admitted by the runtime together.
   * Defaults to 5000.
   */
  timeout?: number
  /** Label of this process in the runtime's logs. */
  client?: string
}

/**
 * Connects to a runtime that another process owns and returns the session its
 * owner minted the descriptor for. The handle has the methods of a session
 * from `openSession`. Its calls go to that runtime and are limited to the
 * grant the owner chose; the runtime, not this process, decides which session
 * the connection runs as. This process starts no runtime of its own through
 * the handle.
 *
 * A descriptor works once. When the connection ends, calls in flight and later
 * calls on the handle reject with `EndpointConnectionLostError`; connecting
 * again needs a new descriptor from the runtime owner.
 *
 * @param descriptor - The `descriptor` of a `mintSessionToken` result.
 * @returns The connected session handle.
 * @throws {EndpointProtocolIncompatibleError} When the text is not a
 *   descriptor this SDK version understands, before any socket is opened.
 * @throws {SessionTokenRejectedError} When the token was already used, has
 *   expired, or belongs to a runtime that has closed.
 * @throws {EndpointConnectFailedError} When the runtime cannot be reached or
 *   does not answer in time.
 *
 * @example
 * ```typescript
 * const session = await connectSession(await readAll(process.stdin))
 * await session.transcribe({ modelId, audioChunk })
 * await session.close() // ends this session; the runtime keeps running
 * ```
 */
export async function connectSession(
  descriptor: string,
  options: ConnectSessionOptions = {}
): Promise<QvacSession> {
  const parsed = parseSessionDescriptor(descriptor)
  const connection = await connectEndpoint(openEndpointSocket(parsed.address) as never, parsed, {
    timeout: options.timeout,
    client: options.client
  })

  // The runtime opened the session before it answered, so nothing waits here.
  const record = createSessionRecord(connection.sessionId, Promise.resolve())
  connection.lost.addEventListener('abort', () => {
    if (isSessionEnded(record)) return
    // Later calls on the handle fail with the same error as the calls in flight.
    record.openError = connection.lost.reason
    endSession(record, 'crashed')
  })

  return createSessionHandle(record, undefined, connection.grant, connection)
}

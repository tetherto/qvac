import type { CloseSessionRequest, CloseSessionResponse, Response } from '@/schemas/index'
import {
  InvalidResponseError,
  SessionInvalidatedError,
  type SessionEndReason
} from '@/errors/index'

/**
 * The caller's side of a session: the state a session handle keeps so that a
 * call on a session that has ended is refused locally instead of being sent.
 * Shared by `openSession` of this package and the `@qvac/sdk` client.
 */
export interface SessionHandleRecord {
  readonly sessionId: string
  /** Resolves once the runtime has registered the session. */
  readonly opened: Promise<void>
  ended: SessionEndReason | undefined
}

export function createSessionHandleRecord(
  sessionId: string,
  opened: Promise<void>
): SessionHandleRecord {
  return { sessionId, opened, ended: undefined }
}

/** Marks the session ended. The first reason stays. */
export function endSessionHandle(record: SessionHandleRecord, reason: SessionEndReason): void {
  if (record.ended === undefined) record.ended = reason
}

export function isSessionHandleEnded(record: SessionHandleRecord): boolean {
  return record.ended !== undefined
}

export interface CloseSessionHandleOptions<R extends SessionHandleRecord> {
  send(request: CloseSessionRequest): Promise<Response>
  /** Ends the record once the close was sent. Defaults to `endSessionHandle`. */
  end?: (record: R, reason: 'closed') => void
  /** The error for a session that has already ended. Defaults to `SessionInvalidatedError`. */
  invalidated?: new (sessionId: string, reason: SessionEndReason) => Error
}

/**
 * Sends `closeSession` for the handle's session and ends the handle.
 *
 * @throws {SessionInvalidatedError} When the session has already ended, or
 *   ends while the close waits for the open; no request is sent then.
 */
export async function closeSessionHandle<R extends SessionHandleRecord>(
  record: R,
  options: CloseSessionHandleOptions<R>
): Promise<CloseSessionResponse> {
  const Invalidated = options.invalidated ?? SessionInvalidatedError
  const end = options.end ?? endSessionHandle
  const assertNotEnded = () => {
    if (record.ended !== undefined) throw new Invalidated(record.sessionId, record.ended)
  }
  assertNotEnded()
  await record.opened
  // The runtime can shut down during the wait. Sending then would start a new
  // runtime only to close a session it never had.
  assertNotEnded()
  try {
    const response = await options.send({ type: 'closeSession', sessionId: record.sessionId })
    if (response.type !== 'closeSession') throw new InvalidResponseError('closeSession')
    return response
  } finally {
    // The runtime stops accepting the session as soon as the close reaches it,
    // so a close whose reply was lost (a timeout, a transport error) still
    // ends it there, and a retry could only get SessionNotOpenError.
    end(record, 'closed')
  }
}

import crypto from 'bare-crypto'
import Buffer from 'bare-buffer'
import { SessionTokenRejectedError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { assertSessionGrantValid } from '@/runtime/session-grants'
import { openSession, type SessionEntry } from '@/runtime/session-registry'
import type { SessionTokenOptions } from '@/schemas/session-endpoint'

const logger = getEngineLogger()

/** How long a caller has to connect with a token after the owner mints it. */
export const SESSION_TOKEN_REDEEM_WINDOW_MS = 60_000

const TOKEN_BYTES = 32

interface TokenRecord {
  id: string
  sessionId: string
  name: string | undefined
  grant: readonly string[]
  expiresAt: number
}

// Keyed by the SHA-256 of the token, so the runtime never holds a token it
// issued. Records live in memory only: every token ends with the runtime.
const tokens = new Map<string, TokenRecord>()

function digestOf(token: Uint8Array): string {
  return crypto.createHash('sha-256').update(Buffer.from(token)).digest('hex')
}

function dropExpired(now: number): void {
  for (const [digest, record] of tokens) {
    if (record.expiresAt <= now) tokens.delete(digest)
  }
}

export interface IssuedSessionToken {
  token: Uint8Array
  id: string
  /** The id the session gets when the token is redeemed. */
  sessionId: string
  expiresAt: number
}

/**
 * Issues a token that opens one session with `options.grant`. The grant is
 * checked now and stored here, so a caller can neither widen it nor learn of a
 * bad permission only when it connects.
 *
 * @throws {SessionGrantInvalidError} When the grant names a permission the
 *   runtime does not have.
 */
export function issueSessionToken(options: SessionTokenOptions): IssuedSessionToken {
  const now = Date.now()
  dropExpired(now)
  const sessionId = crypto.randomUUID()
  assertSessionGrantValid(sessionId, options.grant)
  const token = crypto.randomBytes(TOKEN_BYTES)
  const digest = digestOf(token)
  const id = digest.slice(0, 12)
  const expiresAt = now + SESSION_TOKEN_REDEEM_WINDOW_MS
  tokens.set(digest, {
    id,
    sessionId,
    name: options.name,
    grant: [...options.grant],
    expiresAt
  })
  logger.info(`Session token ${id} issued for session ${sessionId}`)
  return { token, id, sessionId, expiresAt }
}

/**
 * Opens the session a token was issued for. A token works once: its record is
 * removed before anything else happens, so a second connection with the same
 * token is refused even while the first is still being set up.
 *
 * @throws {SessionTokenRejectedError} For a token that is unknown, expired or
 *   already used. The three are not told apart.
 */
export function redeemSessionToken(token: Uint8Array): SessionEntry {
  const digest = digestOf(token)
  const record = tokens.get(digest)
  tokens.delete(digest)
  if (!record || record.expiresAt <= Date.now()) throw new SessionTokenRejectedError()
  logger.info(`Session token ${record.id} redeemed`)
  return openSession(record.sessionId, record.name, record.grant)
}

/** Drops a token that was issued but never handed out, such as when the listener failed to start. */
export function discardSessionToken(token: Uint8Array): void {
  tokens.delete(digestOf(token))
}

/** Engine shutdown: no token issued by this start of the runtime opens a session again. */
export function clearSessionTokens(): void {
  tokens.clear()
}

/** Test seam: the number of tokens that can still be redeemed or have not been swept. */
export function pendingSessionTokenCount(): number {
  return tokens.size
}

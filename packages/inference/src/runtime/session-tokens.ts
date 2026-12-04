import crypto from 'bare-crypto'
import { SessionTokenRejectedError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { SESSION_TOKEN_BYTES, deriveTokenKeys, toHex } from '@/endpoint/protocol'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import { assertSessionGrantValid } from '@/runtime/session-grants'
import { openSession, type SessionEntry } from '@/runtime/session-registry'
import type { SessionLimits } from '@/schemas/session'

const logger = getEngineLogger()

/** How long a caller has to connect with a token after the owner mints it. */
export const SESSION_TOKEN_REDEEM_WINDOW_MS = 60_000

interface TokenRecord {
  /** Short form of the token id, for logs. */
  id: string
  /** The HMAC key of the proofs a connection exchanges for this token. */
  key: Uint8Array
  sessionId: string
  name: string | undefined
  grant: readonly string[]
  limits: SessionLimits | undefined
  expiresAt: number
}

// Keyed by the hex token id. The runtime keeps the id and the proof key, both
// derived from the token, and never the token itself. Records live in memory
// only: every token ends with the runtime.
const tokens = new Map<string, TokenRecord>()

function dropExpired(now: number): void {
  for (const [tokenId, record] of tokens) {
    if (record.expiresAt <= now) tokens.delete(tokenId)
  }
}

export interface SessionTokenOptions {
  /** Label of the session in runtime logs. */
  name?: string | undefined
  /** Permissions of the session, as `openSession` takes them. */
  grant: readonly string[]
  /** Limits on the session's requests, as `openSession` takes them. */
  limits?: SessionLimits | undefined
}

export interface IssuedSessionToken {
  /** Hex of the token's bytes. */
  token: string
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
  const token = bareEndpointCrypto.randomBytes(SESSION_TOKEN_BYTES)
  const { tokenId, key } = deriveTokenKeys(token, bareEndpointCrypto.hmac)
  const tokenIdHex = toHex(tokenId)
  const id = tokenIdHex.slice(0, 12)
  const expiresAt = now + SESSION_TOKEN_REDEEM_WINDOW_MS
  tokens.set(tokenIdHex, {
    id,
    key,
    sessionId,
    name: options.name,
    grant: [...options.grant],
    limits: options.limits ? { ...options.limits } : undefined,
    expiresAt
  })
  logger.info(`Session token ${id} issued for session ${sessionId}`)
  return { token: toHex(token), sessionId, expiresAt }
}

/**
 * The proof key of a token that can still be redeemed. Looking it up does not
 * spend the token.
 *
 * @throws {SessionTokenRejectedError} For a token id that is unknown, expired
 *   or already used. The three are not told apart.
 */
export function proofKeyOfSessionToken(tokenId: string): Uint8Array {
  const record = tokens.get(tokenId)
  if (!record || record.expiresAt <= Date.now()) throw new SessionTokenRejectedError()
  return record.key
}

/**
 * Opens the session a token was issued for. A token works once: its record is
 * removed before anything else happens, so a second connection with the same
 * token is refused even while the first is still being set up.
 *
 * @throws {SessionTokenRejectedError} For a token id that is unknown, expired
 *   or already used.
 */
export function redeemSessionToken(tokenId: string): SessionEntry {
  const record = tokens.get(tokenId)
  tokens.delete(tokenId)
  if (!record || record.expiresAt <= Date.now()) throw new SessionTokenRejectedError()
  logger.info(`Session token ${record.id} redeemed`)
  return openSession(record.sessionId, record.name, record.grant, record.limits)
}

/** Engine shutdown: no token issued by this start of the runtime opens a session again. */
export function clearSessionTokens(): void {
  tokens.clear()
}

/** Test seam: the number of tokens that can still be redeemed or have not been swept. */
export function pendingSessionTokenCount(): number {
  return tokens.size
}

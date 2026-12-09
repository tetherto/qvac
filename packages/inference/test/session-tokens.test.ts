import test from 'brittle'
import {
  SESSION_TOKEN_REDEEM_WINDOW_MS,
  clearSessionTokens,
  issueSessionToken,
  pendingSessionTokenCount,
  proofKeyOfSessionToken,
  redeemSessionToken
} from '@/runtime/session-tokens'
import { clearSessions, getSessionGrant, isSessionOpen } from '@/runtime/session-registry'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import { deriveTokenKeys, fromHex, toHex } from '@/endpoint/protocol'
import {
  SessionGrantInvalidError as GrantInvalid,
  SessionTokenRejectedError as TokenRejected
} from '@/errors'

const SessionGrantInvalidError = GrantInvalid as unknown as new () => Error
const SessionTokenRejectedError = TokenRejected as unknown as new () => Error

function reset(t: { teardown(fn: () => void): void }): void {
  clearSessionTokens()
  clearSessions()
  t.teardown(() => {
    clearSessionTokens()
    clearSessions()
  })
}

const keysOf = (token: string) => deriveTokenKeys(fromHex(token)!, bareEndpointCrypto.hmac)
const idOf = (token: string): string => toHex(keysOf(token).tokenId)

test('a token opens the session it was issued for, once', function (t) {
  reset(t)
  const issued = issueSessionToken({ name: 'reader', grant: ['runtime/loggingStream'] })
  t.is(issued.token.length, 64, '32 bytes as hex')
  t.absent(isSessionOpen(issued.sessionId), 'minting opens no session')

  const session = redeemSessionToken(idOf(issued.token))
  t.is(session.id, issued.sessionId)
  t.is(session.name, 'reader')
  t.alike([...(getSessionGrant(session.id) ?? [])], ['runtime/loggingStream'])

  t.exception(
    () => redeemSessionToken(idOf(issued.token)),
    SessionTokenRejectedError,
    'the same token opens nothing the second time'
  )
})

test('the runtime holds the proof key of a token, and reading it does not spend the token', function (t) {
  reset(t)
  const issued = issueSessionToken({ grant: [] })
  const tokenId = idOf(issued.token)
  const key = toHex(keysOf(issued.token).key)

  t.is(toHex(proofKeyOfSessionToken(tokenId)), key, 'the key both sides derive')
  t.is(toHex(proofKeyOfSessionToken(tokenId)), key, 'still there on a second read')
  t.absent(isSessionOpen(issued.sessionId), 'reading the key opens no session')
  t.is(redeemSessionToken(tokenId).id, issued.sessionId, 'the token still opens its session')
  t.exception(
    () => proofKeyOfSessionToken(tokenId),
    SessionTokenRejectedError,
    'a spent token has no key'
  )
})

test('an unknown, an expired and a cleared token are refused alike', function (t) {
  reset(t)
  let unknownMessage = ''
  try {
    redeemSessionToken('07'.repeat(32))
  } catch (error) {
    unknownMessage = (error as Error).message
  }

  const expired = issueSessionToken({ grant: [] })
  const now = Date.now
  Date.now = () => now() + SESSION_TOKEN_REDEEM_WINDOW_MS + 1
  let expiredError: unknown
  let expiredKeyError: unknown
  try {
    try {
      proofKeyOfSessionToken(idOf(expired.token))
    } catch (error) {
      expiredKeyError = error
    }
    redeemSessionToken(idOf(expired.token))
  } catch (error) {
    expiredError = error
  } finally {
    Date.now = now
  }
  t.ok(expiredKeyError instanceof SessionTokenRejectedError, 'an expired token has no key')
  t.ok(expiredError instanceof SessionTokenRejectedError, 'an expired token is refused')
  t.is((expiredError as Error).message, unknownMessage, 'with the message of an unknown token')
  t.absent(isSessionOpen(expired.sessionId))

  const cleared = issueSessionToken({ grant: [] })
  clearSessionTokens()
  t.exception(
    () => redeemSessionToken(idOf(cleared.token)),
    SessionTokenRejectedError,
    'a token of a runtime that shut down is refused'
  )
})

test('a grant the runtime cannot give fails when the token is minted', function (t) {
  reset(t)
  t.exception(() => issueSessionToken({ grant: ['runtime/teleport'] }), SessionGrantInvalidError)
  t.is(pendingSessionTokenCount(), 0, 'no token was stored for it')
})

test('minting drops tokens that expired unused', function (t) {
  reset(t)
  issueSessionToken({ grant: [] })
  const now = Date.now
  Date.now = () => now() + SESSION_TOKEN_REDEEM_WINDOW_MS + 1
  try {
    issueSessionToken({ grant: [] })
  } finally {
    Date.now = now
  }
  t.is(pendingSessionTokenCount(), 1)
})

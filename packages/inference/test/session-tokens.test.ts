import test from 'brittle'
import c from 'compact-encoding'
import {
  SESSION_TOKEN_REDEEM_WINDOW_MS,
  clearSessionTokens,
  issueSessionToken,
  pendingSessionTokenCount,
  redeemSessionToken
} from '@/runtime/session-tokens'
import { clearSessions, getSessionGrant, isSessionOpen } from '@/runtime/session-registry'
import {
  ENDPOINT_PROTOCOL_VERSION,
  encodeSessionDescriptor,
  helloRequestEncoding,
  helloResponseEncoding,
  parseSessionDescriptor
} from '@/endpoint/protocol'
import {
  EndpointProtocolIncompatibleError as ProtocolIncompatible,
  SessionGrantInvalidError as GrantInvalid,
  SessionTokenRejectedError as TokenRejected
} from '@/errors'

const EndpointProtocolIncompatibleError = ProtocolIncompatible as unknown as new () => Error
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

test('a token opens the session it was issued for, once', function (t) {
  reset(t)
  const issued = issueSessionToken({ name: 'reader', grant: ['runtime/loggingStream'] })
  t.is(issued.token.byteLength, 32)
  t.absent(isSessionOpen(issued.sessionId), 'minting opens no session')

  const session = redeemSessionToken(issued.token)
  t.is(session.id, issued.sessionId)
  t.is(session.name, 'reader')
  t.alike([...(getSessionGrant(session.id) ?? [])], ['runtime/loggingStream'])

  t.exception(
    () => redeemSessionToken(issued.token),
    SessionTokenRejectedError,
    'the same token opens nothing the second time'
  )
})

test('an unknown, an expired and a cleared token are refused alike', function (t) {
  reset(t)
  const unknown = new Uint8Array(32).fill(7)
  let unknownMessage = ''
  try {
    redeemSessionToken(unknown)
  } catch (error) {
    unknownMessage = (error as Error).message
  }

  const expired = issueSessionToken({ grant: [] })
  const now = Date.now
  Date.now = () => now() + SESSION_TOKEN_REDEEM_WINDOW_MS + 1
  let expiredError: unknown
  try {
    redeemSessionToken(expired.token)
  } catch (error) {
    expiredError = error
  } finally {
    Date.now = now
  }
  t.ok(expiredError instanceof SessionTokenRejectedError, 'an expired token is refused')
  t.is((expiredError as Error).message, unknownMessage, 'with the message of an unknown token')
  t.absent(isSessionOpen(expired.sessionId))

  const cleared = issueSessionToken({ grant: [] })
  clearSessionTokens()
  t.exception(
    () => redeemSessionToken(cleared.token),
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

test('a descriptor carries the address, the token and the runtime id', function (t) {
  const token = new Uint8Array(32).map((_, i) => i)
  const text = encodeSessionDescriptor({
    address: '\\\\.\\pipe\\qvac-0123456789abcdef',
    token,
    runtimeId: '0123456789abcdef'
  })
  t.ok(text.startsWith(`qvac-session-${ENDPOINT_PROTOCOL_VERSION}:`))
  const parsed = parseSessionDescriptor(`${text}\n`)
  t.is(parsed.address, '\\\\.\\pipe\\qvac-0123456789abcdef')
  t.is(parsed.runtimeId, '0123456789abcdef')
  t.alike([...parsed.token], [...token])
})

test('text that is not a descriptor of this protocol version is refused before any use', function (t) {
  t.exception(() => parseSessionDescriptor('not a descriptor'), EndpointProtocolIncompatibleError)
  t.exception(() => parseSessionDescriptor('qvac-session-99:00'), EndpointProtocolIncompatibleError)
  t.exception(
    () => parseSessionDescriptor(`qvac-session-${ENDPOINT_PROTOCOL_VERSION}:zz`),
    EndpointProtocolIncompatibleError
  )
  t.exception(
    () => parseSessionDescriptor(`qvac-session-${ENDPOINT_PROTOCOL_VERSION}:0102`),
    EndpointProtocolIncompatibleError,
    'a body that ends early'
  )
})

test('a refused descriptor does not appear in the error', function (t) {
  const secret = 'ab'.repeat(32)
  for (const text of [`qvac-session-${secret}:00`, `qvac-session-${secret}`, secret]) {
    try {
      parseSessionDescriptor(text)
      t.fail('the text was accepted')
    } catch (error) {
      t.absent((error as Error).message.includes(secret))
    }
  }
})

test('hello messages decode to what was encoded', function (t) {
  const token = new Uint8Array(32).fill(9)
  const request = c.decode(
    helloRequestEncoding,
    c.encode(helloRequestEncoding, { protocol: 1, token, client: 'skill-runner' })
  )
  t.is(request.protocol, 1)
  t.is(request.client, 'skill-runner')
  t.alike([...request.token], [...token])

  const response = c.decode(
    helloResponseEncoding,
    c.encode(helloResponseEncoding, {
      protocol: 1,
      sessionId: 's-1',
      grant: ['runtime/loggingStream'],
      runtimeId: 'abcd'
    })
  )
  t.alike(response, {
    protocol: 1,
    sessionId: 's-1',
    grant: ['runtime/loggingStream'],
    runtimeId: 'abcd'
  })
})

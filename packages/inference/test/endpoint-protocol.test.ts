import test from 'brittle'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import {
  computeProof,
  deriveTokenKeys,
  encodeSessionDescriptor,
  parseSessionDescriptor,
  toHex
} from '@/endpoint/protocol'
import { EndpointProtocolIncompatibleError as Incompatible } from '@/errors'

const EndpointProtocolIncompatibleError = Incompatible as unknown as new () => Error

// Fixed values computed with Python's hmac and json modules. The Python and
// Kotlin clients test against the same values.
const TOKEN = Uint8Array.from({ length: 32 }, (_, index) => index)
const ADDRESS = '/tmp/qe/4321.éabc'
const CALLER_NONCE = 'aa'.repeat(32)
const RUNTIME_NONCE = 'bb'.repeat(32)
const DESCRIPTOR =
  'qvac-session-1:7b2261646472657373223a222f746d702f71652f343332312ec3a9616263222c22746f6b656e223a2230303031303230333034303530363037303830393061306230633064306530663130313131323133313431353136313731383139316131623163316431653166222c2272756e74696d654964223a2230313233343536373839616263646566227d'

test('token id, proof key and proofs match the fixed values', function (t) {
  const { hmac } = bareEndpointCrypto
  const { tokenId, key } = deriveTokenKeys(TOKEN, hmac)
  t.is(toHex(tokenId), 'a1b566e63486fb2ac0c20758c3b1d9ea117cc6327d2a84994caabe09e0b31b83')
  t.is(toHex(key), 'd97a61d94b28d969211cde5dfe3b7989837b507f8fbad00f3541220a0e758a1f')
  t.is(
    computeProof(hmac, key, 'runtime', ADDRESS, CALLER_NONCE, RUNTIME_NONCE),
    'b0fc1b3a7db2fc0bf4159db1cd51420cf85e4ffe024120e4d776841230ab19a9'
  )
  t.is(
    computeProof(hmac, key, 'caller', ADDRESS, CALLER_NONCE, RUNTIME_NONCE),
    '3efe10348ee3b9e68e56ac6627ea2e6e7e651341ee6f4c55da2ac8768481aa4c'
  )
})

test('a descriptor encodes to the fixed text and back', function (t) {
  const descriptor = { address: ADDRESS, token: toHex(TOKEN), runtimeId: '0123456789abcdef' }
  t.is(encodeSessionDescriptor(descriptor), DESCRIPTOR)
  t.alike(parseSessionDescriptor(DESCRIPTOR), descriptor)
})

test('an address with two-, three- and four-byte characters survives the descriptor', function (t) {
  const descriptor = { address: '/tmp/é€😀/rt', token: toHex(TOKEN), runtimeId: 'r' }
  t.alike(parseSessionDescriptor(encodeSessionDescriptor(descriptor)), descriptor)
})

test('a descriptor of another version or with a broken body is refused without quoting it', function (t) {
  const secret = toHex(TOKEN)
  const body = DESCRIPTOR.slice(DESCRIPTOR.indexOf(':') + 1)
  const utf8Hex = (text: string) => toHex(Uint8Array.from(text, (c) => c.charCodeAt(0)))
  for (const text of [
    DESCRIPTOR.replace('qvac-session-1:', 'qvac-session-2:'),
    `qvac-session-+1:${body}`,
    `qvac-session-1.0:${body}`,
    `qvac-session-1:${secret}`,
    'not a descriptor',
    // Bytes that are not UTF-8: a lead byte that starts no character, one
    // that would decode past U+10FFFF, a cut-off sequence, an encoded
    // surrogate and an overlong form.
    'qvac-session-1:ffffffff',
    'qvac-session-1:f4908080',
    `qvac-session-1:${utf8Hex('{"address":"')}e282`,
    'qvac-session-1:eda080',
    'qvac-session-1:c0af',
    undefined as unknown as string
  ]) {
    try {
      parseSessionDescriptor(text)
      t.fail(`parsed ${String(text).slice(0, 20)}`)
    } catch (error) {
      t.ok(error instanceof EndpointProtocolIncompatibleError, String(text).slice(0, 24))
      t.ok(
        ['unknown', 'unreadable', '2'].includes(String((error as { offered?: unknown }).offered)),
        'offered names no part of the text but the version'
      )
      t.absent(String((error as Error).message).includes(secret), 'the token is not in the message')
    }
  }
})

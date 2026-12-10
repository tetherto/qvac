import test from 'brittle'
import type RPC from 'bare-rpc'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import { handshakeAsCaller } from '@/endpoint/handshake'
import { toHex } from '@/endpoint/protocol'
import { EndpointProtocolIncompatibleError as Incompatible } from '@/errors'

const EndpointProtocolIncompatibleError = Incompatible as unknown as new () => Error

const descriptor = {
  address: '/tmp/rt',
  token: toHex(Uint8Array.from({ length: 32 }, (_, index) => index)),
  runtimeId: 'r'
}

// A connection whose other end answers the first request with `reply`.
function answering(reply: string): RPC {
  return {
    request: () => ({ send() {}, reply: async () => reply })
  } as unknown as RPC
}

test('a process that answers hello with something unreadable fails with the protocol error', async (t) => {
  for (const reply of ['not json', 'null', '5', '"text"', '{"type":"__endpointHello"}']) {
    try {
      await handshakeAsCaller(answering(reply), descriptor, bareEndpointCrypto)
      t.fail(`accepted ${reply}`)
    } catch (error) {
      t.ok(error instanceof EndpointProtocolIncompatibleError, reply)
      t.is((error as { offered?: unknown }).offered, 'unreadable', reply)
    }
  }
})

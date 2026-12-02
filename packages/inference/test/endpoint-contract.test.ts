import test from 'brittle'
import c from 'compact-encoding'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import {
  ENDPOINT_COMMAND,
  encodeSessionDescriptor,
  framingOfCommand,
  helloRequestEncoding,
  helloResponseEncoding
} from '@/endpoint/protocol'

// The connection contract of the session endpoint is generated from
// scripts/build-endpoint-spec.ts. The runtime and the JavaScript client take
// the codecs from the generated files, but they hold the command ids as
// constants, and the Python and Kotlin clients write the `hello` bytes
// themselves.

interface Handler {
  id: number
  name: string
  request: { name: string; stream: boolean }
  response: { name: string; stream: boolean }
}

const hrpc = JSON.parse(
  fs.readFileSync(path.resolve(os.cwd(), 'src/endpoint/spec/hrpc/hrpc.json'), 'utf8') as string
) as { schema: Handler[] }

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

const token = Uint8Array.from({ length: 32 }, (_, index) => index)
const TOKEN_HEX = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'

test('the command ids the runtime and the client use are the ids of the generated contract', (t) => {
  const byName = new Map(hrpc.schema.map((handler) => [handler.name, handler]))

  t.is(byName.get('@qvac/hello')?.id, ENDPOINT_COMMAND.hello)
  t.is(byName.get('@qvac/call')?.id, ENDPOINT_COMMAND.call)
  t.is(byName.get('@qvac/call-stream')?.id, ENDPOINT_COMMAND.callStream)
  t.is(byName.get('@qvac/call-duplex')?.id, ENDPOINT_COMMAND.callDuplex)
  t.is(hrpc.schema.length, Object.keys(ENDPOINT_COMMAND).length, 'no command lacks a constant')

  for (const handler of hrpc.schema) {
    if (handler.id === ENDPOINT_COMMAND.hello) continue
    const declared = handler.request.stream
      ? 'duplex'
      : handler.response.stream
        ? 'stream'
        : 'reply'
    t.is(
      framingOfCommand(handler.id),
      declared,
      `${handler.name} is framed as its stream flags declare`
    )
  }
  t.is(framingOfCommand(ENDPOINT_COMMAND.hello), undefined)
  t.is(framingOfCommand(hrpc.schema.length), undefined, 'an id past the contract has no framing')
})

test('the hello structs and the descriptor keep the bytes the other clients write', (t) => {
  t.is(
    hex(c.encode(helloRequestEncoding, { protocol: 1, token, client: 'kotlin' })),
    `01${TOKEN_HEX}066b6f746c696e`,
    'hello-request: protocol, the 32 token bytes, client'
  )
  t.is(
    hex(
      c.encode(helloResponseEncoding, {
        protocol: 1,
        sessionId: 's1',
        grant: ['a/b'],
        runtimeId: 'r1'
      })
    ),
    '010273310103612f62027231',
    'hello-response: protocol, sessionId, grant, runtimeId'
  )
  t.is(
    encodeSessionDescriptor({ address: '/tmp/x', token, runtimeId: 'r1' }),
    `qvac-session-1:062f746d702f78${TOKEN_HEX}027231`,
    'descriptor: address, the 32 token bytes, runtimeId'
  )
})

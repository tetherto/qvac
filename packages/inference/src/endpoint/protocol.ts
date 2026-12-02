import c, { type Encoding } from 'compact-encoding'
import { EndpointProtocolIncompatibleError } from '@/errors/index'
// A relative path: the alias step of the build would point an `@/` path at
// the source tree, because the generated file is copied in after it runs.
import spec from './spec/hyperschema/index.js'

// The connection contract of the session endpoint. It is declared in
// scripts/build-endpoint-spec.ts with hyperschema and the hrpc builder, and the
// generated files are in ./spec. A connection carries bare-rpc frames. Its
// first request is `hello`; every later one carries a request of the wire
// contract as JSON, under the command that names how the answer is framed.

export const ENDPOINT_PROTOCOL_VERSION = 1
export const ENDPOINT_PROTOCOL_VERSIONS: readonly number[] = [ENDPOINT_PROTOCOL_VERSION]

/** The command ids of spec/hrpc/hrpc.json. */
export const ENDPOINT_COMMAND = {
  hello: 0,
  /** Request JSON in, response JSON out. */
  call: 1,
  /** Request JSON in, newline-delimited response JSON streamed out. */
  callStream: 2,
  /** A request stream whose first chunk is the request JSON, and a response stream. */
  callDuplex: 3
} as const

export type EndpointFraming = 'reply' | 'stream' | 'duplex'

/** How the answer to a command is framed. Undefined for `hello` and for an id outside the contract. */
export function framingOfCommand(command: number): EndpointFraming | undefined {
  if (command === ENDPOINT_COMMAND.call) return 'reply'
  if (command === ENDPOINT_COMMAND.callStream) return 'stream'
  if (command === ENDPOINT_COMMAND.callDuplex) return 'duplex'
  return undefined
}

export const SESSION_TOKEN_BYTES = 32

export interface HelloRequest {
  protocol: number
  token: Uint8Array
  /** Label of the connecting client for runtime logs. May be empty. */
  client: string
}

export interface HelloResponse {
  protocol: number
  sessionId: string
  grant: string[]
  runtimeId: string
}

export const helloRequestEncoding = spec.getEncoding(
  '@qvac/hello-request'
) as Encoding<HelloRequest>

export const helloResponseEncoding = spec.getEncoding(
  '@qvac/hello-response'
) as Encoding<HelloResponse>

/** What a runtime owner hands to a caller: where the runtime listens and the token for one session. */
export interface SessionDescriptor {
  address: string
  token: Uint8Array
  runtimeId: string
}

const descriptorEncoding = spec.getEncoding(
  '@qvac/session-descriptor'
) as Encoding<SessionDescriptor>

const DESCRIPTOR_PREFIX = 'qvac-session-'
const HEX = '0123456789abcdef'

function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += HEX[byte >> 4]! + HEX[byte & 15]!
  return hex
}

function fromHex(hex: string): Uint8Array | undefined {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) return undefined
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/** `qvac-session-<protocol version>:<hex of the encoded descriptor>` */
export function encodeSessionDescriptor(descriptor: SessionDescriptor): string {
  const body = toHex(c.encode(descriptorEncoding, descriptor))
  return `${DESCRIPTOR_PREFIX}${ENDPOINT_PROTOCOL_VERSION}:${body}`
}

/**
 * @throws {EndpointProtocolIncompatibleError} When the text is not a session
 *   descriptor or names a protocol version this side does not speak. The text
 *   holds a token, so it is never copied into the error.
 */
export function parseSessionDescriptor(text: string): SessionDescriptor {
  const trimmed = text.trim()
  const colon = trimmed.indexOf(':')
  if (!trimmed.startsWith(DESCRIPTOR_PREFIX) || colon === -1) {
    throw new EndpointProtocolIncompatibleError('unknown', ENDPOINT_PROTOCOL_VERSIONS)
  }
  const version = trimmed.slice(DESCRIPTOR_PREFIX.length, colon)
  if (!ENDPOINT_PROTOCOL_VERSIONS.includes(Number(version))) {
    // Only a short number is reported. Malformed text can hold token bytes
    // where the version belongs.
    throw new EndpointProtocolIncompatibleError(
      /^\d{1,4}$/.test(version) ? version : 'unknown',
      ENDPOINT_PROTOCOL_VERSIONS
    )
  }
  const body = fromHex(trimmed.slice(colon + 1))
  try {
    if (!body) throw new Error('descriptor body is not hex')
    return c.decode(descriptorEncoding, body)
  } catch (cause) {
    throw new EndpointProtocolIncompatibleError('unreadable', ENDPOINT_PROTOCOL_VERSIONS, cause)
  }
}

import c, { type Encoding } from 'compact-encoding'
import { EndpointProtocolIncompatibleError } from '@/errors/index'

// The connection contract of the session endpoint. A connection carries bare-rpc
// frames. Its first request has the command `HELLO_COMMAND` and the body below;
// every later request is a request of the wire contract, framed as on the
// runtime owner's stream, where the command number carries no meaning.

export const ENDPOINT_PROTOCOL_VERSION = 1
export const ENDPOINT_PROTOCOL_VERSIONS: readonly number[] = [ENDPOINT_PROTOCOL_VERSION]

export const HELLO_COMMAND = 0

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

export const helloRequestEncoding: Encoding<HelloRequest> = {
  preencode(state, message) {
    c.uint.preencode(state, message.protocol)
    c.fixed32.preencode(state, message.token)
    c.string.preencode(state, message.client)
  },
  encode(state, message) {
    c.uint.encode(state, message.protocol)
    c.fixed32.encode(state, message.token)
    c.string.encode(state, message.client)
  },
  decode(state) {
    return {
      protocol: c.uint.decode(state),
      token: c.fixed32.decode(state),
      client: c.string.decode(state)
    }
  }
}

const grantEncoding = c.array(c.string)

export const helloResponseEncoding: Encoding<HelloResponse> = {
  preencode(state, message) {
    c.uint.preencode(state, message.protocol)
    c.string.preencode(state, message.sessionId)
    grantEncoding.preencode(state, message.grant)
    c.string.preencode(state, message.runtimeId)
  },
  encode(state, message) {
    c.uint.encode(state, message.protocol)
    c.string.encode(state, message.sessionId)
    grantEncoding.encode(state, message.grant)
    c.string.encode(state, message.runtimeId)
  },
  decode(state) {
    return {
      protocol: c.uint.decode(state),
      sessionId: c.string.decode(state),
      grant: grantEncoding.decode(state),
      runtimeId: c.string.decode(state)
    }
  }
}

/** What a runtime owner hands to a caller: where the runtime listens and the token for one session. */
export interface SessionDescriptor {
  address: string
  token: Uint8Array
  runtimeId: string
}

const descriptorEncoding: Encoding<SessionDescriptor> = {
  preencode(state, descriptor) {
    c.string.preencode(state, descriptor.address)
    c.fixed32.preencode(state, descriptor.token)
    c.string.preencode(state, descriptor.runtimeId)
  },
  encode(state, descriptor) {
    c.string.encode(state, descriptor.address)
    c.fixed32.encode(state, descriptor.token)
    c.string.encode(state, descriptor.runtimeId)
  },
  decode(state) {
    return {
      address: c.string.decode(state),
      token: c.fixed32.decode(state),
      runtimeId: c.string.decode(state)
    }
  }
}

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

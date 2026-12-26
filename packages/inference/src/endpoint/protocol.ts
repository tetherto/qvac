import { z } from 'zod'
import { EndpointProtocolIncompatibleError } from '@/errors/index'

// The connection contract of the runtime endpoint. A caller connection carries
// bare-rpc requests with JSON bodies, as the owner's channel to the SDK worker
// does. The first request on it is `hello` and the second is `prove`. Every
// later request is a request of the wire contract; the runtime runs it as the
// connection's session, and answers it as it answers the owner.
//
// Compatibility: `hello` names the protocol and its version. A runtime answers
// a `hello` with another protocol, or a version it does not list, with
// EndpointProtocolIncompatibleError and ends the connection before any engine
// call. A message may gain optional fields within a version; a field that
// changes meaning or goes away needs a new version.

export const ENDPOINT_PROTOCOL = 'qvac-runtime-endpoint'
export const ENDPOINT_PROTOCOL_VERSION = 1
export const ENDPOINT_PROTOCOL_VERSIONS: readonly number[] = [ENDPOINT_PROTOCOL_VERSION]

export const ENDPOINT_HELLO = '__endpointHello'
export const ENDPOINT_PROVE = '__endpointProve'

/** Connecting, with the handshake, completes or fails within this time by default. */
export const ENDPOINT_CONNECT_TIMEOUT_MS = 5000

/**
 * A caller's `close()` waits this long for the runtime to end its side of the
 * connection, then closes the socket itself.
 */
export const ENDPOINT_CLOSE_TIMEOUT_MS = 2000

/**
 * Caller connections a runtime keeps open at once, with or without a session.
 * It answers the first request of a further one with
 * `EndpointConnectFailedError` (reason `capacity`) and ends it; while as many
 * refusals are pending, it closes a further one on accept.
 */
export const MAX_ENDPOINT_CONNECTIONS = 16

const hexSchema = z.string().regex(/^[0-9a-f]+$/)

export const helloRequestSchema = z.object({
  type: z.literal(ENDPOINT_HELLO),
  protocol: z.string(),
  version: z.number().int(),
  /** Label of the connecting program for runtime logs. */
  client: z.string().max(128).optional(),
  /** Names the token. It does not open a session by itself. */
  tokenId: hexSchema,
  nonce: hexSchema
})

export const helloResponseSchema = z.object({
  type: z.literal(ENDPOINT_HELLO),
  version: z.number().int(),
  runtimeId: z.string(),
  nonce: hexSchema,
  /** The runtime's proof that it holds the token's key. */
  proof: hexSchema
})

export const proveRequestSchema = z.object({
  type: z.literal(ENDPOINT_PROVE),
  /** The caller's proof that it holds the token's key. */
  proof: hexSchema
})

export const proveResponseSchema = z.object({
  type: z.literal(ENDPOINT_PROVE),
  sessionId: z.string(),
  grant: z.array(z.string())
})

export type HelloRequest = z.infer<typeof helloRequestSchema>
export type HelloResponse = z.infer<typeof helloResponseSchema>
export type ProveRequest = z.infer<typeof proveRequestSchema>
export type ProveResponse = z.infer<typeof proveResponseSchema>

export function isHandshakeMessage(data: unknown): boolean {
  if (typeof data !== 'object' || data === null || !('type' in data)) return false
  return data.type === ENDPOINT_HELLO || data.type === ENDPOINT_PROVE
}

/**
 * @throws {EndpointProtocolIncompatibleError} When a `hello` names another
 *   protocol or a version this side does not list.
 */
export function assertCompatibleHello(data: unknown): void {
  const { protocol, version } = (data ?? {}) as { protocol?: unknown; version?: unknown }
  if (protocol !== ENDPOINT_PROTOCOL) {
    throw new EndpointProtocolIncompatibleError(
      typeof protocol === 'string' ? protocol.slice(0, 64) : 'unknown',
      ENDPOINT_PROTOCOL_VERSIONS
    )
  }
  if (typeof version !== 'number' || !ENDPOINT_PROTOCOL_VERSIONS.includes(version)) {
    throw new EndpointProtocolIncompatibleError(
      typeof version === 'number' ? version : 'unknown',
      ENDPOINT_PROTOCOL_VERSIONS
    )
  }
}

// ---- Proof of the token ----
//
// The token never crosses the connection. Each side derives a token id and a
// key from it, and proves that it holds the key with an HMAC-SHA256 over who
// is proving, the address of the socket and one random value from each side.
// The address is part of the input, so a process that listens on the
// descriptor's address and passes the messages on to a runtime at another
// address gets proofs that do not match.

export const SESSION_TOKEN_BYTES = 32
export const NONCE_BYTES = 32

/** HMAC-SHA256. The host supplies it, as it supplies the socket. */
export type Hmac = (key: Uint8Array, data: Uint8Array) => Uint8Array

export interface EndpointCrypto {
  hmac: Hmac
  randomBytes(size: number): Uint8Array
}

export type ProofRole = 'runtime' | 'caller'

// This module also runs in the SDK on Node and Electron, where it must not load
// a Bare module, and on Bare, which has no global TextEncoder; so it encodes
// UTF-8 itself.
function utf8(text: string): Uint8Array {
  const bytes: number[] = []
  for (const character of text) {
    const point = character.codePointAt(0)!
    if (point < 0x80) bytes.push(point)
    else if (point < 0x800) bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f))
    else if (point < 0x10000) {
      bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f))
    } else {
      bytes.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f)
      )
    }
  }
  return Uint8Array.from(bytes)
}

/** The bytes of a UTF-8 sequence that starts with `first`, or 0 when no sequence starts with it. */
function sequenceLength(first: number): number {
  if (first < 0x80) return 1
  // 0x80 to 0xc1 continue a sequence or start an overlong form of a one-byte character.
  if (first < 0xc2) return 0
  if (first < 0xe0) return 2
  if (first < 0xf0) return 3
  // 0xf5 and above would start a character past U+10FFFF.
  if (first < 0xf5) return 4
  return 0
}

/** Returns undefined for bytes that are not well-formed UTF-8. */
function fromUtf8(bytes: Uint8Array): string | undefined {
  let text = ''
  for (let index = 0; index < bytes.length;) {
    const first = bytes[index]!
    const length = sequenceLength(first)
    if (length === 0 || index + length > bytes.length) return undefined
    let point = length === 1 ? first : first & (0xff >> (length + 1))
    for (let next = 1; next < length; next++) {
      const byte = bytes[index + next]!
      if ((byte & 0xc0) !== 0x80) return undefined
      point = (point << 6) | (byte & 0x3f)
    }
    const shortest = length === 3 ? 0x800 : length === 4 ? 0x10000 : 0
    const surrogate = point >= 0xd800 && point <= 0xdfff
    if (point < shortest || point > 0x10ffff || surrogate) return undefined
    text += String.fromCodePoint(point)
    index += length
  }
  return text
}

export interface TokenKeys {
  /** Names the token in `hello`. */
  tokenId: Uint8Array
  /** The HMAC key of both proofs. */
  key: Uint8Array
}

export function deriveTokenKeys(token: Uint8Array, hmac: Hmac): TokenKeys {
  return {
    tokenId: hmac(token, utf8(`${ENDPOINT_PROTOCOL} token id`)),
    key: hmac(token, utf8(`${ENDPOINT_PROTOCOL} proof key`))
  }
}

/**
 * HMAC-SHA256 with the token's key over the UTF-8 bytes of
 * `<protocol> proof\n<role>\n<address>\n<caller nonce hex>\n<runtime nonce hex>`.
 */
export function computeProof(
  hmac: Hmac,
  key: Uint8Array,
  role: ProofRole,
  address: string,
  callerNonce: string,
  runtimeNonce: string
): string {
  const input = `${ENDPOINT_PROTOCOL} proof\n${role}\n${address}\n${callerNonce}\n${runtimeNonce}`
  return toHex(hmac(key, utf8(input)))
}

/** Compares in time that does not depend on where the texts differ. */
export function equalText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index++) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  }
  return difference === 0
}

export function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

export function fromHex(hex: string): Uint8Array | undefined {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) return undefined
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

// ---- Descriptor ----

/** What a runtime owner hands to a caller: where the runtime listens and the token for one session. */
export interface SessionDescriptor {
  address: string
  /** Hex of the token's bytes. */
  token: string
  runtimeId: string
}

const descriptorSchema = z.object({
  address: z.string().min(1),
  token: hexSchema.length(SESSION_TOKEN_BYTES * 2),
  runtimeId: z.string()
})

const DESCRIPTOR_PREFIX = 'qvac-session-'

/** `qvac-session-<protocol version>:<hex of the UTF-8 JSON of the descriptor>` */
export function encodeSessionDescriptor(descriptor: SessionDescriptor): string {
  const json = JSON.stringify({
    address: descriptor.address,
    token: descriptor.token,
    runtimeId: descriptor.runtimeId
  })
  return `${DESCRIPTOR_PREFIX}${ENDPOINT_PROTOCOL_VERSION}:${toHex(utf8(json))}`
}

/**
 * @throws {EndpointProtocolIncompatibleError} When the text is not a session
 *   descriptor or names a protocol version this side does not speak. The text
 *   holds a token, so it is never copied into the error.
 */
export function parseSessionDescriptor(text: string): SessionDescriptor {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  const colon = trimmed.indexOf(':')
  if (!trimmed.startsWith(DESCRIPTOR_PREFIX) || colon === -1) {
    throw new EndpointProtocolIncompatibleError('unknown', ENDPOINT_PROTOCOL_VERSIONS)
  }
  const version = trimmed.slice(DESCRIPTOR_PREFIX.length, colon)
  // Only a short number is reported. Malformed text can hold token bytes
  // where the version belongs.
  const shortVersion = /^\d{1,4}$/.test(version)
  if (!shortVersion || !ENDPOINT_PROTOCOL_VERSIONS.includes(Number(version))) {
    throw new EndpointProtocolIncompatibleError(
      shortVersion ? version : 'unknown',
      ENDPOINT_PROTOCOL_VERSIONS
    )
  }
  // No cause is kept: a JSON parse error quotes the text, which holds the token.
  const body = fromHex(trimmed.slice(colon + 1))
  const json = body ? fromUtf8(body) : undefined
  const parsed = json === undefined ? undefined : safeJson(json)
  const result = descriptorSchema.safeParse(parsed)
  if (!result.success) {
    throw new EndpointProtocolIncompatibleError('unreadable', ENDPOINT_PROTOCOL_VERSIONS)
  }
  return result.data
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

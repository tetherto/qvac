import RPC from 'bare-rpc'
import type { z } from 'zod'
import {
  EndpointConnectFailedError,
  EndpointProtocolIncompatibleError,
  SessionTokenRejectedError
} from '@/errors/index'
import { ERROR_CODES } from '@/schemas/errors'
import type { ErrorResponse } from '@/schemas/error'
import {
  ENDPOINT_HELLO,
  ENDPOINT_PROTOCOL,
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_PROTOCOL_VERSIONS,
  ENDPOINT_PROVE,
  NONCE_BYTES,
  computeProof,
  deriveTokenKeys,
  equalText,
  fromHex,
  helloResponseSchema,
  proveResponseSchema,
  toHex,
  type EndpointCrypto,
  type HelloRequest,
  type ProveRequest,
  type SessionDescriptor
} from '@/endpoint/protocol'

export interface ConnectedSession {
  sessionId: string
  /** The permissions the session may use, as the owner minted them. */
  grant: string[]
  /** Identifies the start of the runtime the session is on. */
  runtimeId: string
}

// A refusal during the handshake arrives as an error response. Its expected
// kinds come back as their classes; anything else as an Error with the
// response's name, code and message.
function handshakeError(response: ErrorResponse): Error {
  if (response.code === ERROR_CODES.SESSION_TOKEN_REJECTED) return new SessionTokenRejectedError()
  if (response.code === ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE) {
    const offered = response.typedFields?.['offered']
    return new EndpointProtocolIncompatibleError(
      typeof offered === 'string' ? offered : 'unknown',
      ENDPOINT_PROTOCOL_VERSIONS
    )
  }
  if (
    response.code === ERROR_CODES.ENDPOINT_CONNECT_FAILED &&
    response.typedFields?.['reason'] === 'capacity'
  ) {
    return new EndpointConnectFailedError(
      'capacity',
      'the runtime already holds its maximum number of caller connections'
    )
  }
  return Object.assign(new Error(response.message), {
    name: response.name ?? 'Error',
    code: response.code
  })
}

// The process at the address is not checked yet, so its answer may be anything.
function unreadableAnswer(): EndpointProtocolIncompatibleError {
  return new EndpointProtocolIncompatibleError('unreadable', ENDPOINT_PROTOCOL_VERSIONS)
}

async function call<T>(
  rpc: RPC,
  body: HelloRequest | ProveRequest,
  schema: z.ZodType<T>
): Promise<T> {
  let reply: unknown
  try {
    const req = rpc.request(0)
    req.send(JSON.stringify(body), 'utf-8')
    reply = await req.reply('utf-8')
  } catch (cause) {
    throw new EndpointConnectFailedError(
      'unreachable',
      'the runtime closed the connection during the handshake',
      cause
    )
  }
  let data: unknown
  try {
    data = JSON.parse(String(reply))
  } catch {
    throw unreadableAnswer()
  }
  if (typeof data !== 'object' || data === null) throw unreadableAnswer()
  if ((data as { type?: unknown }).type === 'error') throw handshakeError(data as ErrorResponse)
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw unreadableAnswer()
  return parsed.data
}

/**
 * The caller's side of the handshake on a connection the host has opened. It
 * checks the runtime's proof before it sends its own, so a process that is not
 * the descriptor's runtime learns nothing it could use. Used by every
 * JavaScript host; the host supplies the socket and the HMAC.
 *
 * @throws {SessionTokenRejectedError} When the token is unknown, expired or
 *   already used.
 * @throws {EndpointProtocolIncompatibleError} When the runtime does not speak
 *   this protocol version, or answers with a message this side cannot read
 *   (`offered` is `unreadable`).
 * @throws {EndpointConnectFailedError} With reason `wrong-runtime` when the
 *   runtime's proof does not match the token, `capacity` when the runtime
 *   holds its maximum number of connections, `unreachable` when the
 *   connection closes during the handshake.
 */
export async function handshakeAsCaller(
  rpc: RPC,
  descriptor: SessionDescriptor,
  crypto: EndpointCrypto,
  client?: string
): Promise<ConnectedSession> {
  const { tokenId, key } = deriveTokenKeys(fromHex(descriptor.token)!, crypto.hmac)
  const callerNonce = toHex(crypto.randomBytes(NONCE_BYTES))
  const hello = await call(
    rpc,
    {
      type: ENDPOINT_HELLO,
      protocol: ENDPOINT_PROTOCOL,
      version: ENDPOINT_PROTOCOL_VERSION,
      ...(client && { client }),
      tokenId: toHex(tokenId),
      nonce: callerNonce
    },
    helloResponseSchema
  )
  const runtimeProof = computeProof(
    crypto.hmac,
    key,
    'runtime',
    descriptor.address,
    callerNonce,
    hello.nonce
  )
  if (!equalText(hello.proof, runtimeProof)) {
    throw new EndpointConnectFailedError(
      'wrong-runtime',
      'the process at the address did not prove that it holds the token'
    )
  }
  const proof = computeProof(
    crypto.hmac,
    key,
    'caller',
    descriptor.address,
    callerNonce,
    hello.nonce
  )
  const prove = await call(rpc, { type: ENDPOINT_PROVE, proof }, proveResponseSchema)
  return { sessionId: prove.sessionId, grant: prove.grant, runtimeId: hello.runtimeId }
}

export interface CallerConnection<Socket> {
  socket: Socket
  rpc: RPC
  session: ConnectedSession
}

export interface OpenCallerConnectionOptions<Socket> {
  /** Opens the host's socket to the descriptor's address. */
  openSocket: (address: string) => Promise<Socket>
  crypto: EndpointCrypto
  timeoutMs: number
  client?: string | undefined
}

/**
 * Opens the socket and runs the handshake within `timeoutMs`. When the time
 * runs out or the handshake fails, the socket is destroyed, including one that
 * opens after the time ran out: that one is destroyed before the handshake, so
 * it opens no session and leaves the token unused.
 */
export async function openCallerConnection<Socket extends { destroy(): void }>(
  descriptor: SessionDescriptor,
  options: OpenCallerConnectionOptions<Socket>
): Promise<CallerConnection<Socket>> {
  const { openSocket, crypto, timeoutMs, client } = options
  let abandoned = false
  let socket: Socket | undefined
  const attempt = (async (): Promise<CallerConnection<Socket>> => {
    const opened = await openSocket(descriptor.address)
    if (abandoned) {
      opened.destroy()
      throw new EndpointConnectFailedError('timeout', 'the socket opened after the time limit')
    }
    socket = opened
    // Node and Bare sockets are both duplex streams as bare-rpc reads them; only their types differ.
    const rpc = new RPC(opened as never, () => {})
    const session = await handshakeAsCaller(rpc, descriptor, crypto, client)
    return { socket: opened, rpc, session }
  })()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new EndpointConnectFailedError('timeout', `no session within ${timeoutMs} ms`))
    }, timeoutMs)
  })
  try {
    return await Promise.race([attempt, timeout])
  } catch (error) {
    abandoned = true
    socket?.destroy()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

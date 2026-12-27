import type RPC from 'bare-rpc'
import type { Duplex } from 'bare-stream'
import {
  EndpointConnectFailedError,
  EndpointProtocolIncompatibleError,
  SessionTokenRejectedError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { handleCloseSession } from '@/handlers/session'
import { onSessionClose } from '@/runtime/session-registry'
import { createWorkerRpc } from '@/endpoint/rpc-utils'
import { sendErrorResponse } from '@/endpoint/error-responses'
import { handleRequest } from '@/endpoint/serve-request'
import {
  ENDPOINT_CONNECT_TIMEOUT_MS,
  ENDPOINT_HELLO,
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_PROTOCOL_VERSIONS,
  ENDPOINT_PROVE,
  NONCE_BYTES,
  assertCompatibleHello,
  computeProof,
  equalText,
  helloRequestSchema,
  proveRequestSchema,
  toHex,
  type EndpointCrypto,
  type HelloResponse,
  type ProveResponse
} from '@/endpoint/protocol'
import { proofKeyOfSessionToken, redeemSessionToken } from '@/runtime/session-tokens'
import { getRuntimeId } from '@/runtime/runtime-id'

const logger = getEngineLogger()

export interface CallerConnectionOptions {
  /** The address the runtime listens on; both proofs cover it. */
  address: string
  crypto: EndpointCrypto
  onClosed(): void
}

export interface ServedCallerConnection {
  /**
   * Ends the connection without closing its session, for engine shutdown,
   * which drops every session itself.
   */
  abandon(): void
}

type Phase =
  | { name: 'hello' }
  | {
      name: 'prove'
      tokenId: string
      key: Uint8Array
      callerNonce: string
      runtimeNonce: string
      client: string | undefined
    }
  | { name: 'open'; sessionId: string }

/**
 * Serves one caller connection. Its first request must be `hello` and its
 * second `prove`; together they redeem a session token. Every later request is
 * served as the owner's requests are, with the connection's session id put on
 * it, so the caller cannot act as another session or as the owner. When the
 * connection ends, the session is closed: its requests are cancelled and its
 * model leases released. When the owner closes the session, the connection
 * ends.
 */
export function serveCallerConnection(
  stream: Duplex,
  options: CallerConnectionOptions
): ServedCallerConnection {
  let phase: Phase = { name: 'hello' }
  let abandoned = false
  let closedByRuntime = false
  let removeCloseListener = () => {}

  // A connection that has not proven a token within the time limit is ended,
  // so a client that never finishes the handshake holds no slot.
  const handshakeTimer = setTimeout(() => {
    logger.debug('Caller connection ended: no handshake in time')
    stream.destroy()
  }, ENDPOINT_CONNECT_TIMEOUT_MS)

  // The reply is written before the connection ends, so the caller reads why.
  const refuse = (req: RPC.IncomingRequest, error: unknown) => {
    sendErrorResponse(req, error)
    stream.end()
  }

  const onRequest = (req: RPC.IncomingRequest): void | Promise<void> => {
    if (phase.name === 'open') return handleRequest(req, { sessionId: phase.sessionId })
    let data: unknown
    try {
      data = JSON.parse(req.data?.toString() ?? '')
    } catch {
      refuse(req, new EndpointProtocolIncompatibleError('unreadable', ENDPOINT_PROTOCOL_VERSIONS))
      return
    }
    try {
      if (phase.name === 'hello') {
        assertCompatibleHello(data)
        const parsed = helloRequestSchema.safeParse(data)
        if (!parsed.success) {
          throw new EndpointProtocolIncompatibleError('unreadable', ENDPOINT_PROTOCOL_VERSIONS)
        }
        const hello = parsed.data
        const key = proofKeyOfSessionToken(hello.tokenId)
        const runtimeNonce = toHex(options.crypto.randomBytes(NONCE_BYTES))
        const proof = computeProof(
          options.crypto.hmac,
          key,
          'runtime',
          options.address,
          hello.nonce,
          runtimeNonce
        )
        phase = {
          name: 'prove',
          tokenId: hello.tokenId,
          key,
          callerNonce: hello.nonce,
          runtimeNonce,
          client: hello.client
        }
        const response: HelloResponse = {
          type: ENDPOINT_HELLO,
          version: ENDPOINT_PROTOCOL_VERSION,
          runtimeId: getRuntimeId(),
          nonce: runtimeNonce,
          proof
        }
        req.reply(JSON.stringify(response), 'utf-8')
        return
      }
      const prove = proveRequestSchema.safeParse(data)
      const expected = computeProof(
        options.crypto.hmac,
        phase.key,
        'caller',
        options.address,
        phase.callerNonce,
        phase.runtimeNonce
      )
      if (!prove.success || !equalText(prove.data.proof, expected)) {
        throw new SessionTokenRejectedError()
      }
      const session = redeemSessionToken(phase.tokenId)
      clearTimeout(handshakeTimer)
      // Quoted: the caller chooses the label, so it cannot add lines to the log.
      const client = phase.client === undefined ? '' : ` for client ${JSON.stringify(phase.client)}`
      phase = { name: 'open', sessionId: session.id }
      // The owner closing the session ends its connection, which frees the
      // connection's slot and tells the caller the session is gone.
      removeCloseListener = onSessionClose(session.id, () => {
        closedByRuntime = true
        stream.end()
      })
      logger.info(`Caller connection opened session ${session.id}${client}`)
      const response: ProveResponse = {
        type: ENDPOINT_PROVE,
        sessionId: session.id,
        grant: [...(session.grant ?? [])]
      }
      req.reply(JSON.stringify(response), 'utf-8')
    } catch (error) {
      refuse(req, error)
    }
  }

  createWorkerRpc(stream, onRequest)

  stream.on('error', (error: unknown) => logger.debug('Caller connection error:', error))
  stream.on('close', () => {
    clearTimeout(handshakeTimer)
    removeCloseListener()
    options.onClosed()
    if (abandoned || closedByRuntime || phase.name !== 'open') return
    const sessionId = phase.sessionId
    handleCloseSession({ type: 'closeSession', sessionId }).then(
      () => logger.info(`Caller connection ended; session ${sessionId} closed`),
      (error: unknown) => logger.warn(`Closing session ${sessionId} failed:`, error)
    )
  })

  return {
    abandon() {
      abandoned = true
      stream.destroy()
    }
  }
}

/**
 * Answers the first request of a connection the runtime has no slot for with
 * `EndpointConnectFailedError('capacity')`, then ends it. The caller's token
 * stays unused, so connecting again can succeed once a connection has ended.
 */
export function refuseCallerConnection(
  stream: Duplex,
  options: { onClosed(): void }
): ServedCallerConnection {
  const timer = setTimeout(() => stream.destroy(), ENDPOINT_CONNECT_TIMEOUT_MS)
  createWorkerRpc(stream, (req) => {
    sendErrorResponse(
      req,
      new EndpointConnectFailedError(
        'capacity',
        'the runtime already holds its maximum number of caller connections'
      )
    )
    stream.end()
  })
  stream.on('error', (error: unknown) => logger.debug('Refused caller connection error:', error))
  stream.on('close', () => {
    clearTimeout(timer)
    options.onClosed()
  })
  return { abandon: () => stream.destroy() }
}

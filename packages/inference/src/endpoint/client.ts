import Pipe from 'bare-pipe'
import RPC from 'bare-rpc'
import { EndpointConnectFailedError, EndpointConnectionLostError } from '@/errors/index'
import type { ErrorResponse } from '@/schemas/error'
import type { AbortSignalLike } from '@/schemas/abort-signal'
import { responseSchema, type Request, type Response } from '@/schemas/index'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import { handshakeAsCaller } from '@/endpoint/handshake'
import { ENDPOINT_CONNECT_TIMEOUT_MS, parseSessionDescriptor } from '@/endpoint/protocol'

export interface ConnectSessionOptions {
  /** Label of this program in the runtime's logs. */
  client?: string
  /** Connecting and the handshake fail with `EndpointConnectFailedError` after this time. */
  timeoutMs?: number
}

export interface EndpointDuplex {
  input: { write(chunk: Uint8Array | string): void; end(): void }
  responses: AsyncGenerator<Response | ErrorResponse>
}

export interface EndpointRequestOptions {
  /**
   * Aborting cancels the request on the runtime. With a signal that has
   * already aborted nothing is sent: `request` rejects with an Error named
   * `AbortError`, and `stream` yields nothing.
   */
  signal?: AbortSignalLike
}

/**
 * A session on a runtime that another process owns. Its requests are requests
 * of the wire contract (`{ type: 'embed', ... }`); the runtime runs each as
 * this session and checks it against the session's grant. A refused or failed
 * request rejects with an Error whose `name` and `code` are those of the
 * runtime's error.
 */
export interface EndpointSession {
  readonly sessionId: string
  /** The permissions the session may use, as the owner minted them. */
  readonly grant: readonly string[]
  readonly runtimeId: string
  /** Resolves when the connection ends, for any reason. */
  readonly closed: Promise<void>
  /** Sends one request and resolves with its one answer. */
  request(request: Request, options?: EndpointRequestOptions): Promise<Response>
  /** Sends one request and yields the answers the runtime streams back. */
  stream(request: Request, options?: EndpointRequestOptions): AsyncGenerator<Response>
  /**
   * Sends a two-way request, such as `transcribeStream`: `input` takes the
   * chunks after the request, and `responses` yields the runtime's answers.
   * An answer the runtime refuses arrives as an `error` response.
   */
  duplex(request: Request): EndpointDuplex
  /** Ends the connection; the runtime closes the session. */
  close(): Promise<void>
}

// Errors the runtime answered with, as opposed to a connection that failed.
const runtimeErrors = new WeakSet<object>()

function responseError(response: ErrorResponse): Error {
  const error = Object.assign(new Error(response.message), {
    name: response.name ?? 'Error',
    code: response.code,
    typedFields: response.typedFields
  })
  runtimeErrors.add(error)
  return error
}

function abortError(): Error {
  return Object.assign(new Error('The request was aborted before it was sent'), {
    name: 'AbortError'
  })
}

function parseResponse(text: string): Response {
  const data = JSON.parse(text) as { type?: unknown }
  if (data.type === 'error') throw responseError(data as ErrorResponse)
  return responseSchema.parse(data)
}

async function* responseLines(source: AsyncIterable<string>): AsyncGenerator<string> {
  let buffer = ''
  for await (const chunk of source) {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) yield line
  }
}

function connectPipe(address: string): Promise<Pipe> {
  return new Promise((resolve, reject) => {
    // Not half-open: when the runtime goes away the connection closes, which
    // ends the session's open requests.
    const pipe = Pipe.createConnection(address, { allowHalfOpen: false })
    const onError = (cause: unknown) => {
      reject(
        new EndpointConnectFailedError(
          'unreachable',
          `nothing accepts connections at ${address}`,
          cause
        )
      )
    }
    pipe.once('error', onError)
    pipe.once('connect', () => {
      pipe.off('error', onError)
      resolve(pipe)
    })
  })
}

interface Connection {
  pipe: Pipe
  rpc: RPC
  session: Awaited<ReturnType<typeof handshakeAsCaller>>
}

/**
 * Opens the socket and runs the handshake within `timeoutMs`. When the time
 * runs out or the handshake fails, the socket is destroyed, including one that
 * opens after the time ran out: that one is destroyed before the handshake, so
 * it opens no session and leaves the token unused.
 */
async function openConnection(
  parsed: ReturnType<typeof parseSessionDescriptor>,
  timeoutMs: number,
  client: string | undefined
): Promise<Connection> {
  let abandoned = false
  let pipe: Pipe | undefined
  const abandon = () => {
    abandoned = true
    pipe?.destroy()
  }
  const attempt = (async (): Promise<Connection> => {
    const opened = await connectPipe(parsed.address)
    if (abandoned) {
      opened.destroy()
      throw new EndpointConnectFailedError('timeout', 'the socket opened after the time limit')
    }
    pipe = opened
    const rpc = new RPC(opened, () => {})
    const session = await handshakeAsCaller(rpc, parsed, bareEndpointCrypto, client)
    return { pipe: opened, rpc, session }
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
    abandon()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Connects to a runtime that another process owns and opens the session its
 * owner minted the descriptor for, without starting a runtime here. For Bare
 * programs; an SDK app uses `connectSession` of `@qvac/sdk`.
 *
 * @throws {EndpointProtocolIncompatibleError} When the descriptor or the
 *   runtime uses a protocol version this package does not speak.
 * @throws {SessionTokenRejectedError} When the token is unknown, expired or
 *   already used.
 * @throws {EndpointConnectFailedError} When nothing listens at the address,
 *   the handshake takes longer than `timeoutMs`, or the process at the address
 *   is not the runtime that minted the token.
 */
export async function connectSession(
  descriptor: string,
  options: ConnectSessionOptions = {}
): Promise<EndpointSession> {
  const parsed = parseSessionDescriptor(descriptor)
  const connection = await openConnection(
    parsed,
    options.timeoutMs ?? ENDPOINT_CONNECT_TIMEOUT_MS,
    options.client
  )
  return sessionOn(connection)
}

/** The session handle over an open connection; the session ends with the connection. */
function sessionOn({ pipe: connection, rpc, session }: Connection): EndpointSession {
  let ended = false
  const closed = new Promise<void>((resolve) => {
    connection.once('close', () => {
      ended = true
      resolve()
    })
  })
  connection.on('error', () => {})
  const lost = (cause?: unknown) => new EndpointConnectionLostError(session.sessionId, cause)

  return {
    sessionId: session.sessionId,
    grant: session.grant,
    runtimeId: session.runtimeId,
    closed,

    async request(request, requestOptions = {}) {
      if (ended) throw lost()
      // An abort event fires once, so a signal that already fired would never cancel.
      if (requestOptions.signal?.aborted) throw abortError()
      const req = rpc.request(0)
      req.send(JSON.stringify(request), 'utf-8')
      const onAbort = () => req.cancel()
      requestOptions.signal?.addEventListener('abort', onAbort, { once: true })
      let reply: unknown
      try {
        reply = await req.reply('utf-8')
      } catch (cause) {
        // A reply fails only when the request was cancelled or the connection ended.
        throw requestOptions.signal?.aborted ? cause : lost(cause)
      } finally {
        requestOptions.signal?.removeEventListener('abort', onAbort)
      }
      return parseResponse(String(reply))
    },

    async *stream(request, requestOptions = {}) {
      if (ended) throw lost()
      // Ends the same way as a stream aborted while it runs.
      if (requestOptions.signal?.aborted) return
      const req = rpc.request(0)
      req.send(JSON.stringify(request), 'utf-8')
      const responses = req.createResponseStream({ encoding: 'utf-8' })
      const onAbort = () => responses.destroy()
      requestOptions.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        for await (const line of responseLines(responses as AsyncIterable<string>)) {
          yield parseResponse(line)
        }
      } catch (cause) {
        if (typeof cause === 'object' && cause !== null && runtimeErrors.has(cause)) throw cause
        if (requestOptions.signal?.aborted) return
        throw lost(cause)
      } finally {
        requestOptions.signal?.removeEventListener('abort', onAbort)
        responses.destroy()
      }
    },

    duplex(request) {
      if (ended) throw lost()
      const req = rpc.request(0)
      const input = req.createRequestStream()
      // The runtime reads the request from the first chunk of the input.
      input.write(JSON.stringify(request))
      const responses = req.createResponseStream({ encoding: 'utf-8' })
      // bare-rpc destroys the input with an error when the connection ends.
      // Without a listener that error is thrown as uncaught; `responses`
      // reports it as the lost connection instead.
      input.on('error', (error: Error) => responses.destroy(error))
      return {
        input: {
          write: (chunk) => input.write(chunk),
          end: () => input.end()
        },
        responses: (async function* () {
          try {
            for await (const line of responseLines(responses as AsyncIterable<string>)) {
              yield JSON.parse(line) as Response | ErrorResponse
            }
          } catch (cause) {
            throw lost(cause)
          }
        })()
      }
    },

    async close() {
      connection.end()
      await closed
    }
  }
}

import { request as httpRequest, type IncomingMessage } from 'node:http'
import { connect, type Socket } from 'node:net'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

import { SERVE_IDENTITY_TIMEOUT_MS, SERVE_SILENCE_TIMEOUT_MS } from '../defaults.js'
import {
  ServeConnectionLostError,
  ServeResponseTimeoutError,
  ServeUnverifiedError
} from './errors.js'
import { createIdentityChallenge } from './serve-identity.js'

// Requests to a managed serve, each on a connection whose listener proved it
// holds the key before anything else was written. An established connection
// cannot change hands, so a process that takes over a dead serve's port never
// sees the key or a prompt. Connections are not pooled: a failure before the
// proof means the request was never sent, and one after it may have been.

export interface ServeTarget {
  readonly baseURL: string
  readonly apiKey: string
}

// Buffered, so the same request can be sent again after a recovery.
export interface PreparedRequest {
  readonly method: string
  readonly path: string
  readonly headers: Headers
  readonly body: Buffer | undefined
}

const MAX_PROOF_BYTES = 4096
const NULL_BODY_STATUSES = new Set([204, 205, 304])

// Framing is restated for our own hop, and the response is not decompressed.
const OWN_HEADERS = [
  'accept-encoding',
  'authorization',
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'transfer-encoding'
]

export async function prepareRequest(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1]
): Promise<PreparedRequest> {
  const request = new Request(input, { ...init, signal: null })
  const url = new URL(request.url)
  const headers = new Headers(request.headers)
  for (const name of OWN_HEADERS) headers.delete(name)
  return {
    method: request.method,
    path: `${url.pathname}${url.search}`,
    headers,
    body: request.body === null ? undefined : Buffer.from(await request.arrayBuffer())
  }
}

function addressOf(baseURL: string): { host: string; port: number } {
  const url = new URL(baseURL)
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port === '' ? 80 : Number(url.port)
  }
}

function connectVerified(
  target: ServeTarget,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<Socket> {
  const { host, port } = addressOf(target.baseURL)
  const challenge = createIdentityChallenge(target.apiKey, port)
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    let settled = false
    const timer = setTimeout(() => {
      fail(new ServeUnverifiedError('timeout', target.baseURL))
    }, timeoutMs)

    function settle(action: () => void): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      action()
    }
    function fail(err: unknown): void {
      settle(() => {
        socket.destroy()
        reject(err)
      })
    }
    function onAbort(): void {
      fail(signal?.reason)
    }
    function onConnectionError(cause: unknown): void {
      fail(new ServeUnverifiedError('unreachable', target.baseURL, cause))
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    socket.on('error', onConnectionError)
    socket.once('connect', () => {
      let body = ''
      let proven = false
      const req = httpRequest(
        {
          createConnection: () => socket,
          host,
          port,
          path: challenge.path,
          headers: { connection: 'keep-alive' }
        },
        (res) => {
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => {
            body += chunk
            if (body.length > MAX_PROOF_BYTES) {
              fail(new ServeUnverifiedError('rejected', target.baseURL))
            }
          })
          res.on('error', onConnectionError)
          res.on('end', () => {
            proven = res.statusCode === 200 && challenge.isProvenBy(body)
            if (!proven) fail(new ServeUnverifiedError('rejected', target.baseURL))
          })
        }
      )
      req.on('error', onConnectionError)
      req.on('close', () => {
        // The challenge still holds the socket while it emits `close`.
        setImmediate(() => {
          if (!proven || socket.destroyed) {
            onConnectionError(new ServeConnectionLostError(target.baseURL))
            return
          }
          settle(() => {
            socket.off('error', onConnectionError)
            resolve(socket)
          })
        })
      })
      req.end()
    })
  })
}

function toResponse(res: IncomingMessage): Response {
  const headers = new Headers()
  for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
    headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!)
  }
  const status = res.statusCode ?? 502
  const init = { status, statusText: res.statusMessage ?? '', headers }
  if (NULL_BODY_STATUSES.has(status)) {
    res.resume()
    return new Response(null, init)
  }
  const body = Readable.toWeb(res) as NodeReadableStream<Uint8Array>
  return new Response(body as unknown as ReadableStream<Uint8Array>, init)
}

function sendOn(
  socket: Socket,
  target: ServeTarget,
  request: PreparedRequest,
  signal: AbortSignal | undefined,
  silenceTimeoutMs: number
): Promise<Response> {
  const { host, port } = addressOf(target.baseURL)
  return new Promise((resolve, reject) => {
    let response: IncomingMessage | undefined
    const req = httpRequest(
      {
        createConnection: () => socket,
        host,
        port,
        method: request.method,
        path: request.path,
        headers: {
          ...Object.fromEntries(request.headers),
          authorization: `Bearer ${target.apiKey}`,
          // The serve would reset a connection it is asked to close with part of the
          // body unread, losing an early error response. We close it instead.
          connection: 'keep-alive',
          ...(request.body === undefined ? {} : { 'content-length': request.body.length })
        }
      },
      (res) => {
        response = res
        res.once('close', () => {
          signal?.removeEventListener('abort', onAbort)
          socket.destroy()
        })
        resolve(toResponse(res))
      }
    )
    function onAbort(): void {
      const reason: unknown = signal?.reason
      reject(reason)
      const err =
        reason instanceof Error ? reason : new DOMException('The request was aborted', 'AbortError')
      if (response === undefined) req.destroy(err)
      else response.destroy(err)
    }
    req.on('error', (err) => {
      reject(
        err instanceof ServeResponseTimeoutError
          ? err
          : new ServeConnectionLostError(target.baseURL, err)
      )
    })
    req.on('close', () => {
      // The response may still hold unread data.
      if (response !== undefined) return
      signal?.removeEventListener('abort', onAbort)
      reject(new ServeConnectionLostError(target.baseURL))
    })
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal === undefined) {
      socket.setTimeout(silenceTimeoutMs)
      socket.on('timeout', () => {
        // A finished or paused response is waiting on the caller, not the serve.
        if (response !== undefined && (response.complete || response.isPaused())) {
          socket.setTimeout(silenceTimeoutMs)
          return
        }
        const err = new ServeResponseTimeoutError(silenceTimeoutMs, target.baseURL)
        if (response === undefined) req.destroy(err)
        else response.destroy(err)
      })
    }
    req.end(request.body)
  })
}

// Rejects with `ServeUnverifiedError` only when nothing of the request was sent.
export async function fetchVerified(
  target: ServeTarget,
  request: PreparedRequest,
  signal?: AbortSignal,
  timeouts: { readonly identityMs?: number; readonly silenceMs?: number } = {}
): Promise<Response> {
  signal?.throwIfAborted()
  const socket = await connectVerified(
    target,
    signal,
    timeouts.identityMs ?? SERVE_IDENTITY_TIMEOUT_MS
  )
  try {
    return await sendOn(
      socket,
      target,
      request,
      signal,
      timeouts.silenceMs ?? SERVE_SILENCE_TIMEOUT_MS
    )
  } catch (err) {
    socket.destroy()
    if (signal?.aborted === true) throw err
    // The shape `fetch` itself rejects with, which the AI SDK recognizes.
    throw new TypeError('fetch failed', { cause: err })
  }
}

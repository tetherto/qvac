import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { addAbortSignal, Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

import type { HostLogger } from './host-logger.js'
import {
  flattenMessages,
  makeThinkSplitter,
  transformSSEChunk,
  type ChatCompletionBody,
  type ImageInput,
  type SSEChunk,
  type SplitResult,
  type ThinkSplitter
} from './shim.js'

export interface Upstream {
  readonly hostname: string
  readonly port: string
}

export interface ProxyOptions {
  // Credential the proxy demands from OpenCode. It is not the managed serve key.
  readonly proxyToken: string
  // The provider's own `fetch`: it verifies the serve before sending anything,
  // adds the serve key, and recovers from a crash. Undefined until managed serve
  // is ready.
  readonly getUpstreamFetch: () => typeof fetch | undefined
  readonly whenUpstream: Promise<void>
  readonly openAICompatTransforms: boolean
  // Read per request: a projection model that fails to load turns images off
  // after the proxy is already listening.
  readonly getImageInput: () => ImageInput
  readonly upstreamTimeoutMs: number
  readonly logger: HostLogger
}

export interface StartedOpenAICompatibleProxy {
  readonly port: number
  close: () => Promise<void>
}

type SerializedRunner = (work: () => Promise<void>) => Promise<void>

export function originOf(baseURL: string): Upstream {
  const u = new URL(baseURL)
  return { hostname: u.hostname, port: u.port }
}

export function isLoopbackUpstream(upstream: Upstream): boolean {
  const host = upstream.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true

  const octets = host.split('.')
  return (
    octets.length === 4 &&
    octets[0] === '127' &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  )
}

// Per RFC 9110 these govern a single hop and must not be relayed. `transfer-encoding`
// matters most: Node hands us an already-decoded body, so relaying it alongside the
// recomputed `content-length` would give serve two disagreeing framings of one request.
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

// The provider's fetch picks the serve to dial; only the path is ours to name.
const UPSTREAM_ORIGIN = 'http://127.0.0.1'

function buildForwardHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(key)) continue
    headers[key] = Array.isArray(value) ? value.join(', ') : value
  }
  delete headers['host']
  delete headers['accept-encoding']
  // The transforms below can resize the body, so its length is restated upstream.
  delete headers['content-length']
  // The caller's proxy token never reaches serve; serve only sees its own key.
  delete headers['authorization']
  return headers
}

// Fixed-length secrets, so only a length mismatch is short-circuited.
function isExpectedAuthorization(header: string | undefined, expected: string): boolean {
  if (header === undefined) return false
  const given = Buffer.from(header, 'utf8')
  const want = Buffer.from(expected, 'utf8')
  return given.length === want.length && timingSafeEqual(given, want)
}

function isProxyAuthorized(req: IncomingMessage, proxyToken: string): boolean {
  return isExpectedAuthorization(req.headers['authorization'], `Bearer ${proxyToken}`)
}

function isInferenceRequest(req: IncomingMessage): boolean {
  return req.method === 'POST' && (req.url ?? '').includes('/chat/completions')
}

function createSerializedRunner(): SerializedRunner {
  let tail: Promise<void> = Promise.resolve()
  return async (work: () => Promise<void>): Promise<void> => {
    const previous = tail
    let release!: () => void
    tail = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous.catch(() => {})
    try {
      await work()
    } finally {
      release()
    }
  }
}

function emitSplitResult(result: SplitResult, res: ServerResponse): void {
  if (result.reasoning !== '') {
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: result.reasoning }, finish_reason: null }] })}\n\n`
    )
  }
  if (result.content !== '') {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: result.content } }] })}\n\n`)
  }
}

function emitSSELine(line: string, split: ThinkSplitter, res: ServerResponse): void {
  if (line.startsWith('data:')) {
    const payload = line.slice(5).trim()
    if (payload === '[DONE]') {
      emitSplitResult(split.flush(), res)
      res.write('data: [DONE]\n\n')
      return
    }
    let chunk: SSEChunk
    try {
      chunk = JSON.parse(payload) as SSEChunk
    } catch {
      res.write(`${line}\n`)
      return
    }
    for (const out of transformSSEChunk(chunk, split)) res.write(`data: ${JSON.stringify(out)}\n\n`)
  } else if (line !== '') {
    res.write(`${line}\n`)
  }
}

function pipeResponse(
  upstream: Response,
  upstreamRes: Readable,
  res: ServerResponse,
  reqStart: number,
  options: Pick<ProxyOptions, 'openAICompatTransforms' | 'logger'>
): void {
  upstreamRes.on('error', () => res.destroy())
  const outHeaders: Record<string, string> = {}
  for (const [key, value] of upstream.headers) {
    if (key !== 'content-encoding' && !HOP_BY_HOP_HEADERS.has(key)) outHeaders[key] = value
  }
  const isSSE = (upstream.headers.get('content-type') ?? '').includes('text/event-stream')
  if (options.openAICompatTransforms && isSSE) delete outHeaders['content-length']
  res.writeHead(upstream.status, outHeaders)

  if (!options.openAICompatTransforms || !isSSE) {
    upstreamRes.on('end', () =>
      options.logger.trace(`done total=${((Date.now() - reqStart) / 1000).toFixed(1)}s`)
    )
    upstreamRes.pipe(res)
    return
  }

  const split = makeThinkSplitter()
  let lineBuf = ''
  upstreamRes.setEncoding('utf8')
  upstreamRes.on('data', (str: string) => {
    lineBuf += str
    let nl: number
    while ((nl = lineBuf.indexOf('\n')) !== -1) {
      const line = lineBuf.slice(0, nl)
      lineBuf = lineBuf.slice(nl + 1)
      emitSSELine(line, split, res)
    }
  })
  upstreamRes.on('end', () => {
    if (lineBuf !== '') emitSSELine(lineBuf, split, res)
    emitSplitResult(split.flush(), res)
    res.end()
    options.logger.trace(`done total=${((Date.now() - reqStart) / 1000).toFixed(1)}s`)
  })
}

interface ProxyError {
  readonly message: string
  readonly type?: string
  readonly code?: string
}

function writeProxyError(
  res: ServerResponse,
  statusCode: number,
  error: ProxyError | string
): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(statusCode, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: typeof error === 'string' ? { message: error } : error }))
}

// Matches `qvac serve`'s own rejection envelope so OpenCode surfaces a bad
// credential the same way whichever hop refused it.
const UNAUTHORIZED: ProxyError = {
  message: 'Invalid or missing API key.',
  type: 'invalid_request_error',
  code: 'invalid_api_key'
}

function rejectUnauthorized(req: IncomingMessage, res: ServerResponse, logger: HostLogger): void {
  logger.trace(`401 ${req.method ?? '?'} ${req.url ?? '?'}`)
  writeProxyError(res, 401, UNAUTHORIZED)
  // Discard whatever body is still in flight instead of collecting it: a caller
  // we have already refused must not be able to size an allocation here.
  req.resume()
}

async function forwardToUpstream(
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  reqStart: number,
  upstreamFetch: typeof fetch,
  options: ProxyOptions
): Promise<void> {
  // A caller that gave up while queued must not start work: its `close` already
  // fired, so nothing below would cancel the upstream request.
  if (res.destroyed) return
  const abort = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    abort.abort()
  }, options.upstreamTimeoutMs)
  timer.unref()
  function onCallerGone(): void {
    abort.abort()
  }
  res.on('close', onCallerGone)
  try {
    const method = req.method ?? 'GET'
    const upstream = await upstreamFetch(`${UPSTREAM_ORIGIN}${req.url ?? '/'}`, {
      method,
      headers: buildForwardHeaders(req),
      signal: abort.signal,
      ...(body.length > 0 && method !== 'GET' && method !== 'HEAD' ? { body } : {})
    })
    options.logger.trace(
      `<- ${upstream.status} headers=${((Date.now() - reqStart) / 1000).toFixed(1)}s`
    )
    const upstreamRes =
      upstream.body === null
        ? Readable.from([])
        : Readable.fromWeb(upstream.body as unknown as NodeReadableStream<Uint8Array>)
    // A paused stream does not notice the upstream going away, and a stuck one
    // would hold the inference queue.
    addAbortSignal(abort.signal, upstreamRes)
    const finished = new Promise<void>((resolve) => upstreamRes.once('close', resolve))
    pipeResponse(upstream, upstreamRes, res, reqStart, options)
    await finished
  } catch (err) {
    if (timedOut) {
      writeProxyError(res, 504, `qvac serve proxy timeout after ${options.upstreamTimeoutMs}ms`)
    } else {
      const reason = err instanceof TypeError && err.cause !== undefined ? err.cause : err
      writeProxyError(
        res,
        502,
        `qvac serve proxy error: ${reason instanceof Error ? reason.message : String(reason)}`
      )
    }
  } finally {
    clearTimeout(timer)
    res.off('close', onCallerGone)
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  rawBody: Buffer,
  reqStart: number,
  options: ProxyOptions,
  runInference: SerializedRunner
): Promise<void> {
  // Defense in depth: the connection handler already refuses unauthenticated
  // callers before a body is read, so reaching this is a wiring mistake.
  if (!isProxyAuthorized(req, options.proxyToken)) {
    rejectUnauthorized(req, res, options.logger)
    return
  }

  try {
    await options.whenUpstream
  } catch (err) {
    // Managed startup failed or the host is stopping. The reason is a structured
    // plugin error, never anything carrying a credential.
    writeProxyError(res, 503, err instanceof Error ? err.message : 'qvac serve is not available')
    return
  }

  // After the wait: a request queued during startup must see the image support
  // the serve ended up with, not the one it was asked to start with.
  let body = rawBody
  const contentType = req.headers['content-type'] ?? ''
  if (
    options.openAICompatTransforms &&
    contentType.includes('application/json') &&
    body.length > 0
  ) {
    try {
      const parsed = flattenMessages(JSON.parse(body.toString('utf8')) as ChatCompletionBody, {
        images: options.getImageInput()
      })
      body = Buffer.from(JSON.stringify(parsed))
      const msgs = Array.isArray(parsed.messages) ? parsed.messages.length : 0
      options.logger.trace(
        `-> ${req.method ?? '?'} ${req.url ?? '?'} msgs=${msgs} bytes=${body.length}`
      )
    } catch {
      // forward unchanged
    }
  }

  const upstreamFetch = options.getUpstreamFetch()
  if (upstreamFetch === undefined) {
    writeProxyError(res, 503, 'qvac serve is not available')
    return
  }

  if (isInferenceRequest(req)) {
    await runInference(() => forwardToUpstream(req, res, body, reqStart, upstreamFetch, options))
    return
  }

  await forwardToUpstream(req, res, body, reqStart, upstreamFetch, options)
}

export function startOpenAICompatibleProxy(
  options: ProxyOptions
): Promise<StartedOpenAICompatibleProxy> {
  const runInference = createSerializedRunner()
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    res.on('error', () => {})
    req.on('error', () => {})
    const reqStart = Date.now()
    // Authenticate on the headers alone, before a `data` listener exists: an
    // unauthenticated caller must not get the host to buffer a body, nor to wait
    // on managed startup, nor to borrow the serve credential.
    if (!isProxyAuthorized(req, options.proxyToken)) {
      rejectUnauthorized(req, res, options.logger)
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      void handleRequest(req, res, Buffer.concat(chunks), reqStart, options, runInference).catch(
        (err: unknown) => {
          options.logger.trace(`proxy request error: ${String(err)}`)
          writeProxyError(res, 500, 'qvac serve proxy internal error')
        }
      )
    })
  })
  server.on('error', (err) => options.logger.trace(`proxy server error: ${String(err)}`))
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      resolve({
        port,
        close: () =>
          new Promise<void>((res, rej) => {
            server.close((err) => {
              if (err === undefined) res()
              else rej(err)
            })
            // A refused caller can leave a half-sent request on the socket, which
            // would keep `close` pending forever; shutdown must not wait on it.
            server.closeAllConnections()
          })
      })
    })
  })
}

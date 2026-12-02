import type RPC from 'bare-rpc'
import type { AbortSignal } from 'bare-abort-controller'
import type Buffer from 'bare-buffer'
import {
  PROFILING_KEY,
  type Request,
  type Response,
  type ProfilingRequestMeta
} from '@/schemas/index'
import { nowMs } from '@/profiling/clock'
import { send, stream, duplex } from '@/dispatch'
import { dispatchTransport } from '@/engine'
import {
  OwnerOnlyError,
  PluginHandlerTypeMismatchError,
  RPCNoDataReceivedError
} from '@/errors/index'
import type { EndpointFraming } from '@/endpoint/protocol'
import { sendErrorResponse, sendStreamErrorResponse } from '@/endpoint/error-responses'
import { createServerProfiler, type ServerProfiler } from '@/endpoint/profiling/index'
import {
  createResponseStreamLoggingErrors,
  isTerminalChunk,
  signalOnCancelOrStreamClose
} from '@/endpoint/rpc-utils'
import { createProgressThrottle } from '@/endpoint/progress-throttle'

type Transport = 'reply' | 'stream' | 'progress' | 'duplex' | undefined

/** The session an endpoint connection runs as. The runtime host sets it, never the peer. */
export interface Caller {
  readonly sessionId: string
}

export interface ServeOptions {
  /**
   * Set for a connection that redeemed a session token. Every request then
   * runs as this session, whatever `sessionId` the peer wrote, and the peer
   * cannot open sessions. Omitted on the runtime owner's own stream.
   */
  caller?: Caller
  /**
   * The framing the command of the request declares. Set for an endpoint
   * connection, where the command is part of the contract: a request that
   * needs another framing is refused, and every answer, a refusal included,
   * is framed this way. Omitted on the runtime owner's stream, where the
   * request alone decides the framing.
   */
  framing?: EndpointFraming
  /**
   * Called on the owner's stream with each parsed reply-shaped message before
   * the engine sees it. Return true when the message was handled. A host uses
   * it for control messages that are not engine requests.
   */
  intercept?: (req: RPC.IncomingRequest, message: unknown) => boolean
}

/**
 * Serves one request of the wire contract: parses it, runs it on the engine and
 * frames the answer as a reply, a newline-delimited stream or a duplex stream.
 * The runtime owner's stream and every endpoint connection go through here, so
 * both get the same framing.
 */
export async function serveRequest(
  req: RPC.IncomingRequest,
  options: ServeOptions = {}
): Promise<void> {
  let profiler: ServerProfiler | undefined
  let transport: Transport
  const declared = options.framing

  try {
    const rawData = req.data?.toString()

    // Duplex stream request: metadata arrives as the first chunk on the
    // request stream (client used createRequestStream instead of send).
    if (!rawData) {
      if (declared !== undefined && declared !== 'duplex') throw new RPCNoDataReceivedError()
      await serveDuplexRequest(req, options.caller)
      return
    }
    if (declared === 'duplex') {
      throw new PluginHandlerTypeMismatchError('call-duplex', 'a request stream', 'a request body')
    }

    // Timing runs unconditionally since we can't know if the client
    // requested profiling until after parsing.
    const parseStart = nowMs()
    const jsonData: unknown = JSON.parse(rawData)
    const jsonParseMs = nowMs() - parseStart

    if (!options.caller && options.intercept?.(req, jsonData)) return

    const { data: cleanData, profilingMeta } = extractProfilingMeta(jsonData)
    profiler = createServerProfiler(profilingMeta)
    profiler.markRequestParsed(jsonParseMs)

    // The engine validates, defaults, and gates the request; this function only
    // frames the reply. Profiling meta rides on a symbol key the engine reads.
    transport = dispatchTransport(cleanData as Request)
    const request = asCaller(cleanData as Request, options.caller)
    attachProfilingMetaToRequest(request, profilingMeta)

    const needed = transport === 'progress' ? 'stream' : transport
    if (declared !== undefined && needed !== undefined && needed !== declared) {
      throw new PluginHandlerTypeMismatchError(request.type, declared, needed)
    }

    if (transport === 'stream' || transport === 'progress') {
      await streamToResponse(req, request, profiler, transport === 'progress')
    } else if (transport === 'duplex') {
      throw new PluginHandlerTypeMismatchError(request.type, 'reply or stream', 'duplex')
    } else {
      profiler.startHandler()
      const response = await send(request, transportOptions(req))
      profiler.endHandler()
      req.reply(profiler.serialize(response, true), 'utf-8')
    }
  } catch (error) {
    const streamed =
      declared === undefined
        ? transport === 'stream' || transport === 'progress'
        : declared !== 'reply'
    if (streamed) {
      sendStreamErrorResponse(createResponseStreamLoggingErrors(req), error, profiler)
    } else {
      sendErrorResponse(req, error, profiler)
    }
  }
}

/**
 * The engine runs a request without `sessionId` as the owner, so a connection's
 * requests get the connection's session before the engine sees them. A
 * `closeSession` therefore closes the caller's own session and a `cancel`
 * reaches only its own requests. The engine does not check who sends
 * `openSession`, so it is refused here.
 */
function asCaller(request: Request, caller: Caller | undefined): Request {
  if (!caller) return request
  if (request.type === 'openSession') throw new OwnerOnlyError(request.type, caller.sessionId)
  return { ...request, sessionId: caller.sessionId }
}

async function streamToResponse(
  req: RPC.IncomingRequest,
  request: Request,
  profiler: ServerProfiler,
  throttleProgress: boolean
): Promise<void> {
  const responseStream = createResponseStreamLoggingErrors(req)
  profiler.startHandler()
  let sentFinalChunk = false

  // A progress stream (a reply op that streams because of `withProgress`) can
  // emit hundreds of updates, so batch them on a time window before writing to
  // keep IPC and UI churn down. Native data streams like completion tokens pass
  // through immediately and are never throttled.
  const throttle = throttleProgress
    ? createProgressThrottle<Response>((updates) => {
        responseStream.write(
          updates.map((u) => profiler.serialize(u, false)).join('\n') + '\n',
          'utf-8'
        )
      })
    : undefined

  try {
    const signal = signalOnCancelOrStreamClose(req, responseStream)
    for await (const response of stream(request, { signal })) {
      if (isTerminalChunk(response)) {
        throttle?.flush()
        profiler.endHandler()
        responseStream.write(profiler.serialize(response, true) + '\n', 'utf-8')
        sentFinalChunk = true
      } else if (throttle) {
        throttle.push(response)
      } else {
        responseStream.write(profiler.serialize(response, false) + '\n', 'utf-8')
      }
    }

    if (!sentFinalChunk) {
      throttle?.flush()
      profiler.endHandler()
      const trailer = profiler.serialize()
      if (trailer) {
        responseStream.write(trailer + '\n', 'utf-8')
      }
    }

    responseStream.end()
  } catch (error) {
    throttle?.flush()
    profiler.endHandler()
    sendStreamErrorResponse(responseStream, error, profiler)
  }
}

async function serveDuplexRequest(
  req: RPC.IncomingRequest,
  caller: Caller | undefined
): Promise<void> {
  const rpcInput = req.createRequestStream()
  const rpcOutput = createResponseStreamLoggingErrors(req)
  let profiler: ServerProfiler | undefined

  try {
    const firstChunk = await new Promise<Buffer>((resolve, reject) => {
      const onData = (data: unknown) => {
        rpcInput.off('error', onError)
        rpcInput.pause()
        resolve(data as Buffer)
      }
      const onError = (err: unknown) => {
        rpcInput.off('data', onData)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
      rpcInput.once('data', onData)
      rpcInput.once('error', onError)
    })

    const parseStart = nowMs()
    const jsonData: unknown = JSON.parse(firstChunk.toString())
    const jsonParseMs = nowMs() - parseStart

    const { data: cleanData, profilingMeta } = extractProfilingMeta(jsonData)
    profiler = createServerProfiler(profilingMeta)
    profiler.markRequestParsed(jsonParseMs)

    const request = asCaller(cleanData as Request, caller)
    attachProfilingMetaToRequest(request, profilingMeta)

    const session = await duplex(request, { signal: signalOnCancelOrStreamClose(req, rpcOutput) })

    // Feed the remaining RPC input into the engine's input stream, and forward
    // the engine's newline-framed responses back out to the response stream.
    rpcInput.on('data', (chunk: unknown) => session.requestStream.write(chunk as Uint8Array))
    rpcInput.on('end', () => session.requestStream.end())
    rpcInput.on('error', () => session.requestStream.destroy())
    rpcInput.resume()

    profiler.startHandler()
    for await (const chunk of session.responseStream) {
      rpcOutput.write(chunk, 'utf-8')
    }
    profiler.endHandler()

    // Emit the profiler trailer on its own line after the engine's newline-framed
    // responses, so the client's duplexProfiled sees server metadata like the
    // reply and stream paths do.
    const trailer = profiler.serialize()
    if (trailer) {
      rpcOutput.write(trailer + '\n', 'utf-8')
    }
    rpcOutput.end()
  } catch (error) {
    rpcInput.destroy()
    sendStreamErrorResponse(rpcOutput, error, profiler)
  }
}

/**
 * `req.signal` aborts when the client cancels the request, as a call that
 * times out does, and when the client goes away. The engine cancels the
 * request's work when it aborts.
 */
function transportOptions(req: RPC.IncomingRequest): { signal?: AbortSignal } {
  return req.signal ? { signal: req.signal } : {}
}

function attachProfilingMetaToRequest(
  request: Request,
  profilingMeta?: ProfilingRequestMeta
): void {
  if (!profilingMeta) return

  Object.defineProperty(request, PROFILING_KEY, {
    value: profilingMeta,
    enumerable: false,
    configurable: true,
    writable: false
  })
}

function extractProfilingMeta(data: unknown): {
  data: unknown
  profilingMeta: ProfilingRequestMeta | undefined
} {
  if (!data || typeof data !== 'object' || !(PROFILING_KEY in data)) {
    return { data, profilingMeta: undefined }
  }

  const obj = data as Record<string, unknown>
  const { [PROFILING_KEY]: meta, ...rest } = obj

  return {
    data: rest,
    profilingMeta: meta as ProfilingRequestMeta | undefined
  }
}

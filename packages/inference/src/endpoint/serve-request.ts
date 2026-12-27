import Buffer from 'bare-buffer'
import {
  PROFILING_KEY,
  type Request,
  type Response,
  type ProfilingRequestMeta
} from '@/schemas/index'
import { nowMs } from '@/profiling/clock'
import { send, stream, duplex } from '@/dispatch'
import { dispatchTransport } from '@/dispatch-transport'
import type RPC from 'bare-rpc'
import type { AbortSignal } from 'bare-abort-controller'
import { sendErrorResponse, sendStreamErrorResponse } from '@/endpoint/error-responses'
import { OwnerOnlyError, PluginHandlerTypeMismatchError } from '@/errors/index'
import { handleInitConfig, isInitConfigMessage } from '@/endpoint/owner-config'
import { createServerProfiler, type ServerProfiler } from '@/profiling/profiler'
import {
  createResponseStreamLoggingErrors,
  isTerminalChunk,
  signalOnCancelOrStreamClose
} from '@/endpoint/rpc-utils'
import { createProgressThrottle } from '@/endpoint/progress-throttle'

type Transport = 'reply' | 'stream' | 'progress' | 'duplex' | undefined

// In a browser worker the bytes are a plain Uint8Array, with no `toString('utf8')`.
function decodeUtf8(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

/** A connection from another process: every request on it runs as its session. */
export interface CallerContext {
  sessionId: string
}

// Session management stays with the owner: a caller has exactly the session
// its connection opened, and ends it by closing the connection.
const CALLER_REFUSED_TYPES: ReadonlySet<string> = new Set(['openSession', 'closeSession'])

function asCallerRequest(data: unknown, caller: CallerContext): Request {
  const type = (data as { type?: unknown } | null)?.type
  if (isInitConfigMessage(data) || (typeof type === 'string' && CALLER_REFUSED_TYPES.has(type))) {
    throw new OwnerOnlyError(String(type), caller.sessionId)
  }
  return { ...(data as Request), sessionId: caller.sessionId }
}

/**
 * Serves one request of a bare-rpc stream. Without `caller` the stream is the
 * owner's: requests run as written and `__init_config` sets the runtime up.
 */
export async function handleRequest(
  req: RPC.IncomingRequest,
  caller?: CallerContext
): Promise<void> {
  let profiler: ServerProfiler | undefined
  let transport: Transport

  try {
    const rawData = req.data ? decodeUtf8(req.data) : undefined

    // Duplex stream request: metadata arrives as the first chunk on the
    // request stream (client used createRequestStream instead of send).
    if (!rawData) {
      await handleDuplexRequest(req, caller)
      return
    }

    // Timing runs unconditionally since we can't know if the client
    // requested profiling until after parsing.
    const parseStart = nowMs()
    const jsonData: unknown = JSON.parse(rawData)
    const jsonParseMs = nowMs() - parseStart

    // Internal control messages bypass the engine.
    if (!caller && isInitConfigMessage(jsonData)) {
      handleInitConfig(req, jsonData)
      return
    }

    const { data: cleanData, profilingMeta } = extractProfilingMeta(jsonData)
    profiler = createServerProfiler(profilingMeta)
    profiler.markRequestParsed(jsonParseMs)

    // The engine validates, defaults, and gates the request; the worker only
    // frames the reply. Profiling meta rides on a symbol key the engine reads.
    const request = caller ? asCallerRequest(cleanData, caller) : (cleanData as Request)
    attachProfilingMetaToRequest(request, profilingMeta)
    transport = dispatchTransport(request)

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
    if (transport === 'stream' || transport === 'progress') {
      sendStreamErrorResponse(createResponseStreamLoggingErrors(req), error, profiler)
    } else {
      sendErrorResponse(req, error, profiler)
    }
  }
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

async function handleDuplexRequest(
  req: RPC.IncomingRequest,
  caller: CallerContext | undefined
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
    const jsonData: unknown = JSON.parse(decodeUtf8(firstChunk))
    const jsonParseMs = nowMs() - parseStart

    const { data: cleanData, profilingMeta } = extractProfilingMeta(jsonData)
    profiler = createServerProfiler(profilingMeta)
    profiler.markRequestParsed(jsonParseMs)

    const request = caller ? asCallerRequest(cleanData, caller) : (cleanData as Request)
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

    // Emit the profiler trailer on its own line after @qvac/inference's newline-framed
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

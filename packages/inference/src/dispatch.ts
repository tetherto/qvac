import type {
  Request,
  Response,
  RuntimeContext,
  CanonicalModelType,
  ProfilingRequestMeta,
  QvacConfig,
  AbortableRPCOptions,
  AbortSignalLike
} from '@/schemas/index'
import {
  normalizeModelType,
  PROFILING_KEY,
  createErrorResponse,
  requestSchema,
  UNTRACKED_REQUEST_TYPES
} from '@/schemas/index'
import { z } from 'zod'
import { formatZodError } from '@/utils/zod-error'
import { assertNoSeedOption } from '@/utils/seed-option'
import { startSeeding } from '@/seeding/manager'
import os from 'bare-os'
import Buffer from 'bare-buffer'
import { PassThrough } from 'bare-stream'
import { registry } from '@/registry'
import type { HandlerEntry, StreamHandler, StreamHandlerContext } from '@/handlers/types'
import { handlerSupportsProgress, selectHandler } from '@/selection'
import { assertLifecycleAllowed } from '@/runtime/runtime-lifecycle'
import {
  resolveModelConfig,
  setConfig,
  setRuntimeContext,
  isConfigSet,
  getConfig
} from '@/runtime/state'
import { initialize, close as closeEngine, type CloseOptions } from '@/runtime/lifecycle'
import { getRunDir, isAppStorageBeingRemoved } from '@/runtime/app-storage'
import { assertOwnerOperation, assertWireSessionOpen } from '@/runtime/session-registry'
import { assertSessionGrant } from '@/runtime/session-grants'
import { getRequestRegistry } from '@/runtime/request-context'
import { generateRandomRequestId } from '@/runtime/request-id'
import {
  DeadlineClock,
  resolveDeadline,
  warnUnprovidedDeadlineCapabilities
} from '@/runtime/deadlines'
import { getAllPlugins } from '@/plugins/index'
import { hasRpcServerProvider } from '@/rpc/provider'
import { resolveConfig } from '@/config/resolve-config'
import { setGlobalLogLevel, setGlobalConsoleOutput, getAppLogger } from '@/logging/index'
import {
  attachRequestProfilingMeta,
  profileReplyHandler,
  profileStreamHandler
} from '@/profiling/index'
import {
  LifecycleOperationBlockedError,
  RPCNoHandlerError,
  PluginsNotRegisteredError,
  RequestValidationFailedError
} from '@/errors/index'

// The dispatch seam. Public operations in `api/` build a typed request and call
// `send`/`stream`/`duplex`; this runs each against the handler registry.
// A thrown handler error propagates as its real typed instance, so consumers can
// `instanceof`-check it directly.

const logger = getAppLogger()

type Handler =
  | ((req: Request, progressCallback?: (update: Response) => void) => Promise<Response> | Response)
  | ((req: Request, progressCallback?: (update: Response) => void) => AsyncGenerator<Response>)

type HandlerResult = Promise<Response> | Response | AsyncGenerator<Response>

let ready = false
let readyPromise: Promise<void> | null = null
// The current init generation. `close()` bumps it so an init still in flight
// does not mark readiness.
let generation = 0

function ensurePluginsRegistered(): void {
  if (getAllPlugins().length === 0 && !hasRpcServerProvider()) {
    throw new PluginsNotRegisteredError()
  }
}

function applyLoggerSettings(config: QvacConfig): void {
  if (config.loggerLevel !== undefined) setGlobalLogLevel(config.loggerLevel)
  if (config.loggerConsoleOutput !== undefined) {
    setGlobalConsoleOutput(config.loggerConsoleOutput)
  }
}

async function initializeConfig(): Promise<void> {
  // A host may have injected config already. Only resolve from disk when it hasn't
  // — a second `setConfig` would throw `ConfigAlreadySetError`.
  if (!isConfigSet()) {
    const config = await resolveConfig()
    if (config) {
      applyLoggerSettings(config)
      setConfig(config)
      logger.info('📦 Initializing QVAC config')
    }
  }
  // First-write-wins: an injected runtime context is preserved; this bare default
  // only applies to standalone Bare, where nothing was injected.
  const runtimeContext: RuntimeContext = {
    runtime: 'bare',
    platform: os.platform()
  }
  setRuntimeContext(runtimeContext)
}

const STORAGE_REMOVAL_WAIT_MS = 30_000

// Taken once the app name is known, so the app counts as running from its first request.
// While the app's storage is being removed, the engine waits rather than start without its lock.
async function takeRunFolder(gen: number): Promise<void> {
  const deadline = Date.now() + STORAGE_REMOVAL_WAIT_MS
  let retried = false
  let blocked: unknown
  for (;;) {
    // A close() has released the engine: taking a folder now would leak it.
    if (gen !== generation) {
      if (blocked !== undefined) throw blocked
      return
    }
    try {
      getRunDir()
      return
    } catch (error) {
      blocked = error
      if (!isAppStorageBeingRemoved()) {
        // A removal that ended since the attempt gets one more try.
        if (!retried) {
          retried = true
          continue
        }
        logger.warn('Could not take a run folder for this process', { error })
        return
      }
      if (Date.now() >= deadline) throw error
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
    }
  }
}

async function performReady(gen: number): Promise<void> {
  initialize()
  await initializeConfig()
  await takeRunFolder(gen)
  // A close() during the await released the engine: seeding must not start after it.
  if (gen === generation) startSeeding()
  warnUnprovidedDeadlineCapabilities(getConfig(), getAllPlugins(), logger)
  // Mark ready only while this generation is current — a `close()` during the
  // await bumps it past this now-superseded init.
  if (gen === generation) ready = true
}

async function ensureReady(requestType: string, allowWithoutPlugins = false): Promise<void> {
  if (!allowWithoutPlugins) ensurePluginsRegistered()
  if (ready) return
  const entered = generation
  // A single shared promise serializes concurrent first calls: `ready` only
  // flips after `initializeConfig` awaits, so overlapping callers must run
  // `setConfig` exactly once — a second run throws `ConfigAlreadySetError`.
  // Cleared on failure so a later call can retry (e.g. after plugins register),
  // unless a newer generation already replaced this promise.
  if (!readyPromise) {
    const gen = generation
    readyPromise = performReady(gen).catch((error) => {
      if (gen === generation) readyPromise = null
      throw error
    })
  }
  await readyPromise
  // A close() during startup ends the requests waiting on it: they hold no run
  // folder, and a storage removal may have started since.
  if (entered !== generation) throw new LifecycleOperationBlockedError(requestType, 'closed')
}

function getHandlerEntry(type: string): HandlerEntry {
  const entry = registry[type]
  if (!entry) throw new RPCNoHandlerError(type)
  return entry
}

/**
 * Fills a request that describes a load with device and schema config
 * defaults before the handler runs, matching the priority user config >
 * device defaults > schema defaults.
 *
 * `loadModel` and every `assessModelFit` candidate describe the same load, so
 * both are filled the same way: the fitter is asked about the settings a real
 * load resolves, and refuses one carrying no `device` at all. Every other
 * request type passes through untouched.
 */
function applyDeviceDefaults<T extends Request>(request: T): T {
  if (request.type === 'assessModelFit' && 'models' in request) {
    return applyCandidateDeviceDefaults(request)
  }
  if (request.type !== 'loadModel' || !('modelSrc' in request)) return request

  let canonicalType: CanonicalModelType
  try {
    canonicalType = normalizeModelType(request.modelType) as CanonicalModelType
  } catch {
    return request
  }

  const rawConfig = (request.modelConfig as Record<string, unknown>) ?? {}
  return { ...request, modelConfig: resolveModelConfig(canonicalType, rawConfig) }
}

function applyCandidateDeviceDefaults<T extends Request>(request: T): T {
  const models = (request as { models?: { modelType: string; modelConfig?: unknown }[] }).models
  if (models === undefined) return request

  return {
    ...request,
    models: models.map((load) => {
      let canonicalType: CanonicalModelType
      try {
        canonicalType = normalizeModelType(load.modelType) as CanonicalModelType
      } catch {
        return load
      }
      const rawConfig = (load.modelConfig as Record<string, unknown>) ?? {}
      return { ...load, modelConfig: resolveModelConfig(canonicalType, rawConfig) }
    })
  }
}

function splitProfilingMeta(request: Request): {
  request: Request
  profilingMeta: ProfilingRequestMeta | undefined
} {
  if (!(PROFILING_KEY in request)) return { request, profilingMeta: undefined }
  const { [PROFILING_KEY]: profilingMeta, ...rest } = request as Record<string, unknown>
  return { request: rest as Request, profilingMeta: profilingMeta as ProfilingRequestMeta }
}

/**
 * Validate a request against its schema and apply device + schema defaults
 * before dispatch. Every operation flows through here, so validation and
 * defaulting are guaranteed for the whole registry — there is no per-operation
 * step to forget. Per-call profiling meta is a field no request schema
 * declares, so it is taken off before the strict parse and put back after.
 *
 * `options.sessionId` and `options.deadline` are copied onto the request, as
 * the SDK transport does before a request reaches the worker, so an in-process
 * call made with them runs as that session and within that deadline.
 */
function prepareRequest<T extends Request>(input: T, options?: AbortableRPCOptions): Request {
  const { request: withoutProfiling, profilingMeta } = splitProfilingMeta(input)
  // Before the schema, which would only report an unrecognized key.
  if (input.type === 'loadModel' || input.type === 'downloadAsset') {
    assertNoSeedOption(withoutProfiling, input.type)
  }
  // The schema parse below rejects a field the request type does not declare.
  const request: Record<string, unknown> & Request = { ...withoutProfiling }
  // `openSession` and `closeSession` carry the id of the session they act on,
  // so the caller's session must not replace it.
  const actsOnSessionItself = request.type === 'openSession' || request.type === 'closeSession'
  if (options?.sessionId !== undefined && !actsOnSessionItself) {
    request.sessionId = options.sessionId
  }
  // Request types that register no work have nothing for a deadline to stop.
  const registersWork = !UNTRACKED_REQUEST_TYPES.has(request.type)
  if (options?.deadline !== undefined && registersWork) {
    request.deadline = options.deadline
  }
  let validated: Request
  try {
    // Resolving device defaults parses the model config, so a bad value fails here.
    validated = requestSchema.parse(applyDeviceDefaults(request))
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new RequestValidationFailedError(formatZodError(error))
    }
    throw error
  }
  attachRequestProfilingMeta(validated, profilingMeta)
  assertRequestSessionAllowed(validated)
  return validated
}

// A request runs as the session it names, or as the owner when it names none.
// The session handlers validate their own `sessionId`: open registers a new id
// and close removes one, so neither can require it to be open already. A
// session may not run the operations reserved for the owner, nor, when it was
// opened with a grant, an operation the grant does not cover.
function assertRequestSessionAllowed(request: Request): void {
  if (request.type === 'openSession' || request.type === 'closeSession') return
  assertWireSessionOpen(request)
  assertOwnerOperation(request)
  assertSessionGrant(request)
}

/**
 * The host aborts `signal` when the caller cancels this request over the
 * transport or the connection ends. The signal becomes the parent of the work
 * the request registers under its `requestId`, so the abort stops that work
 * whether it has begun or not. A request that registers work and came without
 * an id gets one here, so its handler registers under an id the binding knows.
 * Returns a function that removes the binding; call it once the request has
 * finished.
 */
function bindTransportSignal(request: Request, signal: AbortSignalLike | undefined): () => void {
  const tracked = request as { type: string; requestId?: string; sessionId?: string }
  if (!signal || UNTRACKED_REQUEST_TYPES.has(tracked.type)) return () => {}
  tracked.requestId ??= generateRandomRequestId()
  return getRequestRegistry().bindTransportSignal(tracked.requestId, tracked.sessionId, signal)
}

interface OpenDeadline {
  clock: DeadlineClock
  close: () => void
}

/**
 * Starts the deadlines the runtime configuration and the call set for this
 * request, and binds them to the request the handler is about to register.
 * `streaming` says the caller receives responses as they are produced, which
 * starts the idle deadline at admission. Returns `undefined` when nothing
 * bounds the request. Close the result once the request has finished.
 */
function openDeadline(request: Request, streaming: boolean): OpenDeadline | undefined {
  const resolved = resolveDeadline(request, getConfig())
  if (!resolved) return undefined
  const tracked = request as {
    requestId?: string
    sessionId?: string
    modelId?: string
  }
  tracked.requestId ??= generateRandomRequestId()
  const clock = new DeadlineClock(
    resolved.limits,
    { requestId: tracked.requestId, capability: resolved.capability, modelId: tracked.modelId },
    { idleFromAdmission: streaming }
  )
  const unbind = getRequestRegistry().bindDeadline(tracked.requestId, tracked.sessionId, clock)
  clock.start()
  return {
    clock,
    close: () => {
      unbind()
      clock.close()
    }
  }
}

/**
 * The handler's result, or the deadline's error at the moment the deadline
 * passes. The handler is not waited for after that: it was aborted and its
 * result, if one arrives, is dropped.
 */
async function replyWithinDeadline<T>(
  work: Promise<T>,
  clock: DeadlineClock | undefined
): Promise<T> {
  if (!clock) return work
  try {
    return await clock.within(work)
  } catch (error) {
    throw clock.error ?? error
  }
}

/**
 * The handler's responses, ending with the deadline's error at the moment a
 * deadline passes. Each response restarts the idle deadline.
 */
async function* streamWithinDeadline<T>(
  source: AsyncGenerator<T>,
  clock: DeadlineClock | undefined
): AsyncGenerator<T> {
  if (!clock) {
    yield* source
    return
  }
  let expired = false
  try {
    while (true) {
      const result = await clock.within(source.next())
      if (result.done) return
      clock.touch()
      yield result.value
    }
  } catch (error) {
    if (clock.error === undefined) throw error
    expired = true
    throw clock.error
  } finally {
    const closing = source.return(undefined)
    if (expired) {
      // return() queues behind the pending next(); waiting would hold the error back.
      void closing.catch(() => {})
    } else {
      await closing
    }
  }
}

/**
 * The caller's input, with the idle deadline stopped for as long as the handler
 * waits for the next chunk. A caller that pauses between chunks is not a stall.
 *
 * A handler that asks for its next chunk before it has finished the one
 * before, as whisper streaming and sentence-accumulating text-to-speech do, is
 * waiting for nearly the whole time its input is open. The idle deadline
 * detects no stall in such a handler until the input ends; its run deadline
 * does.
 */
async function* inputWithinDeadline(
  input: AsyncIterable<Buffer>,
  clock: DeadlineClock
): AsyncGenerator<Buffer> {
  const chunks = input[Symbol.asyncIterator]()
  try {
    while (true) {
      clock.awaitInput()
      let next: IteratorResult<Buffer>
      try {
        next = await chunks.next()
      } finally {
        clock.inputArrived()
      }
      if (next.done) return
      yield next.value
    }
  } finally {
    await chunks.return?.()
  }
}

function invokeHandler(request: Request, handler: HandlerEntry['handler']): HandlerResult {
  const directHandler = handler as Handler
  return directHandler(request)
}

function invokeStreamHandler(
  request: Request,
  entry: HandlerEntry,
  handler: HandlerEntry['handler'],
  context: StreamHandlerContext
): HandlerResult {
  if (!entry.endsOnAbort) return invokeHandler(request, handler)
  return (handler as StreamHandler)(request, context)
}

function isAsyncGenerator(result: HandlerResult): result is AsyncGenerator<Response> {
  return typeof result === 'object' && result !== null && Symbol.asyncIterator in result
}

/**
 * Bridge a progress-callback handler (which returns a single final response and
 * pushes interim updates through a callback) into an async generator.
 */
async function* streamWithProgress(
  request: Request,
  handler: HandlerEntry['handler']
): AsyncGenerator<Response> {
  const queue: Response[] = []
  const errors: Error[] = []
  let done = false

  function progressCallback(update: Response) {
    queue.push(update)
  }

  const directHandler = handler as Handler
  Promise.resolve(directHandler(request, progressCallback) as Promise<Response> | Response)
    .then((final) => {
      queue.push(final)
      done = true
    })
    .catch((error: Error) => {
      errors.push(error)
      done = true
    })

  while (!done || queue.length > 0) {
    if (queue.length > 0) {
      yield queue.shift()!
    } else {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
  }

  const handlerError = errors[0]
  if (handlerError) throw handlerError
}

/** `options.signal` aborting cancels the request; see `bindTransportSignal`. */
export async function send<T extends Request>(
  request: T,
  options?: AbortableRPCOptions
): Promise<Response> {
  await ensureReady(
    request.type,
    request.type === 'startRpcServer' ||
      request.type === 'stopRpcServer' ||
      request.type === 'discoverRpcServers' ||
      request.type === 'getRuntimeCapabilities' ||
      request.type === 'getReadiness' ||
      (request.type === 'cancel' && request.operation === 'request')
  )
  assertLifecycleAllowed(request)

  const processed = prepareRequest(request, options)
  const entry = getHandlerEntry(processed.type)
  const handler = selectHandler(entry)

  const unbindTransportSignal = bindTransportSignal(processed, options?.signal)
  const deadline = openDeadline(processed, false)
  try {
    // Plugin capabilities profile themselves inside plugin dispatch. Everything
    // else is timed here so the `profiler` covers every operation. Profiling is
    // a no-op unless enabled.
    const work = entry.pluginOp
      ? Promise.resolve(invokeHandler(processed, handler) as Promise<Response> | Response)
      : profileReplyHandler(
          { op: processed.type, request: processed },
          () => invokeHandler(processed, handler) as Promise<Response>
        )
    return await replyWithinDeadline(work, deadline?.clock)
  } finally {
    unbindTransportSignal()
    deadline?.close()
  }
}

/**
 * `options.signal` aborting cancels the request (see `bindTransportSignal`)
 * and ends the stream of a handler with `endsOnAbort`, which registers no
 * request.
 */
export async function* stream<T extends Request>(
  request: T,
  options?: AbortableRPCOptions
): AsyncGenerator<Response> {
  await ensureReady(request.type, request.type === 'watchReadiness')
  assertLifecycleAllowed(request)

  const processed = prepareRequest(request, options)
  const entry = getHandlerEntry(processed.type)
  const handler = selectHandler(entry)
  const signal = entry.endsOnAbort ? options?.signal : undefined
  if (signal?.aborted) return
  const context: StreamHandlerContext = signal ? { signal } : {}
  const unbindTransportSignal = bindTransportSignal(processed, options?.signal)
  const deadline = openDeadline(processed, true)

  async function* run(): AsyncGenerator<Response> {
    if (handlerSupportsProgress(entry, processed)) {
      yield* streamWithProgress(processed, handler)
      return
    }
    const result = invokeStreamHandler(processed, entry, handler, context)
    if (isAsyncGenerator(result)) {
      yield* result
    } else {
      yield await result
    }
  }

  try {
    // See `send`: plugin capabilities are timed elsewhere.
    const responses = entry.pluginOp
      ? run()
      : profileStreamHandler({ op: processed.type, request: processed }, run)
    yield* streamWithinDeadline(responses, deadline?.clock)
  } finally {
    unbindTransportSignal()
    deadline?.close()
  }
}

export interface DuplexWritable {
  write(chunk: Uint8Array): void
  end(): void
  destroy(): void
}

export interface DuplexReadable extends AsyncIterable<Buffer | string> {
  destroy(): void
}

export interface DuplexSession {
  requestStream: DuplexWritable
  responseStream: DuplexReadable
}

/** `options.signal` aborting cancels the request; see `bindTransportSignal`. */
export async function duplex<T extends Request>(
  request: T,
  options?: AbortableRPCOptions
): Promise<DuplexSession> {
  await ensureReady(request.type)
  assertLifecycleAllowed(request)

  const processed = prepareRequest(request, options)
  const entry = registry[processed.type]
  if (!entry || entry.type !== 'duplex') {
    throw new RPCNoHandlerError(processed.type)
  }

  const inputStream = new PassThrough()
  const outputStream = new PassThrough()

  const duplexHandler = entry.handler as (
    req: Request,
    input: AsyncIterable<Buffer>
  ) => AsyncGenerator<Response>

  const unbindTransportSignal = bindTransportSignal(processed, options?.signal)
  const deadline = openDeadline(processed, true)
  // `completionOrchestrate` reads tool results ahead of its model turns and
  // registers each wait for one on its own, so only a plugin's input is wrapped.
  const callerInput = inputStream as unknown as AsyncIterable<Buffer>
  const handlerInput =
    deadline && entry.pluginOp ? inputWithinDeadline(callerInput, deadline.clock) : callerInput
  void (async () => {
    try {
      const responses = streamWithinDeadline(
        duplexHandler(processed, handlerInput),
        deadline?.clock
      )
      for await (const response of responses) {
        outputStream.write(JSON.stringify(response) + '\n', 'utf-8')
      }
    } catch (error) {
      inputStream.destroy()
      outputStream.write(JSON.stringify(createErrorResponse(error)) + '\n', 'utf-8')
    } finally {
      unbindTransportSignal()
      deadline?.close()
      outputStream.end()
    }
  })()

  return {
    requestStream: inputStream,
    responseStream: outputStream as unknown as DuplexReadable
  }
}

export async function close(options?: CloseOptions): Promise<void> {
  // Bump the generation so an in-flight `performReady` does not mark readiness;
  // the next send re-initializes.
  generation++
  ready = false
  readyPromise = null
  await closeEngine(options)
}

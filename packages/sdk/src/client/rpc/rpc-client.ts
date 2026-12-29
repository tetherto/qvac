import type RPC from 'bare-rpc'
import {
  requestSchema,
  responseSchema,
  UNTRACKED_REQUEST_TYPES,
  PROFILING_TRAILER_KEY,
  nowMs,
  shouldProfile,
  shouldIncludeServerBreakdown,
  shouldIncludeResourceGauges,
  generateId as createProfileId,
  createProfilingMeta,
  createProfilingDisabledMeta,
  injectProfilingMetaIntoObject,
  extractProfilingMeta,
  stripProfilingMeta,
  recordFailure,
  untilAborted,
  EndpointConnectionLostError,
  isSessionHandleEnded,
  type AbortSignalLike,
  type AbortableRPCOptions,
  type Request,
  type Response,
  type RPCOptions
} from '@qvac/inference/surface'
import { reconstructError } from './rpc-error'
import { withTimeout, withTimeoutStream, OperationTimeoutError } from '@/utils/withTimeout'
import { getClientLogger, summarizeRequest } from '@/logging'
import {
  getRPC,
  close as closeRPC,
  createDuplexSession,
  getWorkerLifeSignal,
  notifyChannelClosed,
  mountBrowserFile as mountBrowserFileRPC,
  mountBrowserFiles as mountBrowserFilesRPC,
  releaseBrowserMounts,
  isConnectionRetired
} from '#rpc'
import {
  WorkerCrashedError,
  WorkerShutdownError,
  RequestValidationFailedError
} from '@/utils/errors-client'
import {
  assertOwnerModelUsable,
  assertSessionUsable,
  awaitSessionUsable,
  endAllSessions,
  OWNER_HANDLE_ID,
  sessionOf,
  sessionsToRestore,
  type SessionConnection,
  type SessionRecord
} from '@/client/session-registry'
import {
  assertModelRecovered,
  awaitRecovered,
  isRecovering,
  onRecoveryGivenUp,
  onWorkerLost as recoverWorker,
  setRecoveryTransport,
  stopRecovery,
  trackRequest,
  unloadWithoutWorker,
  withCurrentIds
} from '@/client/recovery'
import { formatZodError } from '@/utils/zod-error'
import { z } from 'zod'
import {
  createClientTimings,
  createClientStreamTimings,
  recordClientEvents,
  recordClientStreamEvents,
  cacheConnectionTime,
  flushConnectionTime,
  resetConnectionTracking
} from './profiling'
import type { BrowserFiles } from '@/client/rpc/browser-files'

const logger = getClientLogger()

let rpcInstance: Promise<RPC> | null = null
let closePromise: Promise<void> | null = null
let commandCounter = 0
let firstConnectionPending = true

function openRequest(rpc: RPC) {
  // The transport knows when a close retired the connection, even one this
  // wrapper has not seen yet, such as a worker that became ready as close began.
  if (isConnectionRetired(rpc)) throw new WorkerShutdownError()
  return rpc.request(getNextCommandId())
}

function getNextCommandId() {
  commandCounter = (commandCounter + 1) % Number.MAX_SAFE_INTEGER
  return commandCounter
}

// On a failed request parse, re-validate against the single `requestSchema`
// member that owns the request's `type` so the error names the actual field
// rather than reporting a generic union failure. `loadModel` (a nested union
// with no top-level `type` literal) is already validated field-level in
// `client/api/load-model.ts`, so it falls back to the union error here.
interface RequestMemberIntrospect {
  shape?: { type?: { value?: unknown } }
  options?: RequestMemberIntrospect[]
}

function memberDiscriminator(option: RequestMemberIntrospect): string | undefined {
  const direct = option.shape?.type?.value
  if (typeof direct === 'string') return direct
  const nested = option.options?.[0]?.shape?.type?.value
  return typeof nested === 'string' ? nested : undefined
}

function pinpointRequestError(request: unknown, fallback: z.ZodError): z.ZodError {
  const type = (request as { type?: unknown } | null)?.type
  if (typeof type !== 'string') return fallback
  for (const option of requestSchema.options) {
    if (memberDiscriminator(option as RequestMemberIntrospect) !== type) continue
    const result = (option as z.ZodType).safeParse(request)
    if (result.success) return fallback
    // A method can itself accept several input shapes. Preserve field errors
    // shared by every shape, such as an invalid modelId on either embed arm.
    const union = result.error.issues.find(
      (issue) => issue.code === 'invalid_union' && issue.path.length === 0
    )
    if (union?.code === 'invalid_union' && union.errors.length > 0) {
      const shared = union.errors[0]!.filter((issue) =>
        union.errors.every((branch) =>
          branch.some(
            (other) =>
              other.code === issue.code &&
              other.message === issue.message &&
              JSON.stringify(other.path) === JSON.stringify(issue.path)
          )
        )
      )
      if (shared.length > 0) return new z.ZodError(shared)
    }
    return result.error
  }
  return fallback
}

function parseRequest<T extends Request>(request: T): Request {
  try {
    return requestSchema.parse(request)
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new RequestValidationFailedError(formatZodError(pinpointRequestError(request, error)))
    }
    throw error
  }
}

// Race in-flight reply/stream pulls against the worker-life signal —
// bare-rpc's `_onerror`/`_onclose` reject a pending reply or destroy a
// stream with its own generic `RPCError` (e.g. `CHANNEL_CLOSED`) as soon
// as the channel dies, which can beat the SDK's own crash detection
// (driven by the worker IPC's `'close'` event). Since `req.reply()` and
// response streams never reject with an application-level error — those
// always arrive as a resolved payload handled by `checkAndThrowError` —
// any rejection reaching these helpers other than our own `withTimeout`
// is transport failure. Under our IPC transport a channel close always
// means the worker is gone, so remapping it to the life signal's reason
// (or a generic crash if the signal hasn't fired yet) is safe.
//
// When we win that race, the life signal hasn't aborted yet, so nothing
// has invalidated the cached RPC connection — the next call would reuse
// the same dead channel and fail again. `notifyChannelClosed()` tears it
// down eagerly instead of waiting on the `'close'` event; it's a no-op
// once the signal is already aborted, so this is safe to call every time.

function lifeSignalAbortError(signal: AbortSignal): Error {
  if (!signal.aborted) notifyChannelClosed()
  if (signal.reason instanceof Error) return signal.reason
  return new WorkerCrashedError(null, null)
}

async function awaitWithLifeSignal<T>(p: Promise<T>): Promise<T> {
  // Null on Bare-direct and before the worker starts.
  const lifeSignal = getWorkerLifeSignal()
  if (!lifeSignal) return p
  if (lifeSignal.aborted) {
    // `p` (e.g. `req.reply()`) may already be rejected, since bare-rpc rejects
    // once its channel is closed. It is discarded in favour of the life
    // signal's classification, so it gets a handler or its rejection surfaces
    // as an unhandled rejection.
    p.catch(() => {})
    throw lifeSignalAbortError(lifeSignal)
  }
  return await new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      lifeSignal.removeEventListener('abort', onAbort)
      reject(lifeSignalAbortError(lifeSignal))
    }
    lifeSignal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (value) => {
        if (settled) return
        settled = true
        lifeSignal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err: unknown) => {
        if (settled) return
        settled = true
        lifeSignal.removeEventListener('abort', onAbort)
        reject(err instanceof OperationTimeoutError ? err : lifeSignalAbortError(lifeSignal))
      }
    )
  })
}

async function* iterateWithLifeSignal<T>(
  source: AsyncGenerator<T>,
  // Null on Bare-direct and before the worker starts.
  lifeSignal: AbortSignal | null = getWorkerLifeSignal()
): AsyncGenerator<T> {
  if (!lifeSignal) {
    yield* source
    return
  }
  try {
    while (true) {
      // Checked on every pull: a close while the caller held a chunk has
      // already fired the abort, and a terminated worker sends no end.
      if (lifeSignal.aborted) throw lifeSignalAbortError(lifeSignal)
      const nextP = source.next()
      const result = await new Promise<IteratorResult<T>>((resolve, reject) => {
        let settled = false
        const onAbort = () => {
          if (settled) return
          settled = true
          lifeSignal.removeEventListener('abort', onAbort)
          reject(lifeSignalAbortError(lifeSignal))
        }
        lifeSignal.addEventListener('abort', onAbort, { once: true })
        nextP.then(
          (value) => {
            if (settled) return
            settled = true
            lifeSignal.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (err: unknown) => {
            if (settled) return
            settled = true
            lifeSignal.removeEventListener('abort', onAbort)
            reject(err instanceof OperationTimeoutError ? err : lifeSignalAbortError(lifeSignal))
          }
        )
      })
      if (result.done) return
      yield result.value
    }
  } finally {
    // Fire-and-forget cleanup. If the source is suspended on a never-
    // settling read (worker dead), `.return()` propagates an abrupt
    // completion through the for-await chain so inner streams get
    // destroyed. The `.catch` swallows the case where the underlying
    // stream cannot honour `.return()` cleanly.
    void source.return?.(undefined).catch(() => {})
  }
}

// A session from `connectSession()` talks to a runtime that another process
// owns. Its connection, not this process's worker, decides whether a failed
// transport is final. The session ends only when its socket errors or closes:
// bare-rpc fails the requests in flight from the socket's `error` or `close`
// listener, the session's own listener for the same event ends the record,
// and both run before any rejection reaches this code. A rejection on a
// session that has not ended is local to its request, such as a response
// stream the caller destroyed.

function connectedSession(options: RPCOptions | undefined): SessionRecord | undefined {
  const record = sessionOf(options)
  return record?.connection ? record : undefined
}

function connectionLost(record: SessionRecord, cause: unknown): unknown {
  if (cause instanceof OperationTimeoutError || cause instanceof EndpointConnectionLostError) {
    return cause
  }
  if (!isSessionHandleEnded(record)) return cause
  return new EndpointConnectionLostError(record.sessionId, cause)
}

// bare-rpc destroys an open response stream when the socket closes, but on a
// Node socket the destroy waits for a write that never completes, so a read
// pending on the stream would never settle. Each read is raced against the
// loss of the connection instead. The loss listener of a read is removed when
// the read settles, so a long stream holds one at a time.
function readOrLoss<T>(
  source: AsyncGenerator<T>,
  record: SessionRecord,
  connection: SessionConnection
): Promise<IteratorResult<T>> {
  let removeListener = () => {}
  return new Promise<IteratorResult<T>>((resolve, reject) => {
    removeListener = connection.onLost(() =>
      reject(new EndpointConnectionLostError(record.sessionId))
    )
    source.next().then(resolve, reject)
  }).finally(() => removeListener())
}

async function* iterateConnection<T>(
  source: AsyncGenerator<T>,
  record: SessionRecord,
  connection: SessionConnection
): AsyncGenerator<T> {
  let reading = false
  try {
    while (true) {
      reading = true
      let result: IteratorResult<T>
      try {
        result = await readOrLoss(source, record, connection)
      } catch (error) {
        throw connectionLost(record, error)
      }
      reading = false
      if (result.done) return
      yield result.value
    }
  } finally {
    // A `return()` queues behind a read that never settles.
    if (reading) void source.return(undefined).catch(() => {})
    else await source.return(undefined)
  }
}

async function awaitTransport<T>(p: Promise<T>, options: RPCOptions | undefined): Promise<T> {
  const record = connectedSession(options)
  if (!record) return awaitWithLifeSignal(p)
  try {
    return await p
  } catch (error) {
    throw connectionLost(record, error)
  }
}

async function* iterateTransport<T>(
  source: AsyncGenerator<T>,
  options: RPCOptions | undefined,
  lifeSignal: AbortSignal | null = getWorkerLifeSignal()
): AsyncGenerator<T> {
  const record = connectedSession(options)
  if (!record?.connection) {
    yield* iterateWithLifeSignal(source, lifeSignal)
    return
  }
  yield* iterateConnection(source, record, record.connection)
}

/** The two streams of a duplex request over a connection to another process's runtime. */
function connectionDuplex(rpc: RPC, payload: string, commandId: number) {
  const req = rpc.request(commandId)
  const requestStream = req.createRequestStream()
  const responseStream = req.createResponseStream({ encoding: 'utf-8' })
  // As the worker hosts do: an error of the request stream reaches the consumer
  // through the response stream instead of being thrown uncaught.
  requestStream.on('error', (error: unknown) => responseStream.destroy(error as Error))
  requestStream.write(payload, 'utf-8')
  return { requestStream, responseStream }
}

/** A reply that times out cancels the request, so the worker stops its work too. */
async function replyWithin(
  req: RPC.OutgoingRequest,
  timeout?: number
): Promise<Buffer | string | null> {
  try {
    return await withTimeout(req.reply('utf-8'), timeout)
  } catch (error) {
    if (error instanceof OperationTimeoutError) req.cancel(error)
    throw error
  }
}

// Destroying the response stream before the reply ends cancels the request,
// and the worker cancels its work. Registered before `untilAborted`, so the
// destroyed stream's late rejection is dropped there instead of reaching
// `iterateWithLifeSignal` as a worker crash.
function destroyOnAbort(responseStream: { destroy(): void }, signal?: AbortSignalLike): () => void {
  if (!signal) return () => {}
  const onAbort = () => responseStream.destroy()
  if (signal.aborted) {
    onAbort()
    return () => {}
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

function checkAndThrowError(response: Response): void {
  if (response.type === 'error') {
    // Use the typed-error reconstructor map in `rpc-error.ts` so the
    // original class (e.g. `RequestRejectedByPolicyError`) survives
    // the RPC boundary intact and `err instanceof <Class>` works in
    // consumer `catch` blocks. Unknown error names fall back to a
    // plain `RPCError` wrapper inside `reconstructError`.
    throw reconstructError(response)
  }
}

interface RPCResult {
  rpc: RPC
  connectionMs?: number
}

function invalidateRPCInstance(): void {
  rpcInstance = null
  firstConnectionPending = true
  resetConnectionTracking()
}

// The worker died under the sessions. Unless recovery restores them on a new
// worker, every handle this process opened is now invalid, and later calls on
// them fail locally.
function onWorkerLost(this: AbortSignal | void): void {
  invalidateRPCInstance()
  const reason: unknown = this?.reason
  // A planned close has stopped the recovery and ended the sessions itself.
  if (reason instanceof WorkerShutdownError) return endAllSessions('crashed')
  if (!recoverWorker(reason, sessionsToRestore())) endAllSessions('crashed')
}

setRecoveryTransport({
  connect: getRPCInstance,
  send: async (request) => sendBase(request, (await getRPCInstance()).rpc)
})
onRecoveryGivenUp(() => endAllSessions('crashed'))

/**
 * While the worker's state is being restored, a call waits for the part it
 * needs, within its own timeout.
 */
async function untilRecovered(request: Request, options: AbortableRPCOptions | undefined) {
  const waiting = withTimeout(awaitRecovered(request), options?.timeout)
  const signal = options?.signal
  if (!signal) return waiting
  let onAbort = () => {}
  const aborted = new Promise<void>((resolve) => {
    onAbort = resolve
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([waiting, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * A request made through a session handle carries the session id. The call
 * waits for the session's `openSession` round trip, so a handle is usable the
 * moment `openSession()` returns, and is refused locally once the session is
 * closed or lost. The handle's id replaces any id the request carries, so a
 * caller cannot send a request as another session; only the session methods
 * themselves (`openSession`, `closeSession`) name the session they act on.
 *
 * An owner request is refused the same way when it names a model the owner
 * loaded on a runtime that has since stopped.
 *
 * An owner request is stamped without a promise: it must claim the worker
 * start in the tick it is made, so a `close()` called right after it sees
 * that start and shuts it down.
 */
function stampSession<T extends Request>(request: T, options?: RPCOptions): T | Promise<T> {
  const sessionId = options?.sessionId
  const target = request as { modelId?: string | undefined }
  if (sessionId === undefined) {
    if (isRecovering()) return stampRecoveredRequest(request, options)
    assertOwnerModelUsable(request)
    assertModelRecovered(request, OWNER_HANDLE_ID)
    return request
  }
  return stampSessionRequest(request, sessionId, options, target)
}

async function stampRecoveredRequest<T extends Request>(
  request: T,
  options: RPCOptions | undefined
): Promise<T> {
  await untilRecovered(request, options)
  assertOwnerModelUsable(request)
  assertModelRecovered(request, OWNER_HANDLE_ID)
  return request
}

async function stampSessionRequest<T extends Request>(
  request: T,
  sessionId: string,
  options: RPCOptions | undefined,
  target: { modelId?: string | undefined }
): Promise<T> {
  // A bare `sessionId` with no handle behind it has no local state; the
  // worker decides whether that session is open.
  const record = sessionOf(options)
  if (record) await awaitSessionUsable(record, target)
  if (!record?.connection) {
    if (isRecovering()) await untilRecovered(request, options)
    assertModelRecovered(request, sessionId)
  }
  if (request.type === 'openSession' || request.type === 'closeSession') return request
  return { ...request, sessionId }
}

/**
 * `rpcOptions.deadline` travels on the request body, where the worker reads it
 * and enforces it. Request types that register no work take no deadline.
 */
function stampDeadline<T extends Request>(request: T, options?: RPCOptions): T {
  const deadline = options?.deadline
  if (deadline === undefined || UNTRACKED_REQUEST_TYPES.has(request.type)) return request
  return { ...request, deadline }
}

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return value instanceof Promise
}

/**
 * The owner's `close()` can end a session while its request waits for the
 * stamp. Each call checks again right before acquiring the connection, with
 * no await in between, so such a call fails locally instead of starting a
 * worker that never opened the session.
 */
function assertStampedSessionUsable(request: Request, options: RPCOptions | undefined): void {
  const record = sessionOf(options)
  if (record) assertSessionUsable(record, request as { modelId?: string | undefined })
}

async function getRPCInstance(): Promise<RPCResult> {
  if (rpcInstance) return { rpc: await rpcInstance }

  const connectionStart = firstConnectionPending ? nowMs() : null
  const connecting = getRPC()
  rpcInstance = connecting
  let rpc: RPC
  try {
    rpc = await connecting
  } catch (error) {
    // A failed start is not cached, so the next call starts a new worker.
    if (rpcInstance === connecting) rpcInstance = null
    throw error
  }

  // Drop the cache on worker death so the next call respawns and
  // records connectionMs again as a "first" connection.
  const lifeSignal = getWorkerLifeSignal()
  if (lifeSignal?.aborted) {
    onWorkerLost.call(lifeSignal)
  } else if (lifeSignal) {
    lifeSignal.addEventListener('abort', onWorkerLost, {
      once: true
    })
  }

  if (connectionStart !== null && firstConnectionPending) {
    firstConnectionPending = false
    return { rpc, connectionMs: nowMs() - connectionStart }
  }

  return { rpc }
}

interface PreparedRPCContext {
  rpc: RPC
  profilingEnabled: boolean
  signalDisable: boolean
}

async function prepareRPCContext(
  requestType: Request['type'],
  perCallProfiling: RPCOptions['profiling'] | undefined,
  rpc?: RPC
): Promise<PreparedRPCContext> {
  const rpcResult = rpc ? { rpc } : await getRPCInstance()
  const profilingEnabled = shouldProfile(requestType, perCallProfiling)
  const signalDisable = perCallProfiling?.enabled === false

  if (rpcResult.connectionMs !== undefined) {
    cacheConnectionTime(rpcResult.connectionMs)
  }
  if (profilingEnabled) {
    flushConnectionTime()
  }

  return { rpc: rpcResult.rpc, profilingEnabled, signalDisable }
}

export async function send<T extends Request>(
  input: T,
  options?: RPCOptions,
  rpc?: RPC
): Promise<Response> {
  if (rpc || connectedSession(options)) return sendRequest(input, options, rpc)
  const local = unloadWithoutWorker(input, options, sessionOf(options) ?? 'owner')
  if (local) return local
  return sendRequest(input, options)
}

async function sendRequest<T extends Request>(
  input: T,
  options?: RPCOptions,
  rpc?: RPC
): Promise<Response> {
  const stamped = stampSession(stampDeadline(input, options), options)
  const request = isPromise(stamped) ? await stamped : stamped
  assertStampedSessionUsable(request, options)
  const ctx = await prepareRPCContext(
    request.type,
    options?.profiling,
    rpc ?? connectedSession(options)?.connection?.rpc
  )

  const ended = connectedSession(options) ? () => {} : trackRequest(request)
  try {
    const current = withCurrentIds(request)
    const response = ctx.profilingEnabled
      ? await sendProfiled(current, ctx.rpc, options)
      : await sendBase(current, ctx.rpc, options, ctx.signalDisable)
    ended(response)
    return response
  } finally {
    ended()
  }
}

async function sendBase<T extends Request>(
  request: T,
  rpc: RPC,
  options?: RPCOptions,
  signalDisable: boolean = false
): Promise<Response> {
  const parsedRequest = parseRequest(request)
  const req = openRequest(rpc)
  logger.debug('RPC Client sending:', summarizeRequest(request))
  const payloadObj = signalDisable
    ? injectProfilingMetaIntoObject(parsedRequest, createProfilingDisabledMeta())
    : parsedRequest
  const payload = JSON.stringify(payloadObj)
  req.send(payload, 'utf-8')

  const response = await awaitTransport(replyWithin(req, options?.timeout), options)

  const resPayload = responseSchema.parse(JSON.parse(response?.toString() || '{}'))
  logger.debug('ResPayload', { type: resPayload.type })

  checkAndThrowError(resPayload)

  return resPayload
}

async function sendProfiled<T extends Request>(
  request: T,
  rpc: RPC,
  options?: RPCOptions
): Promise<Response> {
  const requestType = request.type
  const profileId = createProfileId()
  const includeServer = shouldIncludeServerBreakdown(options?.profiling)
  const includeResources = shouldIncludeResourceGauges(options?.profiling)
  const timings = createClientTimings(profileId, requestType)

  try {
    const zodStart = nowMs()
    const parsedRequest = parseRequest(request)
    timings.requestZodValidationMs = nowMs() - zodStart

    const req = openRequest(rpc)
    logger.debug('RPC Client sending:', summarizeRequest(request))

    const profilingMeta = createProfilingMeta(profileId, includeServer, includeResources)
    const requestWithMeta = injectProfilingMetaIntoObject(parsedRequest, profilingMeta)

    const stringifyStart = nowMs()
    const payload = JSON.stringify(requestWithMeta)
    timings.requestStringifyMs = nowMs() - stringifyStart

    timings.sendStart = nowMs()
    req.send(payload, 'utf-8')

    const response = await awaitTransport(replyWithin(req, options?.timeout), options)
    timings.firstResponseAt = nowMs()

    const parseStart = nowMs()
    const rawParsed = JSON.parse(response?.toString() || '{}') as Record<string, unknown>
    timings.responseJsonParseMs = nowMs() - parseStart

    const responseMeta = extractProfilingMeta(rawParsed)
    const cleanPayload = stripProfilingMeta(rawParsed)

    const zodValidateStart = nowMs()
    const resPayload = responseSchema.parse(cleanPayload)
    timings.responseZodValidationMs = nowMs() - zodValidateStart

    timings.requestEnd = nowMs()

    logger.debug('ResPayload', { type: resPayload.type })

    recordClientEvents(timings, responseMeta)
    checkAndThrowError(resPayload)

    return resPayload
  } catch (error) {
    if (timings.requestEnd === undefined) {
      const base = {
        ts: nowMs(),
        op: timings.requestType,
        kind: 'rpc' as const,
        profileId: timings.profileId
      }
      recordFailure(base, timings.requestStart, error)
    }
    throw error
  }
}

/** `options.signal` ends the stream and cancels the request on the worker. */
export async function* stream<T extends Request>(
  input: T,
  options: AbortableRPCOptions = {},
  rpc?: RPC
): AsyncGenerator<Response> {
  if (options.signal?.aborted) return
  const stamped = stampSession(stampDeadline(input, options), options)
  const request = isPromise(stamped) ? await stamped : stamped
  assertStampedSessionUsable(request, options)
  const ctx = await prepareRPCContext(
    request.type,
    options?.profiling,
    rpc ?? connectedSession(options)?.connection?.rpc
  )
  if (options.signal?.aborted) return

  const ended = connectedSession(options) ? () => {} : trackRequest(request)
  let last: Response | undefined
  try {
    const responses = ctx.profilingEnabled
      ? streamProfiled(request, ctx.rpc, options)
      : streamBase(request, ctx.rpc, options, ctx.signalDisable)
    for await (const response of responses) {
      last = response
      yield response
    }
    if (!options.signal?.aborted) ended(last)
  } finally {
    ended()
  }
}

async function* streamBase<T extends Request>(
  request: T,
  rpc: RPC,
  options: AbortableRPCOptions = {},
  signalDisable: boolean = false
): AsyncGenerator<Response> {
  const parsedRequest = parseRequest(request)
  const req = openRequest(rpc)
  logger.debug('RPC Client streaming:', summarizeRequest(request))
  const payloadObj = signalDisable
    ? injectProfilingMetaIntoObject(parsedRequest, createProfilingDisabledMeta())
    : parsedRequest
  req.send(JSON.stringify(payloadObj), 'utf-8')

  const responseStream = req.createResponseStream({ encoding: 'utf-8' })
  const stopDestroyOnAbort = destroyOnAbort(responseStream, options.signal)
  let buffer = ''

  async function* processStream(): AsyncGenerator<Buffer> {
    for await (const chunk of responseStream as AsyncIterable<Buffer>) {
      yield chunk
    }
  }

  const streamWithTimeout = withTimeoutStream(processStream(), options?.timeout)

  try {
    for await (const chunk of iterateTransport(
      untilAborted(streamWithTimeout, options.signal),
      options
    )) {
      buffer += chunk.toString()

      // Process complete lines (newline-delimited JSON)
      const lines = buffer.split('\n')
      buffer = lines.pop() || '' // Keep incomplete line in buffer

      for (const line of lines) {
        // Aborted mid-chunk.
        if (options.signal?.aborted) return
        if (line.trim()) {
          const response = responseSchema.parse(JSON.parse(line))

          checkAndThrowError(response)

          yield response
        }
      }
    }
  } finally {
    stopDestroyOnAbort()
    responseStream.destroy()
  }
}

async function* streamProfiled<T extends Request>(
  request: T,
  rpc: RPC,
  options: AbortableRPCOptions = {}
): AsyncGenerator<Response> {
  const requestType = request.type
  const profileId = createProfileId()
  const includeServer = shouldIncludeServerBreakdown(options?.profiling)
  const includeResources = shouldIncludeResourceGauges(options?.profiling)
  const timings = createClientStreamTimings(profileId, requestType)
  let profilingMeta: ReturnType<typeof extractProfilingMeta> = undefined
  let stopDestroyOnAbort = () => {}
  let responseStream: RPC.IncomingStream | undefined

  try {
    const zodStart = nowMs()
    const parsedRequest = parseRequest(request)
    timings.requestZodValidationMs = nowMs() - zodStart

    const req = openRequest(rpc)
    logger.debug('RPC Client streaming:', summarizeRequest(request))

    const requestMeta = createProfilingMeta(profileId, includeServer, includeResources)
    const requestWithMeta = injectProfilingMetaIntoObject(parsedRequest, requestMeta)

    const stringifyStart = nowMs()
    const payload = JSON.stringify(requestWithMeta)
    timings.requestStringifyMs = nowMs() - stringifyStart

    timings.sendStart = nowMs()
    req.send(payload, 'utf-8')

    responseStream = req.createResponseStream({ encoding: 'utf-8' })
    stopDestroyOnAbort = destroyOnAbort(responseStream, options.signal)
    let buffer = ''

    async function* processStream(): AsyncGenerator<Buffer> {
      for await (const chunk of responseStream as AsyncIterable<Buffer>) {
        yield chunk
      }
    }

    const streamWithTimeout = withTimeoutStream(processStream(), options?.timeout)

    for await (const chunk of iterateTransport(
      untilAborted(streamWithTimeout, options.signal),
      options
    )) {
      const chunkTime = nowMs()
      if (timings.firstChunkAt === undefined) {
        timings.firstChunkAt = chunkTime
      }
      timings.lastChunkAt = chunkTime

      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        // Aborted mid-chunk.
        if (options.signal?.aborted) return
        if (line.trim()) {
          const rawParsed = JSON.parse(line) as Record<string, unknown>

          const chunkMeta = extractProfilingMeta(rawParsed)
          if (chunkMeta) {
            profilingMeta = chunkMeta
          }

          if (rawParsed[PROFILING_TRAILER_KEY] === true) continue
          const cleanPayload = stripProfilingMeta(rawParsed)
          const response = responseSchema.parse(cleanPayload)

          timings.chunkCount++
          checkAndThrowError(response)
          yield response
        }
      }
    }
  } catch (error) {
    if (timings.requestEnd === undefined) {
      const base = {
        ts: nowMs(),
        op: timings.requestType,
        kind: 'rpc' as const,
        profileId: timings.profileId
      }
      recordFailure(base, timings.requestStart, error)
    }
    throw error
  } finally {
    stopDestroyOnAbort()
    responseStream?.destroy()
    if (timings.chunkCount > 0) {
      timings.requestEnd = nowMs()
      recordClientStreamEvents(timings, profilingMeta)
    }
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

// bare-rpc's own teardown can destroy the duplex streams with the raw
// transport error before the worker-life-signal's onAbort handler (in
// `createDuplexSession`) gets to destroy them with the classified one —
// same race as the plain reply/stream paths above, so route consumption
// through the same remap.
function toAsyncGenerator<T>(iterable: AsyncIterable<T>): AsyncGenerator<T> {
  return (async function* () {
    yield* iterable
  })()
}

// A local destroy() aborts before destroying the stream, so the pending read
// ends and its late rejection is dropped in `untilAborted`, as in `stream()`,
// instead of reaching `iterateTransport` as a worker crash or a lost connection.
function withTransportDuplex(
  raw: DuplexReadable,
  options: RPCOptions | undefined,
  lifeSignal: AbortSignal | null
): DuplexReadable {
  const destroyed = new AbortController()
  const generator = iterateTransport(
    untilAborted(toAsyncGenerator(raw), destroyed.signal),
    options,
    lifeSignal
  )
  return {
    [Symbol.asyncIterator]() {
      return generator[Symbol.asyncIterator]()
    },
    destroy() {
      destroyed.abort()
      raw.destroy()
    }
  }
}

type OpenDuplex = (
  payload: string,
  commandId: number
) => ReturnType<typeof createDuplexSession> | ReturnType<typeof connectionDuplex>

export async function duplex<T extends Request>(
  input: T,
  options?: RPCOptions
): Promise<DuplexSession> {
  const stamped = stampSession(stampDeadline(input, options), options)
  const request = isPromise(stamped) ? await stamped : stamped
  assertStampedSessionUsable(request, options)
  const connection = connectedSession(options)?.connection
  const ctx = await prepareRPCContext(request.type, options?.profiling, connection?.rpc)
  const openDuplex: OpenDuplex = connection
    ? (payload, commandId) => connectionDuplex(connection.rpc, payload, commandId)
    : createDuplexSession

  const ended = connection ? () => {} : trackRequest(request)
  try {
    const session = await (ctx.profilingEnabled
      ? duplexProfiled(request, openDuplex, options)
      : duplexBase(request, ctx.signalDisable, openDuplex, options))
    return { ...session, responseStream: untilEnd(session.responseStream, ended) }
  } catch (error) {
    ended()
    throw error
  }
}

/** Calls `ended` once the caller has read `source` to its end, destroyed it or stopped reading. */
function untilEnd(source: DuplexReadable, ended: () => void): DuplexReadable {
  const generator = (async function* () {
    try {
      yield* source
    } finally {
      ended()
    }
  })()
  return {
    [Symbol.asyncIterator]: () => generator,
    destroy() {
      ended()
      source.destroy()
    }
  }
}

async function duplexBase<T extends Request>(
  request: T,
  signalDisable: boolean,
  openDuplex: OpenDuplex,
  options?: RPCOptions
): Promise<DuplexSession> {
  const parsedRequest = parseRequest(request)
  logger.debug('RPC Client duplex:', summarizeRequest(request))

  const payloadObj = signalDisable
    ? injectProfilingMetaIntoObject(parsedRequest, createProfilingDisabledMeta())
    : parsedRequest
  const payload = JSON.stringify(payloadObj)
  // Taken before the session opens: a close or crash meanwhile ends it. With no
  // worker then, the session's own worker is the one it answers to.
  const lifeSignal = getWorkerLifeSignal()
  const sessionPromise = Promise.resolve(openDuplex(payload, getNextCommandId()))
  const session = await withTimeout(sessionPromise, options?.timeout)
  return {
    requestStream: session.requestStream,
    responseStream: withTransportDuplex(
      session.responseStream as DuplexReadable,
      options,
      lifeSignal ?? getWorkerLifeSignal()
    )
  }
}

async function duplexProfiled<T extends Request>(
  request: T,
  openDuplex: OpenDuplex,
  options: RPCOptions = {}
): Promise<DuplexSession> {
  const requestType = request.type
  const profileId = createProfileId()
  const includeServer = shouldIncludeServerBreakdown(options?.profiling)
  const includeResources = shouldIncludeResourceGauges(options?.profiling)
  const timings = createClientStreamTimings(profileId, requestType)

  let session: Awaited<ReturnType<typeof createDuplexSession>>
  // Taken before the session opens: a close or crash meanwhile ends it. With no
  // worker then, the session's own worker is the one it answers to.
  const lifeSignal = getWorkerLifeSignal()

  try {
    const zodStart = nowMs()
    const parsedRequest = parseRequest(request)
    timings.requestZodValidationMs = nowMs() - zodStart

    logger.debug('RPC Client duplex:', summarizeRequest(request))

    const requestMeta = createProfilingMeta(profileId, includeServer, includeResources)
    const requestWithMeta = injectProfilingMetaIntoObject(parsedRequest, requestMeta)

    const stringifyStart = nowMs()
    const payload = JSON.stringify(requestWithMeta)
    timings.requestStringifyMs = nowMs() - stringifyStart

    timings.sendStart = nowMs()
    const sessionPromise = Promise.resolve(openDuplex(payload, getNextCommandId()))
    session = await withTimeout(sessionPromise, options?.timeout)
  } catch (error) {
    const base = {
      ts: nowMs(),
      op: timings.requestType,
      kind: 'rpc' as const,
      profileId: timings.profileId
    }
    recordFailure(base, timings.requestStart, error)
    throw error
  }

  let profilingMeta: ReturnType<typeof extractProfilingMeta> = undefined

  const rawReadable = withTransportDuplex(
    session.responseStream as DuplexReadable,
    options,
    lifeSignal ?? getWorkerLifeSignal()
  )

  async function* profiledResponseStream(): AsyncGenerator<string> {
    let lineBuffer = ''
    try {
      for await (const chunk of rawReadable) {
        const chunkTime = nowMs()
        if (timings.firstChunkAt === undefined) {
          timings.firstChunkAt = chunkTime
        }
        timings.lastChunkAt = chunkTime

        lineBuffer += chunk.toString()
        const lines = lineBuffer.split('\n')
        lineBuffer = lines.pop() || ''

        const outputParts: string[] = []

        for (const line of lines) {
          if (!line.trim()) continue
          let parsed: Record<string, unknown>
          try {
            parsed = JSON.parse(line) as Record<string, unknown>
          } catch {
            outputParts.push(line)
            continue
          }

          const chunkMeta = extractProfilingMeta(parsed)
          if (chunkMeta) {
            profilingMeta = chunkMeta
          }

          if (parsed[PROFILING_TRAILER_KEY] === true) {
            continue
          }

          // Yield original line — consumer's Zod .parse() strips profiling keys
          outputParts.push(line)
        }

        if (outputParts.length > 0) {
          timings.chunkCount += outputParts.length
          // Yield strings (not Buffer) — RN/Hermes has no global `Buffer`; consumers call `.toString()` either way.
          yield outputParts.join('\n') + '\n'
        }
      }

      if (lineBuffer.trim()) {
        timings.chunkCount++
        yield lineBuffer + '\n'
      }
    } catch (error) {
      if (timings.requestEnd === undefined) {
        const base = {
          ts: nowMs(),
          op: timings.requestType,
          kind: 'rpc' as const,
          profileId: timings.profileId
        }
        recordFailure(base, timings.requestStart, error)
      }
      throw error
    } finally {
      if (timings.chunkCount > 0) {
        timings.requestEnd = nowMs()
        recordClientStreamEvents(timings, profilingMeta)
      }
    }
  }

  const generator = profiledResponseStream()
  const wrappedResponseStream: DuplexReadable = {
    [Symbol.asyncIterator]() {
      return generator[Symbol.asyncIterator]()
    },
    destroy() {
      rawReadable.destroy()
    }
  }

  return {
    requestStream: session.requestStream,
    responseStream: wrappedResponseStream
  }
}

/** Owner shutdown. Every session handle opened on this runtime ends with it. */
export async function close() {
  stopRecovery(new WorkerShutdownError())
  endAllSessions('shutdown')
  if (closePromise) return closePromise
  if (!rpcInstance && !getWorkerLifeSignal()) {
    releaseBrowserMounts()
    return
  }

  const closingRPC = rpcInstance
  if (closingRPC) invalidateRPCInstance()
  const closing = (async () => {
    try {
      await closeRPC()
    } catch (error) {
      const lifeSignal = getWorkerLifeSignal()
      if (closingRPC && !rpcInstance && lifeSignal && !lifeSignal.aborted) {
        // The worker was kept with a new life signal; its loss must drop it too.
        rpcInstance = closingRPC
        lifeSignal.addEventListener('abort', onWorkerLost, { once: true })
      }
      throw error
    }
  })()
  closePromise = closing

  try {
    await closing
  } finally {
    if (closePromise === closing) closePromise = null
  }
}

export async function mountBrowserFile(file: File): Promise<string> {
  return mountBrowserFileRPC(file)
}

export async function mountBrowserFiles(files: BrowserFiles): Promise<string[]> {
  return mountBrowserFilesRPC(files)
}

import {
  UNTRACKED_REQUEST_TYPES,
  type OpenSessionRequest,
  type Request,
  type Response,
  type RPCOptions
} from '@qvac/inference/surface'
import type { SessionRecord } from '@/client/session-registry'
import { getClientLogger } from '@/logging'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { ModelHandleInvalidatedError, WorkerCrashedError } from '@/utils/errors-client'

/**
 * Brings the runtime back after its worker is lost: starts a worker, repeats
 * the owner's runtime settings, opens the sessions again under their ids and
 * loads the models that were loaded, one at a time. Calls wait for what they
 * need. A call in flight when the worker was lost has failed and is not sent
 * again.
 *
 * Load requests stay in memory only: they can hold private URLs.
 */

/** Losses in a row, with no request completed between them, after which recovery stops. */
const MAX_LOSSES = 3
/** Wait before each start, by the number of losses in a row. */
const RESTART_DELAYS_MS = [0, 0, 2000]
/** Losses in a row a model was loading or busy in, after which it is not loaded again. */
const MAX_MODEL_LOSSES = 2

type Holder = SessionRecord | 'owner'
type LoadRequest = Extract<Request, { type: 'loadModel' }>
type StartServerRequest = Extract<Request, { type: 'startRpcServer' }>

interface HeldModel {
  /** The load of each holder. The first one creates the model, the others share it. */
  loads: Map<Holder, LoadRequest>
  /** The last configuration change since the load. */
  reload: LoadRequest | undefined
  loggers: Map<Holder, () => void>
  /** Requests running on the model, one entry each. */
  running: Set<object>
  /** Losses in a row the model may have caused. */
  losses: number
}

export interface RecoveryTransport {
  /** Starts the worker, or returns once it runs. */
  connect(): Promise<unknown>
  /** Sends a request without waiting for the recovery. */
  send(request: Request): Promise<Response>
}

interface Recovery {
  /** The worker runs, with its settings and sessions. */
  runtime: Deferred
  models: Map<string, Deferred>
  sessions: Array<{ record: SessionRecord; request: OpenSessionRequest }>
  loading: string | undefined
}

let automatic = true
let transport: RecoveryTransport | null = null
let recovery: Recovery | null = null
// Bumped by each loss and by close, so an earlier attempt stops where it is.
let attempt = 0
let losses = 0
let timer: ReturnType<typeof setTimeout> | undefined
let endTimer: (() => void) | undefined

const models = new Map<string, HeldModel>()
/** Models recovery did not bring back, with the reason. */
const failed = new Map<string, unknown>()
const servers = new Map<string, { request: StartServerRequest; currentId: string }>()
let hubToken: Request | undefined
let suspended = false

export function setRecoveryMode(mode: 'auto' | 'manual' | undefined): void {
  automatic = mode !== 'manual'
}

/** Set once by the RPC layer, which this module cannot import. */
export function setRecoveryTransport(value: RecoveryTransport): void {
  transport = value
}

/** Whether the SDK replaces a worker lost with `error`. */
export function recoversAfter(error: unknown): boolean {
  return automatic && (error as { recoverable?: unknown } | null)?.recoverable !== false
}

// ---- What to restore -------------------------------------------------------

export function recordLoad(
  holder: Holder,
  modelId: string,
  request: LoadRequest,
  restartLogger?: () => void
): void {
  failed.delete(modelId)
  let model = models.get(modelId)
  if (!('modelSrc' in request)) {
    if (model) model.reload = request
    return
  }
  if (!model) {
    model = {
      loads: new Map(),
      reload: undefined,
      loggers: new Map(),
      running: new Set(),
      losses: 0
    }
    models.set(modelId, model)
  }
  model.loads.set(holder, request)
  if (restartLogger) model.loggers.set(holder, restartLogger)
}

export function recordUnload(holder: Holder, modelId: string): void {
  failed.delete(modelId)
  const model = models.get(modelId)
  if (!model) return
  model.loads.delete(holder)
  model.loggers.delete(holder)
  if (model.loads.size === 0) models.delete(modelId)
}

/** The session ended: nothing is restored for it. */
export function forgetSession(record: SessionRecord): void {
  for (const modelId of [...models.keys()]) recordUnload(record, modelId)
}

function recordSetting(request: Request, response: Response): void {
  if (request.type === 'setHuggingFaceToken') {
    hubToken = request.token === null ? undefined : request
  } else if (request.type === 'suspend') {
    suspended = true
  } else if (request.type === 'resume') {
    suspended = false
  } else if (request.type === 'startRpcServer' && response.type === 'startRpcServer') {
    // The same port again: other machines and loaded models use the address.
    const port = Number(/:(\d+)$/.exec(response.url)?.[1])
    servers.set(response.serverId, {
      request: port ? { ...request, port } : request,
      currentId: response.serverId
    })
  } else if (request.type === 'stopRpcServer') {
    for (const [id, server] of servers) {
      if (id === request.serverId || server.currentId === request.serverId) servers.delete(id)
    }
  }
}

/**
 * Counts a request from its send to its end. Call the result with the
 * response, or with nothing when the request did not complete.
 */
export function trackRequest(request: Request): (response?: Response) => void {
  const isWork = !UNTRACKED_REQUEST_TYPES.has(request.type)
  const model =
    isWork && request.type !== 'loadModel' && 'modelId' in request && request.modelId !== undefined
      ? models.get(request.modelId)
      : undefined
  const entry = {}
  model?.running.add(entry)
  let ended = false
  return (response) => {
    if (ended) return
    ended = true
    model?.running.delete(entry)
    if (!response) return
    recordSetting(request, response)
    if (!isWork || ('success' in response && response.success === false)) return
    if (model) model.losses = 0
    if (model || request.type === 'loadModel') losses = 0
  }
}

// ---- Calls made during a recovery ------------------------------------------

/** Whether a call has to wait before it may be sent. */
export function isRecovering(): boolean {
  return recovery !== null
}

/** Resolves once `request` can be sent; rejects when what it needs is not coming back. */
export async function awaitRecovered(request: Request): Promise<void> {
  // A loss during the wait starts another recovery.
  while (recovery) {
    const current = recovery
    await current.runtime.promise
    const modelId = modelNeededBy(request)
    const model = modelId === undefined ? undefined : current.models.get(modelId)
    if (!model) return
    await model.promise
    if (recovery === current && !current.models.has(modelId!)) return
  }
}

/** Throws for a call that names a model recovery did not bring back. */
export function assertModelRecovered(request: Request, holder: string): void {
  const modelId = modelNeededBy(request)
  if (modelId === undefined || !failed.has(modelId)) return
  throw new ModelHandleInvalidatedError(modelId, holder, failed.get(modelId))
}

/** The request as the running worker knows it: a server started again has a new id there. */
export function withCurrentIds(request: Request): Request {
  if (request.type !== 'stopRpcServer') return request
  const server = servers.get(request.serverId)
  return server ? { ...request, serverId: server.currentId } : request
}

/**
 * An unload of a model that is not in the worker's memory: one waiting to be
 * loaded again, or set aside. It is dropped here and no request is sent.
 */
export function unloadWithoutWorker(
  request: Request,
  options: RPCOptions | undefined,
  holder: Holder
): Response | undefined {
  if (request.type !== 'unloadModel' || request.clearStorage) return undefined
  if (options?.sessionId !== undefined && holder === 'owner') return undefined
  const { modelId } = request
  const waiting = recovery?.models.has(modelId) === true && recovery.loading !== modelId
  if (!waiting && !failed.has(modelId)) return undefined
  recordUnload(holder, modelId)
  if (!models.has(modelId)) settleModel(modelId)
  return {
    type: 'unloadModel',
    success: true,
    released: true,
    unloaded: !models.has(modelId),
    hasActiveModels: models.size > 0
  }
}

// `deleteCache` finds files on disk by the id, a `cancel` has nothing left to
// cancel, and a load creates the model.
const NEED_NO_MODEL: ReadonlySet<string> = new Set(['deleteCache', 'cancel'])

function modelNeededBy(request: Request): string | undefined {
  if (NEED_NO_MODEL.has(request.type) || !('modelId' in request)) return undefined
  return request.modelId
}

// ---- Recovery ---------------------------------------------------------------

/**
 * The worker was lost. Returns whether its state is being restored; if not,
 * every session and model it held is gone. Runs before any call in flight
 * fails, so an error that ends recovery says so to each of them.
 */
export function onWorkerLost(
  error: unknown,
  sessions: ReadonlyArray<{ record: SessionRecord; request: OpenSessionRequest }>
): boolean {
  if (!transport || !recoversAfter(error)) {
    stopRecovery(error)
    return false
  }

  losses++
  for (const [modelId, model] of models) {
    if (model.running.size > 0 || recovery?.loading === modelId) model.losses++
    model.running.clear()
  }
  if (losses >= MAX_LOSSES) {
    if (error instanceof WorkerCrashedError) {
      ;(error as { recoverable: boolean }).recoverable = false
    }
    getClientLogger().error(
      `The worker was lost ${losses} times in a row; its models are not loaded again`
    )
    stopRecovery(error)
    return false
  }

  recovery ??= { runtime: deferred(), models: new Map(), sessions: [], loading: undefined }
  if (recovery.runtime.settled) recovery.runtime = deferred()
  recovery.loading = undefined
  recovery.sessions = [...sessions]
  for (const [modelId, model] of models) {
    if (model.losses >= MAX_MODEL_LOSSES) {
      setAside(modelId, error)
    } else if (!recovery.models.has(modelId)) {
      recovery.models.set(modelId, deferred())
    }
  }
  if (nothingToRestore(recovery)) {
    // The next call starts a worker, as the first one did.
    attempt++
    recovery.runtime.resolve()
    recovery = null
    suspended = false
    return false
  }
  startAttempt(error)
  return true
}

function nothingToRestore(state: Recovery): boolean {
  return state.models.size === 0 && state.sessions.length === 0 && servers.size === 0 && !hubToken
}

/** Ends a recovery and forgets what it would restore. Calls waiting on it fail with `error`. */
export function stopRecovery(error: unknown): void {
  attempt++
  losses = 0
  clearTimeout(timer)
  endTimer?.()
  const ended = recovery
  recovery = null
  models.clear()
  failed.clear()
  servers.clear()
  hubToken = undefined
  suspended = false
  if (!ended) return
  ended.runtime.reject(error)
  for (const model of ended.models.values()) model.reject(error)
}

function startAttempt(cause: unknown): void {
  const current = ++attempt
  clearTimeout(timer)
  endTimer?.()
  void (async () => {
    // Never at once: the transport is still dropping the lost worker.
    await new Promise<void>((resolve) => {
      endTimer = resolve
      timer = setTimeout(resolve, RESTART_DELAYS_MS[losses] ?? 0)
    })
    if (current !== attempt) return
    try {
      await restore(current)
    } catch (error) {
      // A loss during the attempt has started the next one.
      if (current !== attempt) return
      getClientLogger().warn('The worker could not be restored', { error, cause })
      const retry = onWorkerLost(error, recovery?.sessions ?? [])
      if (!retry) onGivenUp?.()
    }
  })()
}

let onGivenUp: (() => void) | undefined

/** `listener` runs when a recovery ends without a worker, outside a worker loss. */
export function onRecoveryGivenUp(listener: () => void): void {
  onGivenUp = listener
}

async function restore(current: number): Promise<void> {
  const state = recovery
  const { connect, send } = transport!
  if (!state) return
  await connect()
  if (current !== attempt) return

  if (hubToken) await send(hubToken)
  for (const server of servers.values()) {
    try {
      const response = await send(withNewRequestId(server.request))
      if (response.type === 'startRpcServer') server.currentId = response.serverId
    } catch (error) {
      if (current !== attempt) return
      getClientLogger().warn('An RPC server could not be started again', { error })
    }
  }
  for (const { record, request } of state.sessions) {
    if (current !== attempt) return
    try {
      await send(request)
    } catch (error) {
      if (current !== attempt) return
      record.openError = error
    }
  }
  if (current !== attempt) return
  state.runtime.resolve()

  for (const modelId of loadOrder(state)) {
    // Unloaded, or loaded by the app, while it waited.
    if (!state.models.has(modelId)) continue
    state.loading = modelId
    let failure: { error: unknown } | undefined
    try {
      await loadAgain(modelId, send)
    } catch (error) {
      failure = { error }
    }
    if (current !== attempt) return
    state.loading = undefined
    if (failure) setAside(modelId, failure.error)
    else settleModel(modelId)
  }

  if (suspended) {
    await send({ type: 'suspend' }).catch((error: unknown) => {
      getClientLogger().warn('The runtime could not be suspended again', { error })
    })
  }
  if (current === attempt) recovery = null
}

/** Models that did not run anything first, so a model that crashes again delays no other. */
function loadOrder(state: Recovery): string[] {
  const waiting = [...state.models.keys()]
  const suspect = (modelId: string) => (models.get(modelId)?.losses ?? 0) > 0
  return [...waiting.filter((id) => !suspect(id)), ...waiting.filter(suspect)]
}

async function loadAgain(modelId: string, send: RecoveryTransport['send']): Promise<void> {
  const model = models.get(modelId)
  if (!model) return
  for (const [holder, request] of [...model.loads]) {
    if (holder !== 'owner' && holder.ended !== undefined) continue
    const response = await send({
      ...withNewRequestId(request),
      withProgress: false,
      ...(holder !== 'owner' && { sessionId: holder.sessionId })
    } as LoadRequest)
    if (response.type !== 'loadModel' || !response.success || response.modelId !== modelId) {
      throw new Error(
        (response.type === 'loadModel' ? response.error : undefined) ??
          `Model ${modelId} did not load again`
      )
    }
  }
  if (model.reload) await send(withNewRequestId(model.reload))
  for (const restart of model.loggers.values()) restart()
}

/** The model is not loaded again until the app loads it. */
function setAside(modelId: string, error: unknown): void {
  getClientLogger().error(`Model ${modelId} was not loaded again`, { error })
  models.delete(modelId)
  failed.set(modelId, error)
  settleModel(modelId)
}

function settleModel(modelId: string): void {
  const waiting = recovery?.models.get(modelId)
  recovery?.models.delete(modelId)
  waiting?.resolve()
}

function withNewRequestId<T extends { requestId?: string | undefined }>(request: T): T {
  return { ...request, requestId: generateClientRequestId() }
}

interface Deferred {
  promise: Promise<void>
  settled: boolean
  resolve(): void
  reject(error: unknown): void
}

function deferred(): Deferred {
  let resolvePromise!: () => void
  let rejectPromise!: (error: unknown) => void
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  // Often nobody waits on it.
  promise.catch(() => {})
  const result: Deferred = {
    promise,
    settled: false,
    resolve() {
      result.settled = true
      resolvePromise()
    },
    reject(error) {
      result.settled = true
      rejectPromise(error)
    }
  }
  return result
}

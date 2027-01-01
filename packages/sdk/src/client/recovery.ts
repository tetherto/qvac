import {
  UNTRACKED_REQUEST_TYPES,
  type OpenSessionRequest,
  type Request,
  type RestoreRequest,
  type Response
} from '@qvac/inference/surface'
import type { SessionRecord } from '@/client/session-registry'
import { getClientLogger } from '@/logging'
import { ModelHandleInvalidatedError, WorkerCrashedError } from '@/utils/errors-client'

/**
 * Brings the runtime back after its worker is lost: starts a worker and sends
 * it one `restore` request with the owner's settings, the open sessions and
 * the loads of the models that were loaded. Calls wait for what they need. A
 * call in flight when the worker was lost has failed and is not sent again.
 *
 * Load requests stay in memory only: they can hold private URLs.
 */

/** Losses in a row, with no request completed between them, after which recovery stops. */
const MAX_LOSSES = 3
/** Wait before each start, by the number of losses in a row. */
const RESTART_DELAYS_MS = [0, 0, 2000]
/** Exit code of a worker that was told to stop: Ctrl-C reaches it along with the app. */
const STOPPED = 0

type Holder = SessionRecord | 'owner'
type LoadRequest = Extract<Request, { type: 'loadModel' }>
type StartServerRequest = Extract<Request, { type: 'startRpcServer' }>

interface HeldModel {
  /** The load of each holder. The first one creates the model, the others share it. */
  loads: Map<Holder, LoadRequest>
  /** The last configuration change since the load. */
  reload: LoadRequest | undefined
  loggers: Map<Holder, () => void>
}

/** Starts a worker and sends it the request, without waiting for the recovery. */
export type SendRestore = (request: RestoreRequest) => AsyncGenerator<Response>

interface Recovery {
  /** The worker runs, with its settings and sessions. */
  runtime: Deferred
  models: Map<string, Deferred>
  sessions: readonly OpenSessionRequest[]
}

let automatic = true
let sendRestore: SendRestore | null = null
let recovery: Recovery | null = null
// Bumped by each loss and by close, so an earlier attempt stops where it is.
let attempt = 0
let losses = 0
let timer: ReturnType<typeof setTimeout> | undefined
let endTimer: (() => void) | undefined

const models = new Map<string, HeldModel>()
/** Models recovery did not bring back, with the reason. */
const failed = new Map<string, unknown>()
const servers = new Map<string, StartServerRequest>()
let hubToken: string | undefined
let suspended = false

export function setRecoveryMode(mode: 'auto' | 'manual' | undefined): void {
  automatic = mode !== 'manual'
}

/** Set once by the RPC layer, which this module cannot import. */
export function setSendRestore(value: SendRestore): void {
  sendRestore = value
}

/** Whether the SDK replaces a worker lost with `error`. */
export function recoversAfter(error: unknown): boolean {
  const failure = error as { recoverable?: unknown; exitCode?: unknown } | null
  return automatic && failure?.recoverable !== false && failure?.exitCode !== STOPPED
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
    model = { loads: new Map(), reload: undefined, loggers: new Map() }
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
  if (model.loads.size > 0) return
  models.delete(modelId)
  settleModel(modelId)
}

/** The session ended: nothing is restored for it. */
export function forgetSession(record: SessionRecord): void {
  for (const modelId of [...models.keys()]) recordUnload(record, modelId)
}

/** A request to the worker completed. */
export function recordCompleted(request: Request, response: Response | undefined): void {
  if (!response) return
  if (request.type === 'setHuggingFaceToken') {
    hubToken = request.token ?? undefined
  } else if (request.type === 'suspend') {
    suspended = true
  } else if (request.type === 'resume') {
    suspended = false
  } else if (request.type === 'startRpcServer' && response.type === 'startRpcServer') {
    // The same port again: other machines and loaded models use the address.
    const port = Number(/:(\d+)$/.exec(response.url)?.[1])
    servers.set(response.serverId, port ? { ...request, port } : request)
  } else if (request.type === 'stopRpcServer') {
    servers.delete(request.serverId)
  }
  if ('success' in response && response.success === false) return
  const usesModel = 'modelId' in request && models.has(request.modelId ?? '')
  if (request.type === 'loadModel' || (usesModel && !UNTRACKED_REQUEST_TYPES.has(request.type))) {
    losses = 0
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

// `deleteCache` finds files on disk by the id, a `cancel` has nothing left to
// cancel, and a load creates the model.
const NEED_NO_MODEL: ReadonlySet<string> = new Set(['deleteCache', 'cancel'])

function modelNeededBy(request: Request): string | undefined {
  if (NEED_NO_MODEL.has(request.type) || !('modelId' in request)) return undefined
  // The worker answers an unload of a model that is not loaded yet, or was set aside.
  if (request.type === 'unloadModel' && !request.clearStorage) return undefined
  return request.modelId
}

// ---- Recovery ---------------------------------------------------------------

/**
 * The worker was lost. Returns whether its state is being restored; if not,
 * every session and model it held is gone. Runs before any call in flight
 * fails, so an error that ends recovery says so to each of them.
 */
export function onWorkerLost(error: unknown, sessions: readonly OpenSessionRequest[]): boolean {
  if (!sendRestore || !recoversAfter(error)) {
    if (error instanceof WorkerCrashedError && error.exitCode === STOPPED) notRecoverable(error)
    stopRecovery(error)
    return false
  }

  losses++
  if (losses >= MAX_LOSSES) {
    if (error instanceof WorkerCrashedError) notRecoverable(error)
    getClientLogger().error(
      `The worker was lost ${losses} times in a row; its models are not loaded again`
    )
    stopRecovery(error)
    return false
  }

  recovery ??= { runtime: deferred(), models: new Map(), sessions }
  if (recovery.runtime.settled) recovery.runtime = deferred()
  recovery.sessions = sessions
  for (const modelId of models.keys()) {
    if (!recovery.models.has(modelId)) recovery.models.set(modelId, deferred())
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

function notRecoverable(error: WorkerCrashedError): void {
  ;(error as { recoverable: boolean }).recoverable = false
}

function nothingToRestore(state: Recovery): boolean {
  return (
    state.models.size === 0 &&
    state.sessions.length === 0 &&
    servers.size === 0 &&
    hubToken === undefined
  )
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
  if (!state) return
  for await (const response of sendRestore!(restoreRequest(state))) {
    if (current !== attempt) return
    if (response.type !== 'restore') continue
    const { modelId, error } = response
    if (modelId === undefined) {
      state.runtime.resolve()
    } else if (error !== undefined) {
      setAside(modelId, new Error(error))
    } else {
      for (const restart of models.get(modelId)?.loggers.values() ?? []) restart()
      settleModel(modelId)
    }
  }
  if (current !== attempt) return
  recovery = null
  for (const model of state.models.values()) model.resolve()
}

function restoreRequest(state: Recovery): RestoreRequest {
  return {
    type: 'restore',
    ...(hubToken !== undefined && { huggingFaceToken: hubToken }),
    servers: [...servers].map(([serverId, request]) => ({ serverId, request })),
    sessions: [...state.sessions],
    models: [...models].map(([modelId, { loads, reload }]) => ({
      modelId,
      loads: [...loads].map(([holder, request]) =>
        holder === 'owner' ? request : { ...request, sessionId: holder.sessionId }
      ),
      ...(reload && { reload })
    })),
    suspended
  }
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

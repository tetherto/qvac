import { requestParent, type PluginHandlerContext } from '@/schemas/plugin'
import type LlmLlamacpp from '@qvac/llm-llamacpp'
import fs from 'bare-fs'
import { getModel, type AnyModel } from '@/runtime/model-registry'
import type {
  FinetuneRunParams,
  FinetuneRunRequest,
  FinetuneProgress,
  FinetuneRequest,
  FinetuneResult,
  FinetuneStats,
  FinetuneStatus,
  FinetuneGetStateRequest
} from '@/schemas/index'
import { CompletionFailedError } from '@/errors/index'
import { getRequestRegistry, withRequestContext } from '@/runtime/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { OWNER_SESSION_ID, resolveSessionId } from '@/runtime/session-id'
import { getEngineLogger } from '@/logging/index'
import {
  LEGACY_FINETUNE_PROGRESS_KEYS,
  LEGACY_FINETUNE_STATS_KEYS,
  withLegacyResponseKeys
} from '@/schemas/legacy-response-keys'

const PAUSE_CHECKPOINT_PREFIX = 'pause_checkpoint_step_'

type FinetuneOptions = FinetuneRunParams['options']

type AddonFinetuneProgress = LlmLlamacpp.FinetuneProgressStats

interface AddonFinetuneResult {
  op: 'finetune'
  status: 'COMPLETED' | 'PAUSED'
  stats?: LlmLlamacpp.FinetuneStats
}

interface AddonFinetuneHandle {
  on(event: 'stats', cb: (stats: AddonFinetuneProgress) => void): AddonFinetuneHandle
  removeListener(event: 'stats', cb: (stats: AddonFinetuneProgress) => void): AddonFinetuneHandle
  await(): Promise<AddonFinetuneResult>
}

function toFinetuneProgress(progress: AddonFinetuneProgress): FinetuneProgress {
  return withLegacyResponseKeys(
    {
      isTrain: progress.is_train,
      loss: progress.loss,
      lossUncertainty: progress.loss_uncertainty,
      accuracy: progress.accuracy,
      accuracyUncertainty: progress.accuracy_uncertainty,
      globalSteps: progress.global_steps,
      currentEpoch: progress.current_epoch,
      currentBatch: progress.current_batch,
      totalBatches: progress.total_batches,
      elapsedMs: progress.elapsed_ms,
      etaMs: progress.eta_ms
    },
    LEGACY_FINETUNE_PROGRESS_KEYS
  )
}

type CamelCaseFinetuneStats = Omit<
  FinetuneStats,
  (typeof LEGACY_FINETUNE_STATS_KEYS)[keyof typeof LEGACY_FINETUNE_STATS_KEYS]
>

function toFinetuneStats(stats: LlmLlamacpp.FinetuneStats): FinetuneStats {
  return withLegacyResponseKeys(toCamelCaseFinetuneStats(stats), LEGACY_FINETUNE_STATS_KEYS)
}

function toCamelCaseFinetuneStats(stats: LlmLlamacpp.FinetuneStats): CamelCaseFinetuneStats {
  return {
    ...(stats.train_loss !== undefined && { trainLoss: stats.train_loss }),
    ...(stats.train_loss_uncertainty !== undefined && {
      trainLossUncertainty: stats.train_loss_uncertainty
    }),
    ...(stats.val_loss !== undefined && { valLoss: stats.val_loss }),
    ...(stats.val_loss_uncertainty !== undefined && {
      valLossUncertainty: stats.val_loss_uncertainty
    }),
    ...(stats.train_accuracy !== undefined && { trainAccuracy: stats.train_accuracy }),
    ...(stats.train_accuracy_uncertainty !== undefined && {
      trainAccuracyUncertainty: stats.train_accuracy_uncertainty
    }),
    ...(stats.val_accuracy !== undefined && { valAccuracy: stats.val_accuracy }),
    ...(stats.val_accuracy_uncertainty !== undefined && {
      valAccuracyUncertainty: stats.val_accuracy_uncertainty
    }),
    ...(stats.learning_rate !== undefined && { learningRate: stats.learning_rate }),
    globalSteps: stats.global_steps,
    epochsCompleted: stats.epochs_completed
  }
}

interface FinetuneCapableModel extends AnyModel {
  finetune(options: FinetuneOptions): Promise<AddonFinetuneHandle>
  pause(): Promise<void>
  cancel(): Promise<void>
}

// One token per call, not a model-wide count: with an exclusive writer a second
// finetune queues behind the first, and both register before admission, so each
// call removes only its own token. An unload clears the model's tokens without
// waiting for a call still reading its first checkpoint; that call's later
// cleanup then removes nothing, rather than a run started on the reloaded model.
const finetuneRuntimeState = new Map<string, Set<object>>()

function getRunningFinetuneState(modelId: string) {
  return (finetuneRuntimeState.get(modelId)?.size ?? 0) > 0
}

function registerRunningFinetune(modelId: string): () => void {
  const run = {}
  const runs = finetuneRuntimeState.get(modelId) ?? new Set<object>()
  runs.add(run)
  finetuneRuntimeState.set(modelId, runs)
  return () => {
    const current = finetuneRuntimeState.get(modelId)
    if (!current?.delete(run)) return
    if (current.size === 0) finetuneRuntimeState.delete(modelId)
  }
}

/** Forget every finetune of `modelId`, as its unload does. */
export function clearFinetuneRuntimeState(modelId: string) {
  finetuneRuntimeState.delete(modelId)
}

// modelIds whose single in-flight finetune currently HOLDS the exclusive lane
// (admitted, past the queued-abort check). One finetune per model (see the
// reject-second guard in startFinetune), so this is a plain membership set. Only an
// admitted finetune may be paused through the addon-global model.pause(); a finetune
// still queued behind a reader is cancelled instead, so pause never touches an
// unrelated reader.
const admittedFinetunes = new Set<string>()

// The single in-flight finetune's requestId per model. A QUEUED finetune is cancelled
// by this id, not by a broad cancel({ modelId, kind }): the registry's grant→register
// handoff leaves a brief window where the request is in neither the wait queue nor the
// active set — a broad cancel misses it, but cancel({ requestId }) covers it via the
// cancel-before-begin tripwire.
const finetuneRequestIds = new Map<string, { requestId: string; sessionId: string | undefined }>()

// Models whose admitted finetune is mid-pause: model.pause() has been called but has
// not settled. A new finetune is rejected during this window even if the runtime ref
// has already cleared, because handle.await() can settle before model.pause() resolves.
const pausingModels = new Set<string>()

// A finetune may be stopped by the session that started it, or by the owner,
// who may stop any session's finetune. Another session's pause or cancel is a
// no-op, as its registry cancel would be.
function callerMayStop(
  tracked: { sessionId: string | undefined },
  callerSessionId: string
): boolean {
  if (callerSessionId === OWNER_SESSION_ID) return true
  return (tracked.sessionId ?? OWNER_SESSION_ID) === callerSessionId
}

// Cancel the model's in-flight finetune by its tracked requestId (covers the
// registry grant→register handoff window via the cancel-before-begin tripwire),
// falling back to a broad cancel within the caller's own session if the id is
// unknown. Returns false when the finetune belongs to another session.
function cancelTrackedFinetune(modelId: string, callerSessionId: string): boolean {
  const tracked = finetuneRequestIds.get(modelId)
  if (tracked !== undefined) {
    if (!callerMayStop(tracked, callerSessionId)) return false
    getRequestRegistry().cancel(tracked)
    return true
  }
  if (callerSessionId === OWNER_SESSION_ID) {
    getRequestRegistry().cancel({ modelId, kind: 'finetune', allSessions: true })
  } else {
    getRequestRegistry().cancel({ modelId, kind: 'finetune', sessionId: callerSessionId })
  }
  return true
}

export async function getFinetuneStateFromCheckpoints(
  options: FinetuneOptions
): Promise<FinetuneStatus> {
  const checkpointDirectory = options.checkpointSaveDir ?? './checkpoints'

  let entries: unknown[]
  try {
    entries = await fs.promises.readdir(checkpointDirectory)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') {
      return 'IDLE'
    }
    throw new CompletionFailedError(
      `Failed to inspect finetune checkpoints in "${checkpointDirectory}"`,
      error
    )
  }

  for (const entry of entries) {
    if (typeof entry === 'string' && entry.startsWith(PAUSE_CHECKPOINT_PREFIX)) {
      return 'PAUSED'
    }
  }

  return 'IDLE'
}

async function validateExplicitFinetuneOperation(request: FinetuneRunRequest) {
  if (!request.operation) {
    return
  }

  const state = await getFinetuneStateFromCheckpoints(request.options)

  if (request.operation === 'start' && state === 'PAUSED') {
    throw new CompletionFailedError(
      `Model "${request.modelId}" has a paused finetune checkpoint; resume it or cancel it before starting from scratch`
    )
  }

  if (request.operation === 'resume' && state === 'IDLE') {
    throw new CompletionFailedError(
      `Model "${request.modelId}" has no paused finetune checkpoint to resume`
    )
  }
}

export async function startFinetune(
  request: FinetuneRunRequest,
  onProgress?: (progress: FinetuneProgress) => void,
  context?: PluginHandlerContext
): Promise<FinetuneResult> {
  const model = getModel(request.modelId) as FinetuneCapableModel

  // One finetune per model: reject a second start/resume while one is pending or
  // running. With no queued finetune peers, pause/cancel never has to disambiguate
  // multiple finetunes, and a finetune that arrives mid-pause is simply rejected
  // because the pausing one still occupies the model until it unwinds.
  if (getRunningFinetuneState(request.modelId) || pausingModels.has(request.modelId)) {
    throw new CompletionFailedError(
      `Model "${request.modelId}" already has an active finetune; pause or cancel it before starting another`
    )
  }

  // Stable id, used for registry scoping and for targeted cancellation of this
  // finetune while it is queued (see pauseFinetune / cancelFinetune).
  const requestId = request.requestId ?? generateRandomRequestId()

  // Take a ref before the async begin() so an immediate getFinetuneState() poll
  // observes RUNNING, not IDLE, and a concurrent start is rejected above. Released
  // on a failed begin() or on scope unwind below.
  // Under an invoke the job runs as the invoke's session, the owner included,
  // so the stop paths compare against that session and not one named inside
  // the params.
  const tracked = { requestId, sessionId: context ? context.sessionId : request.sessionId }
  // The checkpoint read below comes before begin(), so announce the request:
  // a broad cancel({ modelId, kind: 'finetune' }) or an unload meanwhile then
  // reaches it. Taken first: it throws on a request id already in use.
  const reservation = getRequestRegistry().reserve({
    requestId,
    // The session begin() runs as: the invoke's, when there is one.
    sessionId: tracked.sessionId,
    modelId: request.modelId,
    kind: 'finetune'
  })
  const releaseRun = registerRunningFinetune(request.modelId)
  finetuneRequestIds.set(request.modelId, tracked)
  const release = () => {
    reservation.release()
    releaseRun()
    if (finetuneRequestIds.get(request.modelId) === tracked) {
      finetuneRequestIds.delete(request.modelId)
    }
  }

  try {
    await validateExplicitFinetuneOperation(request)
  } catch (err) {
    release()
    throw err
  }

  // Scope the run into the registry so cancel({ requestId }) and
  // cancel({ modelId, kind: "finetune" }) reach it; onAbort forwards to
  // model.cancel().
  await using ctx = await getRequestRegistry()
    .begin({
      requestId,
      reservation: reservation.token,
      sessionId: request.sessionId,
      ...requestParent(context),
      kind: 'finetune',
      modelId: request.modelId
    })
    .catch((err: unknown) => {
      release()
      throw err
    })
  const requestLogger = withRequestContext(getEngineLogger(), ctx)
  // Cleared on scope unwind; deferred before the listener detach so LIFO
  // removes the listener first.
  ctx.scope.defer(release)

  // A finetune cancelled while queued resolves aborted without the exclusive
  // slot, so completions may still hold the lane. Stop before the global cancel
  // or any native finetune so neither runs against them.
  if (ctx.signal.aborted) {
    return { type: 'finetune', status: 'CANCELLED' }
  }

  // The pre-admission validation above ran before this request queued for the
  // exclusive lane, so a peer finetune could have changed the checkpoint state
  // while we waited. Re-validate now that we hold the lane exclusively and the
  // state is stable.
  await validateExplicitFinetuneOperation(request)
  // A cancel during the re-validation found no job to stop, so stop here. A
  // pause then still sees a pending finetune, and cancels it as nothing trained.
  if (ctx.signal.aborted) {
    return { type: 'finetune', status: 'CANCELLED' }
  }

  // This finetune holds the exclusive lane and starts its job next. Mark it
  // admitted so pauseFinetune pauses THIS finetune via model.pause() rather than
  // global-pausing (and killing a reader) while it is merely queued.
  admittedFinetunes.add(request.modelId)
  ctx.scope.defer(() => {
    admittedFinetunes.delete(request.modelId)
  })

  // Global cancel is finetune's only stop; it runs exclusively, so nothing else
  // is on the model when this fires.
  const onAbort = () => {
    model.cancel().catch((err: unknown) => {
      requestLogger.warn(
        `[cancel] model.cancel() rejected during abort for modelId=${request.modelId}: ${err instanceof Error ? err.message : String(err)}`
      )
    })
  }
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  if (ctx.signal.aborted) onAbort()
  ctx.scope.defer(() => {
    ctx.signal.removeEventListener('abort', onAbort)
  })

  const handle = await model.finetune(request.options)

  // Training reports progress only through `stats`, and the caller receives
  // those only when it asked for progress. The idle deadline counts them
  // either way.
  const onStats = (stats: AddonFinetuneProgress) => {
    ctx.touch()
    onProgress?.(toFinetuneProgress(stats))
  }
  handle.on('stats', onStats)
  ctx.scope.defer(() => {
    handle.removeListener('stats', onStats)
  })

  const result = await handle.await()

  return {
    type: 'finetune',
    status: result.status,
    ...(result.stats && { stats: toFinetuneStats(result.stats) })
  }
}

export async function pauseFinetune(
  modelId: string,
  callerSessionId: string = OWNER_SESSION_ID
): Promise<FinetuneResult> {
  // Validate the model is loaded on every path (matches main; getModel throws
  // ModelNotFoundError for an unknown/unloaded model) before reporting any state.
  const model = getModel(modelId) as FinetuneCapableModel

  const tracked = finetuneRequestIds.get(modelId)
  if (tracked !== undefined && !callerMayStop(tracked, callerSessionId)) {
    return { type: 'finetune', status: 'RUNNING' }
  }

  if (admittedFinetunes.has(modelId)) {
    // The single finetune holds the model exclusively, so the addon-global pause is
    // safe (nothing else runs on the model). Bar a new finetune until the native
    // pause settles: the runtime ref can clear when handle.await() resolves, which
    // may precede model.pause()'s resolution.
    pausingModels.add(modelId)
    try {
      await model.pause()
    } finally {
      pausingModels.delete(modelId)
    }
    return { type: 'finetune', status: 'PAUSED' }
  }

  if (getRunningFinetuneState(modelId)) {
    // A finetune is pending but not yet admitted (queued behind a reader). A global
    // pause would cancel that unrelated reader, so cancel the queued finetune by its
    // own requestId. Nothing has trained, so report CANCELLED rather than a false
    // PAUSED.
    cancelTrackedFinetune(modelId, callerSessionId)
    return { type: 'finetune', status: 'CANCELLED' }
  }

  // No finetune on this model: a no-op pause, but the model was validated above.
  return { type: 'finetune', status: 'PAUSED' }
}

// Routes cancellation through the registry; the model.cancel() forward is
// installed by startFinetune, so never call model.cancel() here.
export function cancelFinetune(
  modelId: string,
  callerSessionId: string = OWNER_SESSION_ID
): Promise<FinetuneResult> {
  if (!cancelTrackedFinetune(modelId, callerSessionId)) {
    return Promise.resolve({ type: 'finetune', status: 'RUNNING' })
  }

  return Promise.resolve({
    type: 'finetune',
    status: 'CANCELLED'
  })
}

export async function getFinetuneState(params: FinetuneGetStateRequest): Promise<FinetuneResult> {
  const runtimeState = getRunningFinetuneState(params.modelId)

  return {
    type: 'finetune',
    status: runtimeState ? 'RUNNING' : await getFinetuneStateFromCheckpoints(params.options)
  }
}

export async function finetune(
  request: FinetuneRequest,
  onProgress?: (progress: FinetuneProgress) => void,
  context?: PluginHandlerContext
): Promise<FinetuneResult> {
  if (
    request.operation === undefined ||
    request.operation === 'start' ||
    request.operation === 'resume'
  ) {
    return startFinetune(request, onProgress, context)
  }

  // Under a plugin invoke the caller is the invoke's session; the nested
  // params name whatever the caller put there.
  const callerSessionId = resolveSessionId(context ?? request)
  switch (request.operation) {
    case 'getState':
      return getFinetuneState(request)
    case 'pause':
      return pauseFinetune(request.modelId, callerSessionId)
    case 'cancel':
      return cancelFinetune(request.modelId, callerSessionId)
  }
}

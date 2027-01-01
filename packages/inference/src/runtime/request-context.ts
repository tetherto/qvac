import type { AbortSignal } from 'bare-abort-controller'
import type { DisposableScope } from '@/runtime/disposable-scope'
import type { DeadlineExceededError } from '@/errors/index'
import {
  createRequestRegistry as createRegistry,
  type RequestRegistry
} from '@/runtime/request-registry'
import { assertSessionOpen, getSessionLimits } from '@/runtime/session-registry'
import type { Logger, LogTransport } from '@/logging/types'
import type { LogLevel } from '@qvac/logging'

/**
 * Coarse classification of a long-running request. Used by
 * `RequestRegistry.cancel({ modelId, kind })` so a broad cancel can target
 * just one operation kind on a given model (e.g. cancel an in-flight
 * completion without touching a finetune running on the same model).
 *
 * The set is intentionally open-coded — adding a new kind is a one-line
 * change and the union surfaces in editor autocomplete at every call site.
 */
export type RequestKind =
  | 'completion'
  | 'batchCompletion'
  | 'embeddings'
  | 'imageEmbedding'
  | 'stereoDepth'
  | 'objectPose'
  | 'grounding3D'
  | 'instanceSegmentation'
  | 'decision'
  | 'rerank'
  | 'transcribe'
  | 'translate'
  | 'diffusion'
  | 'world'
  | 'audiogen'
  | 'tts'
  | 'ocr'
  | 'classification'
  | 'vla'
  | 'plugin'
  | 'vectorIndex'
  | 'finetune'
  | 'loadModel'
  | 'downloadAsset'
  | 'modelRegistry'
  | 'rpcServer'
  | 'rpcDiscovery'

/**
 * Lifecycle states a request transitions through. A new context starts in
 * `"running"`. `cancel(...)` flips it to `"cancelling"` and aborts the
 * signal; `end({ outcome: "completed" | "failed" | "cancelled" })` flips
 * it to a terminal state and removes it from the registry.
 *
 * Kept as a string union (not a state machine) on purpose — handlers read
 * `state` defensively at most a couple of points and a flat enum is easier
 * to log/assert than a transition table.
 */
export type RequestState = 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled'

/**
 * Per-request lifecycle handle. Created by `RequestRegistry.begin(...)`
 * and consumed by long-running handlers as the single owner of:
 *
 *  - `requestId` — stable identity; visible to the caller so it can
 *    target this exact request with `cancel({ requestId })`.
 *  - `signal` — `AbortSignal` that fires when the request is cancelled.
 *    Composes with addon-level cancellation through a single
 *    `signal.addEventListener("abort", ...)` hook installed by the
 *    handler.
 *  - `scope` — `DisposableScope` for `await using` / `Symbol.asyncDispose`
 *    cleanup. The scope unwinds whether the handler returns, throws, or
 *    is cancelled — there is no manual cleanup path for handlers to
 *    forget on the cancel branch.
 *  - `state` — current lifecycle state. Treat as read-mostly; the
 *    registry mutates it.
 *  - `overdue`, `touch`, `startLoadDeadline` — the request's deadlines,
 *    when the runtime configuration or the call set any.
 */
export interface RequestContext {
  readonly requestId: string
  /** Caller session the request belongs to; the owner session when the request named none. */
  readonly sessionId: string
  /**
   * `(sessionId, requestId)` joined into the registry's storage key. Hand this,
   * not `requestId`, to native code that keys jobs by id: two sessions may reuse
   * one request id, and the addon has no session of its own to tell them apart.
   */
  readonly registryKey: string
  readonly kind: RequestKind
  readonly modelId: string | undefined
  readonly signal: AbortSignal
  readonly scope: DisposableScope
  state: RequestState
  /**
   * True from the moment a deadline of the request passes until its teardown
   * has finished. The request keeps its admission slot for that time.
   */
  overdue: boolean
  /**
   * The error of the deadline that passed. The caller receives this error,
   * while the handler sees only the abort that follows it.
   */
  readonly deadlineError?: DeadlineExceededError | undefined
  /**
   * Report progress that the caller does not receive as a response, such as
   * a native training step. Restarts the request's idle deadline.
   */
  touch(): void
  /** Start the request's load deadline. Called where a load's download phase ends. */
  startLoadDeadline(): void
}

/**
 * Shared singleton. Every long-running request registers under this
 * registry, so a `cancel({ requestId })` call can find its target without
 * the caller needing to know which plugin / handler owns the request.
 *
 * Exposed alongside `createRequestRegistry()` rather than replacing it so
 * unit tests can spin up isolated registries without contaminating the
 * shared instance. On first use the singleton registers the engine's
 * baseline concurrency policies.
 */
let registry: RequestRegistry | null = null

// One admission lane per model for the llama.cpp addon: completion,
// batchCompletion, LLM translate, and finetune all key on
// (LLAMACPP_COMPLETION_SLOT_GROUP, modelId), so they compete for the model's
// `parallel` slots first-come-first-serve and share ONE bounded FIFO wait queue.
// The queue depth is the per-model cap below (64): once 64 requests across those
// kinds are waiting, the 65th begin is rejected with RequestRejectedByPolicyError.
// Disk-KV-cache turns ride the same lane and serialise same-file writes per cache
// path in the KV-cache session, so they need no separate group. NMT translate
// passes an infinite cap and never enters the lane, so it stays ungated.
const LLAMACPP_COMPLETION_SLOT_GROUP = 'llamacppCompletion'

function installDefaultPolicies(r: RequestRegistry): void {
  r.policy({
    kind: 'imageEmbedding',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64
  })
  // BridgeDepth runs one job at a time per model. Queue here so a cancelled
  // waiting request never reaches the addon. Shallower than the other lanes
  // because each waiting request holds both views as base64. A max-size raw
  // RGB pair is about 134 MB, so 8 waiting requests hold about 1.1 GB.
  r.policy({
    kind: 'stereoDepth',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 8
  })
  // CleanPose likewise runs one job at a time per model.
  r.policy({
    kind: 'objectPose',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 8
  })
  // Native cancellation targets the active call. Keep waiters out of the addon.
  r.policy({
    kind: 'grounding3D',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 8
  })
  // The segmentation addon runs one inference at a time per model.
  // Eight queued base64 inputs hold up to 354 MB, or 66 MB for 1080p RGB.
  r.policy({
    kind: 'instanceSegmentation',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 8
  })
  // The decision addon rejects a request while another runs. Wait in the
  // registry so cancelling a queued request never reaches the addon or
  // interrupts the active job.
  r.policy({
    kind: 'decision',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64
  })
  // The reranker likewise runs one job at a time per model.
  r.policy({
    kind: 'rerank',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64
  })
  // Embeddings have one native job and model-wide cancellation. Preserve
  // busy rejection, before media preparation or native cancellation is wired.
  r.policy({
    kind: 'embeddings',
    maxConcurrentPerModel: 1,
    onOverflow: 'reject'
  })
  // Cap is the model's `parallel`, passed per request by the handlers; the value
  // here is only the fallback when a caller supplies none.
  r.policy({
    kind: 'completion',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64,
    sharedSlotGroup: LLAMACPP_COMPLETION_SLOT_GROUP
  })
  r.policy({
    kind: 'batchCompletion',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64,
    sharedSlotGroup: LLAMACPP_COMPLETION_SLOT_GROUP
  })
  // Finetune's only stop is the addon's global cancel, which would kill
  // concurrent completions. Run it exclusively so nothing else is on the model.
  r.policy({
    kind: 'finetune',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64,
    sharedSlotGroup: LLAMACPP_COMPLETION_SLOT_GROUP,
    exclusive: true
  })
  // LLM translate shares the completion lane as a reader (capped by `parallel`),
  // so a finetune blocks it too. NMT passes no cap and stays ungated.
  r.policy({
    kind: 'translate',
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64,
    sharedSlotGroup: LLAMACPP_COMPLETION_SLOT_GROUP
  })
  // ACE-Step owns one active job per model. Starting another run replaces the
  // addon's active response, and model-scoped cancel targets that single active
  // job. Keep the registry authoritative by admitting one AudioGen request per
  // model and queueing later requests FIFO.
  r.policy({
    kind: 'audiogen',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64
  })
  // @qvac/tts-ggml is constructed with `exclusiveRun: true`, so it already
  // serialises synthesis per model — but it queues internally, where the
  // registry cannot see it. Mirroring the limit here keeps the registry
  // authoritative, which is what model-scoped cancel needs: exactly one
  // registered request owns the addon at a time, so cancelling a queued run
  // aborts it before it starts instead of interrupting the run in flight.
  // Deeper than the other lanes on purpose: the addon's own queue was
  // unbounded, and a caller fanning a paragraph out sentence-by-sentence
  // (`Promise.all` over a few dozen `textToSpeech` calls) is a realistic
  // pattern that must keep working. Beyond this the call rejects with a typed
  // RequestRejectedByPolicyError instead of piling up.
  r.policy({
    kind: 'tts',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 256
  })
  // Whisper, Parakeet and MOSS run one job per model and cancel it model-wide,
  // with no job id. A second request waiting inside the addon would stop the
  // active one when it is cancelled, which crosses sessions. Waiting in the
  // registry instead keeps a cancelled waiter away from the addon.
  r.policy({
    kind: 'transcribe',
    maxConcurrentPerModel: 1,
    onOverflow: 'queue',
    maxQueueDepthPerModel: 64
  })
  // Diffusion has one native job per model and model-wide cancellation.
  r.policy({
    kind: 'diffusion',
    maxConcurrentPerModel: 1,
    onOverflow: 'reject'
  })
  // An ABot-World session runs one job at a time: the addon rejects a second
  // step while a block is still streaming, and scene creation shares the same
  // lane. Reject rather than queue, unlike every other policy here, because a
  // walk is driven by live key input and a backlog of stale keypresses is worse
  // for the caller than a prompt refusal it can drop. Making the registry
  // authoritative also means the refusal arrives as a typed SDK error rather
  // than the addon's opaque busy string.
  r.policy({
    kind: 'world',
    maxConcurrentPerModel: 1,
    onOverflow: 'reject'
  })
}

export function getRequestRegistry(): RequestRegistry {
  if (!registry) {
    registry = createRegistry({ assertSessionOpen, sessionLimits: getSessionLimits })
    installDefaultPolicies(registry)
  }
  return registry
}

export { createRegistry as createRequestRegistry }

export interface RequestLogContext {
  requestId: string
  kind: string
  modelId: string | undefined
}

type LogMethod = 'error' | 'warn' | 'info' | 'debug' | 'trace'

/**
 * Wraps `logger` so every emit is prefixed with
 * `[request-lifecycle <kind> requestId=<id> modelId=<modelId>] `
 * (the `modelId=...` segment is dropped when absent). The wrapper is a
 * thin shim: `setLevel` / `getLevel` / `addTransport` / `setConsoleOutput`
 * pass through to the underlying logger, and transport callbacks receive
 * the prefixed message.
 *
 * @example
 *   await using ctx = await registry.begin({ requestId, kind: "completion", modelId });
 *   const log = withRequestContext(getEngineLogger(), ctx);
 *   log.info("decoding token 7");
 *   // → "[request-lifecycle completion requestId=<id> modelId=<id>] decoding token 7"
 */
export function withRequestContext(logger: Logger, ctx: RequestLogContext): Logger {
  const prefix =
    ctx.modelId !== undefined
      ? `[request-lifecycle ${ctx.kind} requestId=${ctx.requestId} modelId=${ctx.modelId}] `
      : `[request-lifecycle ${ctx.kind} requestId=${ctx.requestId}] `

  function pick(method: LogMethod): (...args: unknown[]) => void {
    switch (method) {
      case 'error':
        return logger.error
      case 'warn':
        return logger.warn
      case 'info':
        return logger.info
      case 'debug':
        return logger.debug
      case 'trace':
        return logger.trace
    }
  }

  function emit(method: LogMethod, args: unknown[]): void {
    const sink = pick(method)
    if (args.length === 0) {
      sink(prefix)
      return
    }
    const [first, ...rest] = args
    sink(prefix + String(first), ...rest)
  }

  return {
    error: (...args: unknown[]) => emit('error', args),
    warn: (...args: unknown[]) => emit('warn', args),
    info: (...args: unknown[]) => emit('info', args),
    debug: (...args: unknown[]) => emit('debug', args),
    trace: (...args: unknown[]) => emit('trace', args),
    setLevel: (level: LogLevel) => logger.setLevel(level),
    getLevel: () => logger.getLevel(),
    addTransport: (transport: LogTransport) => logger.addTransport(transport),
    setConsoleOutput: (enabled: boolean) => logger.setConsoleOutput(enabled)
  }
}

import { AbortController } from 'bare-abort-controller'
import type { AbortSignalLike } from '@/schemas/common'
import { createDisposableScope, type DisposableScope } from '@/runtime/disposable-scope'
import type { RequestContext, RequestKind, RequestState } from '@/runtime/request-context'
import {
  RequestIdConflictError,
  RequestRejectedByPolicyError,
  SessionLimitExceededError
} from '@/errors/index'
import type { SessionLimits } from '@/schemas/session'
import { getEngineLogger } from '@/logging/index'
import type { Logger } from '@/logging/types'
import { OWNER_SESSION_ID, requestRegistryKey } from '@/runtime/session-id'
import type { DeadlineClock } from '@/runtime/deadlines'
import { recordRequestEnded, recordRequestStarted } from '@/runtime/run-record'
import type { DeadlineExceededError } from '@/errors/index'

/**
 * Outcome the caller declares when terminating a request through
 * `registry.end(...)`. The registry maps it to a terminal `RequestState`
 * before disposing the scope so observers see a coherent final state.
 */
export type RequestOutcome = 'completed' | 'failed' | 'cancelled'

/** A request announced before its `begin(...)`; see `RequestRegistry.reserve`. */
export interface RequestReservation {
  /** Pass as `BeginOpts.reservation`: only its holder may begin the reserved id. */
  readonly token: object
  /** Drop the reservation, and a cancel it holds. */
  release(): void
}

export interface BeginOpts {
  /** Stable identity. Caller-provided so a `cancel` can target it by id. */
  requestId: string
  /** The token of this request's reservation, when it reserved its id first. */
  reservation?: object | undefined
  /**
   * Caller session the request belongs to. The registry keys every request by
   * `(sessionId, requestId)`, so a cancel from another session never finds it.
   * Defaults to the owner session.
   */
  sessionId?: string | undefined
  kind: RequestKind
  modelId?: string
  /**
   * Optional parent abort signal — typically the process-level "shutdown"
   * signal. When the parent aborts, the request's own signal aborts too.
   * Composes through a `addEventListener("abort", ...)` hook so cancelling
   * the parent does not require iterating the registry.
   */
  parentSignal?: AbortSignalLike & { readonly reason?: unknown }
  /**
   * Per-request override of the kind policy's `maxConcurrentPerModel`. The
   * policy value is one number for every model of a kind, but handlers may
   * use a loaded model's `parallel` as its top-level request-permit cap.
   * This counts requests, not native sequences: a multi-prompt batch still
   * consumes one permit and the addon schedules its sequences internally.
   * Must be uniform across all requests routed to the same `(lane, modelId)`
   * (a given model always yields the same `parallel`): the FIFO slot
   * hand-off assumes one cap per lane and does not re-check it. A finite
   * value below 1 is floored to 1.
   */
  maxConcurrentPerModel?: number
  /**
   * The request waits for input from its caller, such as the result of a tool
   * the caller runs. Its run and idle deadlines stop while this context is
   * open: the wait is the caller's time, not the model's.
   */
  waitsOnCaller?: boolean
  /**
   * The request is a completion with tools, which counts as one request of
   * its session from its first turn to its end. It takes no place of its
   * session when it begins: its first turn, bound with `bindFirstTurn`, is
   * admitted under the session's limits like any request, and the place it
   * took passes to this request when that turn ends.
   */
  placeFromFirstTurn?: boolean
}

export interface CancelByRequestId {
  requestId: string
  /** Session the request belongs to. Defaults to the owner session. */
  sessionId?: string | undefined
  reason?: string
}

export interface CancelByModelId {
  modelId: string
  kind?: RequestKind
  /** Only this session's requests on the model. Defaults to the owner session. */
  sessionId?: string | undefined
  /** Every session's requests on the model. Set by the owner and by teardown. */
  allSessions?: boolean
  reason?: string
}

/** Every request of one session, on every model: the `closeSession` sweep. */
export interface CancelBySession {
  sessionId: string
  allModels: true
  reason?: string
}

export type CancelTarget = CancelByRequestId | CancelByModelId | CancelBySession

/**
 * Per-kind admission rule. Kinds without a registered policy have no
 * admission control (every `begin(...)` is accepted as long as the
 * request id is unique).
 *
 * The policy turns admission into a per-`(kind, modelId)` FIFO queue with
 * a configurable concurrency limit. A second concurrent request to the
 * same `(kind, modelId)` *waits its turn* (default) rather than colliding
 * on the single native llama.cpp context. The limit is forward-compatible
 * with addon-side continuous batching: bump `maxConcurrentPerModel` to the
 * addon's slot count to flip serial execution to N-way concurrent without
 * any further change.
 *
 * Requests without a `modelId` are never gated (there is no per-model
 * identity to serialize against).
 */
export interface ConcurrencyPolicy {
  kind: RequestKind
  /**
   * Max simultaneously in-flight requests per `(kind, modelId)`.
   * Default: `Infinity` (no admission limit). Set `1` to serialize, or
   * `N` for N-way concurrency (the future continuous-batching slot
   * count). Non-finite values disable gating entirely.
   */
  maxConcurrentPerModel?: number
  /**
   * What a `begin(...)` does when the `(kind, modelId)` is at capacity:
   *  - `"queue"` (default): wait FIFO for a slot to free.
   *  - `"reject"`: throw `RequestRejectedByPolicyError` immediately
   *    (the legacy `oneAtATimePerModel` behavior).
   */
  onOverflow?: 'queue' | 'reject'
  /**
   * Max waiters allowed to queue per `(kind, modelId)` before further
   * begins reject with `RequestRejectedByPolicyError`. Bounds memory so a
   * runaway client can't grow the queue without limit. Default: `64`.
   * Only consulted when `onOverflow` is `"queue"`.
   */
  maxQueueDepthPerModel?: number
  /**
   * Reject a waiter that has waited longer than this many milliseconds
   * with `RequestRejectedByPolicyError`. Default: `undefined` (wait
   * indefinitely for a slot).
   */
  queueTimeoutMs?: number
  /**
   * @deprecated Back-compat alias. `true` normalizes to
   * `{ maxConcurrentPerModel: 1, onOverflow: "reject" }`; `false` (or
   * omitted) leaves admission unlimited. Ignored when
   * `maxConcurrentPerModel` is set explicitly.
   */
  oneAtATimePerModel?: boolean
  /**
   * Opt several kinds into one shared admission lane per model. When set,
   * the slot is keyed on `(sharedSlotGroup, modelId)` instead of
   * `(kind, modelId)`, so requests of *different* kinds that target the
   * same model contend for the same slot pool.
   *
   * This exists to mirror an addon that serializes unrelated request
   * kinds on a single native context — e.g. `@qvac/llm-llamacpp` funnels
   * single-prompt `completion` and `batchCompletion` through one
   * per-instance run queue, so the two can't actually run at once on the
   * same model. Sharing a lane makes the admission queue the
   * authoritative serialization point rather than relying on the addon's
   * internal queue.
   */
  sharedSlotGroup?: string
  /**
   * Admit at most one such request per lane AND only while no other request
   * holds the lane — a writer in a reader/writer lock. Used for finetune,
   * whose only cancel is the addon's global cancel: making it exclusive keeps
   * completions out of the addon while it runs, so that cancel can't hit them.
   */
  exclusive?: boolean
}

/**
 * `ManagedRequestContext` is the value `begin(...)` resolves to. It extends
 * `RequestContext` with an async-dispose method so handlers can write:
 *
 *   await using ctx = await registry.begin({ ... });
 *
 * On dispose the scope unwinds (LIFO cleanup) and the registry slot is
 * freed. If the handler doesn't override `ctx.state` before unwinding,
 * the registry derives the terminal state from `signal.aborted` —
 * `"cancelled"` when an abort was recorded, `"completed"` otherwise.
 */
export interface ManagedRequestContext extends RequestContext {
  [Symbol.asyncDispose](): Promise<void>
}

export interface RequestRegistry {
  /**
   * Open a new request. Returns a promise because admission may *queue*:
   * when a concurrency policy caps the `(kind, modelId)` and it's at
   * capacity with `onOverflow: "queue"`, the promise resolves once a slot
   * frees (FIFO). Callers write `await using ctx = await registry.begin(...)`.
   *
   * Rejects with:
   *  - `RequestIdConflictError` if `requestId` is already present
   *    (UUIDv4 collision is astronomically unlikely; the guard exists
   *    so a buggy client retry sending the same id can't silently
   *    overwrite an in-flight request).
   *  - `RequestRejectedByPolicyError` if a concurrency policy was
   *    registered for `opts.kind` and the new request can't be admitted:
   *    `onOverflow: "reject"` at capacity, the queue depth cap is
   *    exceeded, or the waiter's `queueTimeoutMs` elapsed.
   *  - `DeadlineExceededError` if the request's queue deadline passed
   *    while it waited for a slot (see `bindDeadline`).
   */
  begin(opts: BeginOpts): Promise<ManagedRequestContext>

  /**
   * Announce a request that will `begin(...)` shortly but awaits other work
   * first. A broad cancel that matches it meanwhile is recorded like a cancel
   * by its id, so its `begin(...)` returns an aborted context; so is a drain of
   * its model. A `begin(...)` given the reservation's token takes it over; any
   * other `begin(...)` of the id is refused as a conflict. Throws
   * `RequestIdConflictError` when the id is reserved or in use.
   *
   * A transport signal or deadline bound to the id after the reservation is
   * another request's and is refused. One another request of the same session
   * bound before the reservation cannot be told from the reserving request's
   * own, so its abort or expiry cancels the reservation too: callers must not
   * reuse a request id still in flight.
   */
  reserve(opts: {
    requestId: string
    sessionId?: string | undefined
    modelId?: string | undefined
    kind: RequestKind
  }): RequestReservation

  /**
   * Register or replace the concurrency policy for a `RequestKind`.
   * Subsequent `begin(...)` calls for that kind run the policy before
   * allocating a controller / scope. One policy per kind — calling
   * twice replaces the previous declaration.
   *
   * @example
   *   r.policy({ kind: "completion", maxConcurrentPerModel: 1, onOverflow: "reject" });
   *   await using a = await r.begin({ requestId: "r-1", kind: "completion", modelId: "m1" });
   *   await r.begin({ requestId: "r-2", kind: "completion", modelId: "m1" });
   *   // → rejects with RequestRejectedByPolicyError (code 52420)
   */
  policy(opts: ConcurrencyPolicy): void

  /** Look up an in-flight request by id within a session (owner by default). */
  get(requestId: string, sessionId?: string): RequestContext | null

  /**
   * The requests one session started that have not ended: `queued` while they
   * wait for an admission slot or for one of the session's active places,
   * `active` from admission until their native teardown has finished.
   * Requests the engine began inside one of them are not listed.
   */
  sessionRequests(sessionId: string): SessionRequestSnapshot[]

  /**
   * Snapshot of currently-tracked requests. Useful for diagnostics /
   * structured logs ("which requests are in flight right now?"). Returns
   * a fresh array; mutations on it are not observed by the registry.
   */
  list(): RequestContext[]

  /**
   * The requests whose deadline has passed and whose teardown has not
   * finished. Each still holds its admission slot, so requests queued behind
   * it stay queued. A request leaves the list when its scope has unwound.
   */
  overdue(): RequestContext[]

  /**
   * Cancel matching requests. Returns the number of contexts whose abort
   * was triggered by *this* call (already-cancelled contexts are skipped
   * so callers can rely on the count to log "n requests cancelled" once).
   *
   * For `{ modelId }` and an optional `kind`, cancels every active
   * request that matches the predicate. This is the broad-cancel path
   * the pre-registry `cancel({ modelId })` API maps to. Without
   * `allSessions` it only reaches the target session's requests.
   *
   * For `{ sessionId, allModels: true }`, cancels every request the session
   * owns, active or queued.
   */
  cancel(target: CancelTarget): number

  /**
   * Cancel every active request — the process-shutdown / model-unload
   * sweep. The reason is forwarded to each request as the abort reason
   * so handler logs can distinguish a normal cancel from a sweep.
   * Resolves once all targeted contexts have flipped to `"cancelling"`;
   * scope unwinding still happens on each handler's own dispose path.
   */
  cancelAll(reason: 'shutdown' | 'modelUnload'): Promise<void>

  /**
   * Cancel every request for a model and wait for each to fully dispose (native
   * context freed, slot released) before running `teardown` with an admission
   * barrier held — any begin for the model starts aborted — then lift it. Used
   * by model unload so the model object isn't freed while a request is still
   * mid-teardown, and no new request goes active against it during teardown.
   */
  withModelDraining(modelId: string, teardown: () => Promise<void>): Promise<void>

  /**
   * Cancel every request of a session, active or queued, and wait for the
   * active ones to dispose. Returns the number of requests this call cancelled.
   */
  drainSession(sessionId: string, reason: string): Promise<number>

  /**
   * Mark a request finished and dispose its scope. Equivalent to
   * `await ctx[Symbol.asyncDispose]()` with an explicit outcome.
   * Idempotent — calling `end` after a scope dispose is a no-op.
   */
  end(requestId: string, outcome: RequestOutcome, sessionId?: string): Promise<void>

  /**
   * Make `signal` the parent signal of the request the caller is about to
   * begin under `(sessionId, requestId)`, unless that begin passes its own
   * `parentSignal`. The host binds the transport's signal of a call before
   * dispatching it, so a cancel over the transport aborts the call's work. A
   * request's own signal bound this way makes the begun request its child. A
   * call whose id is already in use binds nothing: its begin is refused, and
   * its signal must not reach the request that holds the id. Returns a
   * function that removes the binding; call it once the call has finished.
   */
  bindTransportSignal(
    requestId: string,
    sessionId: string | undefined,
    signal: AbortSignalLike & { readonly reason?: unknown }
  ): () => void

  /**
   * Make the request the caller is about to begin under `(sessionId,
   * requestId)` the first turn of `completion`, a request begun with
   * `placeFromFirstTurn`. The turn is cancelled with the completion, is
   * admitted under its session's limits like a request of its own, and passes
   * the place it took to the completion when it ends. Returns a function that
   * removes the binding; call it once the turn has finished.
   */
  bindFirstTurn(
    requestId: string,
    sessionId: string | undefined,
    completion: Pick<RequestContext, 'signal'>
  ): () => void

  /**
   * Put the request the caller is about to begin under `(sessionId,
   * requestId)` under `deadline`. Dispatch binds it before running the
   * handler. The registry starts and stops the clock's timers as the request
   * queues, is admitted and reports progress, and a request begun as a child
   * of that request shares the clock. When a deadline passes, the request is
   * aborted and marked overdue; it keeps its slot until its teardown has
   * finished. A call whose id is already in use binds nothing. Returns a
   * function that removes the binding; call it once the call has finished.
   */
  bindDeadline(
    requestId: string,
    sessionId: string | undefined,
    deadline: DeadlineClock
  ): () => void
}

/** One request of a session, as `sessionRequests` reports it. */
export interface SessionRequestSnapshot {
  requestId: string
  kind: RequestKind
  modelId: string | undefined
  state: 'queued' | 'active'
  /** `Date.now()` when the request entered its current state. */
  since: number
}

/**
 * The limits a session's requests are admitted under. `maxActive` and
 * `maxQueued` are `Infinity` where the session has no such limit.
 */
interface SessionGate {
  maxActive: number
  maxQueued: number
}

interface RegistryEntry {
  ctx: RequestContext
  /** Started by a caller rather than by the engine inside another request. */
  topLevel: boolean
  /** Holds one of its session's active places; released in `disposeEntry`. */
  holdsPlace: boolean
  /**
   * A `placeFromFirstTurn` request whose first turn has not yet passed it a
   * place. The usage report leaves it out and shows that turn in its stead.
   */
  awaitingPlace: boolean
  /** The `placeFromFirstTurn` request this first turn passes its place to. */
  passesPlaceTo: RegistryEntry | undefined
  /** The request id the usage report shows for this request. */
  reportedId: string
  /** When the usage report says the request became active. */
  activeSince: number
  controller: AbortController
  scope: DisposableScope
  /**
   * Cleanup hook removed from `parentSignal` after the request ends, so
   * a long-lived shutdown signal doesn't accumulate per-request listeners
   * for the lifetime of the process.
   */
  detachParent: () => void
  /** `Date.now()` at `begin(...)` — used for `durationMs` on the end emit. */
  startedAt: number
  /**
   * Admission-slot key (`<kind>\0<modelId>`) this request holds, or
   * `undefined` when the request was admitted without gating (no policy,
   * no `modelId`, or an unbounded `maxConcurrentPerModel`). The slot is
   * handed back in `disposeEntry` once the scope has fully unwound.
   */
  slotKey: string | undefined
  /** Held the lane as an exclusive writer; passed back to `releaseSlot`. */
  exclusive: boolean
  /**
   * Set synchronously the moment disposal starts. The scope reports
   * `disposed === false` for the whole in-progress async unwind, so two
   * concurrent `disposeEntry` calls would both pass that guard and release the
   * slot twice; this flag makes the second return early.
   */
  disposing: boolean
  /**
   * Resolves once `disposeEntry` has fully unwound this entry's scope (native
   * context freed, slot released). `cancelAndDrain` awaits it so a model isn't
   * unloaded while one of its requests is still mid-teardown.
   */
  disposed: Promise<void>
  /** Resolver for `disposed`; called in `disposeEntry`'s finally. */
  resolveDisposed: () => void
  /** The deadlines the request runs under, its own or its parent request's. */
  deadline: DeadlineClock | undefined
}

/**
 * Bookkeeping entry for a `cancel({ requestId })` that arrived before
 * the matching `begin({ requestId })` ran. Used to close the
 * Stop-button race.
 */
interface CancelBeforeBeginEntry {
  /** `Date.now()` snapshot for TTL eviction. */
  at: number
  /** Forwarded to `controller.abort(reason)` once `begin(...)` arrives. */
  reason?: string
}

/**
 * A `ConcurrencyPolicy` resolved to its effective numeric form. Computed
 * once in `policy(...)` (cheap, default-filled) so the hot `begin(...)`
 * path reads concrete numbers instead of re-deriving the legacy
 * `oneAtATimePerModel` alias on every call.
 */
interface NormalizedPolicy {
  /** Effective slots per `(lane, modelId)`. `Infinity` ⇒ no gating. */
  maxConcurrent: number
  onOverflow: 'queue' | 'reject'
  maxQueueDepth: number
  queueTimeoutMs: number | undefined
  /**
   * Lane label used in place of `kind` when keying the admission slot.
   * `undefined` ⇒ slot is keyed on the request's own `kind`.
   */
  slotGroup: string | undefined
  /** Reader/writer-lock writer: exclusive over the whole lane. */
  exclusive: boolean
}

/** The admission lane one `begin(...)` queues in, resolved from its policy. */
interface Lane {
  /** `KeyState` key. */
  key: string
  /** Slots of the lane; `Infinity` for a session lane. */
  cap: number
  onOverflow: 'queue' | 'reject'
  maxQueueDepth: number
  queueTimeoutMs: number | undefined
  exclusive: boolean
}

/**
 * Lane label of the requests of a limited session that no model lane gates.
 * The leading control character keeps it apart from every kind and
 * `sharedSlotGroup` label.
 */
const SESSION_LANE = '\u0001session'

/**
 * One queued `begin(...)` awaiting an admission slot. `resolve(true)` hands
 * the waiter the freed slot (it inherits the in-flight count — see
 * `releaseSlot`); `resolve(false)` releases it without a slot (graceful
 * cancel-while-queued, where the request proceeds only to observe its
 * already-aborted signal); `reject(err)` fails the awaiting `begin(...)`.
 */
/** A `begin(...)` between its start and its entry landing in `entries`. */
interface PendingBegin {
  sessionId: string
  /** Resolves once the begin has landed or thrown. */
  settled: Promise<void>
  settle: () => void
}

interface SlotWaiter {
  requestId: string
  sessionId: string
  /** `requestRegistryKey(sessionId, requestId)`; the `waitersById` key. */
  key: string
  kind: RequestKind
  modelId: string | undefined
  enqueuedAt: number
  /** Position in the order waiters queued, across every lane. */
  arrival: number
  /** Started by a caller rather than by the engine inside another request. */
  topLevel: boolean
  /** The request id the usage report shows for this waiter. */
  reportedId: string
  /**
   * Takes one of its session's active places when granted, and is passed over
   * while the session has `maxActive` of them.
   */
  gate: SessionGate | undefined
  resolve: (granted: boolean) => void
  reject: (err: unknown) => void
  /** `queueTimeoutMs` timer, cleared on resolve / reject / drain. */
  timer: ReturnType<typeof setTimeout> | undefined
  /** Exclusive writer (admit only when the lane is empty). */
  exclusive: boolean
  /** This waiter's own slot cap, captured so `drain` restores N-way. */
  cap: number
}

/**
 * Per-`(kind, modelId)` admission state: the count of requests currently
 * holding a slot plus the FIFO queue of waiters. Deleted from `keyStates`
 * as soon as it is fully idle (`active === 0 && waiters.length === 0`) so
 * the map stays proportional to live models, not all models ever seen.
 */
interface KeyState {
  active: number
  waiters: SlotWaiter[]
  /** A writer holds the lane exclusively; no reader may be admitted. */
  exclusiveActive: boolean
  /**
   * Reader cap pinned from the first reader admitted into this lane. Every
   * later reader is measured against it, so a request arriving with a larger
   * cap can't over-admit the shared pool. Reset when the lane goes idle (the
   * `KeyState` is deleted). Undefined until the first reader admits.
   */
  readerCap?: number
}

/**
 * Tuning knobs for the "cancelled-before-begin" bookkeeping set.
 *
 * The race window spans the gap between a `cancel({ requestId })` and
 * the matching operation's `begin(...)`: a `cancel` issued at the same
 * time as the matching `completion(...)` either lands first (and we need
 * to remember it long enough for `begin(...)` to follow) or lands second
 * (and we never touch this set). The gap is tiny, so 30 seconds is overkill
 * but gives slow networks / pause-the-debugger scenarios enough slack while
 * still bounding worst-case retention.
 *
 * The size cap protects against a buggy or malicious caller firing a
 * stream of cancels for ids that never get a `begin(...)` follow-up —
 * each `cancel({ requestId })` that doesn't match an in-flight context
 * inserts one entry, so without a cap the process would grow the map
 * unbounded. At the cap, the oldest entry is evicted.
 *
 * Tweak with care: both bounds appear in the registry race test
 * (`bounded cancel-before-begin set does not grow past its cap`).
 */
const CANCEL_BEFORE_BEGIN_MAX_ENTRIES = 128
const CANCEL_BEFORE_BEGIN_TTL_MS = 30_000

/**
 * Default cap on waiters queued per `(kind, modelId)` when a policy uses
 * `onOverflow: "queue"` without an explicit `maxQueueDepthPerModel`.
 * Bounds memory so a misbehaving client firing a flood of same-model
 * requests can't grow the queue without limit — the (depth + 1)th begin
 * rejects with `RequestRejectedByPolicyError` instead of enqueuing.
 */
const DEFAULT_MAX_QUEUE_DEPTH_PER_MODEL = 64

export function createRequestRegistry(options?: {
  /** Defaults to `getEngineLogger()`. Tests inject a stub. */
  logger?: Logger
  /**
   * Throws when a request may not begin under `sessionId`, called for every
   * session other than the owner. Dispatch checks the session too, but a
   * handler that awaits before its `begin` can reach it after the session
   * closed; this refuses that late begin.
   */
  assertSessionOpen?: (sessionId: string) => void
  /**
   * The limits of a session other than the owner, read when one of its
   * requests begins. `undefined` leaves the session's requests unlimited.
   */
  sessionLimits?: (sessionId: string) => Readonly<SessionLimits> | undefined
}): RequestRegistry {
  // Every per-request map below is keyed by `requestRegistryKey(sessionId,
  // requestId)`, so two sessions reusing one request id never collide and a
  // cancel from one session cannot reach the other's request.
  const entries = new Map<string, RegistryEntry>()
  const policies = new Map<RequestKind, NormalizedPolicy>()
  const logger = options?.logger ?? getEngineLogger()

  /**
   * Per-`(kind, modelId)` admission semaphores. Keyed by
   * `slotKey(kind, modelId)`. Absent until the first gated `begin(...)`
   * for that key; removed again the moment the key is idle.
   */
  const keyStates = new Map<string, KeyState>()
  /**
   * Reverse index from a queued waiter's `requestId` to its slot so
   * `cancel({ requestId })` can pull a still-queued request out of the
   * FIFO in O(1) without scanning every `KeyState`.
   */
  const waitersById = new Map<string, { key: string; waiter: SlotWaiter }>()
  /**
   * Begins that have started but not yet landed in `entries`: reserved
   * synchronously at `begin(...)` start and cleared once the entry lands (or
   * the begin throws). A same-tick second `begin(...)` with the same id runs
   * before the first reaches `entries`/`waitersById`, so without this it
   * would slip past the duplicate check and both would execute. A session
   * drain also consults it: a begin suspended in admission is in neither
   * `entries` nor (once granted) `waitersById`, and would otherwise start its
   * work after the session closed.
   */
  const pendingBegins = new Map<string, PendingBegin>()
  // The transport signal of each call the host is dispatching, by the key its
  // request begins under: see `bindTransportSignal`.
  const transportSignals = new Map<string, AbortSignalLike & { readonly reason?: unknown }>()
  // The deadline of each call dispatch is running, by the key its request
  // begins under: see `bindDeadline`.
  const deadlines = new Map<string, DeadlineClock>()
  // A request begun with another request's signal as its parent runs under
  // that request's deadline.
  const deadlineBySignal = new WeakMap<object, DeadlineClock>()
  // Models being torn down: a begin(...) for one starts aborted. The barrier
  // half of cancelAndDrain — catches begins its scan can't see yet.
  const drainingModels = new Set<string>()
  // Entries whose disposal has started but not finished. disposeEntry removes
  // from `entries` before unwinding, so a drain must consult this too or it
  // would return while a request is still tearing down natively.
  const disposingEntries = new Set<RegistryEntry>()
  // Request ids whose entry is mid-disposal. disposeEntry drops the id from
  // `entries` before its async scope unwinds; without this the id looks free
  // during that gap, so a same-id begin could activate concurrently with the
  // still-tearing-down request and a cancel would land as a cancel-before-begin
  // tripwire that aborts a later reuse. Held until teardown completes.
  const disposingIds = new Set<string>()
  // The signals of registered requests. A begin whose parent signal is one of
  // them is the engine's own work inside that request: it counts under the
  // request, so a session limit never makes it wait for its parent's place.
  const entryBySignal = new WeakMap<object, RegistryEntry>()
  // First turns bound with `bindFirstTurn`, by registry key, to the completion
  // each passes its place to.
  const firstTurns = new Map<string, RegistryEntry>()
  // Active places each limited session holds: requests admitted under its
  // limits whose teardown has not finished.
  const sessionPlaces = new Map<string, number>()
  // Counts waiters as they queue, so waiters in different lanes can be ordered
  // by arrival; two can queue within the same millisecond.
  let waiterArrivals = 0

  function logLifecycle(
    event: 'begin' | 'cancel' | 'end' | 'deadline',
    ctx: RequestContext,
    durationMs?: number
  ): void {
    const modelId = ctx.modelId !== undefined ? ctx.modelId : '-'
    const base = `[request-lifecycle] ${event} sessionId=${ctx.sessionId} requestId=${ctx.requestId} kind=${ctx.kind} modelId=${modelId} state=${ctx.state}`
    const line = durationMs !== undefined ? `${base} durationMs=${durationMs}` : base
    // `failed` end emits at `warn` so log shippers can alert on
    // `level>=warn` for this prefix without parsing `state=failed`
    // out of the message body. Everything else stays at `info`.
    if (event === 'end' && ctx.state === 'failed') {
      logger.warn(line)
    } else {
      logger.info(line)
    }
  }

  /**
   * "Cancelled-before-begin" tripwire. A
   * `cancel({ requestId })` whose target isn't yet in `entries` records
   * the id here; the subsequent `begin({ requestId: <same id> })` then
   * aborts the new controller before returning. Map order is insertion
   * order — the iterator's first key is the oldest entry, which makes
   * the size-cap eviction free.
   *
   * Invariants:
   *   - Every read path (`begin`, `cancel`-by-id) calls
   *     `pruneCancelBeforeBeginExpired()` first so a 30s+ stale entry
   *     never decides a fresh `begin(...)`.
   *   - Insertion enforces the size cap by evicting the oldest entry
   *     when at capacity — a malicious client cannot grow this map
   *     unbounded.
   *   - On a successful `begin(...)` match, the entry is consumed
   *     (removed) so a second `begin(...)` with the same id (which
   *     would itself throw `RequestIdConflictError`) doesn't see a
   *     phantom pre-cancel.
   */
  const cancelledBeforeBegin = new Map<string, CancelBeforeBeginEntry>()

  // Requests announced before their begin(); see `reserve`. A cancel that
  // matches one is kept on it, not in the shared cancel-before-begin markers,
  // so it lasts exactly as long as the reservation.
  interface Reservation {
    token: object
    sessionId: string
    modelId: string | undefined
    kind: RequestKind
    cancelled?: CancelBeforeBeginEntry
  }
  const reservations = new Map<string, Reservation>()

  function cancelReservations(
    matches: (reservation: Reservation) => boolean,
    reason: string | undefined
  ): number {
    let cancelled = 0
    for (const [key, reservation] of reservations) {
      // A request already under this id is cancelled as itself.
      if (reservation.cancelled || idInUse(key) || !matches(reservation)) continue
      reservation.cancelled = reason !== undefined ? { at: Date.now(), reason } : { at: Date.now() }
      cancelled++
    }
    return cancelled
  }

  function reserve(opts: {
    requestId: string
    sessionId?: string | undefined
    modelId?: string | undefined
    kind: RequestKind
  }): RequestReservation {
    const sessionId = opts.sessionId ?? OWNER_SESSION_ID
    const key = requestRegistryKey(sessionId, opts.requestId)
    if (reservations.has(key) || idInUse(key)) throw new RequestIdConflictError(opts.requestId)
    const token = {}
    const reservation: Reservation = { token, sessionId, modelId: opts.modelId, kind: opts.kind }
    // A deadline that already passed has told the caller the request stopped.
    const expired = deadlines.get(key)?.error
    if (expired) reservation.cancelled = { at: Date.now(), reason: `deadline:${expired.boundary}` }
    reservations.set(key, reservation)
    return {
      token,
      release() {
        if (reservations.get(key) === reservation) reservations.delete(key)
      }
    }
  }

  function pruneCancelBeforeBeginExpired(now: number = Date.now()): void {
    if (cancelledBeforeBegin.size === 0) return
    const cutoff = now - CANCEL_BEFORE_BEGIN_TTL_MS
    for (const [id, entry] of cancelledBeforeBegin) {
      if (entry.at > cutoff) break // Insertion order ⇒ rest are newer.
      cancelledBeforeBegin.delete(id)
    }
  }

  function recordCancelBeforeBegin(key: string, reason: string | undefined): void {
    const now = Date.now()
    pruneCancelBeforeBeginExpired(now)
    // Re-canceling an id that is already tracked refreshes its TTL but
    // keeps the original reason — the first cancel "won" the race.
    if (cancelledBeforeBegin.has(key)) {
      const existing = cancelledBeforeBegin.get(key)!
      cancelledBeforeBegin.delete(key)
      cancelledBeforeBegin.set(key, { ...existing, at: now })
      return
    }
    if (cancelledBeforeBegin.size >= CANCEL_BEFORE_BEGIN_MAX_ENTRIES) {
      const oldest = cancelledBeforeBegin.keys().next().value
      if (oldest !== undefined) cancelledBeforeBegin.delete(oldest)
    }
    cancelledBeforeBegin.set(key, reason !== undefined ? { at: now, reason } : { at: now })
  }

  function consumeCancelBeforeBegin(key: string): CancelBeforeBeginEntry | undefined {
    pruneCancelBeforeBeginExpired()
    const entry = cancelledBeforeBegin.get(key)
    if (!entry) return undefined
    cancelledBeforeBegin.delete(key)
    return entry
  }

  function slotKey(lane: string, modelId: string): string {
    // NUL separator can't appear in a lane (a closed-union kind or a
    // controlled `sharedSlotGroup` label) or a modelId (a generated handle),
    // so the join is unambiguous.
    return `${lane}\u0000${modelId}`
  }

  /**
   * Pull a waiter out of its queue and tidy up: clear its timeout, drop
   * the reverse index, and delete the `KeyState` if that left it idle.
   * Does NOT settle the waiter's promise — the caller decides whether the
   * removal resolves (granted / graceful cancel) or rejects (timeout /
   * teardown).
   */
  function removeWaiter(key: string, waiter: SlotWaiter, drainAfter = true): void {
    if (waiter.timer !== undefined) {
      clearTimeout(waiter.timer)
      waiter.timer = undefined
    }
    waitersById.delete(waiter.key)
    const st = keyStates.get(key)
    if (!st) return
    const i = st.waiters.indexOf(waiter)
    if (i >= 0) st.waiters.splice(i, 1)
    // Removing a queued writer can unblock the readers behind it, so drain
    // (which also deletes the KeyState once idle). `cancelAll` passes false:
    // it's tearing every waiter down, so granting one mid-sweep is wrong.
    if (drainAfter) drain(st, key)
    else if (st.active <= 0 && !st.exclusiveActive && st.waiters.length === 0) {
      keyStates.delete(key)
    }
  }

  /**
   * The admission lane a request queues in, or `undefined` when nothing gates
   * it. A request with a policy-capped model lane uses that lane. A request of
   * a limited session that no model lane gates uses its session's own lane,
   * which has no cap of its own, so the session's limits alone decide when it
   * starts.
   */
  function laneFor(
    opts: BeginOpts,
    sessionId: string,
    gate: SessionGate | undefined
  ): Lane | undefined {
    const policy = opts.modelId !== undefined ? policies.get(opts.kind) : undefined
    // The per-request override (the model's own `parallel`) wins over the
    // per-kind default. A non-finite effective cap disables gating entirely.
    const requestedMax = policy ? (opts.maxConcurrentPerModel ?? policy.maxConcurrent) : Infinity
    if (policy && opts.modelId !== undefined && Number.isFinite(requestedMax)) {
      // Lane precedence: the policy's shared group → the kind itself. A shared
      // lane lets unrelated kinds contend for one slot pool per model.
      return {
        key: slotKey(policy.slotGroup ?? opts.kind, opts.modelId),
        cap: clampSlotCount(requestedMax),
        onOverflow: policy.onOverflow,
        maxQueueDepth: policy.maxQueueDepth,
        queueTimeoutMs: policy.queueTimeoutMs,
        exclusive: policy.exclusive
      }
    }
    if (!gate) return undefined
    return {
      key: slotKey(SESSION_LANE, sessionId),
      cap: Infinity,
      onOverflow: 'queue',
      maxQueueDepth: Infinity,
      queueTimeoutMs: undefined,
      exclusive: false
    }
  }

  function placesOf(sessionId: string): number {
    return sessionPlaces.get(sessionId) ?? 0
  }

  function queuedOf(sessionId: string): number {
    let queued = 0
    for (const { waiter } of waitersById.values()) {
      if (waiter.gate && waiter.sessionId === sessionId) queued++
    }
    return queued
  }

  // A waiter whose session already holds all its active places waits without
  // holding up the waiters behind it: the lane passes it over.
  function waiterBlocked(waiter: SlotWaiter): boolean {
    return waiter.gate !== undefined && placesOf(waiter.sessionId) >= waiter.gate.maxActive
  }

  function takePlace(sessionId: string): void {
    sessionPlaces.set(sessionId, placesOf(sessionId) + 1)
  }

  // Frees one of the session's places and admits its waiters the freed place
  // lets through. The lanes are drained in the order the session's waiters
  // arrived, so the place goes to the session's oldest waiting request that a
  // lane can admit, whichever lane it waits in.
  function releasePlace(sessionId: string): void {
    const left = placesOf(sessionId) - 1
    if (left > 0) sessionPlaces.set(sessionId, left)
    else sessionPlaces.delete(sessionId)
    const lanes: Array<{ key: string; st: KeyState; first: number }> = []
    for (const [key, st] of keyStates) {
      let first = Infinity
      for (const waiter of st.waiters) {
        if (waiter.gate && waiter.sessionId === sessionId) first = Math.min(first, waiter.arrival)
      }
      if (first !== Infinity) lanes.push({ key, st, first })
    }
    lanes.sort((a, b) => a.first - b.first)
    for (const { key, st } of lanes) drain(st, key)
  }

  function gateOf(sessionId: string): SessionGate | undefined {
    const limits = options?.sessionLimits?.(sessionId)
    if (limits?.maxActiveRequests === undefined && limits?.maxQueuedRequests === undefined) {
      return undefined
    }
    return {
      maxActive: limits.maxActiveRequests ?? Infinity,
      maxQueued: limits.maxQueuedRequests ?? Infinity
    }
  }

  /**
   * Admission gate. Resolves to `slotKey`, the lane key the caller releases on
   * dispose (`undefined` when no lane gates the request: no policy, no
   * `modelId`, an unbounded limit and no session limit, or an already-aborted
   * parent, which is let through so the normal abort path produces a clean
   * cancelled outcome); `exclusive`, whether it holds the lane as a writer;
   * and `place`, whether it took one of its session's active places.
   *
   * When the lane or the session has no room it either rejects
   * (`RequestRejectedByPolicyError` for `onOverflow: "reject"`, the model's
   * queue-depth cap or `queueTimeoutMs`; `SessionLimitExceededError` when the
   * session already has `maxQueuedRequests` waiting) or enqueues a FIFO waiter
   * and awaits it. The releaser hands a freed slot to the oldest waiter
   * (`resolve(true)`), so `active` is never decremented and re-incremented
   * across a hand-off — that's what guarantees FIFO fairness with no
   * acquire/release race in the single-threaded event loop.
   */
  async function acquireSlot(
    opts: BeginOpts,
    sessionId: string,
    registryKey: string,
    deadline: DeadlineClock | undefined,
    gate: SessionGate | undefined,
    topLevel: boolean,
    reportedId: string
  ): Promise<{ slotKey: string | undefined; exclusive: boolean; place: boolean }> {
    // A parent (process-shutdown) signal that's already aborted: don't
    // queue behind live work that may never drain — let begin() proceed
    // and abort immediately via the parentSignal path.
    if (opts.parentSignal?.aborted) return { slotKey: undefined, exclusive: false, place: false }
    const lane = laneFor(opts, sessionId, gate)
    if (!lane) return { slotKey: undefined, exclusive: false, place: false }

    const modelId = opts.modelId
    const key = lane.key
    const maxConcurrent = lane.cap
    let st = keyStates.get(key)
    if (!st) {
      st = { active: 0, waiters: [], exclusiveActive: false }
      keyStates.set(key, st)
    }

    const exclusive = lane.exclusive
    // A reader admits below the lane's pinned cap (see `readerCap`); an exclusive
    // writer needs the lane empty. A queued waiter (of any kind) blocks admission
    // so a writer isn't starved by a steady reader stream, unless its session's
    // limit holds it back. For reader-only lanes without limited sessions
    // `waiters` is empty whenever `active < cap`, so this guard is a no-op there.
    const readerCap = st.readerCap ?? maxConcurrent
    const laneHasRoom =
      !st.waiters.some((waiter) => !waiterBlocked(waiter)) &&
      !st.exclusiveActive &&
      (exclusive ? st.active === 0 : st.active < readerCap)
    const sessionHasRoom = !gate || placesOf(sessionId) < gate.maxActive
    if (laneHasRoom && sessionHasRoom) {
      if (exclusive) {
        st.exclusiveActive = true
      } else {
        st.active++
        if (st.readerCap === undefined) st.readerCap = maxConcurrent
      }
      if (gate) takePlace(sessionId)
      return { slotKey: key, exclusive, place: gate !== undefined }
    }

    if (!laneHasRoom && lane.onOverflow === 'reject') {
      throw new RequestRejectedByPolicyError(
        opts.requestId,
        opts.kind,
        modelId ?? '-',
        `another ${opts.kind} request is already running on this model`
      )
    }

    // A lane that refuses instead of queueing never queues a request, so one
    // its session's places hold back is refused too, whatever the session's
    // `maxQueuedRequests`: by the time a place freed, another request could
    // hold the model, and the request would wait for the model as well.
    if (gate && lane.onOverflow === 'reject') {
      if (st.active <= 0 && !st.exclusiveActive && st.waiters.length === 0) keyStates.delete(key)
      throw new SessionLimitExceededError(sessionId, 'maxActiveRequests', gate.maxActive)
    }

    // Past this point the request is queued, also when the lane has room and
    // only its session's limit holds it back, so the model's queue bound applies.
    if (st.waiters.length >= lane.maxQueueDepth) {
      throw new RequestRejectedByPolicyError(
        opts.requestId,
        opts.kind,
        modelId ?? '-',
        `request queue for this model is full (${st.waiters.length} waiting)`
      )
    }

    if (gate && queuedOf(sessionId) >= gate.maxQueued) {
      if (
        keyStates.get(key) === st &&
        st.active <= 0 &&
        !st.exclusiveActive &&
        st.waiters.length === 0
      ) {
        keyStates.delete(key)
      }
      throw !sessionHasRoom && gate.maxQueued === 0
        ? new SessionLimitExceededError(sessionId, 'maxActiveRequests', gate.maxActive)
        : new SessionLimitExceededError(sessionId, 'maxQueuedRequests', gate.maxQueued)
    }

    // A parent abort while queued must not leave this begin behind a busy lane
    // until the lane frees: pull it out the way a cancel by id would, so it
    // resumes at once into an aborted context. A parent abort after the grant
    // is seen when the context is created.
    const parent = opts.parentSignal
    const onParentAbortWhileQueued = () => {
      const queued = waitersById.get(registryKey)
      if (!queued) return
      const reason = typeof parent?.reason === 'string' ? parent.reason : undefined
      cancelQueuedWaiterGracefully(queued.key, queued.waiter, reason)
    }
    parent?.addEventListener('abort', onParentAbortWhileQueued, { once: true })

    const queue = st
    let granted: boolean
    try {
      granted = await new Promise<boolean>((resolve, reject) => {
        const waiter: SlotWaiter = {
          requestId: opts.requestId,
          sessionId,
          key: registryKey,
          kind: opts.kind,
          modelId,
          enqueuedAt: Date.now(),
          arrival: waiterArrivals++,
          topLevel,
          reportedId,
          gate,
          resolve,
          reject,
          timer: undefined,
          exclusive,
          cap: maxConcurrent
        }
        if (lane.queueTimeoutMs !== undefined) {
          const timeoutMs = lane.queueTimeoutMs
          waiter.timer = setTimeout(() => {
            removeWaiter(key, waiter)
            reject(
              new RequestRejectedByPolicyError(
                opts.requestId,
                opts.kind,
                modelId ?? '-',
                `timed out waiting ${timeoutMs}ms for a slot on this model`
              )
            )
          }, timeoutMs)
        }
        queue.waiters.push(waiter)
        waitersById.set(registryKey, { key, waiter })
        deadline?.startQueue((error) => {
          removeWaiter(key, waiter)
          reject(error)
        })
      })
    } finally {
      deadline?.endQueue()
      parent?.removeEventListener('abort', onParentAbortWhileQueued)
    }

    // A granted waiter took its session's place in `drain`.
    return granted
      ? { slotKey: key, exclusive, place: gate !== undefined }
      : { slotKey: undefined, exclusive: false, place: false }
  }

  /**
   * Grant the lane to as many FIFO-head waiters as now fit: an exclusive writer
   * only when the lane is idle, readers up to each one's own cap. Stops at the
   * first head that can't be admitted, so FIFO order holds. A waiter whose
   * session holds all its active places is passed over, not waited for, so one
   * session's backlog never holds up another session's requests. Deletes the
   * `KeyState` once fully idle.
   */
  function drain(st: KeyState, key: string): void {
    let index = 0
    while (index < st.waiters.length) {
      const head = st.waiters[index]
      if (head === undefined) break
      if (waiterBlocked(head)) {
        index++
        continue
      }
      if (head.exclusive) {
        if (st.exclusiveActive || st.active > 0) break
        st.exclusiveActive = true
      } else {
        const readerCap = st.readerCap ?? head.cap
        if (st.exclusiveActive || st.active >= readerCap) break
        st.active++
        if (st.readerCap === undefined) st.readerCap = head.cap
      }
      st.waiters.splice(index, 1)
      waitersById.delete(head.key)
      if (head.timer !== undefined) {
        clearTimeout(head.timer)
        head.timer = undefined
      }
      if (head.gate) takePlace(head.sessionId)
      head.resolve(true)
    }
    if (st.active <= 0 && !st.exclusiveActive && st.waiters.length === 0) {
      keyStates.delete(key)
    }
  }

  /**
   * Release a held slot, then hand the freed capacity to waiters. Called from
   * `disposeEntry` after the scope has fully unwound, so its deferred teardown
   * (for llama.cpp completion, disposing the run response that stops native
   * decode) has run before the next same-model request is admitted.
   */
  function releaseSlot(key: string, wasExclusive: boolean): void {
    const st = keyStates.get(key)
    if (!st) return
    if (wasExclusive) st.exclusiveActive = false
    else st.active--
    drain(st, key)
  }

  function cancelEntry(entry: RegistryEntry, reason?: string): boolean {
    if (entry.controller.signal.aborted) return false
    entry.ctx.state = 'cancelling'
    entry.controller.abort(reason)
    logLifecycle('cancel', entry.ctx)
    return true
  }

  async function disposeEntry(entry: RegistryEntry, outcome: RequestOutcome): Promise<void> {
    if (entry.scope.disposed || entry.disposing) return
    entry.disposing = true
    disposingEntries.add(entry)
    // Keep the id reserved across async teardown so a same-id begin can't
    // activate concurrently and a cancel can't strand a tripwire for a reuse.
    disposingIds.add(entry.ctx.registryKey)
    entry.ctx.state = outcome
    entry.detachParent()
    logLifecycle('end', entry.ctx, Date.now() - entry.startedAt)
    // Pull the entry out before unwinding so observers (e.g. a `cancel(...)`
    // racing with dispose) don't see a half-disposed context.
    entries.delete(entry.ctx.registryKey)
    try {
      await entry.scope[Symbol.asyncDispose]()
    } finally {
      // Release the admission slot only after the scope has fully unwound:
      // the shared llama.cpp context / addon job is torn down in scope
      // cleanup, so the next queued same-model request must not be admitted
      // (and start decoding) until this one has actually let go. `finally`
      // guarantees the slot is freed even if a deferred cleanup throws,
      // otherwise a throwing teardown would strand the queue forever.
      if (entry.slotKey !== undefined) releaseSlot(entry.slotKey, entry.exclusive)
      if (entry.holdsPlace) {
        // A completion's first turn hands its place to the completion, which
        // keeps it to its end; the session's count does not change.
        const completion = entry.passesPlaceTo
        if (completion?.awaitingPlace && !completion.disposing) {
          completion.awaitingPlace = false
          completion.holdsPlace = true
          // The completion became active when its first turn was admitted.
          completion.activeSince = entry.activeSince
        } else {
          releasePlace(entry.ctx.sessionId)
        }
      }
      disposingEntries.delete(entry)
      if (entry.ctx.modelId !== undefined) {
        recordRequestEnded(entry.ctx.modelId, outcome === 'completed')
      }
      // The id is free for reuse only now that native teardown is complete.
      disposingIds.delete(entry.ctx.registryKey)
      entry.ctx.overdue = false
      // Signal any `cancelAndDrain` waiting on this request that its native
      // teardown is complete.
      entry.resolveDisposed()
    }
  }

  function idInUse(registryKey: string): boolean {
    return (
      entries.has(registryKey) ||
      waitersById.has(registryKey) ||
      pendingBegins.has(registryKey) ||
      disposingIds.has(registryKey)
    )
  }

  function bindTransportSignal(
    requestId: string,
    sessionId: string | undefined,
    signal: AbortSignalLike & { readonly reason?: unknown }
  ): () => void {
    const registryKey = requestRegistryKey(sessionId ?? OWNER_SESSION_ID, requestId)
    // As bindDeadline: a reserved id belongs to a request that bound its own
    // signal before reserving, so this signal is another request's.
    if (
      transportSignals.has(registryKey) ||
      idInUse(registryKey) ||
      reservations.has(registryKey)
    ) {
      return () => {}
    }
    transportSignals.set(registryKey, signal)
    return () => {
      if (transportSignals.get(registryKey) === signal) transportSignals.delete(registryKey)
    }
  }

  function bindFirstTurn(
    requestId: string,
    sessionId: string | undefined,
    completion: Pick<RequestContext, 'signal'>
  ): () => void {
    const registryKey = requestRegistryKey(sessionId ?? OWNER_SESSION_ID, requestId)
    const target = entryBySignal.get(completion.signal)
    const unbindSignal = bindTransportSignal(requestId, sessionId, completion.signal)
    if (!target || firstTurns.has(registryKey) || idInUse(registryKey)) return unbindSignal
    firstTurns.set(registryKey, target)
    return () => {
      unbindSignal()
      if (firstTurns.get(registryKey) === target) firstTurns.delete(registryKey)
    }
  }

  function bindDeadline(
    requestId: string,
    sessionId: string | undefined,
    deadline: DeadlineClock
  ): () => void {
    const registryKey = requestRegistryKey(sessionId ?? OWNER_SESSION_ID, requestId)
    // A request binds its deadline before its handler reserves the id, so a
    // reserved id belongs to another request, whose expiry must not cancel it.
    if (deadlines.has(registryKey) || idInUse(registryKey) || reservations.has(registryKey)) {
      return () => {}
    }
    deadlines.set(registryKey, deadline)
    const stopListening = deadline.onExpire((error) => abortOverdue(deadline, error))
    return () => {
      stopListening()
      if (deadlines.get(registryKey) === deadline) deadlines.delete(registryKey)
    }
  }

  // The caller has its error already. The request is only aborted here: its
  // slot is released by `disposeEntry` once native teardown has finished, so
  // the next request never starts on a native context that is still running.
  function abortOverdue(deadline: DeadlineClock, error: DeadlineExceededError): void {
    // A request announced but not begun has no entry yet. Its caller is told it
    // stopped and dispatch unbinds the deadline, so the cancel goes on the
    // reservation, where its begin() finds it.
    for (const [key, bound] of deadlines) {
      const reservation = bound === deadline ? reservations.get(key) : undefined
      if (reservation && !reservation.cancelled) {
        reservation.cancelled = { at: Date.now(), reason: `deadline:${error.boundary}` }
      }
    }
    for (const entry of entries.values()) {
      if (entry.deadline !== deadline) continue
      entry.ctx.overdue = true
      logLifecycle('deadline', entry.ctx, Date.now() - entry.startedAt)
      cancelEntry(entry, `deadline:${error.boundary}`)
    }
    // A request already in teardown still holds its slot. It is not aborted
    // again: its teardown is running.
    for (const entry of disposingEntries) {
      if (entry.deadline !== deadline || entry.ctx.overdue) continue
      entry.ctx.overdue = true
      logLifecycle('deadline', entry.ctx, Date.now() - entry.startedAt)
    }
  }

  async function begin(beginOpts: BeginOpts): Promise<ManagedRequestContext> {
    const sessionId = beginOpts.sessionId ?? OWNER_SESSION_ID
    if (sessionId !== OWNER_SESSION_ID) options?.assertSessionOpen?.(sessionId)
    const registryKey = requestRegistryKey(sessionId, beginOpts.requestId)
    // A reserved id belongs to its holder; another request with it is refused,
    // and cannot take over the reservation or a cancel recorded on it.
    const reserved = reservations.get(registryKey)
    if (reserved) {
      if (reserved.token !== beginOpts.reservation) {
        throw new RequestIdConflictError(beginOpts.requestId)
      }
      reservations.delete(registryKey)
    }
    const transportSignal = transportSignals.get(registryKey)
    const opts =
      beginOpts.parentSignal || !transportSignal
        ? beginOpts
        : { ...beginOpts, parentSignal: transportSignal }
    const deadline =
      deadlines.get(registryKey) ??
      (opts.parentSignal ? deadlineBySignal.get(opts.parentSignal) : undefined)
    // A request id is reserved for its whole lifecycle: the time it spends
    // *queued* for an admission slot, while it is active, and while it is
    // tearing down. `waitersById` holds the still-queued begins (not yet in
    // `entries`) and `disposingIds` holds the ones whose async teardown hasn't
    // finished, so a duplicate id must be rejected against all of them —
    // otherwise a second begin with the same id would enqueue behind the first
    // and overwrite its `waitersById` index (unreachable by `cancel(...)`), or
    // activate while the prior request is still releasing its native context.
    if (idInUse(registryKey)) {
      throw new RequestIdConflictError(opts.requestId)
    }
    // Reserve synchronously so a same-tick duplicate begin is rejected before
    // this one reaches `entries`/`waitersById`. Settled on every exit below.
    let settle = () => {}
    const settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    pendingBegins.set(registryKey, { sessionId, settled, settle })
    const settlePending = () => {
      pendingBegins.delete(registryKey)
      settle()
    }

    // A request cancelled BEFORE begin must not queue for a slot on a saturated
    // lane: consume its marker first and skip admission, so it resolves at once
    // into an aborted context holding no slot instead of waiting for the holder.
    const marker = consumeCancelBeforeBegin(registryKey)
    let preCancel = reserved?.cancelled ?? marker

    // Admission control runs before allocation so a rejected begin leaves no
    // controller / scope behind. This may await: a gated `(kind, modelId)` at
    // capacity queues the begin FIFO and resolves once a slot frees (or rejects
    // on overflow / queue-depth cap / timeout).
    // A parent bound to the id (see `bindTransportSignal`) counts like one
    // passed in: a request begun under another request's signal is its child.
    // A completion's first turn (see `bindFirstTurn`) is the exception: it is
    // admitted under its session's limits for the completion, which takes
    // none of its own.
    const firstTurnOf = firstTurns.get(registryKey)
    const passesPlaceTo = firstTurnOf?.awaitingPlace ? firstTurnOf : undefined
    const topLevel =
      passesPlaceTo !== undefined ||
      !(opts.parentSignal !== undefined && entryBySignal.has(opts.parentSignal))
    const sessionGate = sessionId !== OWNER_SESSION_ID ? gateOf(sessionId) : undefined
    const gate = topLevel && !opts.placeFromFirstTurn ? sessionGate : undefined
    const reportedId = passesPlaceTo?.ctx.requestId ?? opts.requestId
    let slotKey: string | undefined
    let exclusive = false
    let holdsPlace = false
    if (!preCancel) {
      // Plain try/catch, not `.catch()`, so admission adds no extra microtask
      // and observers still see the request registered on the same tick.
      let acquired: { slotKey: string | undefined; exclusive: boolean; place: boolean }
      try {
        acquired = await acquireSlot(
          opts,
          sessionId,
          registryKey,
          deadline,
          gate,
          topLevel,
          reportedId
        )
      } catch (err) {
        settlePending()
        throw err
      }
      slotKey = acquired.slotKey
      exclusive = acquired.exclusive
      holdsPlace = acquired.place

      // The only interleaving point in this otherwise synchronous body is the
      // await above. A duplicate id could (astronomically unlikely) have landed
      // while we were queued — re-check and hand the just-acquired slot back
      // rather than stranding it on the conflicting throw.
      if (entries.has(registryKey)) {
        if (slotKey !== undefined) releaseSlot(slotKey, exclusive)
        if (holdsPlace) releasePlace(sessionId)
        settlePending()
        throw new RequestIdConflictError(opts.requestId)
      }

      // A cancel that landed WHILE we were queued resolved acquireSlot with no
      // slot and recorded a marker; consume it so the context starts aborted.
      preCancel = consumeCancelBeforeBegin(registryKey)
    }

    // A begin arriving while its model is being torn down starts aborted — no
    // native work against a model about to be freed.
    const drainReason =
      opts.modelId !== undefined && drainingModels.has(opts.modelId) ? 'modelUnload' : undefined

    const controller = new AbortController()
    const scope = createDisposableScope()
    if (preCancel) {
      controller.abort(preCancel.reason)
    } else if (drainReason) {
      controller.abort(drainReason)
    }

    let detachParent = () => {}
    if (opts.parentSignal) {
      const parent = opts.parentSignal
      if (parent.aborted) {
        controller.abort(parent.reason)
      } else {
        const onParentAbort = () => controller.abort(parent.reason)
        parent.addEventListener('abort', onParentAbort, { once: true })
        detachParent = () => parent.removeEventListener('abort', onParentAbort)
      }
    }

    const ctx: RequestContext = {
      requestId: opts.requestId,
      sessionId,
      registryKey,
      kind: opts.kind,
      modelId: opts.modelId,
      signal: controller.signal,
      scope,
      // Land the context in `cancelling` from the outset whenever the
      // controller was already aborted by `begin(...)` itself — either
      // the Stop-button race (`preCancel`) or a `parentSignal` that was
      // already aborted at begin time. Both branches abort the
      // controller above, so without this guard observers would see a
      // momentarily-`running` context with an already-aborted signal.
      state: preCancel || drainReason || opts.parentSignal?.aborted ? 'cancelling' : 'running',
      overdue: false,
      touch: () => deadline?.touch(),
      startLoadDeadline: () => deadline?.startLoad()
    }

    let resolveDisposed: () => void = () => {}
    const disposed = new Promise<void>((resolve) => {
      resolveDisposed = resolve
    })
    const entry: RegistryEntry = {
      ctx,
      topLevel,
      holdsPlace,
      // Only a session with limits has a place to pass; elsewhere the
      // completion is reported from its begin, like any request.
      awaitingPlace: opts.placeFromFirstTurn === true && sessionGate !== undefined,
      passesPlaceTo,
      reportedId,
      activeSince: Date.now(),
      controller,
      scope,
      detachParent,
      startedAt: Date.now(),
      slotKey,
      exclusive,
      disposing: false,
      disposed,
      resolveDisposed,
      deadline
    }
    entries.set(registryKey, entry)
    if (ctx.modelId !== undefined) recordRequestStarted(ctx.modelId)
    entryBySignal.set(controller.signal, entry)
    settlePending()
    logLifecycle('begin', ctx)
    if (deadline) {
      deadlineBySignal.set(controller.signal, deadline)
      // A deadline that passed between the grant and this point found no entry.
      if (deadline.error) abortOverdue(deadline, deadline.error)
      else if (opts.waitsOnCaller) deadline.pause()
      else deadline.admitted()
    }

    return {
      get requestId() {
        return ctx.requestId
      },
      get sessionId() {
        return ctx.sessionId
      },
      get registryKey() {
        return ctx.registryKey
      },
      get kind() {
        return ctx.kind
      },
      get modelId() {
        return ctx.modelId
      },
      get signal() {
        return ctx.signal
      },
      get scope() {
        return ctx.scope
      },
      get state() {
        return ctx.state
      },
      set state(next: RequestState) {
        ctx.state = next
      },
      get overdue() {
        return ctx.overdue
      },
      get deadlineError() {
        return deadline?.error
      },
      touch: ctx.touch,
      startLoadDeadline: ctx.startLoadDeadline,
      [Symbol.asyncDispose]: async () => {
        await disposeEntry(entry, derivedTerminalState(ctx))
      }
    }
  }

  function get(requestId: string, sessionId: string = OWNER_SESSION_ID): RequestContext | null {
    return entries.get(requestRegistryKey(sessionId, requestId))?.ctx ?? null
  }

  function list(): RequestContext[] {
    return Array.from(entries.values(), (e) => e.ctx)
  }

  function sessionRequests(sessionId: string): SessionRequestSnapshot[] {
    const snapshots: SessionRequestSnapshot[] = []
    for (const { waiter } of waitersById.values()) {
      if (waiter.sessionId !== sessionId || !waiter.topLevel) continue
      snapshots.push({
        requestId: waiter.reportedId,
        kind: waiter.kind,
        modelId: waiter.modelId,
        state: 'queued',
        since: waiter.enqueuedAt
      })
    }
    for (const entry of [...entries.values(), ...disposingEntries]) {
      if (entry.ctx.sessionId !== sessionId || !entry.topLevel) continue
      // A completion shows as its first turn until that turn passes it its
      // place, and as itself after; never both.
      if (entry.awaitingPlace) continue
      if (entry.passesPlaceTo && !entry.passesPlaceTo.awaitingPlace) continue
      snapshots.push({
        requestId: entry.reportedId,
        kind: entry.ctx.kind,
        modelId: entry.ctx.modelId,
        state: 'active',
        since: entry.activeSince
      })
    }
    return snapshots
  }

  function overdue(): RequestContext[] {
    const all = [...entries.values(), ...disposingEntries]
    return all.filter((entry) => entry.ctx.overdue).map((entry) => entry.ctx)
  }

  /**
   * Cancel a still-queued waiter the same way the Stop-button race is
   * handled: record a cancel-before-begin so its `begin(...)` — which
   * resumes the instant we `resolve(false)` (without a slot) — observes the
   * cancel and returns an already-aborted context. The request thus ends in
   * a clean `cancelled` state rather than throwing.
   */
  function cancelQueuedWaiterGracefully(key: string, waiter: SlotWaiter, reason?: string): void {
    recordCancelBeforeBegin(waiter.key, reason)
    removeWaiter(key, waiter)
    waiter.resolve(false)
  }

  function cancel(target: CancelTarget): number {
    let cancelled = 0
    if ('requestId' in target) {
      const registryKey = requestRegistryKey(target.sessionId ?? OWNER_SESSION_ID, target.requestId)
      const entry = entries.get(registryKey)
      if (entry) {
        if (cancelEntry(entry, target.reason)) cancelled++
        return cancelled
      }
      // Queued (still waiting for an admission slot)? It has no controller
      // yet, so cancel it through the cancel-before-begin tripwire: pull it
      // from the FIFO and let its begin() resume into an aborted context.
      // Counted as one — unlike the pure race below, this targets a known
      // in-flight (queued) begin, so the Stop button feels responsive
      // instead of waiting for the slot to free first.
      const queued = waitersById.get(registryKey)
      if (queued) {
        cancelQueuedWaiterGracefully(queued.key, queued.waiter, target.reason)
        return cancelled + 1
      }
      // Announced but not begun: its begin() starts aborted, and the cancel ends
      // with the reservation.
      const reserved = reservations.get(registryKey)
      if (reserved) {
        if (reserved.cancelled) return cancelled
        reserved.cancelled =
          target.reason !== undefined
            ? { at: Date.now(), reason: target.reason }
            : { at: Date.now() }
        return cancelled + 1
      }
      // Mid-disposal: the request already reached a terminal outcome and is
      // releasing its native context. There is nothing to cancel, and a
      // cancel-before-begin marker would wrongly abort a later begin that
      // reuses this id once teardown frees it.
      if (disposingIds.has(registryKey)) return cancelled
      // Stop-button race: the cancel beat its own
      // `begin(...)`. Record the cancel so the next matching `begin`
      // aborts immediately. The return value stays 0 — no in-flight
      // request was matched, which is still the truth — but the
      // *effective* cancel will land when the begin arrives.
      recordCancelBeforeBegin(registryKey, target.reason)
      return cancelled
    }
    const matchesSession = (sessionId: string): boolean =>
      'allModels' in target
        ? sessionId === target.sessionId
        : target.allSessions === true || sessionId === (target.sessionId ?? OWNER_SESSION_ID)
    const matchesWork = (modelId: string | undefined, kind: RequestKind): boolean => {
      if ('allModels' in target) return true
      if (modelId !== target.modelId) return false
      return !target.kind || kind === target.kind
    }
    for (const entry of entries.values()) {
      if (!matchesSession(entry.ctx.sessionId)) continue
      if (!matchesWork(entry.ctx.modelId, entry.ctx.kind)) continue
      if (cancelEntry(entry, target.reason)) cancelled++
    }
    // Queued waiters aren't in `entries`; drain the ones matching this
    // model (and optional kind) so a broad `cancel({ modelId })` doesn't
    // strand them behind a request that's being cancelled out from under
    // them. Snapshot first — `removeWaiter` mutates `waitersById`.
    for (const { key, waiter } of Array.from(waitersById.values())) {
      if (!matchesSession(waiter.sessionId)) continue
      if (!matchesWork(waiter.modelId, waiter.kind)) continue
      cancelQueuedWaiterGracefully(key, waiter, target.reason)
      cancelled++
    }
    // Announced requests have not begun yet: their begin() starts aborted.
    cancelled += cancelReservations(
      (reservation) =>
        matchesSession(reservation.sessionId) && matchesWork(reservation.modelId, reservation.kind),
      target.reason
    )
    return cancelled
  }

  function cancelAll(reason: 'shutdown' | 'modelUnload'): Promise<void> {
    for (const entry of entries.values()) {
      cancelEntry(entry, reason)
    }
    // Drain every queued waiter so a shutdown / model-unload sweep can't
    // leave a `begin(...)` promise hung forever — which would in turn block
    // the unload waiting on a request that never resolves. Unlike the
    // targeted cancels above these *reject* rather than resolve-into-
    // aborted: the model / process they queued against is being torn down,
    // so there is nothing left for them to run. Snapshot first —
    // `removeWaiter` mutates `waitersById`.
    for (const { key, waiter } of Array.from(waitersById.values())) {
      removeWaiter(key, waiter, false)
      waiter.reject(
        new RequestRejectedByPolicyError(
          waiter.requestId,
          waiter.kind,
          waiter.modelId ?? '-',
          `queued request cancelled (${reason})`
        )
      )
    }
    // Fire-and-forget the abort; each handler unwinds on its own dispose path.
    return Promise.resolve()
  }

  // Cancel and drain every request for a model, then run `teardown` with the
  // admission barrier held — any begin for the model (including one still
  // suspended in admission) starts aborted — lifting it afterward. Scoped so the
  // barrier can't be left raised.
  async function withModelDraining(modelId: string, teardown: () => Promise<void>): Promise<void> {
    drainingModels.add(modelId)
    try {
      // Abort each active request and collect its disposal promise, so we wait
      // for every handler's scope to fully unwind (native context freed, slot
      // released) before teardown. Snapshot first — `disposeEntry` mutates
      // `entries`.
      const draining: Array<Promise<void>> = []
      for (const entry of entries.values()) {
        if (entry.ctx.modelId !== modelId) continue
        cancelEntry(entry, 'modelUnload')
        draining.push(entry.disposed)
      }
      // Requests already mid-disposal are out of `entries` but may still be
      // tearing down natively — wait for them too.
      for (const entry of disposingEntries) {
        if (entry.ctx.modelId === modelId) draining.push(entry.disposed)
      }
      // Queued waiters never held a slot, so just abort their begins.
      for (const { key, waiter } of Array.from(waitersById.values())) {
        if (waiter.modelId === modelId) cancelQueuedWaiterGracefully(key, waiter, 'modelUnload')
      }
      // Announced requests begin after the drain, so mark them now.
      cancelReservations((reservation) => reservation.modelId === modelId, 'modelUnload')
      await Promise.all(draining)
      await teardown()
    } finally {
      drainingModels.delete(modelId)
    }
  }

  // Cancel every request a session owns and wait for the active ones to finish
  // disposing. A begin still in admission, queued or granted but not yet
  // landed, is marked cancelled first and waited for, so it lands as an aborted
  // context before the active scan runs; its handler disposes it on its own and
  // a model release after this goes through `withModelDraining`, which waits
  // for those too.
  async function drainSession(sessionId: string, reason: string): Promise<number> {
    let cancelled = cancelReservations((reservation) => reservation.sessionId === sessionId, reason)
    const landing: Array<Promise<void>> = []
    for (const [key, pending] of pendingBegins) {
      if (pending.sessionId !== sessionId) continue
      const queued = waitersById.get(key)
      if (queued) cancelQueuedWaiterGracefully(queued.key, queued.waiter, reason)
      else recordCancelBeforeBegin(key, reason)
      landing.push(pending.settled)
      cancelled++
    }
    await Promise.all(landing)
    const draining: Array<Promise<void>> = []
    for (const entry of entries.values()) {
      if (entry.ctx.sessionId !== sessionId) continue
      if (cancelEntry(entry, reason)) cancelled++
      draining.push(entry.disposed)
    }
    for (const entry of disposingEntries) {
      if (entry.ctx.sessionId === sessionId) draining.push(entry.disposed)
    }
    await Promise.all(draining)
    return cancelled
  }

  async function end(
    requestId: string,
    outcome: RequestOutcome,
    sessionId: string = OWNER_SESSION_ID
  ): Promise<void> {
    const entry = entries.get(requestRegistryKey(sessionId, requestId))
    if (!entry) return
    await disposeEntry(entry, outcome)
  }

  function policy(opts: ConcurrencyPolicy): void {
    policies.set(opts.kind, normalizePolicy(opts))
  }

  return {
    begin,
    reserve,
    get,
    list,
    sessionRequests,
    overdue,
    cancel,
    cancelAll,
    withModelDraining,
    drainSession,
    end,
    policy,
    bindTransportSignal,
    bindFirstTurn,
    bindDeadline,
    // Test-only: lets the registry race tests assert the bound
    // invariants on the internal "cancelled-before-begin" set without
    // exposing it as a public surface. Kept off the `RequestRegistry`
    // interface (typed via the augmented return type below) so handler
    // code can't depend on it accidentally.
    __cancelBeforeBeginSize: () => cancelledBeforeBegin.size,
    // Test-only: the number of live per-`(kind, modelId)` admission
    // states. Lets the queue tests assert the map empties on drain /
    // dispose (no `KeyState` leak). Also off the public interface.
    __keyStateSize: () => keyStates.size,
    // Test-only: the number of sessions holding active places, so the limit
    // tests can assert a session's accounting is gone once its work has ended.
    __sessionPlacesSize: () => sessionPlaces.size
  } as RequestRegistry & {
    __cancelBeforeBeginSize: () => number
    __keyStateSize: () => number
    __sessionPlacesSize: () => number
  }
}

// A finite slot count floored to an integer >= 1: a value below 1 would gate
// every request forever and a fractional one could over-admit. Callers gate on
// `Number.isFinite` first — Infinity means "ungated" and must stay Infinity.
function clampSlotCount(count: number): number {
  return Math.max(1, Math.floor(count))
}

/**
 * Resolve a `ConcurrencyPolicy` to concrete numbers, applying defaults and
 * the deprecated `oneAtATimePerModel` alias. Done once at registration so
 * the `begin(...)` hot path reads plain numbers.
 */
function normalizePolicy(opts: ConcurrencyPolicy): NormalizedPolicy {
  let maxConcurrent: number
  let onOverflow: 'queue' | 'reject'

  if (opts.maxConcurrentPerModel !== undefined) {
    maxConcurrent = opts.maxConcurrentPerModel
    onOverflow = opts.onOverflow ?? 'queue'
  } else if (opts.oneAtATimePerModel === true) {
    // Legacy alias: at most one in-flight per model, reject the rest.
    maxConcurrent = 1
    onOverflow = opts.onOverflow ?? 'reject'
  } else {
    // Nothing configured (includes `oneAtATimePerModel: false`) ⇒ no gating.
    maxConcurrent = Infinity
    onOverflow = opts.onOverflow ?? 'queue'
  }

  if (Number.isFinite(maxConcurrent)) maxConcurrent = clampSlotCount(maxConcurrent)

  return {
    maxConcurrent,
    onOverflow,
    maxQueueDepth: opts.maxQueueDepthPerModel ?? DEFAULT_MAX_QUEUE_DEPTH_PER_MODEL,
    queueTimeoutMs: opts.queueTimeoutMs,
    slotGroup: opts.sharedSlotGroup,
    exclusive: opts.exclusive === true
  }
}

/**
 * Test-only knobs exported for `request-registry.test.ts` so the bound
 * assertions can pin the documented limits without re-reading them via
 * fragile string comparison. **Not part of the public surface.**
 *
 * @internal
 */
export const __requestRegistryTestHooks = {
  cancelBeforeBeginMaxEntries: CANCEL_BEFORE_BEGIN_MAX_ENTRIES,
  cancelBeforeBeginTtlMs: CANCEL_BEFORE_BEGIN_TTL_MS,
  defaultMaxQueueDepthPerModel: DEFAULT_MAX_QUEUE_DEPTH_PER_MODEL
}

function derivedTerminalState(ctx: RequestContext): RequestOutcome {
  if (ctx.state === 'failed') return 'failed'
  if (ctx.signal.aborted || ctx.state === 'cancelled') return 'cancelled'
  return 'completed'
}

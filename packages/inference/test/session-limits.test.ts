import test from 'brittle'
import { createRequestRegistry, type ManagedRequestContext } from '@/runtime/request-registry'
import { SessionLimitExceededError as LimitError } from '@/errors'
import type { SessionLimits } from '@/schemas/session'

const SessionLimitExceededError = LimitError as unknown as new () => Error

// A session's requests are admitted under the limits its owner set: at most
// `maxActiveRequests` active and `maxQueuedRequests` waiting. These tests run
// the request registry with a fixed limit table, the way the engine runs it
// with the limits of its open sessions.

function registryWith(limits: Record<string, SessionLimits>) {
  const registry = createRequestRegistry({ sessionLimits: (sessionId) => limits[sessionId] })
  return registry as typeof registry & {
    __sessionPlacesSize: () => number
    __keyStateSize: () => number
  }
}

// The error a begin was refused with; fails the test when the begin succeeded.
async function refusal(promise: Promise<ManagedRequestContext>): Promise<LimitError> {
  const outcome = await promise.then(
    (ctx) => ctx,
    (error: unknown) => error
  )
  if (!(outcome instanceof LimitError)) throw new Error('the begin was not refused by a limit')
  return outcome
}

// Resolves on the next turn of the event loop, after every queued admission
// has had the chance to run.
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function begun(promise: Promise<ManagedRequestContext>) {
  const state: { ctx: ManagedRequestContext | undefined; error: unknown } = {
    ctx: undefined,
    error: undefined
  }
  promise.then(
    (ctx) => {
      state.ctx = ctx
    },
    (error: unknown) => {
      state.error = error
    }
  )
  return state
}

test('limits: a session at maxActiveRequests with no queue is refused, other sessions are not', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 0 } })
  await using first = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'loadModel' })

  const error = await refusal(r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'loadModel' }))
  t.is(error.limit, 'maxActiveRequests', 'the second request of A is refused')
  t.is(error.recoverable, true)
  t.is(r.get('a-2', 'A'), null, 'the refused request left no request behind')
  t.is(r.sessionRequests('A').length, 1)

  await using other = await r.begin({ requestId: 'b-1', sessionId: 'B', kind: 'loadModel' })
  await using owner = await r.begin({ requestId: 'o-1', kind: 'loadModel' })
  t.is(other.state, 'running', 'a session without limits is not affected')
  t.is(owner.state, 'running', 'the owner is never limited')
  t.is(first.state, 'running')
})

test('limits: a request past maxActiveRequests waits, and one past maxQueuedRequests is refused', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 1 } })
  const first = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'embeddings' })
  const second = begun(r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'embeddings' }))
  await settle()
  t.is(second.ctx, undefined, 'the second request waits for the session’s active place')
  t.alike(
    r.sessionRequests('A').map((request) => [request.requestId, request.state]),
    [
      ['a-2', 'queued'],
      ['a-1', 'active']
    ]
  )

  await t.exception(
    r.begin({ requestId: 'a-3', sessionId: 'A', kind: 'embeddings' }),
    SessionLimitExceededError
  )
  const refused = await refusal(r.begin({ requestId: 'a-4', sessionId: 'A', kind: 'embeddings' }))
  t.is(refused.limit, 'maxQueuedRequests')

  await first[Symbol.asyncDispose]()
  await settle()
  t.is(second.ctx?.state, 'running', 'the waiting request starts once the active one has ended')
  await second.ctx?.[Symbol.asyncDispose]()
  t.is(r.sessionRequests('A').length, 0)
  t.is(r.__sessionPlacesSize(), 0, 'no place is left once the session has no work')
})

test('limits: a session waiting on its own limit does not hold up other sessions on a shared model', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 2 })
  const a1 = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'completion', modelId: 'm' })
  const a2 = begun(r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'completion', modelId: 'm' }))
  await settle()
  t.is(a2.ctx, undefined, 'A’s second request waits although the model has a free slot')

  const b1 = begun(r.begin({ requestId: 'b-1', sessionId: 'B', kind: 'completion', modelId: 'm' }))
  await settle()
  t.is(b1.ctx?.state, 'running', 'B takes the free slot ahead of A’s waiting request')

  await a1[Symbol.asyncDispose]()
  await settle()
  t.is(a2.ctx?.state, 'running', 'A’s waiting request takes the slot A freed')
  await a2.ctx?.[Symbol.asyncDispose]()
  await b1.ctx?.[Symbol.asyncDispose]()
  t.is(r.__keyStateSize(), 0)
  t.is(r.__sessionPlacesSize(), 0)
})

test('limits: requests waiting on their session’s limit count against the model’s queue depth', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 2, maxQueueDepthPerModel: 2 })
  const a1 = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'completion', modelId: 'm' })
  const waiting = [
    begun(r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'completion', modelId: 'm' })),
    begun(r.begin({ requestId: 'a-3', sessionId: 'A', kind: 'completion', modelId: 'm' }))
  ]
  await settle()
  t.ok(
    waiting.every((state) => state.ctx === undefined && state.error === undefined),
    'two requests of A wait for its active place although the model has a free slot'
  )

  await t.exception(
    r.begin({ requestId: 'a-4', sessionId: 'A', kind: 'completion', modelId: 'm' }),
    /request queue for this model is full/,
    'a third waiting request is refused by the model’s queue depth'
  )

  for (const id of ['a-2', 'a-3']) r.cancel({ requestId: id, sessionId: 'A' })
  await settle()
  await a1[Symbol.asyncDispose]()
  for (const state of waiting) await state.ctx?.[Symbol.asyncDispose]()
  t.is(r.__keyStateSize(), 0)
  t.is(r.__sessionPlacesSize(), 0)
})

test('limits: a freed place goes to the session’s oldest waiting request across models', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 2 })
  // B's request makes m2's lane the older of the two lanes.
  await using other = await r.begin({
    requestId: 'b-1',
    sessionId: 'B',
    kind: 'completion',
    modelId: 'm2'
  })
  const a1 = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'completion', modelId: 'm1' })
  const older = begun(
    r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'completion', modelId: 'm1' })
  )
  const newer = begun(
    r.begin({ requestId: 'a-3', sessionId: 'A', kind: 'completion', modelId: 'm2' })
  )
  await settle()

  await a1[Symbol.asyncDispose]()
  await settle()
  t.is(older.ctx?.state, 'running', 'the request that waited longest takes the freed place')
  t.is(newer.ctx, undefined, 'the newer request keeps waiting')

  await older.ctx?.[Symbol.asyncDispose]()
  await settle()
  t.is(newer.ctx?.state, 'running')
  await newer.ctx?.[Symbol.asyncDispose]()
  t.is(other.state, 'running')
})

test('limits: a request on a refusing model is refused, not queued, when its session is full', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 4 } })
  r.policy({ kind: 'diffusion', maxConcurrentPerModel: 1, onOverflow: 'reject' })
  await using first = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'embeddings' })
  const lanes = r.__keyStateSize()

  const refused = await refusal(
    r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'diffusion', modelId: 'd' })
  )
  t.is(refused.limit, 'maxActiveRequests', 'refused although the session may still queue')
  t.alike(
    r.sessionRequests('A').map((request) => request.requestId),
    ['a-1'],
    'the refused request left nothing queued'
  )
  t.is(r.__keyStateSize(), lanes, 'the refused request left no lane behind')
  t.is(first.state, 'running')
})

test('limits: a model full of other sessions’ work counts against maxQueuedRequests', async (t) => {
  const r = registryWith({ A: { maxQueuedRequests: 1 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 1 })
  await using busy = await r.begin({
    requestId: 'b-1',
    sessionId: 'B',
    kind: 'completion',
    modelId: 'm'
  })
  const a1 = begun(r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'completion', modelId: 'm' }))
  await settle()
  t.is(a1.ctx, undefined)
  const refused = await refusal(
    r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'completion', modelId: 'm' })
  )
  t.is(refused.limit, 'maxQueuedRequests')
  t.is(busy.state, 'running')
  r.cancel({ requestId: 'a-1', sessionId: 'A' })
  await settle()
  await a1.ctx?.[Symbol.asyncDispose]()
})

test('limits: cancelling a waiting request frees its queue place without touching other work', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 1 } })
  await using first = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'embeddings' })
  await using other = await r.begin({ requestId: 'b-1', sessionId: 'B', kind: 'embeddings' })
  const second = begun(r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'embeddings' }))
  await settle()

  t.is(r.cancel({ requestId: 'a-2', sessionId: 'A' }), 1)
  await settle()
  t.is(second.ctx?.signal.aborted, true, 'the cancelled request starts aborted, holding no place')
  await second.ctx?.[Symbol.asyncDispose]()
  t.is(first.state, 'running')
  t.is(other.state, 'running')

  const third = begun(r.begin({ requestId: 'a-3', sessionId: 'A', kind: 'embeddings' }))
  await settle()
  t.is(third.error, undefined, 'the freed queue place takes a new request')
  r.cancel({ requestId: 'a-3', sessionId: 'A' })
  await settle()
  await third.ctx?.[Symbol.asyncDispose]()
})

test('limits: losing a session ends its work and clears its accounting, other sessions keep running', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 2 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 2 })
  const active = await r.begin({
    requestId: 'a-1',
    sessionId: 'A',
    kind: 'completion',
    modelId: 'm'
  })
  active.signal.addEventListener('abort', () => {
    void active[Symbol.asyncDispose]()
  })
  const queued = begun(
    r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'completion', modelId: 'm' })
  )
  await using other = await r.begin({
    requestId: 'b-1',
    sessionId: 'B',
    kind: 'completion',
    modelId: 'm'
  })
  await settle()

  const draining = r.drainSession('A', 'sessionClosed')
  await settle()
  t.is(queued.ctx?.signal.aborted, true, 'the waiting request starts aborted')
  await queued.ctx?.[Symbol.asyncDispose]()
  t.is(await draining, 2)

  t.alike(r.sessionRequests('A'), [])
  t.is(r.__sessionPlacesSize(), 0, 'the session holds no place after it is gone')
  t.is(other.state, 'running', 'the other session’s request is not touched')
  t.is(other.signal.aborted, false)
})

// A completion with tools as the orchestrator registers it: its own entry takes
// no place, and its first turn is admitted under the session's limits for it.
async function completionWithFirstTurn(
  r: ReturnType<typeof registryWith>,
  sessionId: string,
  modelId: string
) {
  const completion = await r.begin({
    requestId: 'c',
    sessionId,
    kind: 'completion',
    modelId,
    maxConcurrentPerModel: Infinity,
    placeFromFirstTurn: true
  })
  const unbind = r.bindFirstTurn('c-turn-0', sessionId, completion)
  const firstTurn = r.begin({ requestId: 'c-turn-0', sessionId, kind: 'completion', modelId })
  void firstTurn.then(unbind, unbind)
  return { completion, firstTurn }
}

const reportOf = (r: ReturnType<typeof registryWith>, sessionId: string) =>
  r.sessionRequests(sessionId).map((request) => [request.requestId, request.state])

test('limits: a completion’s first turn is admitted under the session’s limits and passes its place on', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 1 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 1 })
  const busy = await r.begin({ requestId: 'b-1', sessionId: 'B', kind: 'completion', modelId: 'm' })
  const { completion, firstTurn } = await completionWithFirstTurn(r, 'A', 'm')
  const turn = begun(firstTurn)
  await settle()
  t.is(turn.ctx, undefined, 'the first turn waits for the busy model')
  t.alike(reportOf(r, 'A'), [['c', 'queued']], 'the completion is reported as queued')
  t.is(r.__sessionPlacesSize(), 0, 'it holds no place while it waits')

  // Long enough that queued time would show in the active time.
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  await busy[Symbol.asyncDispose]()
  await settle()
  t.is(turn.ctx?.state, 'running')
  t.alike(reportOf(r, 'A'), [['c', 'active']])
  const activeSince = r.sessionRequests('A')[0]?.since

  await turn.ctx?.[Symbol.asyncDispose]()
  t.alike(
    reportOf(r, 'A'),
    [['c', 'active']],
    'the completion keeps the place after its first turn'
  )
  t.is(
    r.sessionRequests('A')[0]?.since,
    activeSince,
    'the completion is active since its first turn was admitted, not since it queued'
  )
  const other = begun(r.begin({ requestId: 'a-2', sessionId: 'A', kind: 'embeddings' }))
  await settle()
  t.is(other.ctx, undefined, 'another request of the session waits for the completion’s place')

  await completion[Symbol.asyncDispose]()
  await settle()
  t.is(other.ctx?.state, 'running', 'the place passes on when the completion ends')
  await other.ctx?.[Symbol.asyncDispose]()
  t.is(r.__sessionPlacesSize(), 0)
  t.alike(reportOf(r, 'A'), [])
})

test('limits: a completion’s first turn on a busy model is refused when the session may not queue', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 2, maxQueuedRequests: 0 } })
  r.policy({ kind: 'completion', maxConcurrentPerModel: 1 })
  await using busy = await r.begin({
    requestId: 'b-1',
    sessionId: 'B',
    kind: 'completion',
    modelId: 'm'
  })
  const { completion, firstTurn } = await completionWithFirstTurn(r, 'A', 'm')
  const refused = await refusal(firstTurn)
  t.is(refused.limit, 'maxQueuedRequests')
  t.alike(reportOf(r, 'A'), [], 'nothing of the completion is reported')
  await completion[Symbol.asyncDispose]()
  t.is(r.__sessionPlacesSize(), 0, 'no place is left behind')
  t.is(busy.state, 'running')
})

test('limits: a request begun under an id bound to another request’s signal is its child', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 0 } })
  await using parent = await r.begin({ requestId: 'a-1', sessionId: 'A', kind: 'completion' })
  const unbind = r.bindTransportSignal('a-1-turn', 'A', parent.signal)
  await using child = await r.begin({ requestId: 'a-1-turn', sessionId: 'A', kind: 'completion' })
  unbind()
  t.is(child.state, 'running', 'the child starts without a place of its own')
  t.alike(
    r.sessionRequests('A').map((request) => request.requestId),
    ['a-1'],
    'the session reports only its own request'
  )
})

test('limits: work the engine starts inside a request counts under that request', async (t) => {
  const r = registryWith({ A: { maxActiveRequests: 1, maxQueuedRequests: 0 } })
  await using parent = await r.begin({
    requestId: 'invoke',
    sessionId: 'A',
    kind: 'plugin',
    modelId: 'm'
  })
  await using child = await r.begin({
    requestId: 'inner',
    sessionId: 'A',
    kind: 'embeddings',
    modelId: 'm',
    parentSignal: parent.signal
  })
  t.is(child.state, 'running', 'the inner request does not wait for its parent’s place')
  t.alike(
    r.sessionRequests('A').map((request) => request.requestId),
    ['invoke'],
    'the report lists the request the session started'
  )
})

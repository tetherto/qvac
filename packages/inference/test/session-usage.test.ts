import test from 'brittle'
import {
  registerModel,
  addModelLease,
  getModelEntry,
  getModelIdsLeasedBy,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { handleOpenSession, handleCloseSession } from '@/handlers/session'
import { handleGetSessionUsage } from '@/handlers/session-usage'
import { handleLoadModel } from '@/handlers/load-model/handler'
import { getRequestRegistry } from '@/runtime/index'
import { clearSessions } from '@/runtime/session-registry'
import { SessionLimitExceededError } from '@/errors'
import { ModelType } from '@/schemas'

let counter = 0
function makeId(prefix: string) {
  counter++
  return `${prefix}-${Date.now()}-${counter}`
}

function fakeModel(): AnyModel {
  return {
    load: async () => {},
    unload: () => {},
    pause: () => {},
    run: async () => ({
      iterate: async function* () {},
      await: async () => undefined,
      cancel: async () => {}
    }),
    reload: async () => {}
  }
}

function register(modelId: string, sessionId: string) {
  registerModel(
    modelId,
    {
      model: fakeModel(),
      path: '/models/model.gguf',
      config: {},
      modelType: ModelType.llamacppCompletion
    },
    sessionId
  )
}

function usageOf(sessionId: string) {
  return handleGetSessionUsage({ type: 'getSessionUsage' }).sessions.find(
    (session) => session.sessionId === sessionId
  )
}

test('usage: the report attributes requests and models to each session', async (t) => {
  clearSessions()
  t.teardown(() => clearSessions())
  const sessionId = makeId('usage')
  handleOpenSession({
    type: 'openSession',
    sessionId,
    name: 'indexer',
    grant: [],
    limits: { maxActiveRequests: 2, maxQueuedRequests: 4 }
  })
  const shared = makeId('usage-shared')
  register(shared, OWNER_SESSION_ID)
  addModelLease(shared, sessionId)
  t.teardown(() => unregisterModel(shared))

  await using running = await getRequestRegistry().begin({
    requestId: 'usage-r1',
    sessionId,
    kind: 'embeddings',
    modelId: shared
  })

  const session = usageOf(sessionId)
  t.is(session?.name, 'indexer')
  t.alike(session?.limits, { maxActiveRequests: 2, maxQueuedRequests: 4 })
  t.is(session?.activeRequests, 1)
  t.is(session?.queuedRequests, 0)
  t.alike(
    session?.requests.map((request) => [request.requestId, request.kind, request.state]),
    [['usage-r1', 'embeddings', 'active']]
  )
  t.alike(session?.models, [{ modelId: shared, leases: 2 }], 'the model is shared with the owner')
  t.absent(session && 'grant' in session, 'the report does not show the grant')

  const owner = usageOf(OWNER_SESSION_ID)
  t.ok(owner, 'the owner is in the report')
  t.alike(owner?.models.map((model) => model.modelId).includes(shared), true)
  t.ok(
    handleGetSessionUsage({ type: 'getSessionUsage' }).sharedResources.includes('shared'),
    'the report says what it cannot divide by session'
  )
  t.is(running.state, 'running')
})

test('usage: a load refused by a limit leaves no request and no lease', async (t) => {
  clearSessions()
  t.teardown(() => clearSessions())
  const sessionId = makeId('usage-refused')
  handleOpenSession({
    type: 'openSession',
    sessionId,
    limits: { maxActiveRequests: 1, maxQueuedRequests: 0 }
  })
  await using busy = await getRequestRegistry().begin({
    requestId: 'busy',
    sessionId,
    kind: 'embeddings'
  })

  await t.exception(
    handleLoadModel({
      type: 'loadModel',
      modelSrc: '/models/refused.gguf',
      modelType: ModelType.llamacppCompletion,
      modelConfig: {},
      seed: false,
      sessionId
    }),
    SessionLimitExceededError as unknown as new () => Error
  )
  t.alike(getModelIdsLeasedBy(sessionId), [])
  t.alike(
    usageOf(sessionId)?.requests.map((request) => request.requestId),
    ['busy'],
    'only the request that was running is reported'
  )
  t.is(busy.state, 'running')
})

test('usage: closing a session clears its accounting and keeps the models others hold', async (t) => {
  clearSessions()
  t.teardown(() => clearSessions())
  const sessionId = makeId('usage-close')
  handleOpenSession({
    type: 'openSession',
    sessionId,
    limits: { maxActiveRequests: 1, maxQueuedRequests: 1 }
  })
  const shared = makeId('usage-close-shared')
  register(shared, OWNER_SESSION_ID)
  addModelLease(shared, sessionId)
  t.teardown(() => unregisterModel(shared))

  const registry = getRequestRegistry() as ReturnType<typeof getRequestRegistry> & {
    __sessionPlacesSize: () => number
  }
  // `plugin` requests have no model lane, so the owner's request below runs
  // beside the session's on the same model.
  const running = await registry.begin({
    requestId: 'close-r1',
    sessionId,
    kind: 'plugin',
    modelId: shared
  })
  running.signal.addEventListener('abort', () => {
    void running[Symbol.asyncDispose]()
  })
  const queued = registry.begin({ requestId: 'close-r2', sessionId, kind: 'embeddings' })
  await using ownerWork = await registry.begin({
    requestId: 'owner-r1',
    kind: 'plugin',
    modelId: shared
  })
  t.is(usageOf(sessionId)?.queuedRequests, 1)

  const closing = handleCloseSession({ type: 'closeSession', sessionId })
  const queuedCtx = await queued
  t.is(queuedCtx.signal.aborted, true)
  const whileClosing = usageOf(sessionId)
  t.is(whileClosing?.closing, true, 'a closing session stays in the report, marked closing')
  t.ok(
    whileClosing?.requests.some((request) => request.requestId === 'close-r2'),
    'the report shows the work still shutting down'
  )
  await queuedCtx[Symbol.asyncDispose]()
  const response = await closing

  t.is(response.cancelled, 2)
  t.alike(response.releasedModels, [shared])
  t.is(usageOf(sessionId), undefined, 'the closed session is gone from the report')
  t.alike(registry.sessionRequests(sessionId), [])
  t.is(registry.__sessionPlacesSize(), 0)
  t.alike(Array.from(getModelEntry(shared)!.leases), [OWNER_SESSION_ID])
  t.is(ownerWork.signal.aborted, false, 'the owner’s request on the shared model keeps running')
})

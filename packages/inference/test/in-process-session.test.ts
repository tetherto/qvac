import test from 'brittle'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import Buffer from 'bare-buffer'
import { z } from 'zod'
import { send, close } from '@/dispatch'
import { openSession } from '@/api/session'
import { cancel } from '@/api/cancel'
import { classify } from '@/api/classify'
import { diffusion } from '@/api/diffusion'
import { ocr } from '@/api/ocr'
import { upscale } from '@/api/upscale'
import { video } from '@/api/video'
import { worldStep, worldCreateScene } from '@/api/world'
import { audioGen, audioEdit, audioUnderstand } from '@/api/audio-gen'
import { vla, vlaHparams, vlaSetEmbodiment } from '@/api/vla'
import { unloadModel } from '@/api/unload-model'
import { getModelInfo } from '@/api/get-model-info'
import { assessModelFit } from '@/api/assess-model-fit'
import { getSystemResources } from '@/api/get-system-resources'
import { getRuntimeCapabilities } from '@/api/get-runtime-capabilities'
import { getReadiness } from '@/api/readiness'
import { heartbeat } from '@/api/heartbeat'
import { state } from '@/api/state'
import { modelRegistryList, modelRegistrySearch, modelRegistryGetModel } from '@/api/registry'
import { startRpcServer, stopRpcServer, discoverRpcServers } from '@/api/rpc-server'
import { registerPlugin, clearPlugins } from '@/plugins'
import {
  addModelLease,
  getModelEntry,
  registerModel,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import { clearSessions } from '@/runtime/session-registry'
import {
  hasActiveStreamForModel,
  startLoggingStreamForModel,
  stopLoggingStreamForModel
} from '@/api/logging-stream-registry'
import { getAppLogger } from '@/logging/index'
import type { Request } from '@/schemas'
import type { PluginHandlerContext, QvacPlugin } from '@/schemas/plugin'
import {
  CapabilityNotGrantedError,
  SessionLimitExceededError,
  DeadlineExceededError,
  InferenceCancelledError,
  OwnerOnlyError,
  SessionNotOpenError,
  SessionInvalidatedError
} from '@/errors'
import { ERROR_CODES } from '@/schemas/errors'
import { cleanupForTerminate, isInitialized } from '@/runtime/lifecycle'

env['HOME'] = path.join(os.tmpdir(), `qvac-inference-test-${os.pid()}`)

const PLUGIN_TYPE = 'in-process-session-test'
const MODEL_ID = 'in-process-session-model'

function setup() {
  const seen = { started: 0 }
  const plugin = {
    modelType: PLUGIN_TYPE,
    displayName: 'In-process session',
    addonPackage: '@qvac/in-process-session-test',
    loadConfigSchema: z.looseObject({}),
    skipPrimaryModelPathValidation: true,
    createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
    handlers: {
      wait: {
        requestSchema: z.object({}),
        responseSchema: z.object({}),
        streaming: false,
        handler: async (_request: unknown, _input: unknown, context?: PluginHandlerContext) => {
          seen.started++
          const signal = context!.signal!
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve()
            else signal.addEventListener('abort', () => resolve(), { once: true })
          })
          return {}
        }
      }
    }
  } as unknown as QvacPlugin
  clearPlugins()
  clearSessions()
  registerPlugin(plugin)
  registerModel(MODEL_ID, {
    model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
    path: '/tmp/model.bin',
    config: {},
    modelType: PLUGIN_TYPE as never
  })
  return seen
}

async function teardown() {
  unregisterModel(MODEL_ID)
  clearSessions()
  await close()
  clearPlugins()
}

function waitInvoke(requestId: string): Request {
  return {
    type: 'pluginInvoke',
    modelId: MODEL_ID,
    handler: 'wait',
    params: {},
    requestId
  } as unknown as Request
}

async function untilStarted(seen: { started: number }, count: number) {
  while (seen.started < count) await new Promise<void>((resolve) => setTimeout(resolve, 5))
}

test('rpcOptions.sessionId runs an in-process call as that session', async (t) => {
  setup()
  try {
    const session = await openSession({ name: 'run' })
    await t.exception(
      send({ type: 'suspend' } as Request, { sessionId: session.sessionId }),
      OwnerOnlyError as unknown as new () => Error,
      'an owner-only operation is refused from the session'
    )
    await t.exception(
      send({ type: 'heartbeat' } as Request, { sessionId: 'never-opened' }),
      SessionNotOpenError as unknown as new () => Error,
      'a session that is not open is refused'
    )
    await session.close()
  } finally {
    await teardown()
  }
})

test("the owner's autoClose unload leaves the runtime up while a session is open", async (t) => {
  setup()
  try {
    const session = await openSession({ name: 'run' })
    await unloadModel({ modelId: MODEL_ID, autoClose: true })
    await t.execution(
      send({ type: 'heartbeat' } as Request, { sessionId: session.sessionId }),
      'the session is still open'
    )
    await session.close()
  } finally {
    await teardown()
  }
})

test('a failed ocr run rejects stats with the same error as blocks', async (t) => {
  setup()
  try {
    const run = ocr({ modelId: MODEL_ID, image: Buffer.from(IMAGE) }, NOT_OPEN)
    await t.exception(run.blocks, SessionNotOpenError as unknown as new () => Error)
    await t.exception(run.stats, SessionNotOpenError as unknown as new () => Error)

    const streamed = ocr({ modelId: MODEL_ID, image: Buffer.from(IMAGE), stream: true }, NOT_OPEN)
    await t.exception(
      (async () => {
        for await (const _ of streamed.blockStream) {
          // drain
        }
      })(),
      SessionNotOpenError as unknown as new () => Error
    )
    await t.exception(streamed.stats, SessionNotOpenError as unknown as new () => Error)
  } finally {
    await teardown()
  }
})

test("an in-process unload releases only the caller's lease; close releases the session's", async (t) => {
  setup()
  try {
    const session = await openSession({ name: 'run' })
    addModelLease(MODEL_ID, session.sessionId)

    await unloadModel({ modelId: MODEL_ID })
    t.ok(getModelEntry(MODEL_ID), "the session's lease keeps the model loaded")

    const report = await session.close()
    t.alike(report.releasedModels, [MODEL_ID])
    t.is(getModelEntry(MODEL_ID), null, 'the last holder released it')
  } finally {
    await teardown()
  }
})

test('closing a session stops the log stream of a model it unloads, so a reload logs through the new logger', async (t) => {
  setup()
  try {
    const kept = await openSession({ name: 'kept' })
    addModelLease(MODEL_ID, kept.sessionId)
    startLoggingStreamForModel(MODEL_ID, getAppLogger())
    await kept.close()
    t.ok(hasActiveStreamForModel(MODEL_ID), 'the owner still holds the model, so its stream stays')

    const session = await openSession({ name: 'last' })
    addModelLease(MODEL_ID, session.sessionId)
    await unloadModel({ modelId: MODEL_ID })
    t.ok(hasActiveStreamForModel(MODEL_ID), "the session's lease keeps the model and its stream")

    await session.close()
    t.absent(
      hasActiveStreamForModel(MODEL_ID),
      'the close unloaded the model and stopped its stream'
    )

    startLoggingStreamForModel(MODEL_ID, getAppLogger())
    t.ok(hasActiveStreamForModel(MODEL_ID), 'a reload starts a stream for its logger')
    stopLoggingStreamForModel(MODEL_ID)
  } finally {
    await teardown()
  }
})

test("an in-process call outside the session's grant is refused", async (t) => {
  setup()
  try {
    const session = await openSession({ grant: ['runtime/getModelInfo'] })
    await t.exception(
      modelRegistryList({ sessionId: session.sessionId }),
      CapabilityNotGrantedError as unknown as new () => Error
    )
    await session.close()
  } finally {
    await teardown()
  }
})

test("an in-process call beyond the session's limits is refused", async (t) => {
  const seen = setup()
  try {
    const session = await openSession({ limits: { maxActiveRequests: 1, maxQueuedRequests: 0 } })
    const running = send(waitInvoke('first'), { sessionId: session.sessionId })
    running.catch(() => {})
    await untilStarted(seen, 1)
    await t.exception(
      send(waitInvoke('second'), { sessionId: session.sessionId }),
      SessionLimitExceededError as unknown as new () => Error
    )
    await session.close()
  } finally {
    await teardown()
  }
})

test('an in-process call naming a closed session is refused', async (t) => {
  setup()
  try {
    const session = await openSession()
    await session.close()
    await t.exception(
      heartbeat({ sessionId: session.sessionId }),
      SessionNotOpenError as unknown as new () => Error
    )
  } finally {
    await teardown()
  }
})

test('a second close() throws SessionInvalidatedError (closed)', async (t) => {
  setup()
  try {
    const session = await openSession()
    await session.close()
    try {
      await session.close()
      t.fail('the second close resolved')
    } catch (error) {
      t.ok(error instanceof SessionInvalidatedError)
      t.is((error as SessionInvalidatedError).reason, 'closed')
      t.is((error as SessionInvalidatedError).code, ERROR_CODES.SESSION_ENDED)
    }
  } finally {
    await teardown()
  }
})

interface Assert {
  fail(message: string): void
  ok(value: unknown): void
  is(actual: unknown, expected: unknown): void
}

async function expectShutdown(t: Assert, closing: Promise<unknown>) {
  try {
    await closing
    t.fail('the close resolved')
  } catch (error) {
    t.ok(error instanceof SessionInvalidatedError)
    t.is((error as SessionInvalidatedError).reason, 'shutdown')
  }
}

test('a session opening while the engine closes ends with the engine, and its close() does not start the runtime', async (t) => {
  setup()
  try {
    await heartbeat()
    const opening = openSession()
    await close()
    let session
    try {
      session = await opening
    } catch {
      // The open may be refused by the shutdown instead; then there is no handle.
    }
    if (session) await expectShutdown(t, session.close())
    t.absent(isInitialized(), 'the runtime was not started again')
  } finally {
    await teardown()
  }
})

test("close() made while the engine's close() is running throws (shutdown) and does not start the runtime", async (t) => {
  setup()
  try {
    const session = await openSession()
    const closingEngine = close()
    await expectShutdown(t, session.close())
    await closingEngine
    t.absent(isInitialized(), 'the runtime was not started again')
  } finally {
    await teardown()
  }
})

test('a handle from before an engine restart throws (shutdown) and leaves the new runtime alone', async (t) => {
  setup()
  try {
    const old = await openSession()
    await close()
    setup()
    const current = await openSession()
    await expectShutdown(t, old.close())
    await t.execution(
      heartbeat({ sessionId: current.sessionId }),
      "the new runtime's session is still open"
    )
    await current.close()
  } finally {
    await teardown()
  }
})

test('close() after cleanupForTerminate() throws (shutdown)', async (t) => {
  setup()
  try {
    const session = await openSession()
    await cleanupForTerminate()
    await expectShutdown(t, session.close())
  } finally {
    await teardown()
  }
})

test("close() after the engine's close() throws SessionInvalidatedError (shutdown) without starting the runtime", async (t) => {
  setup()
  try {
    const session = await openSession()
    await close()
    t.absent(isInitialized(), 'the engine is closed')
    try {
      await session.close()
      t.fail('the close resolved')
    } catch (error) {
      t.ok(error instanceof SessionInvalidatedError)
      t.is((error as SessionInvalidatedError).reason, 'shutdown')
    }
    t.absent(isInitialized(), 'the close did not start the runtime again')
  } finally {
    await teardown()
  }
})

test('rpcOptions.deadline bounds an in-process call', async (t) => {
  setup()
  try {
    await t.exception(
      send(waitInvoke('bounded'), { deadline: { runMs: 50 } }),
      DeadlineExceededError as unknown as new () => Error
    )
  } finally {
    await teardown()
  }
})

test("cancel with rpcOptions.sessionId reaches only that session's requests", async (t) => {
  const seen = setup()
  try {
    const a = await openSession({ name: 'a' })
    const b = await openSession({ name: 'b' })
    const running = send(waitInvoke('shared-id'), { sessionId: a.sessionId })
    let settled = false
    running.then(
      () => (settled = true),
      () => (settled = true)
    )
    await untilStarted(seen, 1)

    await cancel({ requestId: 'shared-id' }, { sessionId: b.sessionId })
    await cancel({ requestId: 'shared-id' })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    t.is(settled, false, "neither another session's nor the owner's cancel reached it")

    const report = await a.close()
    await t.exception(running, InferenceCancelledError as unknown as new () => Error)
    t.is(report.cancelled, 1, 'closing the session cancelled its running request')
    await b.close()
  } finally {
    await teardown()
  }
})

const IMAGE = new Uint8Array([0xff, 0xd8, 0xff])
const AUDIO = new Uint8Array(16)
const NOT_OPEN = { sessionId: 'never-opened' }

// A call reaches dispatch with its rpcOptions when the session it names is
// checked there: a session that is not open is refused before any handler runs.
const typedCalls: Array<[string, () => Promise<unknown>]> = [
  ['classify', () => classify({ modelId: MODEL_ID, image: IMAGE }, NOT_OPEN)],
  ['ocr', () => ocr({ modelId: MODEL_ID, image: Buffer.from(IMAGE) }, NOT_OPEN).blocks],
  ['diffusion', () => diffusion({ modelId: MODEL_ID, prompt: 'a cat' }, NOT_OPEN).outputs],
  ['upscale', () => upscale({ modelId: MODEL_ID, image: IMAGE }, NOT_OPEN).outputs],
  [
    'video',
    () => video({ modelId: MODEL_ID, mode: 'txt2vid', prompt: 'a cat' } as never, NOT_OPEN).outputs
  ],
  ['worldStep', () => worldStep({ modelId: MODEL_ID, keys: {} } as never, NOT_OPEN).frames],
  [
    'worldCreateScene',
    () =>
      worldCreateScene({ modelId: MODEL_ID, prompt: 'a room', image: IMAGE } as never, NOT_OPEN)
        .stats
  ],
  ['audioGen', () => audioGen({ modelId: MODEL_ID, caption: 'piano' } as never, NOT_OPEN).audio],
  [
    'audioEdit',
    () =>
      audioEdit(
        {
          modelId: MODEL_ID,
          sourceAudio: AUDIO,
          operations: [{ type: 'repaint', caption: 'piano', start: 0 }]
        },
        NOT_OPEN
      ).audio
  ],
  [
    'audioUnderstand',
    () => audioUnderstand({ modelId: MODEL_ID, sourceAudio: AUDIO } as never, NOT_OPEN).description
  ],
  [
    'vla',
    () =>
      vla(
        {
          modelId: MODEL_ID,
          images: [IMAGE],
          imgWidth: 1,
          imgHeight: 1,
          state: new Float32Array(1),
          tokens: new Int32Array(1),
          mask: new Int32Array(1)
        } as never,
        NOT_OPEN
      )
  ],
  ['vlaHparams', () => vlaHparams({ modelId: MODEL_ID }, NOT_OPEN)],
  [
    'vlaSetEmbodiment',
    () => vlaSetEmbodiment({ modelId: MODEL_ID, embodiment: 'libero_sim' }, NOT_OPEN)
  ],
  ['unloadModel', () => unloadModel({ modelId: MODEL_ID }, NOT_OPEN)],
  ['cancel', () => cancel({ requestId: 'r' }, NOT_OPEN)],
  ['getModelInfo', () => getModelInfo({ name: 'any' }, NOT_OPEN)],
  [
    'assessModelFit',
    () => assessModelFit({ models: [{ modelSrc: '/m.gguf', modelType: 'llm' }] } as never, NOT_OPEN)
  ],
  ['getSystemResources', () => getSystemResources(undefined, NOT_OPEN)],
  ['getRuntimeCapabilities', () => getRuntimeCapabilities(NOT_OPEN)],
  ['getReadiness', () => getReadiness(NOT_OPEN)],
  ['heartbeat', () => heartbeat(NOT_OPEN)],
  ['state', () => state(NOT_OPEN)],
  ['modelRegistryList', () => modelRegistryList(NOT_OPEN)],
  ['modelRegistrySearch', () => modelRegistrySearch({}, NOT_OPEN)],
  ['modelRegistryGetModel', () => modelRegistryGetModel('a/b', 'hf', NOT_OPEN)],
  ['startRpcServer', () => startRpcServer({}, NOT_OPEN)],
  ['stopRpcServer', () => stopRpcServer({ serverId: 's' } as never, NOT_OPEN)],
  ['discoverRpcServers', () => discoverRpcServers({ topic: 'lab' }, NOT_OPEN)]
]

for (const [name, call] of typedCalls) {
  test(`${name} runs as the session in its rpcOptions`, async (t) => {
    setup()
    try {
      await t.exception((async () => call())(), SessionNotOpenError as unknown as new () => Error)
    } finally {
      await teardown()
    }
  })
}

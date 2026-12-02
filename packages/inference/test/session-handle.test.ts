import test from 'brittle'
import env from 'bare-env'
import os from 'bare-os'
import path from 'bare-path'
import { openSession, type QvacSession } from '@/api/session'
import { subscribeServerLogs } from '@/api/subscribe-logs'
import { close } from '@/dispatch'
import { clearPlugins, registerPlugin } from '@/plugins'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { clearSessions } from '@/runtime/session-registry'
import type { SessionOperationName } from '@/session/handle'
import { resetSessionRegistry } from '@/session/record'
import {
  CapabilityNotGrantedError,
  SessionGrantInvalidError,
  SessionInvalidatedError
} from '@/errors'
import {
  ENDPOINT_MODEL_ID,
  ENDPOINT_MODEL_TYPE,
  WAIT_PERMISSION,
  makeEndpointPlugin
} from './fixtures/endpoint-plugin'

env['HOME'] = path.join(os.tmpdir(), `qvac-inference-session-handle-test-${os.pid()}`)

// A direct host opens sessions on the engine in its own process. The handle is
// the one `@qvac/sdk` builds over RPC, here built over the in-process
// operations, so each of its calls has to reach the engine as the session.

/** Sessions whose `wait` stream the engine aborted, in order. */
const aborted: (string | undefined)[] = []

async function withRuntime(body: () => Promise<void>): Promise<void> {
  clearPlugins()
  clearSessions()
  resetSessionRegistry()
  aborted.length = 0
  registerPlugin(makeEndpointPlugin((sessionId) => aborted.push(sessionId)))
  registerModel(ENDPOINT_MODEL_ID, {
    model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
    path: '/tmp/endpoint-test.bin',
    config: {},
    modelType: ENDPOINT_MODEL_TYPE as never
  })
  try {
    await body()
  } finally {
    unregisterModel(ENDPOINT_MODEL_ID)
    clearSessions()
    await close()
    clearPlugins()
    resetSessionRegistry()
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  return undefined
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('a session opened in process is limited to its grant', async function (t) {
  await withRuntime(async () => {
    const session = openSession({ name: 'scoped', grant: [WAIT_PERMISSION] })
    await session.opened
    t.alike(session.grant, [WAIT_PERMISSION])

    const heartbeat = await session.heartbeat()
    t.is(heartbeat.type, 'heartbeat', 'a call that needs no permission runs')

    const waiting = session.invokePluginStream<{ n: number }>({
      modelId: ENDPOINT_MODEL_ID,
      handler: 'wait',
      params: {}
    })
    t.alike((await waiting.next()).value, { n: 1 }, 'a granted plugin handler runs')

    const refused = await rejection(session.loggingStream({ id: ENDPOINT_MODEL_ID }).next())
    t.ok(refused instanceof CapabilityNotGrantedError, 'a call outside the grant is refused')
    t.is((refused as CapabilityNotGrantedError).required, 'runtime/loggingStream')
    t.is((refused as CapabilityNotGrantedError).sessionId, session.sessionId)

    await session.cancel({ modelId: ENDPOINT_MODEL_ID })
    await waiting.return(undefined)
    await session.close()
  })
})

test('a cancel through a handle reaches only the requests of its session', async function (t) {
  await withRuntime(async () => {
    const first = openSession({ name: 'first' })
    const second = openSession({ name: 'second' })

    const waiting = first.invokePluginStream({
      modelId: ENDPOINT_MODEL_ID,
      handler: 'wait',
      params: {}
    })
    await waiting.next()

    await second.cancel({ modelId: ENDPOINT_MODEL_ID })
    await sleep(100)
    t.alike(aborted, [], 'the other session cancelled nothing')

    await first.cancel({ modelId: ENDPOINT_MODEL_ID })
    await rejection(waiting.next())
    t.alike(aborted, [first.sessionId], 'the session cancelled its own request')

    await first.close()
    await second.close()
  })
})

test('a grant the runtime cannot give fails the open and every call', async function (t) {
  await withRuntime(async () => {
    const session = openSession({ grant: ['transcription/teleport'] })
    t.ok((await rejection(session.opened)) instanceof SessionGrantInvalidError)
    t.ok(
      (await rejection(session.heartbeat())) instanceof SessionGrantInvalidError,
      'a call on the handle fails with the error of the open'
    )
  })
})

test('closing the engine ends the sessions opened in process', async function (t) {
  await withRuntime(async () => {
    const session = openSession()
    await session.opened
    await close()
    const ended = await rejection(session.heartbeat())
    t.ok(ended instanceof SessionInvalidatedError)
    t.is((ended as SessionInvalidatedError).reason, 'shutdown')
  })
})

test('a log subscription made through a handle ends with its session', async function (t) {
  await withRuntime(async () => {
    const session = openSession({ name: 'logs' })
    await session.opened
    const ownerLines: string[] = []
    const sessionLines: string[] = []
    const unsubscribeOwner = subscribeServerLogs((log) => ownerLines.push(log.message))
    const unsubscribeSession = session.subscribeServerLogs((log) => sessionLines.push(log.message))

    // The engine logs each session it opens. A subscription starts receiving
    // some time after the call returns, so sessions are opened until both
    // subscriptions have reported one.
    let seenByBoth = false
    for (let attempt = 0; attempt < 40 && !seenByBoth; attempt++) {
      const marker = openSession()
      await marker.opened
      await sleep(25)
      seenByBoth = [ownerLines, sessionLines].every((lines) =>
        lines.some((line) => line.includes(marker.sessionId))
      )
      await marker.close()
    }
    t.ok(seenByBoth, 'the subscription of the session receives log lines')

    await session.close()
    const later = openSession()
    await later.opened
    for (let attempt = 0; attempt < 40; attempt++) {
      if (ownerLines.some((line) => line.includes(later.sessionId))) break
      await sleep(25)
    }
    t.ok(
      ownerLines.some((line) => line.includes(later.sessionId)),
      'the owner still receives log lines'
    )
    t.absent(
      sessionLines.some((line) => line.includes(later.sessionId)),
      'the subscription of the closed session receives none'
    )

    unsubscribeSession()
    unsubscribeOwner()
    await later.close()
  })
})

// `subscribeServerLogs` reports a failed stream to the log and not to its
// caller, so the test above covers it instead of the one below.
type HandleOperation =
  Exclude<SessionOperationName, 'subscribeServerLogs'> | 'createVectorIndex' | 'loadVectorIndex'

const modelId = 'm'
const image = '/tmp/image.png'
const audio = '/tmp/audio.wav'
const bytes = new Uint8Array(8)

/**
 * One call per operation of the handle, with arguments that pass the checks an
 * operation makes before it reaches the engine. The record type makes a new
 * operation a compile error until it has a call here.
 */
function callsOf(session: QvacSession): Record<HandleOperation, () => unknown> {
  return {
    loadModel: () => session.loadModel({ modelSrc: '/tmp/model.gguf', modelType: 'llm' }),
    downloadAsset: () => session.downloadAsset({ assetSrc: '/tmp/asset.bin' }),
    unloadModel: () => session.unloadModel({ modelId }),
    completion: () =>
      session.completion({ modelId, history: [{ role: 'user', content: 'a' }], stream: true }),
    batchCompletion: () =>
      session.batchCompletion({
        modelId,
        prompts: [{ history: [{ role: 'user', content: 'a' }] }]
      }),
    embed: () => session.embed({ modelId, text: 'a' }),
    embedBatch: () => session.embedBatch({ modelId, inputs: ['a'] }),
    decide: () =>
      session.decide({
        modelId,
        state: 'a',
        questions: { q: { type: 'choice', criteria: ['b', 'c'], instructions: 'pick one' } }
      }),
    rerank: () => session.rerank({ modelId, query: 'a', documents: ['b'] }),
    transcribe: () => session.transcribe({ modelId, audioChunk: audio }),
    transcribeStream: () => session.transcribeStream({ modelId }),
    bciTranscribe: () => session.bciTranscribe({ modelId, neuralData: new Uint8Array(8) }),
    bciTranscribeStream: () => session.bciTranscribeStream({ modelId }),
    translate: () => session.translate({ modelId, text: 'a', modelType: 'nmt', stream: false }),
    textToSpeech: () => session.textToSpeech({ modelId, text: 'a', inputType: 'text' }),
    textToSpeechStream: () => session.textToSpeechStream({ modelId, inputType: 'text' }),
    finetune: () =>
      session.finetune({
        modelId,
        options: {
          trainDatasetDir: '/tmp/dataset',
          validation: { type: 'none' },
          outputParametersDir: '/tmp/parameters'
        }
      }),
    cancel: () => session.cancel({ modelId }),
    ocr: () => session.ocr({ modelId, image }),
    classify: () => session.classify({ modelId, image: bytes }),
    estimateDisparity: () => session.estimateDisparity({ modelId, left: bytes, right: bytes }),
    diffusion: () => session.diffusion({ modelId, prompt: 'a' }),
    upscale: () => session.upscale({ modelId, image: bytes }),
    video: () => session.video({ modelId, prompt: 'a', mode: 'txt2vid' }),
    worldCreateScene: () => session.worldCreateScene({ modelId, prompt: 'a', image: bytes }),
    worldStep: () => session.worldStep({ modelId }),
    audioGen: () => session.audioGen({ modelId, caption: 'a' }),
    audioEdit: () =>
      session.audioEdit({
        modelId,
        sourceAudio: audio,
        operations: [{ type: 'flow-edit', from: { caption: 'a' }, to: { caption: 'b' } }]
      }),
    audioUnderstand: () => session.audioUnderstand({ modelId, sourceAudio: audio }),
    vla: () =>
      session.vla({
        modelId,
        images: [new Float32Array(3)],
        imgWidth: 1,
        imgHeight: 1,
        state: new Float32Array(1),
        tokens: new Int32Array(1),
        mask: new Uint8Array(1)
      }),
    vlaHparams: () => session.vlaHparams({ modelId }),
    vlaSetEmbodiment: () => session.vlaSetEmbodiment({ modelId, embodiment: 'a' }),
    invokePlugin: () => session.invokePlugin({ modelId, handler: 'h', params: {} }),
    invokePluginStream: () => session.invokePluginStream({ modelId, handler: 'h', params: {} }),
    calcTokens: () => session.calcTokens({ modelId, history: [{ role: 'user', content: 'a' }] }),
    getModelInfo: () => session.getModelInfo({ name: 'a' }),
    getLoadedModelInfo: () => session.getLoadedModelInfo({ modelId }),
    getSystemResources: () => session.getSystemResources(),
    getRuntimeCapabilities: () => session.getRuntimeCapabilities(),
    assessModelFit: () =>
      session.assessModelFit({ models: [{ modelSrc: '/tmp/model.gguf', modelType: 'llm' }] }),
    heartbeat: () => session.heartbeat(),
    loggingStream: () => session.loggingStream({ id: modelId }),
    modelRegistryList: () => session.modelRegistryList(),
    modelRegistrySearch: () => session.modelRegistrySearch({}),
    modelRegistryGetModel: () => session.modelRegistryGetModel('path', 'source'),
    state: () => session.state(),
    discoverRpcServers: () => session.discoverRpcServers({ topic: 'a'.repeat(64) }),
    createVectorIndex: () => session.createVectorIndex({ dim: 8 }),
    loadVectorIndex: () => session.loadVectorIndex({ path: 'index.qvi' })
  }
}

/** Fails a call that neither returns nor fails, so one stuck operation does not stop the test. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    sleep(ms).then(() => {
      throw new Error(`no result after ${ms} ms`)
    })
  ])
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === 'function'
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof (value as Record<symbol, unknown> | null)?.[Symbol.asyncIterator] === 'function'
}

/**
 * The first error a call produces: thrown, rejected, or raised by a promise or
 * stream of the object it returns.
 */
async function firstError(value: unknown, depth = 0): Promise<unknown> {
  if (isPromiseLike(value)) {
    try {
      return await firstError(await value, depth + 1)
    } catch (error) {
      return error
    }
  }
  if (isAsyncIterable(value)) {
    try {
      await value[Symbol.asyncIterator]().next()
    } catch (error) {
      return error
    }
    return undefined
  }
  if (typeof value !== 'object' || value === null || depth > 2) return undefined
  // A member that never settles, such as the `stats` promise of a call whose
  // stream failed, must not hide the error of another member.
  const members = Object.values(value).map((member) => firstError(member, depth + 1))
  return new Promise((resolve) => {
    let pending = members.length
    if (pending === 0) resolve(undefined)
    for (const member of members) {
      void member.then((error) => {
        pending -= 1
        if (error !== undefined || pending === 0) resolve(error)
      })
    }
  })
}

test('every operation of a closed session is refused before it reaches the engine', async function (t) {
  await withRuntime(async () => {
    const session: QvacSession = openSession()
    await session.close()

    for (const [name, call] of Object.entries(callsOf(session))) {
      let error: unknown
      try {
        error = await within(2000, firstError(call()))
      } catch (thrown) {
        error = thrown
      }
      const outcome = error instanceof Error ? error.message.split('\n')[0] : String(error)
      t.ok(error instanceof SessionInvalidatedError, `${name}: ${outcome}`)
    }
  })
})

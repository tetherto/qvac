import test from 'brittle'
import type { SessionOperationName } from '@qvac/inference/surface'
import { createSessionHandle, type QvacSession } from '@/client/session'
import { close } from '@/client/rpc/rpc-client'
import { createSessionRecord, endSession, resetSessionRegistry } from '@/client/session-registry'
import { SessionInvalidatedError } from '@/utils/errors-client'

// The handle gives each operation its session through the operation's options
// argument. An operation that did not get them would be sent as the owner. A
// closed session is refused before anything is sent, so every operation of a
// closed handle has to fail with the session's error and start no worker.

// `subscribeServerLogs` reports a failed stream to the log and not to its
// caller, so it has no call here.
type HandleOperation =
  Exclude<SessionOperationName, 'subscribeServerLogs'> | 'createVectorIndex' | 'loadVectorIndex'

const modelId = 'm'
const image = '/tmp/image.png'
const audio = '/tmp/audio.wav'
const bytes = new Uint8Array(8)

/**
 * One call per operation of the handle, with arguments that pass the checks an
 * operation makes before it reaches the transport. The record type makes a new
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

test('every operation of a closed session is refused before it is sent', async function (t) {
  resetSessionRegistry()
  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const record = createSessionRecord('s-closed', Promise.resolve())
  const session = createSessionHandle(record, undefined, undefined)
  endSession(record, 'closed')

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

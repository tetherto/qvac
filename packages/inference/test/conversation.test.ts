import test from 'brittle'
import { InferenceCancelledError, ModelLoadFailedError } from '@/errors/index'
import { handlePluginInvoke, handlePluginInvokeStream } from '@/handlers/plugin-invoke'
import {
  isConversationBinding,
  type ConversationBinding
} from '@/plugins/builtin/ggml-conversation/binding'
import { ConversationModel } from '@/plugins/builtin/ggml-conversation/model'
import { conversationPlugin } from '@/plugins/builtin/ggml-conversation/plugin'
import { clearPlugins, registerPlugin } from '@/plugins'
import { getRequestRegistry } from '@/runtime/request-context'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import {
  CONVERSATION_MODEL_TYPE,
  conversationConfigSchema,
  conversationRequestSchema,
  conversationToolResultRequestSchema,
  utf8ByteLength,
  type ModelSrcInput,
  type ResolveContext
} from '@/schemas/index'

const STOPPED = JSON.stringify({ type: 'state', state: 'stopped', turn: 0 })

/** Scripted stand-in for the native conversation verbs. */
class FakeNative {
  readonly handle = {}
  opened: Record<string, unknown>[] = []
  queue: string[] = []
  waiting = new Set<string>()
  answers: [string, string][] = []
  stopCalls = 0
  finished = false

  openLiveConversation(options: Record<string, unknown>) {
    this.opened.push(options)
    return this.handle
  }

  pollLiveConversation() {
    return { events: this.queue.splice(0), done: this.finished }
  }

  stopLiveConversation() {
    this.stopCalls++
    if (this.finished) return
    this.queue.push(STOPPED)
    this.finished = true
  }

  listLiveConversationDevices() {
    const device = { index: 0, name: 'Built-in', isDefault: true }
    return JSON.stringify({ type: 'devices', capture: [device], playback: [device] }) + '\n'
  }

  respondLiveConversationTool(_session: object, id: string, result: string) {
    if (!this.waiting.delete(id)) return false
    this.answers.push([id, result])
    return true
  }

  emit(event: Record<string, unknown>) {
    this.queue.push(JSON.stringify(event))
  }
}

const files = {
  llmModelPath: '/models/llm.gguf',
  asrModelPath: '/models/asr.gguf',
  ttsModelPath: '/models/tts.gguf',
  speechVadModelPath: undefined,
  amphionLiveEncoderModelPath: undefined,
  amphionLiveYieldModelPath: undefined
}

async function loadedModel(native: ConversationBinding, settings = {}) {
  const model = new ConversationModel(files, settings, async () => native)
  await model.load()
  return model
}

async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const collected: T[] = []
  for await (const event of events) collected.push(event)
  return collected
}

test('conversation config needs ASR and TTS models and both AmphionLive models', (t) => {
  const base = { asrModelSrc: 'asr.gguf', ttsModelSrc: 'tts.gguf' }
  t.ok(conversationConfigSchema.safeParse(base).success)
  t.absent(conversationConfigSchema.safeParse({ asrModelSrc: 'asr.gguf' }).success)
  t.absent(conversationConfigSchema.safeParse({ ...base, unknownKey: 1 }).success, 'strict')
  t.absent(
    conversationConfigSchema.safeParse({ ...base, amphionLiveYieldModelSrc: 'yield.gguf' }).success
  )
  t.ok(
    conversationConfigSchema.safeParse({
      ...base,
      amphionLiveEncoderModelSrc: 'encoder.gguf',
      amphionLiveYieldModelSrc: 'yield.gguf'
    }).success
  )
  t.absent(conversationConfigSchema.safeParse({ ...base, llmTopK: 1.5 }).success)
  t.absent(conversationConfigSchema.safeParse({ ...base, ttsPace: 'sprint' }).success)
})

test('conversation requests cap tools and tool results at the native limits', (t) => {
  const tool = { name: 'get_weather' }
  t.ok(conversationRequestSchema.safeParse({ modelId: 'm', tools: [tool] }).success)
  t.absent(
    conversationRequestSchema.safeParse({ modelId: 'm', tools: Array(33).fill(tool) }).success
  )
  t.is(utf8ByteLength('aé€😀'), 1 + 2 + 3 + 4)
  const limit = 24 * 1024
  const parse = (result: string) =>
    conversationToolResultRequestSchema.safeParse({ modelId: 'm', id: '1', result }).success
  t.ok(parse('€'.repeat(limit / 3 - 1) + 'abc'), 'exactly 24 KiB')
  t.absent(parse('€'.repeat(limit / 3) + 'a'), 'one byte over')
})

test('conversation resolves its companion models into artifacts', async (t) => {
  const resolved: ModelSrcInput[] = []
  const ctx = {
    resolveModelPath: async (src: ModelSrcInput) => {
      resolved.push(src)
      return `/cache/${String(src)}`
    },
    modelSrc: 'llm.gguf',
    modelType: CONVERSATION_MODEL_TYPE
  } satisfies ResolveContext
  const result = await conversationPlugin.resolveConfig(
    {
      asrModelSrc: 'asr.gguf',
      ttsModelSrc: 'tts.gguf',
      speechVadModelSrc: 'vad.bin',
      systemPrompt: 'Be brief.',
      llmTemperature: 0.2
    },
    ctx
  )
  t.alike(result.config, { systemPrompt: 'Be brief.', llmTemperature: 0.2 })
  t.alike(result.artifacts, {
    asrModelPath: '/cache/asr.gguf',
    ttsModelPath: '/cache/tts.gguf',
    speechVadModelPath: '/cache/vad.bin'
  })
  t.alike(resolved.sort(), ['asr.gguf', 'tts.gguf', 'vad.bin'])
})

test('conversation opens one native session with its files, settings and tools', async (t) => {
  const native = new FakeNative()
  const model = await loadedModel(native, { systemPrompt: 'Be brief.', useGpu: true })
  native.emit({ type: 'transcript', text: 'What time is it?', turn: 1 })
  native.emit({ type: 'assistant_text', text: 'Let me check.', turn: 1 })
  native.queue.push('not json')
  native.finished = true

  const events = await collect(
    model.run({
      modelId: 'm',
      tools: [{ name: 'get_time', readOnly: true }],
      captureDevice: 1
    })
  )
  t.alike(events, [
    { type: 'transcript', text: 'What time is it?', turn: 1 },
    { type: 'assistant_text', text: 'Let me check.', turn: 1 },
    { type: 'notice', message: 'The conversation engine sent an unreadable event.' }
  ])
  t.alike(native.opened, [
    {
      systemPrompt: 'Be brief.',
      useGpu: true,
      llmModelPath: '/models/llm.gguf',
      asrModelPath: '/models/asr.gguf',
      ttsModelPath: '/models/tts.gguf',
      tools: [
        {
          name: 'get_time',
          parameters: '{"type":"object","properties":{}}',
          readOnly: true
        }
      ],
      captureDevice: 1
    }
  ])
  t.ok(native.stopCalls >= 1, 'the native session is released when the stream ends')
  t.absent(model.running)
})

test('conversation refuses a second session and tools the binding cannot answer', async (t) => {
  const native = new FakeNative()
  const model = await loadedModel(native)
  native.emit({ type: 'state', state: 'listening', turn: 0 })
  const first = model.run({ modelId: 'm' })
  await first.next()
  await t.exception(model.run({ modelId: 'm' }).next(), /already running/)
  t.ok(model.stop())
  await collect(first)
  t.absent(model.stop(), 'nothing left to stop')

  const legacy = await loadedModel({
    openLiveConversation: () => ({}),
    pollLiveConversation: () => ({ events: [], done: true }),
    stopLiveConversation: () => {},
    listLiveConversationDevices: () => ''
  })
  await t.exception(
    legacy.run({ modelId: 'm', tools: [{ name: 'x' }] }).next(),
    /cannot run conversation tools/
  )
})

test('conversation reads devices and rejects a binding without the conversation build', async (t) => {
  const model = await loadedModel(new FakeNative())
  t.alike(model.devices(), {
    capture: [{ index: 0, name: 'Built-in', isDefault: true }],
    playback: [{ index: 0, name: 'Built-in', isDefault: true }]
  })
  t.absent(isConversationBinding({ openLiveConversation: () => ({}) }))
  t.ok(isConversationBinding(new FakeNative()))
  const unavailable = new ConversationModel(files, {}, async () => {
    throw new ModelLoadFailedError('no conversation engine')
  })
  await t.exception(unavailable.load(), /no conversation engine/)
})

function registerConversation(t: { teardown(fn: () => void): void }, modelId: string) {
  const native = new FakeNative()
  clearPlugins()
  registerPlugin(conversationPlugin)
  const model = new ConversationModel(files, {}, async () => native)
  registerModel(modelId, {
    model: model as unknown as AnyModel,
    path: files.llmModelPath,
    config: {},
    modelType: CONVERSATION_MODEL_TYPE as never
  })
  t.teardown(() => {
    unregisterModel(modelId)
    clearPlugins()
  })
  return { native, model }
}

test('plugin invoke: a tool call is answered while the conversation streams', async (t) => {
  const modelId = 'conversation-tools'
  const { native, model } = registerConversation(t, modelId)
  await model.load()
  native.waiting.add('1')
  native.emit({ type: 'tool_call', id: '1', name: 'get_time', arguments: '{}' })

  const stream = handlePluginInvokeStream({
    type: 'pluginInvokeStream',
    modelId,
    handler: 'conversation',
    params: { modelId, tools: [{ name: 'get_time' }] },
    requestId: 'conversation-1'
  })
  const first = await stream.next()
  t.alike(first.value?.result, { type: 'tool_call', id: '1', name: 'get_time', arguments: '{}' })

  const answer = (id: string) =>
    handlePluginInvoke({
      type: 'pluginInvoke',
      modelId,
      handler: 'conversationToolResult',
      params: { modelId, id, result: '{"now":"noon"}' }
    })
  t.alike((await answer('1')).result, { accepted: true })
  t.alike((await answer('1')).result, { accepted: false }, 'a call is answered once')
  t.alike(native.answers, [['1', '{"now":"noon"}']])

  const stop = await handlePluginInvoke({
    type: 'pluginInvoke',
    modelId,
    handler: 'conversationStop',
    params: { modelId }
  })
  t.alike(stop.result, { stopped: true })
  const rest: unknown[] = []
  for await (const chunk of stream) if (!chunk.done) rest.push(chunk.result)
  t.alike(rest, [{ type: 'state', state: 'stopped', turn: 0 }])
  t.absent(model.running)
})

test('plugin invoke: cancelling the conversation stops the native session', async (t) => {
  const modelId = 'conversation-cancel'
  const { native, model } = registerConversation(t, modelId)
  await model.load()
  native.emit({ type: 'state', state: 'listening', turn: 0 })

  const stream = handlePluginInvokeStream({
    type: 'pluginInvokeStream',
    modelId,
    handler: 'conversation',
    params: { modelId },
    requestId: 'conversation-2'
  })
  await stream.next()
  t.is(getRequestRegistry().cancel({ requestId: 'conversation-2' }), 1)
  t.ok(native.stopCalls >= 1, 'the abort reached the native session')
  await t.exception(stream.next(), InferenceCancelledError as unknown as new () => Error)
  t.absent(model.running)
})

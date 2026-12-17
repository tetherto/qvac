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
  const parseTools = (tools: Record<string, unknown>[]) =>
    conversationRequestSchema.safeParse({ modelId: 'm', tools }).success
  const numbered = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ name: `tool_${index}` }))
  t.ok(parseTools(numbered(16)), '16 tools')
  t.absent(parseTools(numbered(17)), '17 tools')
  t.ok(parseTools([{ name: 'a'.repeat(64) }]), '64-character name')
  t.absent(parseTools([{ name: 'a'.repeat(65) }]), '65-character name')
  t.ok(parseTools([{ name: 'Get-weather_2' }]))
  t.absent(parseTools([{ name: 'get weather' }]), 'a space')
  t.absent(parseTools([{ name: 'météo' }]), 'a non-ASCII letter')
  t.absent(parseTools([{ name: '' }]), 'an empty name')
  t.absent(parseTools([{ name: 'clock' }, { name: 'clock' }]), 'a repeated name')
  t.absent(parseTools([{ name: 'clock', description: 'a\0b' }]), 'a NUL in a description')

  // Name, description and the parameters JSON count together, in UTF-8.
  const definitionLimit = 32 * 1024
  const fixed = 1 + JSON.stringify({ type: 'object', properties: {} }).length
  t.ok(parseTools([{ name: 'a', description: 'x'.repeat(definitionLimit - fixed) }]), '32 KiB')
  t.absent(
    parseTools([{ name: 'a', description: 'x'.repeat(definitionLimit - fixed + 1) }]),
    'one byte over 32 KiB'
  )
  t.absent(
    parseTools([
      { name: 'a', description: '€'.repeat(6000) },
      { name: 'b', description: '€'.repeat(6000) }
    ]),
    '36,000 bytes of multibyte descriptions across two tools'
  )

  t.absent(
    conversationRequestSchema.safeParse({
      modelId: 'm',
      captureOutputPath: '/tmp/turns.wav',
      replyOutputPath: '/tmp/turns.wav'
    }).success,
    'one file for both recordings'
  )

  t.is(utf8ByteLength('aé€😀'), 1 + 2 + 3 + 4)
  const limit = 24 * 1024
  const parse = (result: string) =>
    conversationToolResultRequestSchema.safeParse({ modelId: 'm', requestId: 'r', id: '1', result })
      .success
  t.ok(parse('€'.repeat(limit / 3 - 1) + 'abc'), 'exactly 24 KiB')
  t.absent(parse('€'.repeat(limit / 3) + 'a'), 'one byte over')
  t.absent(
    conversationToolResultRequestSchema.safeParse({ modelId: 'm', id: '1', result: '{}' }).success,
    'a reply names its conversation'
  )
})

test('conversation config applies the binding limits on the effective values', (t) => {
  const base = { asrModelSrc: 'asr.gguf', ttsModelSrc: 'tts.gguf' }
  const accepts = (settings: Record<string, unknown>) =>
    conversationConfigSchema.safeParse({ ...base, ...settings }).success
  const cases: [Record<string, unknown>, boolean, string][] = [
    [{ llmTopP: 0 }, false, 'llmTopP 0'],
    [{ llmTopP: 1e-50 }, false, 'llmTopP that rounds to 0 as a float'],
    [{ llmTopP: 1 }, true, 'llmTopP 1'],
    [{ llmTopK: 0 }, false, 'llmTopK 0'],
    [{ llmTopK: 1 }, true, 'llmTopK 1'],
    [{ llmRepeatPenalty: 0.9 }, false, 'llmRepeatPenalty below 1'],
    [{ llmRepeatPenalty: 2 }, true, 'llmRepeatPenalty 2'],
    [{ llmRepeatPenalty: 2.1 }, false, 'llmRepeatPenalty above 2'],
    [{ llmContextTokens: 127, llmMaxTokens: 64 }, false, 'a context below 128'],
    [{ llmContextTokens: 128, llmMaxTokens: 127 }, true, 'a 128-token context'],
    [{ llmContextTokens: 128 }, false, 'the default 768-token reply in a 128-token context'],
    [{ llmContextTokens: 768 }, false, 'the default reply filling the context'],
    [{ llmContextTokens: 769 }, true, 'the default reply below the context'],
    [{ llmMaxTokens: 4096 }, false, 'a reply filling the default context'],
    [{ llmMaxTokens: 4095 }, true, 'a reply below the default context'],
    [{ llmReasoning: true, llmContextTokens: 848 }, false, 'reasoning room missing'],
    [{ llmReasoning: true, llmContextTokens: 849 }, true, 'reasoning room exactly'],
    [{ llmReasoning: true, llmContextTokens: 1024, llmMaxTokens: 944 }, false, '944 + 80'],
    [{ llmReasoning: true, llmContextTokens: 1024, llmMaxTokens: 943 }, true, '943 + 80'],
    [{ playbackBargeInMs: 5000 }, true, 'playbackBargeInMs 5000'],
    [{ playbackBargeInMs: 5001 }, false, 'playbackBargeInMs 5001'],
    [{ interruptionSpeechMs: 0 }, false, 'interruptionSpeechMs 0'],
    [{ interruptionSpeechMs: 1 }, true, 'interruptionSpeechMs 1'],
    [{ speechVadThreshold: 0 }, false, 'speechVadThreshold 0'],
    [{ speechVadThreshold: 1 }, false, 'speechVadThreshold 1'],
    [{ speechVadThreshold: 0.99999999 }, false, 'speechVadThreshold that rounds to 1'],
    [{ speechVadThreshold: 0.5 }, true, 'speechVadThreshold 0.5'],
    [{ amphionLiveYieldThreshold: 0 }, false, 'amphionLiveYieldThreshold 0'],
    [{ amphionLiveYieldThreshold: 0.005 }, true, 'amphionLiveYieldThreshold 0.005'],
    [{ useGpu: true, llmGpuLayers: 0 }, false, 'useGpu without layers'],
    [{ useGpu: true }, true, 'useGpu with the default layers'],
    [{ systemPrompt: 'Be brief.\0' }, false, 'a NUL in the system prompt']
  ]
  for (const [settings, expected, name] of cases) t.is(accepts(settings), expected, name)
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

test('conversation reports an engine error after its final events', async (t) => {
  const native = new FakeNative()
  const model = await loadedModel(native)
  native.emit({ type: 'state', state: 'loading', turn: 0 })
  native.emit({ type: 'state', state: 'error', message: 'Could not open the microphone' })
  native.queue.push(STOPPED)
  native.finished = true

  const events: unknown[] = []
  await t.exception(
    (async () => {
      for await (const event of model.run({ modelId: 'm' })) events.push(event)
    })(),
    /Could not open the microphone/
  )
  t.alike(events, [
    { type: 'state', state: 'loading', turn: 0 },
    { type: 'state', state: 'error', message: 'Could not open the microphone' },
    { type: 'state', state: 'stopped', turn: 0 }
  ])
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
      params: { modelId, requestId: 'conversation-1', id, result: '{"now":"noon"}' }
    })
  t.alike((await answer('1')).result, { accepted: true })
  t.alike((await answer('1')).result, { accepted: false }, 'a call is answered once')
  t.alike(native.answers, [['1', '{"now":"noon"}']])

  const stop = await handlePluginInvoke({
    type: 'pluginInvoke',
    modelId,
    handler: 'conversationStop',
    params: { modelId, requestId: 'conversation-1' }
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

test('plugin invoke: a stopped conversation cannot answer or stop the next one', async (t) => {
  const modelId = 'conversation-restart'
  const { native, model } = registerConversation(t, modelId)
  await model.load()
  const open = (requestId: string) =>
    handlePluginInvokeStream({
      type: 'pluginInvokeStream',
      modelId,
      handler: 'conversation',
      params: { modelId, tools: [{ name: 'get_time' }] },
      requestId
    })
  const reply = (requestId: string, id: string) =>
    handlePluginInvoke({
      type: 'pluginInvoke',
      modelId,
      handler: 'conversationToolResult',
      params: { modelId, requestId, id, result: '{"now":"noon"}' }
    })
  const stop = (requestId: string) =>
    handlePluginInvoke({
      type: 'pluginInvoke',
      modelId,
      handler: 'conversationStop',
      params: { modelId, requestId }
    })
  const callId = (chunk: IteratorResult<{ result?: unknown }>) =>
    (chunk.value?.result as { id?: unknown } | undefined)?.id

  // The first conversation asks for a tool and is stopped before the reply.
  native.waiting.add('1')
  native.emit({ type: 'tool_call', id: '1', name: 'get_time', arguments: '{}' })
  const first = open('conversation-a')
  t.is(callId(await first.next()), '1')
  t.alike((await stop('conversation-a')).result, { stopped: true })
  for await (const _chunk of first) {
    // Drain to the end.
  }

  // Native tool ids restart at 1, so the next conversation's first call has
  // the same id as the call the first one left unanswered.
  native.finished = false
  native.waiting.add('1')
  native.emit({ type: 'tool_call', id: '1', name: 'get_time', arguments: '{}' })
  const second = open('conversation-b')
  t.is(callId(await second.next()), '1')
  const stopsBefore = native.stopCalls

  t.alike((await reply('conversation-a', '1')).result, { accepted: false }, 'a late reply')
  t.alike(native.answers, [], 'it does not reach the new call')
  t.alike((await stop('conversation-a')).result, { stopped: false }, 'a late stop')
  t.is(native.stopCalls, stopsBefore, 'it does not stop the new conversation')
  t.ok(model.running)

  t.alike((await reply('conversation-b', '1')).result, { accepted: true })
  t.alike(native.answers, [['1', '{"now":"noon"}']])
  t.alike((await stop('conversation-b')).result, { stopped: true })
  for await (const _chunk of second) {
    // Drain to the end.
  }
  t.absent(model.running)
})

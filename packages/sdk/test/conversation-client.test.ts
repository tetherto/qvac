import test from 'brittle'
import {
  createConversation,
  type ConversationEvent,
  type ConversationTransport
} from '@/client/api/conversation'

interface Invoke {
  handler: string
  params: Record<string, unknown>
}

/**
 * Stands in for the worker: `invokePluginStream` replays the scripted events,
 * pausing on `gate` until the test releases it, and `invokePlugin` records
 * tool results and stops.
 */
function scriptedTransport(script: (Record<string, unknown> | 'gate')[]) {
  const invokes: Invoke[] = []
  const streams: Invoke[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let accepted = true
  const transport = {
    invokePluginStream: (options: Invoke) => {
      streams.push(options)
      async function* events() {
        for (const step of script) {
          if (step === 'gate') await gate
          else yield step
        }
      }
      return Object.assign(events(), { requestId: 'conversation-request' })
    },
    invokePlugin: (options: Invoke) => {
      invokes.push(options)
      const result = options.handler === 'conversationToolResult' ? { accepted } : { stopped: true }
      if (options.handler === 'conversationToolResult') accepted = false
      return Object.assign(Promise.resolve(result), { requestId: 'invoke' })
    }
  } as unknown as ConversationTransport
  return { transport, invokes, streams, release }
}

async function collect(events: AsyncIterable<ConversationEvent>) {
  const collected: ConversationEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

test('conversation sends tool definitions without handlers and answers each call', async (t) => {
  const { transport, invokes, streams, release } = scriptedTransport([
    { type: 'state', state: 'listening', turn: 0 },
    { type: 'tool_call', id: '1', name: 'get_weather', arguments: '{"city":"Paris"}' },
    { type: 'tool_call', id: '2', name: 'get_weather', arguments: 'not json' },
    'gate',
    { type: 'turn_end', turn: 1, interrupted: false }
  ])
  const seen: ConversationEvent[] = []
  const conversation = createConversation(
    {
      modelId: 'conv',
      captureDevice: 2,
      onEvent: (event) => seen.push(event),
      tools: [
        {
          name: 'get_weather',
          description: 'Weather for a city.',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
          readOnly: true,
          handler: async (args: { city?: string }, call) => {
            if (call.id === '2') throw new Error('no city')
            return { city: args.city, sky: 'clear' }
          }
        }
      ]
    },
    undefined,
    transport
  )
  t.is(conversation.requestId, 'conversation-request')
  const events = collect(conversation)
  setTimeout(release, 10)
  await conversation.done
  const all = await events

  t.alike(streams[0]?.params, {
    modelId: 'conv',
    captureDevice: 2,
    tools: [
      {
        name: 'get_weather',
        description: 'Weather for a city.',
        parameters: { type: 'object', properties: { city: { type: 'string' } } },
        readOnly: true
      }
    ]
  })
  t.alike(
    invokes.map((invoke) => invoke.params),
    [
      { modelId: 'conv', id: '1', result: '{"city":"Paris","sky":"clear"}' },
      { modelId: 'conv', id: '2', result: '{"error":"no city"}' }
    ]
  )
  t.alike(
    all.filter((event) => event.type === 'tool_call'),
    [
      { type: 'tool_call', id: '1', name: 'get_weather', arguments: { city: 'Paris' } },
      { type: 'tool_call', id: '2', name: 'get_weather', arguments: {} }
    ]
  )
  t.alike(
    all.filter((event) => event.type === 'tool_result'),
    [
      {
        type: 'tool_result',
        id: '1',
        name: 'get_weather',
        result: '{"city":"Paris","sky":"clear"}',
        accepted: true
      },
      {
        type: 'tool_result',
        id: '2',
        name: 'get_weather',
        result: '{"error":"no city"}',
        accepted: false
      }
    ]
  )
  t.is(all.at(-1)?.type, 'turn_end')
  t.alike(seen, all, 'the callback sees the same events as the iterator')
})

test('conversation answers an unknown tool with an error and stops on request', async (t) => {
  const { transport, invokes, release } = scriptedTransport([
    { type: 'tool_call', id: '7', name: 'missing', arguments: '{}' },
    'gate'
  ])
  const conversation = createConversation({ modelId: 'conv' }, undefined, transport)
  const iterator = conversation[Symbol.asyncIterator]()
  t.is((await iterator.next()).value?.type, 'tool_call')
  t.alike(await iterator.next(), {
    done: false,
    value: {
      type: 'tool_result',
      id: '7',
      name: 'missing',
      result: '{"error":"No handler is registered for tool missing"}',
      accepted: true
    }
  })
  await conversation.stop()
  t.alike(invokes.at(-1), {
    modelId: 'conv',
    handler: 'conversationStop',
    params: { modelId: 'conv' }
  })
  release()
  await conversation.done
  t.alike(await iterator.next(), { done: true, value: undefined })
})

test('conversation rejects done and the iterator when the stream fails', async (t) => {
  const transport = {
    invokePluginStream: () =>
      Object.assign(
        (async function* () {
          yield { type: 'state', state: 'loading', turn: 0 }
          throw new Error('model load failed')
        })(),
        { requestId: 'r' }
      ),
    invokePlugin: () => Object.assign(Promise.resolve({}), { requestId: 'i' })
  } as unknown as ConversationTransport
  const conversation = createConversation({ modelId: 'conv' }, undefined, transport)
  await t.exception(conversation.done, /model load failed/)
  await t.exception(collect(conversation), /model load failed/)
})

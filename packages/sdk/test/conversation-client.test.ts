import test from 'brittle'
import { ConversationAlreadyIteratedError } from '@/utils/errors-client'
import { InferenceCancelledError } from '@/utils/errors-server'
import {
  CONVERSATION_EVENT_BUFFER_LIMIT,
  ConversationEventBuffer,
  boundedToolResult,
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
 * tool results and stops. A stop releases the gate, as the native session
 * ends its stream after a stop. With `stopped: false` the worker has not
 * opened the session yet, so a stop finds nothing; a cancel then ends the
 * stream as cancelled.
 */
function scriptedTransport(
  script: (Record<string, unknown> | 'gate')[],
  { stopped = true, stopRefused = false }: { stopped?: boolean; stopRefused?: boolean } = {}
) {
  const invokes: Invoke[] = []
  const streams: Invoke[] = []
  const cancels: unknown[] = []
  let cancelled = false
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
          if (cancelled) throw new InferenceCancelledError('conversation-request')
        }
      }
      return Object.assign(events(), { requestId: 'conversation-request' })
    },
    invokePlugin: (options: Invoke) => {
      invokes.push(options)
      if (options.handler === 'conversationStop' && stopRefused) {
        return Object.assign(Promise.reject(new Error('SESSION_LIMIT_EXCEEDED')), {
          requestId: 'invoke'
        })
      }
      if (options.handler === 'conversationStop' && stopped) release()
      const result = options.handler === 'conversationToolResult' ? { accepted } : { stopped }
      if (options.handler === 'conversationToolResult') accepted = false
      return Object.assign(Promise.resolve(result), { requestId: 'invoke' })
    },
    cancel: async (params: unknown) => {
      cancels.push(params)
      cancelled = true
      release()
    }
  } as unknown as ConversationTransport
  return { transport, invokes, streams, cancels, release }
}

async function collectEvents(events: AsyncIterable<ConversationEvent>) {
  const collected: ConversationEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

test('conversation sends tool definitions without handlers and answers each call', async (t) => {
  const { transport, invokes, streams, release } = scriptedTransport([
    { type: 'state', state: 'listening', turn: 0 },
    { type: 'toolCall', id: '1', name: 'get_weather', arguments: '{"city":"Paris"}' },
    { type: 'toolCall', id: '2', name: 'get_weather', arguments: 'not json' },
    'gate',
    { type: 'turnEnd', turn: 1, interrupted: false }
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
  const events = collectEvents(conversation)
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
      {
        modelId: 'conv',
        requestId: 'conversation-request',
        id: '1',
        result: '{"city":"Paris","sky":"clear"}'
      },
      { modelId: 'conv', requestId: 'conversation-request', id: '2', result: '{"error":"no city"}' }
    ]
  )
  t.alike(
    all.filter((event) => event.type === 'toolCall'),
    [
      { type: 'toolCall', id: '1', name: 'get_weather', arguments: { city: 'Paris' } },
      { type: 'toolCall', id: '2', name: 'get_weather', arguments: {} }
    ]
  )
  t.alike(
    all.filter((event) => event.type === 'toolResult'),
    [
      {
        type: 'toolResult',
        id: '1',
        name: 'get_weather',
        result: '{"city":"Paris","sky":"clear"}',
        accepted: true
      },
      {
        type: 'toolResult',
        id: '2',
        name: 'get_weather',
        result: '{"error":"no city"}',
        accepted: false
      }
    ]
  )
  t.is(all.at(-1)?.type, 'turnEnd')
  t.alike(seen, all, 'the callback sees the same events as the iterator')
})

test('conversation answers an unknown tool with an error and stops on request', async (t) => {
  const { transport, invokes, release } = scriptedTransport([
    { type: 'toolCall', id: '7', name: 'missing', arguments: '{}' },
    'gate'
  ])
  const conversation = createConversation({ modelId: 'conv' }, undefined, transport)
  const iterator = conversation[Symbol.asyncIterator]()
  t.is((await iterator.next()).value?.type, 'toolCall')
  t.alike(await iterator.next(), {
    done: false,
    value: {
      type: 'toolResult',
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
    params: { modelId: 'conv', requestId: 'conversation-request' }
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
  await t.exception(collectEvents(conversation), /model load failed/)
})

const SETTLE_TIMEOUT = Symbol('timeout')

function settles(promise: Promise<unknown>, ms = 1000) {
  return Promise.race([
    promise.then(
      () => 'resolved',
      () => 'rejected'
    ),
    new Promise((resolve) => setTimeout(() => resolve(SETTLE_TIMEOUT), ms))
  ])
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 10))
}

test('conversation ends when stopped while a tool handler is still running', async (t) => {
  const { transport, invokes } = scriptedTransport([
    { type: 'toolCall', id: '1', name: 'ask_user', arguments: '{}' },
    'gate',
    { type: 'state', state: 'stopped', turn: 0 }
  ])
  let finishTool: (value: string) => void = () => {}
  const seen: ConversationEvent[] = []
  const conversation = createConversation(
    {
      modelId: 'conv',
      onEvent: (event) => seen.push(event),
      tools: [
        {
          name: 'ask_user',
          handler: () =>
            new Promise<string>((resolve) => {
              finishTool = resolve
            })
        }
      ]
    },
    undefined,
    transport
  )
  const events = collectEvents(conversation)
  await tick()
  await conversation.stop()
  t.is(await settles(conversation.done), 'resolved', 'done settles without the handler')
  t.alike(
    (await events).map((event) => event.type),
    ['toolCall', 'state'],
    'the iterator ends too'
  )

  finishTool('{"answer":"late"}')
  await tick()
  t.absent(
    invokes.some((invoke) => invoke.handler === 'conversationToolResult'),
    'the late result is not sent'
  )
  t.alike(
    seen.map((event) => event.type),
    ['toolCall', 'state'],
    'and not published'
  )
})

test('conversation replaces a tool result over 24 KiB of UTF-8 with a bounded error', async (t) => {
  t.is(boundedToolResult('€'.repeat(8192)), '€'.repeat(8192), 'exactly 24 KiB is sent as is')
  const { transport, invokes, release } = scriptedTransport([
    { type: 'toolCall', id: '1', name: 'dump', arguments: '{}' },
    'gate'
  ])
  const conversation = createConversation(
    { modelId: 'conv', tools: [{ name: 'dump', handler: () => '€'.repeat(8193) }] },
    undefined,
    transport
  )
  const iterator = conversation[Symbol.asyncIterator]()
  t.is((await iterator.next()).value?.type, 'toolCall')
  const resultEvent = (await iterator.next()).value
  const expected = '{"error":"The tool result is 24579 bytes of UTF-8; the limit is 24576."}'
  t.alike(invokes[0]?.params, {
    modelId: 'conv',
    requestId: 'conversation-request',
    id: '1',
    result: expected
  })
  t.alike(resultEvent, {
    type: 'toolResult',
    id: '1',
    name: 'dump',
    result: expected,
    accepted: true
  })
  release()
  await conversation.done
})

test('conversation stops and fails when the event callback throws', async (t) => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  t.teardown(() => {
    process.off('unhandledRejection', onUnhandled)
  })

  for (const failingType of ['toolResult', 'transcript']) {
    const { transport, invokes } = scriptedTransport([
      { type: 'transcript', text: 'Roll a die.', turn: 1 },
      { type: 'toolCall', id: '1', name: 'roll', arguments: '{}' },
      'gate',
      { type: 'state', state: 'stopped', turn: 0 }
    ])
    const conversation = createConversation(
      {
        modelId: 'conv',
        tools: [{ name: 'roll', handler: () => 4 }],
        onEvent: (event) => {
          if (event.type === failingType) throw new Error(`render failed on ${event.type}`)
        }
      },
      undefined,
      transport
    )
    await t.exception(conversation.done, new RegExp(`render failed on ${failingType}`), failingType)
    t.alike(
      invokes.filter((invoke) => invoke.handler === 'conversationStop').map((i) => i.params),
      [{ modelId: 'conv', requestId: 'conversation-request' }],
      `a throw on ${failingType} stops the session once`
    )
  }
  await tick()
  t.alike(unhandled, [], 'no unhandled rejection')
})

test('a tool call runs no handler once the callback failed or a stop was requested', async (t) => {
  const failing = scriptedTransport([
    { type: 'toolCall', id: '1', name: 'write_file', arguments: '{}' },
    'gate',
    { type: 'state', state: 'stopped', turn: 0 }
  ])
  const failingCalls: string[] = []
  const failed = createConversation(
    {
      modelId: 'conv',
      tools: [{ name: 'write_file', handler: (_args, call) => failingCalls.push(call.id) }],
      onEvent: (event) => {
        if (event.type === 'toolCall') throw new Error('render failed on toolCall')
      }
    },
    undefined,
    failing.transport
  )
  await t.exception(failed.done, /render failed on toolCall/)
  await tick()
  t.alike(failingCalls, [], 'the handler of the call whose callback threw never runs')
  t.absent(
    failing.invokes.find((invoke) => invoke.handler === 'conversationToolResult'),
    'no tool result is sent'
  )

  const stopping = scriptedTransport([
    { type: 'state', state: 'listening', turn: 0 },
    'gate',
    { type: 'toolCall', id: '2', name: 'write_file', arguments: '{}' },
    { type: 'state', state: 'stopped', turn: 0 }
  ])
  const stoppingCalls: string[] = []
  const seen: string[] = []
  const stopped = createConversation(
    {
      modelId: 'conv',
      tools: [{ name: 'write_file', handler: (_args, call) => stoppingCalls.push(call.id) }],
      onEvent: (event) => {
        seen.push(event.type)
        if (event.type === 'state' && event.state === 'listening') void stopped.stop()
      }
    },
    undefined,
    stopping.transport
  )
  await stopped.done
  await tick()
  t.ok(seen.includes('toolCall'), 'the call that arrives after the stop is still published')
  t.alike(stoppingCalls, [], 'its handler never runs')
})

test('conversation retains nothing for a callback-only consumer', async (t) => {
  const levels = Array.from({ length: 3000 }, (_, index) => ({
    type: 'inputLevel',
    level: (index % 10) / 10
  }))
  const { transport } = scriptedTransport([...levels, { type: 'state', state: 'stopped', turn: 0 }])
  let received = 0
  const conversation = createConversation(
    { modelId: 'conv', onEvent: () => received++ },
    undefined,
    transport
  )
  await conversation.done
  t.is(received, 3001, 'the callback sees every event')
  t.alike(await collectEvents(conversation), [], 'the iterator held none of them')
})

test('conversation bounds the backlog of an iterator that falls behind', async (t) => {
  const transcripts = Array.from({ length: 3000 }, (_, turn) => ({
    type: 'transcript',
    text: 'hi',
    turn
  }))
  const { transport } = scriptedTransport(transcripts)
  const conversation = createConversation({ modelId: 'conv' }, undefined, transport)
  await conversation.done
  const events = await collectEvents(conversation)
  t.is(events.length, 1 + CONVERSATION_EVENT_BUFFER_LIMIT)
  t.alike(events[0], {
    type: 'notice',
    message: `${3000 - CONVERSATION_EVENT_BUFFER_LIMIT} conversation events were dropped because the iterator fell behind.`
  })
  t.alike(events[1], {
    type: 'transcript',
    text: 'hi',
    turn: 3000 - CONVERSATION_EVENT_BUFFER_LIMIT
  })
  t.alike(events.at(-1), { type: 'transcript', text: 'hi', turn: 2999 })
})

test('conversation event buffer keeps the latest input level and stops when abandoned', async (t) => {
  const level = (value: number): ConversationEvent => ({ type: 'inputLevel', level: value })
  const turn = (value: number): ConversationEvent => ({
    type: 'transcript',
    text: 't',
    turn: value
  })

  const buffer = new ConversationEventBuffer({ limit: 4 })
  for (let index = 0; index < 1000; index++) buffer.push(level(index))
  t.is(buffer.size, 1, 'unread levels collapse into the newest')
  buffer.push(turn(1))
  buffer.push(level(1))
  buffer.push(level(2))
  t.is(buffer.size, 3)

  const closed = new ConversationEventBuffer({ open: false })
  closed.push(turn(1))
  t.is(closed.size, 0, 'a closed buffer retains nothing')

  const abandoned = new ConversationEventBuffer()
  abandoned.push(turn(1))
  abandoned.push(turn(2))
  for await (const _event of abandoned.drain()) break
  t.is(abandoned.size, 0, 'leaving the loop releases the backlog')
  abandoned.push(turn(3))
  t.is(abandoned.size, 0, 'and stops the buffering')
})

test('a stop before the session opens cancels the request, and done resolves', async (t) => {
  // The worker answers `stopped: false` until the stream has opened the native
  // session; without the cancel the microphone would open after the stop.
  const { transport, cancels } = scriptedTransport(
    ['gate', { type: 'state', state: 'listening', turn: 0 }],
    { stopped: false }
  )
  const conversation = createConversation({ modelId: 'm' }, undefined, transport)
  await conversation.stop()
  t.alike(cancels, [{ requestId: 'conversation-request' }])
  await t.execution(conversation.done, 'the end the caller asked for is a clean one')
})

test('a cancel that the conversation did not ask for still rejects done', async (t) => {
  const { transport } = scriptedTransport(['gate', { type: 'state', state: 'listening', turn: 0 }])
  const conversation = createConversation({ modelId: 'm' }, undefined, transport)
  await transport.cancel({ requestId: conversation.requestId })
  await t.exception(conversation.done, InferenceCancelledError as unknown as new () => Error)
})

test('a stop after the session opened does not cancel', async (t) => {
  const { transport, cancels, invokes } = scriptedTransport([
    { type: 'state', state: 'listening', turn: 0 },
    'gate',
    { type: 'state', state: 'stopped', turn: 0 }
  ])
  const conversation = createConversation({ modelId: 'm' }, undefined, transport)
  const events = conversation[Symbol.asyncIterator]()
  await events.next()
  await conversation.stop()
  await conversation.done
  t.alike(cancels, [])
  t.is(invokes.filter((invoke) => invoke.handler === 'conversationStop').length, 1)
})

test('a stop of a conversation still queued for a session place cancels it', async (t) => {
  // Under `maxActiveRequests: 1` behind another request, the stream waits for
  // the place and a `conversationStop` would need one too; the cancel needs
  // none, so the queued conversation never opens the microphone.
  const { transport, cancels, invokes } = scriptedTransport(
    ['gate', { type: 'state', state: 'listening', turn: 0 }],
    { stopRefused: true }
  )
  const conversation = createConversation({ modelId: 'm' }, undefined, transport)
  await t.execution(conversation.stop())
  t.alike(cancels, [{ requestId: 'conversation-request' }])
  t.is(invokes.filter((invoke) => invoke.handler === 'conversationStop').length, 0)
  await t.execution(conversation.done, 'the end the caller asked for is a clean one')
})

test('a refused stop of an open conversation falls back to a cancel', async (t) => {
  const { transport, cancels } = scriptedTransport(
    [{ type: 'state', state: 'listening', turn: 0 }, 'gate'],
    { stopRefused: true }
  )
  const conversation = createConversation({ modelId: 'm' }, undefined, transport)
  const events = conversation[Symbol.asyncIterator]()
  await events.next()
  await t.execution(conversation.stop())
  t.alike(cancels, [{ requestId: 'conversation-request' }])
  await t.execution(conversation.done)
})

test('a conversation has one async iterator', async (t) => {
  const { transport, release } = scriptedTransport([
    { type: 'state', state: 'listening', turn: 0 },
    'gate'
  ])
  const conversation = createConversation({ modelId: 'm' }, undefined, transport)
  const first = conversation[Symbol.asyncIterator]()
  await t.exception(
    () => conversation[Symbol.asyncIterator](),
    ConversationAlreadyIteratedError as unknown as new () => Error,
    'a second for await throws instead of starving the first'
  )
  t.is((await first.next()).value?.type, 'state', 'the first iterator still reads')
  release()
  t.is((await first.next()).done, true)
})

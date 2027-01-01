import test from 'brittle'
import { historyMessageSchema, ModelType, type CompletionEvent } from '@/schemas'
import { transformMessages } from '@/plugins/builtin/llamacpp-completion/ops/completion-stream'
import { llmPlugin } from '@/plugins/builtin/llamacpp-completion/plugin'
import {
  clearRegistry,
  registerModel,
  unregisterModel,
  type AnyModel
} from '@/runtime/model-registry'
import { buildFinalFromEvents } from '@/utils/aggregate-events'
import { extractAssistantReasoning } from '@/utils/cache-normalize'

// Requires the Bare runtime (the plugin pulls in the N-API addon at import).

type LooseHandler = (request: unknown) => AsyncGenerator<unknown, unknown, unknown>
type Message = Record<string, unknown>

test('historyMessageSchema: reasoning is accepted on assistant turns only', (t) => {
  t.ok(
    historyMessageSchema.safeParse({ role: 'assistant', content: 'Paris.', reasoning: 'r' }).success
  )
  t.ok(
    historyMessageSchema.safeParse({ role: 'assistant', content: 'Paris.', reasoning: null })
      .success
  )
  t.is(
    historyMessageSchema.safeParse({ role: 'user', content: 'hi', reasoning: 'r' }).success,
    false
  )
  t.is(
    historyMessageSchema.safeParse({ role: 'tool', content: '18C', reasoning: 'r' }).success,
    false
  )
})

test('transformMessages: reasoning reaches the addon as reasoning_content', (t) => {
  t.alike(
    transformMessages([
      { role: 'assistant', content: 'Paris.', reasoning: 'France, capital.' },
      { role: 'assistant', content: 'Berlin.', reasoning: '' },
      { role: 'assistant', content: 'Rome.', reasoning: null }
    ]),
    [
      { role: 'assistant', content: 'Paris.', reasoning_content: 'France, capital.' },
      { role: 'assistant', content: 'Berlin.' },
      { role: 'assistant', content: 'Rome.' }
    ]
  )
})

test('transformMessages: content with inline reasoning does not get it twice', (t) => {
  t.alike(
    transformMessages([
      { role: 'assistant', content: '<think>plan</think>Paris.', reasoning: 'plan' },
      {
        role: 'assistant',
        content:
          '<|message_model|><|content_thinking|>plan<|end_message|><|message_model|><|content_text|>Paris.<|end_message|>',
        reasoning: 'plan'
      },
      { role: 'assistant', content: '<|channel>thought\nplan<channel|>Paris.', reasoning: 'plan' },
      {
        role: 'assistant',
        content: '<|channel|>analysis<|message|>plan<|end|>Paris.',
        reasoning: 'plan'
      }
    ]),
    [
      { role: 'assistant', content: '<think>plan</think>Paris.' },
      {
        role: 'assistant',
        content:
          '<|message_model|><|content_thinking|>plan<|end_message|><|message_model|><|content_text|>Paris.<|end_message|>'
      },
      { role: 'assistant', content: '<|channel>thought\nplan<channel|>Paris.' },
      { role: 'assistant', content: '<|channel|>analysis<|message|>plan<|end|>Paris.' }
    ]
  )
})

test('transformMessages: a turn cut off inside a channel frame does not get it twice', (t) => {
  t.alike(
    transformMessages([
      { role: 'assistant', content: '<|channel>thought\nplan cut', reasoning: 'plan cut' },
      {
        role: 'assistant',
        content: '<|channel|>analysis<|message|>plan cut',
        reasoning: 'plan cut'
      }
    ]),
    [
      { role: 'assistant', content: '<|channel>thought\nplan cut' },
      { role: 'assistant', content: '<|channel|>analysis<|message|>plan cut' }
    ]
  )
})

test('transformMessages: an answer quoting a channel opener keeps its reasoning', (t) => {
  t.alike(
    transformMessages([
      { role: 'assistant', content: 'Gemma uses <|channel>thought.', reasoning: 'plan' },
      {
        role: 'assistant',
        content: 'Harmony uses <|channel|>analysis<|message|>.',
        reasoning: 'plan'
      },
      {
        role: 'assistant',
        content: 'Gemma wraps it in <|channel>thought and <channel|>.',
        reasoning: 'plan'
      }
    ]),
    [
      { role: 'assistant', content: 'Gemma uses <|channel>thought.', reasoning_content: 'plan' },
      {
        role: 'assistant',
        content: 'Harmony uses <|channel|>analysis<|message|>.',
        reasoning_content: 'plan'
      },
      {
        role: 'assistant',
        content: 'Gemma wraps it in <|channel>thought and <channel|>.',
        reasoning_content: 'plan'
      }
    ]
  )
})

test('extractAssistantReasoning: think blocks, unclosed tails, Inkling and Glimmer', (t) => {
  t.is(extractAssistantReasoning('<think>\nplan\n</think>\n\nParis.'), 'plan')
  t.is(extractAssistantReasoning('<think>a</think>\n<THINK> b </THINK>y'), 'a\n\nb')
  t.is(extractAssistantReasoning('<think>a</think>Wrap it in <think>b</think>.'), 'a')
  t.is(extractAssistantReasoning('<think>cut off mid'), 'cut off mid')
  t.is(extractAssistantReasoning('<think>\n\n</think>Paris.'), '')
  t.is(extractAssistantReasoning('Paris.'), '')
  t.is(
    extractAssistantReasoning(
      '<|message_model|><|content_thinking|>plan<|end_message|><|message_model|><|content_text|>Paris.<|end_message|>'
    ),
    'plan'
  )
  t.is(
    extractAssistantReasoning(
      ' to=self<|message|>plan<|eom|><|start|>assistant to=user<|message|>Paris.'
    ),
    'plan'
  )
})

function done(fullText: string): CompletionEvent {
  return { type: 'completionDone', seq: 9, raw: { fullText } } as CompletionEvent
}

test('final.assistantReasoning: read from raw text without captureThinking', (t) => {
  const { final } = buildFinalFromEvents(
    [
      { type: 'contentDelta', seq: 0, text: '<think>plan</think>Paris.' },
      done('<think>plan</think>Paris.')
    ],
    new Map()
  )
  t.is(final.assistantReasoning, 'plan')
  t.is(final.cacheableAssistantContent, 'Paris.')
})

test('final.assistantReasoning: falls back to captured thinking, omitted when there is none', (t) => {
  const captured = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'analysis' },
      { type: 'contentDelta', seq: 1, text: 'Paris.' },
      done('Paris.')
    ],
    new Map()
  )
  t.is(captured.final.assistantReasoning, 'analysis')

  // A `<think>` inside the answer is text, so the captured thinking still counts.
  const mentioned = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'weigh options' },
      { type: 'contentDelta', seq: 1, text: 'Wrap it in <think> tags.' },
      done('<|channel>thought\nweigh options<channel|>Wrap it in <think> tags.')
    ],
    new Map()
  )
  t.is(mentioned.final.assistantReasoning, 'weigh options')

  const none = buildFinalFromEvents(
    [{ type: 'contentDelta', seq: 0, text: 'Paris.' }, done('Paris.')],
    new Map()
  )
  t.absent('assistantReasoning' in none.final)
})

test('final.assistantReasoning: captured reasoning after the answer is kept', (t) => {
  const { final } = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'first' },
      { type: 'contentDelta', seq: 1, text: 'answer' },
      { type: 'thinkingDelta', seq: 2, text: 'second' },
      done('<think>first</think>answer<think>second</think>')
    ],
    new Map()
  )
  t.is(final.assistantReasoning, 'firstsecond')
})

test('final.assistantReasoning: calls made from a closed think block stay out of it', (t) => {
  const call =
    '<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n</function>\n</tool_call>'
  const { final } = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Two cities.' },
      {
        type: 'toolCall',
        seq: 1,
        call: { id: 'c1', name: 'get_weather', arguments: { city: 'Paris' } }
      },
      { type: 'contentDelta', seq: 2, text: 'Checking.' },
      done(`<think>\nTwo cities.\n${call}\n</think>\n\nChecking.`)
    ],
    new Map()
  )
  t.is(final.assistantReasoning, 'Two cities.')
})

test('final.assistantReasoning: an open think block holding calls or the answer is not reasoning', (t) => {
  const call = { id: 'c1', name: 'get_weather', arguments: { city: 'Paris' } }
  const toolTurn = buildFinalFromEvents(
    [
      { type: 'toolCall', seq: 0, call },
      done('<think>Need weather.\n<tool_call>{"name":"get_weather"}</tool_call>')
    ],
    new Map()
  )
  t.absent(toolTurn.final.assistantReasoning)

  // With captureThinking, the open block's thinking holds the call markup and
  // the answer promoted out of it.
  const markup =
    '<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n</function>\n</tool_call>'
  const capturedCall = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: `Need weather.\n${markup}\nSunny.` },
      { type: 'toolCall', seq: 1, call },
      { type: 'contentDelta', seq: 2, text: 'Sunny.' },
      done(`<think>\nNeed weather.\n${markup}\nSunny.`)
    ],
    new Map()
  )
  t.absent(capturedCall.final.assistantReasoning)

  // A closed block before the open one: only the closed block is reasoning.
  const closedThenOpen = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: `Plan.\nNeed weather.\n${markup}\nSunny.` },
      { type: 'toolCall', seq: 1, call },
      { type: 'contentDelta', seq: 2, text: 'Sunny.' },
      done(`<think>Plan.</think>\n<think>\nNeed weather.\n${markup}\nSunny.`)
    ],
    new Map()
  )
  t.is(closedThenOpen.final.assistantReasoning, 'Plan.')

  const promoted = buildFinalFromEvents(
    [
      { type: 'contentDelta', seq: 0, text: 'The capital is Paris.' },
      done('<think>The capital is Paris.')
    ],
    new Map()
  )
  t.is(promoted.final.contentText, 'The capital is Paris.')
  t.absent(promoted.final.assistantReasoning)

  // Cut off by the token limit without captureThinking: the content keeps the
  // raw tag, so the open block is the reasoning.
  const cut = buildFinalFromEvents(
    [
      { type: 'contentDelta', seq: 0, text: '<think>\nStill weighing it' },
      {
        type: 'completionDone',
        seq: 1,
        stopReason: 'length',
        raw: { fullText: '<think>\nStill weighing it' }
      }
    ],
    new Map()
  )
  t.is(cut.final.assistantReasoning, 'Still weighing it')

  // An answer promoted out of the open block that mentions `<think>` itself.
  const mentions = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Wrap it in <think> tags.' },
      { type: 'contentDelta', seq: 1, text: 'Wrap it in <think> tags.' },
      done('<think>Wrap it in <think> tags.')
    ],
    new Map()
  )
  t.absent(mentions.final.assistantReasoning)

  // A think-framed answer that quotes a channel opener is not channel-framed.
  const quotesOpener = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Gemma uses <|channel>thought.' },
      { type: 'contentDelta', seq: 1, text: 'Gemma uses <|channel>thought.' },
      done('<think>Gemma uses <|channel>thought.')
    ],
    new Map()
  )
  t.absent(quotesOpener.final.assistantReasoning)
})

test('final.assistantReasoning: a <think> in a Gemma 4 call turn is text', (t) => {
  const { final } = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Search for it.' },
      {
        type: 'toolCall',
        seq: 1,
        call: { id: 'c1', name: 'search', arguments: { q: 'what is <think>' } }
      },
      done(
        '<|channel>thought\nSearch for it.<channel|><|tool_call>call:search{q:<|"|>what is <think><|"|>}<tool_call|>'
      )
    ],
    new Map()
  )
  t.is(final.assistantReasoning, 'Search for it.')
})

async function setIsolatedHome(): Promise<void> {
  const fs = await import('bare-fs')
  const os = await import('bare-os')
  const path = await import('bare-path')
  const { default: env } = await import('bare-env')
  env['HOME'] = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-history-reasoning-'))
}

interface Run {
  messages: Message[]
  cachePath: string | undefined
  // Whether the cache file was already on disk when the model ran: a hit.
  hit: boolean
}

async function registerModelReplying(modelId: string, reply: string, runs: Run[]): Promise<void> {
  const fs = await import('bare-fs')
  const path = await import('bare-path')
  registerModel(modelId, {
    model: {
      saveCache(cachePath: string) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true })
        fs.writeFileSync(cachePath, 'kv-cache-bytes')
        return Promise.resolve()
      },
      discardCache: () => Promise.resolve(),
      run(prompt: unknown, opts?: { cacheKey?: string }) {
        runs.push({
          messages: prompt as Message[],
          cachePath: opts?.cacheKey,
          hit: opts?.cacheKey !== undefined && fs.existsSync(opts.cacheKey)
        })
        return {
          iterate: async function* () {
            yield reply
          },
          await: () => Promise.resolve(),
          stats: {}
        }
      }
    } as unknown as AnyModel,
    path: `/tmp/${modelId}.gguf`,
    config: { tools: true },
    modelType: ModelType.llamacppCompletion
  })
}

async function complete(modelId: string, history: Message[], tools?: unknown[]): Promise<void> {
  const handler = llmPlugin.handlers.completionStream.handler as unknown as LooseHandler
  const gen = handler({
    modelId,
    requestId: `${modelId}-${Math.random()}`,
    history,
    stream: true,
    kvCache: true,
    ...(tools && { tools })
  })
  for await (const _ of gen) void _
}

// A hit renames the cache to the new turn's key, so each variant gets its own
// model and therefore its own cache directory.
async function secondTurn(
  reply: string,
  turns: [Message[], Message[]],
  tools?: unknown[]
): Promise<Run[]> {
  const modelId = `history-reasoning-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const runs: Run[] = []
  await registerModelReplying(modelId, reply, runs)
  await complete(modelId, turns[0], tools)
  await complete(modelId, turns[1], tools)
  unregisterModel(modelId)
  return runs
}

test('auto-cache: the next turn hits with or without the reasoning sent back', async (t) => {
  await setIsolatedHome()
  clearRegistry()

  const first = { role: 'user', content: 'What is the capital of France?' }
  const next = { role: 'user', content: 'And Germany?' }
  const reply = '<think>France, capital.</think>Paris.'

  const withReasoning = await secondTurn(reply, [
    [first],
    [first, { role: 'assistant', content: 'Paris.', reasoning: 'France, capital.' }, next]
  ])
  const without = await secondTurn(reply, [
    [first],
    [first, { role: 'assistant', content: 'Paris.' }, next]
  ])

  t.is(withReasoning[1]!.hit, true, 'sending the reasoning back finds the saved cache')
  t.is(without[1]!.hit, true, 'leaving it out finds it too')
  t.is(withReasoning[1]!.messages[1]!['reasoning_content'], 'France, capital.')
  t.absent('reasoning_content' in without[1]!.messages[1]!)

  clearRegistry()
})

test('auto-cache: a tool loop keeps hitting with or without reasoning on the call turn', async (t) => {
  await setIsolatedHome()
  clearRegistry()

  const tools = [
    {
      type: 'function',
      name: 'get_weather',
      description: 'Weather for a city.',
      parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
    }
  ]
  const call = { id: 'call_1', name: 'get_weather', arguments: { city: 'Paris' } }
  function loop(reasoning?: string): Message[] {
    return [
      { role: 'user', content: 'Weather in Paris?' },
      { role: 'assistant', content: '', toolCalls: [call], ...(reasoning && { reasoning }) },
      { role: 'tool', content: '18C', toolCallId: 'call_1' }
    ]
  }
  const followUp = [
    { role: 'assistant', content: 'It is 18C.' },
    { role: 'user', content: 'And tomorrow?' }
  ]
  const reasoning = 'Need the weather tool.'

  const kept = await secondTurn(
    'It is 18C.',
    [loop(reasoning), [...loop(reasoning), ...followUp]],
    tools
  )
  const dropped = await secondTurn('It is 18C.', [loop(reasoning), [...loop(), ...followUp]], tools)

  function assistant(run: Run): Message {
    return run.messages.find((m) => m['role'] === 'assistant')!
  }
  t.is(assistant(kept[0]!)['reasoning_content'], reasoning)
  t.is(kept[1]!.hit, true, 'sending the reasoning back finds the turn the loop saved')
  t.is(dropped[1]!.hit, true, 'leaving it out finds it too')

  clearRegistry()
})

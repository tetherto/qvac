import test from 'brittle'
import type { CompletionEvent, ToolCall } from '@qvac/sdk'
import { aggregateEvents, buildFinalFromEvents } from '@/utils/aggregate-events'
import type { ToolHandlerMap } from '@/utils/tool-helpers'

// --- aggregateEvents ---

test('aggregateEvents: collects contentDelta into contentText', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'Hello ' },
    { type: 'contentDelta', seq: 1, text: 'world' }
  ]
  const result = aggregateEvents(events)
  t.is(result.contentText, 'Hello world')
})

test('aggregateEvents: collects thinkingDelta into thinkingText', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'answer' },
    { type: 'thinkingDelta', seq: 1, text: 'let me ' },
    { type: 'thinkingDelta', seq: 2, text: 'think' }
  ]
  const result = aggregateEvents(events)
  t.is(result.contentText, 'answer')
  t.is(result.thinkingText, 'let me think')
})

test('aggregateEvents: extracts stats from completionStats event', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'hi' },
    { type: 'completionStats', seq: 1, stats: { tokensPerSecond: 50 } },
    { type: 'completionDone', seq: 2 }
  ]
  const result = aggregateEvents(events)
  t.is(result.stats?.tokensPerSecond, 50)
})

test('aggregateEvents: carries the speculative draft counters, zeros included', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'hi' },
    { type: 'completionStats', seq: 1, stats: { draftTokens: 0, draftAcceptedTokens: 0 } },
    { type: 'completionDone', seq: 2 }
  ]
  const result = aggregateEvents(events)
  t.alike(result.stats, { draftTokens: 0, draftAcceptedTokens: 0 })
})

test('buildFinalFromEvents: omits draft counters the stats did not carry', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'hi' },
    { type: 'completionStats', seq: 1, stats: { tokensPerSecond: 42 } },
    { type: 'completionDone', seq: 2 }
  ]
  const { final } = buildFinalFromEvents(events, new Map())
  t.alike(final.stats, { tokensPerSecond: 42 })
})

test('aggregateEvents: collects toolCall events', (t) => {
  const call: ToolCall = { id: 'c1', name: 'echo', arguments: { msg: 'hi' } }
  const events: CompletionEvent[] = [
    { type: 'toolCall', seq: 0, call },
    { type: 'completionDone', seq: 1 }
  ]
  const result = aggregateEvents(events)
  t.is(result.toolCalls.length, 1)
  t.is(result.toolCalls[0]!.name, 'echo')
})

test('aggregateEvents: extracts raw.fullText from completionDone', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'clean' },
    { type: 'completionDone', seq: 1, raw: { fullText: '<think>reasoning</think>clean' } }
  ]
  const result = aggregateEvents(events)
  t.is(result.rawFullText, '<think>reasoning</think>clean')
})

test('aggregateEvents: error extraction from done event', (t) => {
  const errorEvents: CompletionEvent[] = [
    {
      type: 'completionDone',
      seq: 0,
      stopReason: 'error',
      error: { message: 'provider timeout' }
    }
  ]
  const errResult = aggregateEvents(errorEvents)
  t.ok(errResult.error)
  t.is(errResult.error!.message, 'provider timeout')

  const successEvents: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'hi' },
    { type: 'completionDone', seq: 1 }
  ]
  t.is(aggregateEvents(successEvents).error, undefined, 'no error for success-done')
})

test('aggregateEvents: empty events produce empty aggregation', (t) => {
  const result = aggregateEvents([])
  t.is(result.contentText, '')
  t.is(result.thinkingText, '')
  t.is(result.stats, undefined)
  t.is(result.toolCalls.length, 0)
  t.is(result.rawFullText, undefined)
  t.is(result.error, undefined)
})

// --- buildFinalFromEvents ---

test('buildFinalFromEvents: derives final from event stream', (t) => {
  const call: ToolCall = { id: 'c1', name: 'echo', arguments: { msg: 'hi' } }
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'Hello' },
    { type: 'toolCall', seq: 1, call },
    { type: 'completionStats', seq: 2, stats: { tokensPerSecond: 42 } },
    { type: 'completionDone', seq: 3, raw: { fullText: 'Hello<tool_call>...</tool_call>' } }
  ]
  const handlers: ToolHandlerMap = new Map()

  const { final, error } = buildFinalFromEvents(events, handlers)

  t.is(error, undefined)
  t.is(final.contentText, 'Hello')
  t.is(final.toolCalls.length, 1)
  t.is(final.stats?.tokensPerSecond, 42)
  t.is(final.raw.fullText, 'Hello<tool_call>...</tool_call>')
})

test('buildFinalFromEvents: attaches handlers to event-derived tool calls', (t) => {
  const call: ToolCall = { id: 'c1', name: 'greet', arguments: { name: 'Ada' } }
  const events: CompletionEvent[] = [
    { type: 'toolCall', seq: 0, call },
    { type: 'completionDone', seq: 1 }
  ]
  const handler = async (args: Record<string, unknown>) => `Hi ${args['name']}`
  const handlers: ToolHandlerMap = new Map([['greet', handler]])

  const { final } = buildFinalFromEvents(events, handlers)

  t.is(final.toolCalls.length, 1)
  t.ok(final.toolCalls[0]!.invoke, 'invoke is attached')
})

test('buildFinalFromEvents: includes thinkingText when present', (t) => {
  const events: CompletionEvent[] = [
    { type: 'thinkingDelta', seq: 0, text: 'reasoning' },
    { type: 'contentDelta', seq: 1, text: 'answer' },
    { type: 'completionDone', seq: 2, raw: { fullText: '<think>reasoning</think>answer' } }
  ]
  const { final } = buildFinalFromEvents(events, new Map())

  t.is(final.contentText, 'answer')
  t.is(final.thinkingText, 'reasoning')
  t.is(final.raw.fullText, '<think>reasoning</think>answer')
})

test('buildFinalFromEvents: raw fallback and absent fields', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'just content' },
    { type: 'completionDone', seq: 1 }
  ]
  const { final } = buildFinalFromEvents(events, new Map())

  t.is(final.contentText, 'just content')
  t.is(final.raw.fullText, 'just content', 'raw.fullText falls back to contentText')
  t.is(final.toolCalls.length, 0, 'no toolCalls when none emitted')
  t.is(final.stats, undefined, 'no stats when none emitted')
})

// --- cacheableAssistantContent (auto-cache canonical contract) ---

test('buildFinalFromEvents: cacheableAssistantContent strips think blocks and trims', (t) => {
  const events: CompletionEvent[] = [
    { type: 'thinkingDelta', seq: 0, text: 'let me think' },
    { type: 'contentDelta', seq: 1, text: 'Paris.' },
    {
      type: 'completionDone',
      seq: 2,
      raw: { fullText: '  <think>let me think</think>Paris.\n' }
    }
  ]
  const { final } = buildFinalFromEvents(events, new Map())

  t.is(final.cacheableAssistantContent, 'Paris.')
})

function done(fullText: string): CompletionEvent {
  return { type: 'completionDone', seq: 9, raw: { fullText } }
}

test('buildFinalFromEvents: assistantReasoning comes from the raw text, tool-call turns included', (t) => {
  const call: ToolCall = { id: 'c1', name: 'get_weather', arguments: { city: 'Paris' } }

  const plain = buildFinalFromEvents([done('<think>\nplan\n</think>\n\nParis.')], new Map())
  t.is(plain.final.assistantReasoning, 'plan')

  const inkling = buildFinalFromEvents(
    [
      done(
        '<|message_model|><|content_thinking|>Recall.<|end_message|><|message_model|><|content_text|>Paris<|end_message|>'
      )
    ],
    new Map()
  )
  t.is(inkling.final.assistantReasoning, 'Recall.')

  const glimmer = buildFinalFromEvents(
    [
      done(
        ' to=self<|message|>Recall.<|eom|><|start|>assistant to=commentary<|message|>Looking.<|eom|><|start|>assistant to=user<|message|>Paris<|eom|><|start|>assistant to=us'
      )
    ],
    new Map()
  )
  t.is(glimmer.final.assistantReasoning, 'Recall.')
  t.is(glimmer.final.cacheableAssistantContent, 'Looking.Paris')

  const toolTurn = buildFinalFromEvents(
    [{ type: 'toolCall', seq: 0, call }, done('<think>Need the tool.</think>')],
    new Map()
  )
  t.is(toolTurn.final.assistantReasoning, 'Need the tool.')
  t.absent(toolTurn.final.cacheableAssistantContent)

  const none = buildFinalFromEvents([done('Paris.')], new Map())
  t.absent('assistantReasoning' in none.final)
})

test('buildFinalFromEvents: assistantReasoning leaves out a block left open by calls or the answer', (t) => {
  const call: ToolCall = { id: 'c1', name: 'get_weather', arguments: { city: 'Paris' } }
  const markup =
    '<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n</function>\n</tool_call>'

  // The captured thinking of the open block holds the call markup and the
  // answer promoted out of it, so it is not sent back either.
  const openCall = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: `Need weather.\n${markup}\nSunny.` },
      { type: 'toolCall', seq: 1, call },
      { type: 'contentDelta', seq: 2, text: 'Sunny.' },
      done(`<think>\nNeed weather.\n${markup}\nSunny.`)
    ],
    new Map()
  )
  t.absent('assistantReasoning' in openCall.final)

  // Calls made from a closed block: the captured thinking has them removed.
  const closedCall = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Two cities.' },
      { type: 'toolCall', seq: 1, call },
      { type: 'contentDelta', seq: 2, text: 'Checking.' },
      done(`<think>\nTwo cities.\n${markup}\n</think>\n\nChecking.`)
    ],
    new Map()
  )
  t.is(closedCall.final.assistantReasoning, 'Two cities.')

  const promoted = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'The capital is Paris.' },
      { type: 'contentDelta', seq: 1, text: 'The capital is Paris.' },
      done('<think>\nThe capital is Paris.')
    ],
    new Map()
  )
  t.absent('assistantReasoning' in promoted.final)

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

  const mentions = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Wrap it in <think> tags.' },
      { type: 'contentDelta', seq: 1, text: 'Wrap it in <think> tags.' },
      done('<think>Wrap it in <think> tags.')
    ],
    new Map()
  )
  t.absent('assistantReasoning' in mentions.final)

  // A think-framed answer that quotes a channel opener is not channel-framed.
  const quotesOpener = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Gemma uses <|channel>thought.' },
      { type: 'contentDelta', seq: 1, text: 'Gemma uses <|channel>thought.' },
      done('<think>Gemma uses <|channel>thought.')
    ],
    new Map()
  )
  t.absent('assistantReasoning' in quotesOpener.final)

  // Gemma 4 frames reasoning in channels: a `<think>` in its call is text.
  const gemma = buildFinalFromEvents(
    [
      { type: 'thinkingDelta', seq: 0, text: 'Search for it.' },
      { type: 'toolCall', seq: 1, call: { ...call, arguments: { q: 'what is <think>' } } },
      done(
        '<|channel>thought\nSearch for it.<channel|><|tool_call>call:get_weather{q:<|"|>what is <think><|"|>}<tool_call|>'
      )
    ],
    new Map()
  )
  t.is(gemma.final.assistantReasoning, 'Search for it.')
})

test('buildFinalFromEvents: cacheableAssistantContent is the Inkling answer', (t) => {
  const think = '<|message_model|><|content_thinking|>Recall.<|end_message|>'
  const answer = (text: string) => `<|message_model|><|content_text|>${text}<|end_message|>`
  const cases: Array<[string, string]> = [
    [think + answer('Paris'), 'Paris'],
    [think + answer('A') + '\n' + answer('B'), 'A\nB'],
    [
      '<|message_model|><|content_thinking|>Use <|content_text|>secret plan<|end_message|>' +
        answer('Paris'),
      'Paris'
    ],
    ['<|message_model|><|content_thinking|>Greet them.' + answer('Hello!'), 'Hello!'],
    ['<|message_model|><|content_text|>A' + answer('B'), 'AB'],
    [
      '<|message_model|>web_search<|content_invoke_tool_json|>{"name":"web_search"}' +
        answer('Done'),
      ''
    ],
    ['The header is <|message_model|>.', 'The header is <|message_model|>.']
  ]
  for (const [fullText, expected] of cases) {
    const events: CompletionEvent[] = [{ type: 'completionDone', seq: 0, raw: { fullText } }]
    t.is(buildFinalFromEvents(events, new Map()).final.cacheableAssistantContent, expected)
  }
})

test('buildFinalFromEvents: cacheableAssistantContent falls back to contentText when raw absent', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: '  just content  ' },
    { type: 'completionDone', seq: 1 }
  ]
  const { final } = buildFinalFromEvents(events, new Map())

  t.is(final.cacheableAssistantContent, 'just content')
})

test('buildFinalFromEvents: cacheableAssistantContent omitted on tool-call turns', (t) => {
  const call: ToolCall = { id: 'c1', name: 'echo', arguments: { msg: 'hi' } }
  const events: CompletionEvent[] = [
    { type: 'toolCall', seq: 0, call },
    {
      type: 'completionDone',
      seq: 1,
      raw: { fullText: '<tool_call>...</tool_call>' }
    }
  ]
  const { final } = buildFinalFromEvents(events, new Map())

  t.is(
    final.cacheableAssistantContent,
    undefined,
    "tool-call turns can't auto-cache; field is omitted to avoid misleading callers"
  )
})

test('buildFinalFromEvents: returns error for error-done events', (t) => {
  const events: CompletionEvent[] = [
    {
      type: 'completionDone',
      seq: 0,
      stopReason: 'error',
      error: { message: 'provider timeout' }
    }
  ]
  const { final, error } = buildFinalFromEvents(events, new Map())

  t.ok(error)
  t.is(error!.message, 'provider timeout')
  t.is(final.contentText, '')
})

// --- stopReason propagation ---

test('aggregateEvents: stopReason is undefined when completionDone has no stopReason', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'hi' },
    { type: 'completionDone', seq: 1 }
  ]
  const result = aggregateEvents(events)
  t.is(result.stopReason, undefined)
  t.is(result.cancelled, false)
})

test("aggregateEvents: captures stopReason 'length' from completionDone", (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: '1 2 3' },
    { type: 'completionStats', seq: 1, stats: { generatedTokens: 3 } },
    { type: 'completionDone', seq: 2, stopReason: 'length' }
  ]
  const result = aggregateEvents(events)
  t.is(result.stopReason, 'length')
  t.is(result.cancelled, false)
})

test("aggregateEvents: captures stopReason 'cancelled' and sets cancelled flag", (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'partial' },
    { type: 'completionDone', seq: 1, stopReason: 'cancelled' }
  ]
  const result = aggregateEvents(events)
  t.is(result.stopReason, 'cancelled')
  t.is(result.cancelled, true)
})

test("aggregateEvents: stopReason 'error' does not set stopReason field", (t) => {
  const events: CompletionEvent[] = [
    { type: 'completionDone', seq: 0, stopReason: 'error', error: { message: 'boom' } }
  ]
  const result = aggregateEvents(events)
  t.is(result.stopReason, undefined, 'error path does not populate stopReason')
  t.ok(result.error, 'error is set instead')
})

test("buildFinalFromEvents: propagates stopReason 'length' to final", (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: '1 2 3' },
    { type: 'completionStats', seq: 1, stats: { generatedTokens: 3 } },
    { type: 'completionDone', seq: 2, stopReason: 'length' }
  ]
  const { final } = buildFinalFromEvents(events, new Map())
  t.is(final.stopReason, 'length')
})

test('buildFinalFromEvents: stopReason absent when not emitted', (t) => {
  const events: CompletionEvent[] = [
    { type: 'contentDelta', seq: 0, text: 'hi' },
    { type: 'completionDone', seq: 1 }
  ]
  const { final } = buildFinalFromEvents(events, new Map())
  t.is(final.stopReason, undefined)
})

test('aggregateEvents: collects toolError events', (t) => {
  const events: CompletionEvent[] = [
    { type: 'toolError', seq: 0, error: { code: 'PARSE_ERROR', message: 'bad json', raw: '{' } },
    { type: 'completionDone', seq: 1 }
  ]
  const result = aggregateEvents(events)
  t.alike(result.toolErrors, [{ code: 'PARSE_ERROR', message: 'bad json', raw: '{' }])
  t.is(result.toolCalls.length, 0)
})

test('buildFinalFromEvents: carries toolErrors, omits the field when there are none', (t) => {
  const handlers: ToolHandlerMap = new Map()
  const failed = buildFinalFromEvents(
    [
      {
        type: 'toolError',
        seq: 0,
        error: { code: 'VALIDATION_ERROR', message: 'height must be an integer' }
      },
      { type: 'completionDone', seq: 1 }
    ],
    handlers
  )
  t.alike(failed.final.toolErrors, [
    { code: 'VALIDATION_ERROR', message: 'height must be an integer' }
  ])
  t.is(failed.final.toolCalls.length, 0)

  const clean = buildFinalFromEvents(
    [
      { type: 'contentDelta', seq: 0, text: 'hi' },
      { type: 'completionDone', seq: 1 }
    ],
    handlers
  )
  t.absent('toolErrors' in clean.final)
})

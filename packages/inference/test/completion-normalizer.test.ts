import test from 'brittle'
import { createCompletionNormalizer, MAX_TOOL_FRAME_CHARS } from '@/utils/completion-normalizer'
import type { CompletionEvent, NormalizerConfig, PluginCapabilities, Tool } from '@/schemas'
import { parseToolCalls } from '@/utils/tools'

const NONE_CAPS: PluginCapabilities = {
  toolCalling: 'none',
  thinkingFraming: 'none'
}

const THINKING_CAPS: PluginCapabilities = {
  ...NONE_CAPS,
  thinkingFraming: 'thinkTags'
}

const TEXT_PARSE_CAPS: PluginCapabilities = {
  ...NONE_CAPS,
  toolCalling: 'textParse',
  thinkingFraming: 'thinkTags'
}

const GET_WEATHER_TOOL: Tool = {
  type: 'function',
  name: 'get_weather',
  description: 'fetch weather for a city',
  parameters: {
    type: 'object',
    properties: {
      city: { type: 'string' },
      country: { type: 'string' }
    },
    required: ['city']
  }
}

const ECHO_TOOL: Tool = {
  type: 'function',
  name: 'echo',
  description: 'echoes input',
  parameters: {
    type: 'object',
    properties: { msg: { type: 'string' } },
    required: ['msg']
  }
}

function baseConfig(overrides?: Partial<NormalizerConfig>): NormalizerConfig {
  return {
    capabilities: NONE_CAPS,
    tools: [],
    captureThinking: false,
    emitRawDeltas: false,
    ...overrides
  }
}

function pushAll(n: ReturnType<typeof createCompletionNormalizer>, tokens: string[]) {
  const all: CompletionEvent[] = []
  for (const t of tokens) all.push(...n.push(t))
  return all
}

function types(events: CompletionEvent[]) {
  return events.map((e) => e.type)
}

function texts(events: CompletionEvent[], type: string) {
  return events
    .filter((e) => e.type === type && 'text' in e)
    .map((e) => (e as { text: string }).text)
}

test('plain content: emits ordered contentDelta and completionDone', (t) => {
  const n = createCompletionNormalizer(baseConfig())
  const events = [...pushAll(n, ['Hel', 'lo ', 'world']), ...n.finish()]

  t.alike(types(events), ['contentDelta', 'contentDelta', 'contentDelta', 'completionDone'])
  t.alike(texts(events, 'contentDelta'), ['Hel', 'lo ', 'world'])
  t.is(n.getAccumulated().contentText, 'Hello world')

  const seqs = events.map((e) => e.seq)
  t.ok(
    seqs.every((s, i) => i === 0 || s > seqs[i - 1]!),
    'seqs are monotonic'
  )
})

test('emitRawDeltas: interleaves rawDelta with contentDelta', (t) => {
  const n = createCompletionNormalizer(baseConfig({ emitRawDeltas: true }))
  const events = pushAll(n, ['ab', 'cd'])

  t.alike(types(events), ['rawDelta', 'contentDelta', 'rawDelta', 'contentDelta'])
  t.alike(texts(events, 'rawDelta'), ['ab', 'cd'])
})

test('thinkingFraming none: <think> text stays in content', (t) => {
  const n = createCompletionNormalizer(baseConfig({ captureThinking: true }))
  const events = pushAll(n, ['Hello <think>deep thought</think> end'])

  t.alike(types(events), ['contentDelta'])
  t.ok(texts(events, 'contentDelta')[0]!.includes('<think>'))
  t.is(n.getAccumulated().thinkingText, undefined)
})

test('captureThinking false: <think> text stays in content', (t) => {
  const n = createCompletionNormalizer(baseConfig({ capabilities: THINKING_CAPS }))
  const events = [...pushAll(n, ['Before <think>inner</think> After']), ...n.finish()]

  t.alike(texts(events, 'contentDelta'), ['Before <think>inner</think> After'])
  t.ok(!types(events).includes('thinkingDelta'), 'no thinkingDelta when not captured')
  t.is(n.getAccumulated().contentText, 'Before <think>inner</think> After')
})

test('captureThinking true: strips <think> content and emits thinkingDelta events', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  const events = pushAll(n, ['A<think>thought</think>B'])

  t.alike(types(events), ['contentDelta', 'thinkingDelta', 'contentDelta'])
  t.alike(texts(events, 'thinkingDelta'), ['thought'])
  t.alike(texts(events, 'contentDelta'), ['A', 'B'])
  t.is(n.getAccumulated().thinkingText, 'thought')
})

test('captureThinking true: drops the blank line between </think> and the answer', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  const events = [
    ...pushAll(n, ['<think>\n', 'plan it', '\n', '</think>', '\n\n', 'Answer', '\n\nMore']),
    ...n.finish()
  ]

  t.is(texts(events, 'contentDelta')[0], 'Answer', 'first content delta starts with the answer')
  t.is(n.getAccumulated().contentText, 'Answer\n\nMore', 'whitespace inside the answer is kept')
  t.is(n.getAccumulated().thinkingText, 'plan it', 'reasoning loses its framing newlines')
})

test('captureThinking true: reasoning drops edge whitespace but keeps its own', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  const events = [
    ...pushAll(n, ['<think>', '\n', 'step one', '\n\n', 'step two', ' \n', '</think>', 'Answer']),
    ...n.finish()
  ]

  t.is(n.getAccumulated().thinkingText, 'step one\n\nstep two')
  t.ok(
    texts(events, 'thinkingDelta').every((text) => text.trim().length > 0),
    'no whitespace-only thinking delta is emitted'
  )
  t.is(n.getAccumulated().contentText, 'Answer')
})

test('captureThinking true: separate reasoning blocks stay on separate lines', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  const events = [
    ...pushAll(n, [
      '<think>first\n</think>answer',
      '<think>\n',
      'second',
      '\n</think>',
      '<think>\n\n</think>'
    ]),
    ...n.finish()
  ]

  t.is(n.getAccumulated().thinkingText, 'first\nsecond', 'an empty block adds no separator')
  t.is(texts(events, 'thinkingDelta').join(''), 'first\nsecond', 'deltas carry the separator')
  t.is(n.getAccumulated().contentText, 'answer')
})

test('captureThinking true: reasoning cut off before its close drops trailing whitespace', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  pushAll(n, ['<think>\n', 'half way', '\n'])
  n.finish()

  t.is(n.getAccumulated().thinkingText, 'half way')
})

test('captureThinking true: an empty think block leaves no leading whitespace', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  const events = [...pushAll(n, ['<think>\n\n</think>\n', '\n', ' ', 'Answer']), ...n.finish()]

  t.is(n.getAccumulated().contentText, 'Answer')
  t.ok(
    texts(events, 'contentDelta').every((text) => text.trim().length > 0),
    'no whitespace-only content delta is emitted'
  )
})

test('captureThinking true: a think block inside the answer keeps surrounding spaces', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  pushAll(n, ['The answer is <think>check</think> 42.'])
  n.finish()

  t.is(n.getAccumulated().contentText, 'The answer is  42.')
})

test('captureThinking false: think tags and the blank line stay in content', (t) => {
  const n = createCompletionNormalizer(baseConfig({ capabilities: THINKING_CAPS }))
  pushAll(n, ['<think>\nx\n</think>', '\n\n', 'Answer'])
  n.finish()

  t.is(n.getAccumulated().contentText, '<think>\nx\n</think>\n\nAnswer')
})

test('gemma4 thought frame: blank line after the frame is dropped', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: NONE_CAPS, toolDialect: 'gemma4', captureThinking: true })
  )
  pushAll(n, ['<|channel>thoughtplan<channel|>', '\n\nafter'])
  n.finish()

  t.is(n.getAccumulated().contentText, 'after')
})

test('harmony: framing newlines are dropped from the analysis and final channels', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: NONE_CAPS, toolDialect: 'harmony', captureThinking: true })
  )
  pushAll(n, [
    '<|channel|>analysis<|message|>\nplan\n<|end|>',
    '<|start|>assistant<|channel|>final<|message|>',
    '\n\nAnswer',
    '<|return|>'
  ])
  n.finish()

  t.is(n.getAccumulated().contentText, 'Answer')
  t.is(n.getAccumulated().thinkingText, 'plan')
})

test('valid framed tool call: emits toolCall, no content for markup', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const toolJson = JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })
  const events = [...pushAll(n, [`Before <tool_call>${toolJson}</tool_call> After`]), ...n.finish()]

  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1)
  t.alike(texts(events, 'contentDelta'), ['Before ', ' After'])
})

test('a framed call followed by more prose is an example where the call ends the turn', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL], toolDialect: 'qwen35' })
  )
  const frame = `<tool_call>${JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })}</tool_call>`
  const events = [...pushAll(n, [`Call it like ${frame} and wait.`]), ...n.finish()]

  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
  t.is(events.filter((e) => e.type === 'toolError').length, 0)
  t.is(texts(events, 'contentDelta').join(''), `Call it like ${frame} and wait.`)
})

test('a demoted example is not made again from the final parse', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL], toolDialect: 'qwen35' })
  )
  const call = { name: 'echo', arguments: { msg: 'hi' } }
  const events = [
    ...pushAll(n, [`Like <tool_call>${JSON.stringify(call)}</tool_call> this.`]),
    ...n.finish({ toolCalls: [{ id: 'call_x', ...call }] })
  ]
  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
})

test('calls separated by whitespace and protocol tokens are all made', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL], toolDialect: 'qwen35' })
  )
  const frame = (msg: string) =>
    `<tool_call>${JSON.stringify({ name: 'echo', arguments: { msg } })}</tool_call>`
  const events = [
    ...pushAll(n, [`${frame('a')}\n`, '<|im_', 'end|>', `\n${frame('b')}`, '\n']),
    ...n.finish()
  ]
  const calls = events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments] : []))
  t.alike(calls, [{ msg: 'a' }, { msg: 'b' }])
  t.is(texts(events, 'contentDelta').join(''), '')
})

test('invalid framed tool call: emits toolError and fails open as content', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const events = [...pushAll(n, ['<tool_call>not valid json</tool_call>']), ...n.finish()]

  t.ok(types(events).includes('toolError'), 'toolError emitted for unparseable frame')
  t.ok(types(events).includes('contentDelta'), 'buffered text fails open as content')
  const content = texts(events, 'contentDelta').join('')
  t.ok(content.includes('not valid json'), 'original text is preserved')
})

test('no tools provided: <tool_call> text is plain content', (t) => {
  const n = createCompletionNormalizer(baseConfig({ capabilities: TEXT_PARSE_CAPS }))
  const events = pushAll(n, ['<tool_call>some text</tool_call>'])

  t.alike(types(events), ['contentDelta'])
  t.ok(texts(events, 'contentDelta')[0]!.includes('<tool_call>'))
})

test('incomplete tool buffer at finish: emits toolError and fails open', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const events = [...pushAll(n, ['<tool_call>partial content with no close']), ...n.finish()]

  t.ok(types(events).includes('toolError'), 'toolError for incomplete frame')
  const content = texts(events, 'contentDelta').join('')
  t.ok(content.includes('partial content with no close'), 'buffered text is flushed')
  t.ok(types(events).includes('completionDone'))
})

// Empty-payload frames (truly empty inner buffer): the normalizer surfaces a
// toolError but must NOT leak the literal `<tool_call>` / `</tool_call>`
// markers into `contentDelta` — pre-fix, the dead `if (!raw.trim())` guard
// never fired (raw always carried the markers) and the parser then re-emitted
// raw as content, exposing markers to consumers.
test('empty frame (closed and incomplete): emits toolError, no marker leak', (t) => {
  const closed = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const closedEvents = [...pushAll(closed, ['<tool_call></tool_call>']), ...closed.finish()]
  t.ok(types(closedEvents).includes('toolError'), 'closed empty: toolError')
  t.absent(types(closedEvents).includes('toolCall'), 'closed empty: no toolCall event')
  const closedContent = texts(closedEvents, 'contentDelta').join('')
  t.absent(closedContent.includes('<tool_call>'), 'closed empty: no open marker leak')
  t.absent(closedContent.includes('</tool_call>'), 'closed empty: no close marker leak')

  const incomplete = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const incompleteEvents = [...pushAll(incomplete, ['<tool_call>']), ...incomplete.finish()]
  t.ok(types(incompleteEvents).includes('toolError'), 'incomplete empty: toolError')
  const incompleteContent = texts(incompleteEvents, 'contentDelta').join('')
  t.absent(incompleteContent.includes('<tool_call>'), 'incomplete empty: no open marker leak')
  t.ok(types(incompleteEvents).includes('completionDone'))
})

// Whitespace-only inner payload exercises the strip-then-trim path —
// `<tool_call>   \n  </tool_call>` should be treated identically to a truly
// empty frame: toolError, no toolCall, no marker leak.
test('empty frame (whitespace-only inner): treated as empty, no marker leak', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const events = [...pushAll(n, ['<tool_call>   \n  </tool_call>']), ...n.finish()]
  t.ok(types(events).includes('toolError'), 'toolError emitted')
  t.absent(types(events).includes('toolCall'), 'no toolCall event')
  const content = texts(events, 'contentDelta').join('')
  t.absent(content.includes('<tool_call>'), 'no open marker leak')
  t.absent(content.includes('</tool_call>'), 'no close marker leak')
})

test('completionStats precedes completionDone', (t) => {
  const n = createCompletionNormalizer(baseConfig())
  pushAll(n, ['hi'])
  const terminal = n.finish({ stats: { tokensPerSecond: 42 } })

  const statsIdx = terminal.findIndex((e) => e.type === 'completionStats')
  const doneIdx = terminal.findIndex((e) => e.type === 'completionDone')
  t.ok(statsIdx >= 0 && doneIdx >= 0)
  t.ok(statsIdx < doneIdx)
})

test('error finish: skips tool parsing, emits error done', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const toolJson = JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })
  pushAll(n, [`<tool_call>${toolJson}</tool_call>`])
  const terminal = n.finish({ error: { message: 'timeout' } })

  t.ok(!types(terminal).includes('toolCall'), 'no tool parsing on error')
  const done = terminal.find((e) => e.type === 'completionDone')
  t.ok(done)
  t.is((done as { stopReason: string }).stopReason, 'error')
  t.is((done as { error: { message: string } }).error.message, 'timeout')
})

test('error finish mid-tool-frame: no toolCall/toolError, fails open as content', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  pushAll(n, ['<tool_call>{"name"'])
  const all = [...n.finish({ error: { message: 'connection lost' } })]

  t.ok(!types(all).includes('toolCall'), 'no toolCall on error')
  t.ok(!types(all).includes('toolError'), 'no toolError on error')
  t.ok(types(all).includes('contentDelta'), 'buffered text fails open as content')
  const done = all.find((e) => e.type === 'completionDone')
  t.ok(done)
  t.is((done as { stopReason: string }).stopReason, 'error')
})

test('completionDone carries raw.fullText from accumulated raw output', (t) => {
  const n = createCompletionNormalizer(baseConfig({ capabilities: THINKING_CAPS }))
  pushAll(n, ['Before <think>inner</think> After'])
  const terminal = n.finish()

  const done = terminal.find((e) => e.type === 'completionDone')
  t.ok(done)
  const raw = (done as { raw?: { fullText: string } }).raw
  t.ok(raw, 'completionDone has raw')
  t.is(raw!.fullText, 'Before <think>inner</think> After')
})

test('textParse finish: emits server-side parsed toolCalls', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const toolJson = JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })
  pushAll(n, [toolJson])
  const terminal = n.finish({
    toolCalls: [{ id: 'c1', name: 'echo', arguments: { msg: 'hi' }, raw: toolJson }]
  })

  const toolEvents = terminal.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'server-side parsed toolCall emitted at finish')
  t.is(n.getAccumulated().contentText, '', 'an unframed JSON call does not reach content')
})

test('dedupe: framed and final with different raw whitespace are deduped', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const toolJson = JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })
  const events = [
    ...pushAll(n, [`<tool_call>\n${toolJson}\n</tool_call>`]),
    ...n.finish({
      toolCalls: [{ id: 'call_1', name: 'echo', arguments: { msg: 'hi' }, raw: toolJson }]
    })
  ]

  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'same name+args deduped regardless of raw whitespace')
})

test('dedupe: calls with different arguments are both emitted', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const events = n.finish({
    toolCalls: [
      { id: 'call_1', name: 'echo', arguments: { msg: 'hello' } },
      { id: 'call_2', name: 'echo', arguments: { msg: 'world' } }
    ]
  })

  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 2, 'different args produce distinct calls')
})

test('dedupe: repeated identical calls from same source are preserved', (t) => {
  const toolJson = JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })

  const nFinal = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const finalEvents = nFinal.finish({
    toolCalls: [
      { id: 'call_1', name: 'echo', arguments: { msg: 'hi' } },
      { id: 'call_2', name: 'echo', arguments: { msg: 'hi' } }
    ]
  })
  t.is(
    finalEvents.filter((e) => e.type === 'toolCall').length,
    2,
    'final: identical calls preserved'
  )

  const nFramed = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const framedEvents = [
    ...pushAll(nFramed, [
      `<tool_call>${toolJson}</tool_call>`,
      `<tool_call>${toolJson}</tool_call>`
    ]),
    ...nFramed.finish()
  ]
  t.is(
    framedEvents.filter((e) => e.type === 'toolCall').length,
    2,
    'framed: identical calls preserved'
  )
})

// Regression: marker split across token pushes used to be missed by indexOf
// per-token, causing the open marker to leak into contentDelta and the frame
// to never be detected.
test('cross-token marker: <tool_call> split across pushes is still detected', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL] })
  )
  const toolJson = JSON.stringify({ name: 'echo', arguments: { msg: 'hi' } })

  const events = [
    ...pushAll(n, ['Before <tool_', 'call>', toolJson, '</tool_', 'call>']),
    ...n.finish()
  ]

  t.is(
    events.filter((e) => e.type === 'toolCall').length,
    1,
    'frame detected despite split markers'
  )
  const content = texts(events, 'contentDelta').join('')
  t.is(content, 'Before ', 'no marker bytes leak into content')
})

test('cross-token marker: <think> split across pushes still strips correctly', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )

  const events = pushAll(n, ['A<thi', 'nk>thought</thi', 'nk>B'])

  t.alike(types(events), ['contentDelta', 'thinkingDelta', 'contentDelta'])
  t.alike(texts(events, 'thinkingDelta'), ['thought'])
  t.alike(texts(events, 'contentDelta'), ['A', 'B'])
})

// Pythonic dialect — wrapped variant (LFM <|tool_call_start|>...<|tool_call_end|>).
test('pythonic streaming: wrapped frame emits toolCall mid-stream', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'pythonic'
    })
  )

  const text = `<|tool_call_start|>[get_weather(city="Paris", country="FR")]<|tool_call_end|>`
  const events = [...pushAll(n, [text]), ...n.finish()]

  const tools = events.filter((e) => e.type === 'toolCall')
  t.is(tools.length, 1)
  t.alike((tools[0] as { call: { arguments: unknown } }).call.arguments, {
    city: 'Paris',
    country: 'FR'
  })
})

test('pythonic streaming: wrapped marker split across pushes still detected', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'pythonic'
    })
  )

  const events = [
    ...pushAll(n, ['<|tool_', `call_start|>[get_weather(city="Lima")]<|tool_call_`, 'end|>']),
    ...n.finish()
  ]

  const tools = events.filter((e) => e.type === 'toolCall')
  t.is(tools.length, 1, 'wrapped pythonic frame detected across split markers')
})

test('pythonic streaming: bare canonical [func(...)] still parses at finish via opts.toolCalls', (t) => {
  // Bare Pythonic has no streaming markers — it's parsed via opts.toolCalls
  // passed by the plugin (which calls parseToolCalls(rawText, tools)).
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'pythonic'
    })
  )

  const text = `[get_weather(city="Tokyo", country="JP")]`
  const streamed = pushAll(n, [text])
  t.is(
    streamed.filter((e) => e.type === 'toolCall').length,
    0,
    'bare pythonic has no streaming frame'
  )

  const events = n.finish({
    toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Tokyo', country: 'JP' } }]
  })

  const tools = events.filter((e) => e.type === 'toolCall')
  t.is(tools.length, 1, 'bare pythonic emitted at finish via opts.toolCalls')
})

// Harmony (GPT-OSS): analysis (thinking) / commentary (tool) / final
// (content) channels are stripped unconditionally; `captureThinking` only
// gates `thinkingDelta` emission for the analysis frame.

test('harmony analysis frame: stripped from content (captureThinking=true → thinkingDelta)', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'harmony',
      captureThinking: true
    })
  )
  const text = `<|channel|>analysis<|message|>thinking inside<|end|>after`
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.alike(texts(events, 'thinkingDelta'), ['thinking inside'])
  t.alike(texts(events, 'contentDelta'), ['after'])
  t.is(n.getAccumulated().thinkingText, 'thinking inside')
  t.is(n.getAccumulated().contentText, 'after')
})

test('harmony analysis frame: stripped from content (captureThinking=false → silently dropped)', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'harmony',
      captureThinking: false
    })
  )
  const text = `<|channel|>analysis<|message|>thinking inside<|end|>after`
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.absent(types(events).includes('thinkingDelta'), 'no thinkingDelta when not captured')
  t.alike(texts(events, 'contentDelta'), ['after'])
  t.is(n.getAccumulated().thinkingText, undefined)
  // No marker leak.
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<|channel|>'), 'no analysis open marker leak')
  t.absent(contentJoined.includes('<|end|>'), 'no analysis close marker leak')
  t.absent(contentJoined.includes('thinking inside'), 'analysis inner is dropped')
})

test('harmony content frame: inner emitted as contentDelta with markers stripped', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'harmony'
    })
  )
  const text = `<|channel|>final<|message|>Hello, world!<|return|>`
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.alike(texts(events, 'contentDelta'), ['Hello, world!'])
  const joined = texts(events, 'contentDelta').join('')
  t.absent(joined.includes('<|channel|>'))
  t.absent(joined.includes('<|message|>'))
  t.absent(joined.includes('<|return|>'))
  t.is(n.getAccumulated().contentText, 'Hello, world!')
})

// Final-frame inner streams as it arrives — long GPT-OSS responses must
// not stall waiting for `<|return|>`.
test('harmony content frame: inner is emitted incrementally across token chunks', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'harmony'
    })
  )
  const chunks = [`<|channel|>final<|message|>Hello`, `, `, `world`, `!<|return|>`]
  const events = [...pushAll(n, chunks), ...n.finish()]

  const deltas = texts(events, 'contentDelta')
  t.ok(deltas.length >= 2, `expected multiple contentDelta events, got ${deltas.length}`)
  t.is(deltas.join(''), 'Hello, world!')
  t.absent(deltas.some((d) => d.includes('<|channel|>')))
  t.absent(deltas.some((d) => d.includes('<|return|>')))
  t.is(n.getAccumulated().contentText, 'Hello, world!')
})

test('harmony content frame: missing close (cutoff) flushes inner at finish', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'harmony'
    })
  )
  // No `<|return|>` — simulates token-limit / abort cutoff inside a final frame.
  const text = `<|channel|>final<|message|>partial answer with no close`
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.alike(texts(events, 'contentDelta'), ['partial answer with no close'])
  const joined = texts(events, 'contentDelta').join('')
  t.absent(joined.includes('<|channel|>'), 'open marker stripped on cutoff')
  t.is(n.getAccumulated().contentText, 'partial answer with no close')
})

test('harmony tool frame: parsed via parseToolCalls(dialect=harmony), emits toolCall', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'harmony'
    })
  )
  const text = `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo","country":"JP"}<|call|>`
  const events = [...pushAll(n, [text]), ...n.finish()]

  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'harmony tool frame emits toolCall')
  t.is((toolEvents[0] as { call: { name: string } }).call.name, 'get_weather')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, {
    city: 'Tokyo',
    country: 'JP'
  })
  // Tool frame markers must not leak into content.
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<|channel|>'))
  t.absent(contentJoined.includes('<|call|>'))
})

test('harmony cross-token marker: commentary open split across pushes still detected', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'harmony'
    })
  )
  // Split the open marker `<|channel|>commentary to=functions.` across two
  // pushes — the trailing-prefix tail buffer must hold the partial bytes.
  const events = [
    ...pushAll(n, [
      '<|channel|>commentary to=fun',
      `ctions.get_weather <|constrain|>json<|message|>{"city":"Lima"}<|call|>`
    ]),
    ...n.finish()
  ]

  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'frame detected despite split open marker')
  // No marker bytes leak into content.
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<|channel|>'))
  t.absent(contentJoined.includes('commentary'))
})

test('harmony multi-frame: analysis → commentary in one stream, both handled', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'harmony',
      captureThinking: true
    })
  )
  const text =
    `<|channel|>analysis<|message|>I should call get_weather for Tokyo.<|end|>` +
    `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo"}<|call|>`
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.alike(texts(events, 'thinkingDelta'), ['I should call get_weather for Tokyo.'])
  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
  // No marker leak into content.
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<|channel|>'))
  t.absent(contentJoined.includes('<|message|>'))
})

// Role glue tokens (`<|start|>assistant`, etc.) sit between channel frames
// in real GPT-OSS traces — must be stripped via the dialect's `dropTokens`.
test('harmony glue tokens (<|start|>assistant between frames) do not leak into contentDelta', (t) => {
  const empiricalTrace =
    `<|channel|>analysis<|message|>We need to use tools.<|end|>` +
    `<|start|>assistant<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo"}<|call|>`

  function assertClean(events: CompletionEvent[], label: string) {
    const contentJoined = texts(events, 'contentDelta').join('')
    t.absent(contentJoined.includes('<|start|>'), `${label}: no <|start|> leak`)
    t.absent(contentJoined.includes('assistant'), `${label}: no role token leak`)
    t.absent(contentJoined.includes('<|channel|>'), `${label}: no <|channel|> leak`)
    t.absent(contentJoined.includes('<|end|>'), `${label}: no <|end|> leak`)
    t.absent(contentJoined.includes('<|call|>'), `${label}: no <|call|> leak`)

    const toolEvents = events.filter((e) => e.type === 'toolCall')
    t.is(toolEvents.length, 1, `${label}: exactly one toolCall`)
    const call = (toolEvents[0] as { call: { name: string; arguments: { city?: string } } }).call
    t.is(call.name, 'get_weather', `${label}: name`)
    t.is(call.arguments.city, 'Tokyo', `${label}: args.city`)
  }

  const single = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'harmony'
    })
  )
  const singleEvents = [...pushAll(single, [empiricalTrace]), ...single.finish()]
  assertClean(singleEvents, 'single chunk')
  t.is(single.getAccumulated().contentText, '', 'single chunk: contentText empty')

  // Split right after `<|end|>` and again mid-`<|start|>assistant` to exercise
  // the cross-token tail-buffer for both the analysis close and the glue token.
  const splitAfterEnd = empiricalTrace.indexOf('<|end|>') + '<|end|>'.length
  const splitMidStart = splitAfterEnd + '<|sta'.length
  const chunks = [
    empiricalTrace.slice(0, splitAfterEnd),
    empiricalTrace.slice(splitAfterEnd, splitMidStart),
    empiricalTrace.slice(splitMidStart)
  ]

  const split = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'harmony'
    })
  )
  const splitEvents = [...pushAll(split, chunks), ...split.finish()]
  assertClean(splitEvents, 'multi-token split')
  t.is(split.getAccumulated().contentText, '', 'split: contentText empty')
})

// Dialect must be applied regardless of tool availability — plain
// completions still need analysis/final stripping.
test('harmony dialect strips analysis/final markers even when tools array is empty', (t) => {
  const text =
    `<|channel|>analysis<|message|>thinking…<|end|>` +
    `<|start|>assistant<|channel|>final<|message|>Hello, world!<|return|>`

  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      tools: [],
      toolDialect: 'harmony'
    })
  )
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.is(
    texts(events, 'contentDelta').join(''),
    'Hello, world!',
    'final-channel inner is the only content'
  )
  t.absent(types(events).includes('toolCall'), 'no toolCall events with empty tools')
  const joined = texts(events, 'contentDelta').join('')
  t.absent(joined.includes('<|channel|>'), 'no <|channel|> leak')
  t.absent(joined.includes('<|start|>'), 'no <|start|> leak')
  t.absent(joined.includes('<|message|>'), 'no <|message|> leak')
  t.absent(joined.includes('<|end|>'), 'no <|end|> leak')
  t.absent(joined.includes('<|return|>'), 'no <|return|> leak')
})

test('harmony dialect with empty tools + captureThinking=true: analysis routed to thinkingDelta', (t) => {
  const text =
    `<|channel|>analysis<|message|>thinking…<|end|>` +
    `<|start|>assistant<|channel|>final<|message|>Hello, world!<|return|>`

  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      tools: [],
      toolDialect: 'harmony',
      captureThinking: true
    })
  )
  const events = [...pushAll(n, [text]), ...n.finish()]

  t.alike(texts(events, 'thinkingDelta'), ['thinking…'])
  t.is(texts(events, 'contentDelta').join(''), 'Hello, world!')
})

test('harmony assistant channel frame: inner emitted as content with markers stripped', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      tools: [],
      toolDialect: 'harmony'
    })
  )
  const events = [...pushAll(n, [`<|channel|>assistant<|message|>ready`, `<|end|>`]), ...n.finish()]

  const joined = texts(events, 'contentDelta').join('')
  t.is(joined, 'ready')
  t.absent(joined.includes('<|channel|>'), 'no channel marker leak')
  t.absent(joined.includes('<|message|>'), 'no message marker leak')
  t.absent(joined.includes('<|end|>'), 'no end marker leak')
})

test('harmony stray channel markers are stripped from plain output', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      tools: [],
      toolDialect: 'harmony'
    })
  )
  const events = [...pushAll(n, [`<|channel|>Conclusion: ready`, `<|end|>`]), ...n.finish()]

  const joined = texts(events, 'contentDelta').join('')
  t.is(joined, 'Conclusion: ready')
  t.absent(joined.includes('<|channel|>'), 'no channel marker leak')
  t.absent(joined.includes('<|end|>'), 'no end marker leak')
})

// Regression guard: the existing `<think>` reasoning and `<tool_call>`
// streaming paths must not be perturbed by the harmony spec being defined.
test('harmony spec defined but hermes dialect still strips <think> as before', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: THINKING_CAPS,
      captureThinking: true,
      toolDialect: 'hermes'
    })
  )
  const events = pushAll(n, ['A<think>thought</think>B'])
  t.alike(types(events), ['contentDelta', 'thinkingDelta', 'contentDelta'])
  t.alike(texts(events, 'thinkingDelta'), ['thought'])
  t.alike(texts(events, 'contentDelta'), ['A', 'B'])
})

test('qwen35 streaming: tool frame emits toolCall mid-stream', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'qwen35'
    })
  )
  const text = `<tool_call><function=get_weather><parameter=city>Paris</parameter></function></tool_call>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'qwen35 tool frame emits toolCall')
  t.is((toolEvents[0] as { call: { name: string } }).call.name, 'get_weather')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Paris' })
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<tool_call>'), 'open marker must not leak')
  t.absent(contentJoined.includes('</tool_call>'), 'close marker must not leak')
})

test('qwen35 streaming: marker split across pushes still detected', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'qwen35'
    })
  )
  const events = [
    ...pushAll(n, [
      '<tool_',
      'call><function=get_weather><parameter=city>Lima</parameter></function></tool_call>'
    ]),
    ...n.finish()
  ]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'qwen35 frame detected across split marker')
})

test('gemma4 streaming: tool frame emits toolCall mid-stream', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools: [GET_WEATHER_TOOL],
      toolDialect: 'gemma4'
    })
  )
  const text = `<|tool_call>call:get_weather{city:<|"|>Tokyo<|"|>}<tool_call|>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'gemma4 tool frame emits toolCall')
  t.is((toolEvents[0] as { call: { name: string } }).call.name, 'get_weather')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Tokyo' })
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<|tool_call>'), 'open marker must not leak')
  t.absent(contentJoined.includes('<tool_call|>'), 'close marker must not leak')
})

test('gemma4 thought frame: inner emitted as thinkingDelta (captureThinking=true)', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'gemma4',
      captureThinking: true
    })
  )
  const text = `<|channel>thoughtthinking here<channel|>after`
  const events = [...pushAll(n, [text]), ...n.finish()]
  t.alike(texts(events, 'thinkingDelta'), ['thinking here'])
  t.alike(texts(events, 'contentDelta'), ['after'])
  t.is(n.getAccumulated().thinkingText, 'thinking here')
  t.is(n.getAccumulated().contentText, 'after')
})

test('gemma4 thought frame: silently dropped (captureThinking=false)', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: NONE_CAPS,
      toolDialect: 'gemma4',
      captureThinking: false
    })
  )
  const text = `<|channel>thoughtthinking here<channel|>after`
  const events = [...pushAll(n, [text]), ...n.finish()]
  t.absent(types(events).includes('thinkingDelta'), 'no thinkingDelta when not captured')
  t.alike(texts(events, 'contentDelta'), ['after'])
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('<|channel>thought'), 'open marker must not leak')
  t.absent(contentJoined.includes('<channel|>'), 'close marker must not leak')
  t.absent(contentJoined.includes('thinking here'), 'thought inner must be dropped')
})

function dsmlConfig(overrides?: Partial<NormalizerConfig>) {
  return baseConfig({
    capabilities: TEXT_PARSE_CAPS,
    tools: [GET_WEATHER_TOOL],
    toolDialect: 'dsml',
    ...overrides
  })
}

test('dsml streaming: tool frame emits toolCall mid-stream', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const text = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'dsml tool frame emits toolCall')
  t.is((toolEvents[0] as { call: { name: string } }).call.name, 'get_weather')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Tokyo' })
  const contentJoined = texts(events, 'contentDelta').join('')
  t.absent(contentJoined.includes('｜DSML｜'), 'raw DSML must not leak into content')
})

test('dsml streaming: content before the tool frame is preserved', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const events = [
    ...pushAll(n, [
      'Let me check. ',
      `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`,
      '\n'
    ]),
    ...n.finish()
  ]
  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
  t.is(texts(events, 'contentDelta').join(''), 'Let me check. ')
})

test('dsml streaming: markers split across pushes still detected', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const events = [
    ...pushAll(n, [
      '<｜DSM',
      'L｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Lima</｜DSML｜parameter></｜DSML｜invoke></｜DSML',
      '｜tool_ca',
      'lls>'
    ]),
    ...n.finish()
  ]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'dsml frame detected across split markers')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Lima' })
  t.absent(texts(events, 'contentDelta').join('').includes('｜DSML｜'), 'no marker leak')
})

test('dsml streaming: one frame with multiple invokes emits one toolCall each', (t) => {
  const n = createCompletionNormalizer(dsmlConfig({ tools: [GET_WEATHER_TOOL, ECHO_TOOL] }))
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke>
<｜DSML｜invoke name="echo"><｜DSML｜parameter name="msg" string="true">hi</｜DSML｜parameter></｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  const names = events
    .filter((e) => e.type === 'toolCall')
    .map((e) => (e as { call: { name: string } }).call.name)
  t.alike(names, ['get_weather', 'echo'])
})

test('dsml streaming: malformed frame surfaces toolError', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const text = `<｜DSML｜tool_calls>get_weather(Tokyo)</｜DSML｜tool_calls>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  const errorEvents = events.filter((e) => e.type === 'toolError')
  t.is(errorEvents.length, 1)
  t.is((errorEvents[0] as { error: { code: string } }).error.code, 'PARSE_ERROR')
  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
})

test('dsml streaming: a malformed frame releases its raw payload into content exactly once', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const frame = `<｜DSML｜tool_calls>get_weather(Tokyo)</｜DSML｜tool_calls>`
  const events = [...pushAll(n, ['Let me check. ', frame, ' Done.']), ...n.finish()]

  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
  t.is(events.filter((e) => e.type === 'toolError').length, 1)

  const content = n.getAccumulated().contentText
  t.is(content, `Let me check. ${frame} Done.`, 'released in place, surrounding content intact')
  t.is(content.split('<｜DSML｜tool_calls>').length - 1, 1, 'payload is not duplicated')
  t.is(texts(events, 'contentDelta').join(''), content, 'deltas and accumulated text agree')
})

test('dsml streaming: a frame still open at stream end releases its buffer into content', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const truncated = `<｜DSML｜tool_calls><｜DSML｜invoke name="get_weather">`
  const events = [...pushAll(n, ['Checking. ', truncated]), ...n.finish()]

  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
  const errorEvents = events.filter((e) => e.type === 'toolError')
  t.is(errorEvents.length, 1)
  t.is((errorEvents[0] as { error: { code: string } }).error.code, 'PARSE_ERROR')

  const content = n.getAccumulated().contentText
  t.is(content, `Checking. ${truncated}`, 'an unterminated frame is not silently dropped')
  t.is(texts(events, 'contentDelta').join(''), content, 'deltas and accumulated text agree')
})

test('dsml streaming: reasoning is captured and kept out of content', (t) => {
  const n = createCompletionNormalizer(dsmlConfig({ captureThinking: true }))
  const text = `<think>the user wants weather</think><｜DSML｜tool_calls><｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  t.alike(texts(events, 'thinkingDelta'), ['the user wants weather'])
  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
  t.is(texts(events, 'contentDelta').join(''), '')
})

test('dsml streaming: wrapper-less invoke is framed and emits toolCall mid-stream', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const events = [
    ...pushAll(n, [
      '<｜DSML｜invoke name="get_weather">',
      '<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>',
      '</｜DSML｜invoke>'
    ]),
    ...n.finish()
  ]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'wrapper-less invoke emits toolCall')
  t.is((toolEvents[0] as { call: { name: string } }).call.name, 'get_weather')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Tokyo' })
  t.is(texts(events, 'contentDelta').join(''), '', 'no markup leaks into contentDelta')
  t.is(n.getAccumulated().contentText, '', 'no markup leaks into contentText')
})

test('dsml streaming: wrapped output is framed by the wrapper, not by its invokes', (t) => {
  const n = createCompletionNormalizer(dsmlConfig({ tools: [GET_WEATHER_TOOL, ECHO_TOOL] }))
  const text = `<｜DSML｜tool_calls>
<｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke>
<｜DSML｜invoke name="echo"><｜DSML｜parameter name="msg" string="true">hi</｜DSML｜parameter></｜DSML｜invoke>
</｜DSML｜tool_calls>`
  const events = [...pushAll(n, [text]), ...n.finish()]
  const names = events
    .filter((e) => e.type === 'toolCall')
    .map((e) => (e as { call: { name: string } }).call.name)
  t.alike(names, ['get_weather', 'echo'])
  t.is(events.filter((e) => e.type === 'toolError').length, 0, 'no error from wrapped output')
  t.is(n.getAccumulated().contentText, '', 'wrapper tags never reach content')
})

test('dsml streaming: a DSML tag that only shares the invoke prefix stays content', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const text = 'DeepSeek can emit <｜DSML｜invoke_result> and then keep writing.'
  const events = [
    ...pushAll(
      n,
      text.split(' ').map((w, i) => (i === 0 ? w : ` ${w}`))
    ),
    ...n.finish()
  ]
  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
  t.is(events.filter((e) => e.type === 'toolError').length, 0, 'no spurious tool frame')
  t.is(n.getAccumulated().contentText, text)
  t.ok(texts(events, 'contentDelta').length > 1, 'content keeps streaming, not buffered to finish')
})

test('dsml streaming: an invoke tag without a separator stays content', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const text = '<｜DSML｜invokename="get_weather">'
  const events = [...pushAll(n, [text]), ...n.finish()]
  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
  t.is(events.filter((e) => e.type === 'toolError').length, 0)
  t.is(n.getAccumulated().contentText, text)
})

test('dsml streaming: a newline before the invoke attributes still frames', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const events = [
    ...pushAll(n, [
      '<｜DSML｜invoke\nname="get_weather">',
      '<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>',
      '</｜DSML｜invoke>'
    ]),
    ...n.finish()
  ]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1)
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Tokyo' })
  t.is(n.getAccumulated().contentText, '', 'no markup leaks into content')
})

test('dsml streaming: a tab before the invoke attributes still frames', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const events = [
    ...pushAll(n, [
      '<｜DSML｜invoke\tname="get_weather">',
      '<｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter>',
      '</｜DSML｜invoke>'
    ]),
    ...n.finish()
  ]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1)
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Tokyo' })
  t.is(n.getAccumulated().contentText, '', 'no markup leaks into content')
})

test('dsml streaming: a frame that never closes is abandoned once it passes the cap', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const opener = '<｜DSML｜invoke name="get_weather">'
  const filler = 'x'.repeat(MAX_TOOL_FRAME_CHARS)
  const events = [
    ...pushAll(n, [opener, filler]),
    ...pushAll(n, [
      `<｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Tokyo</｜DSML｜parameter></｜DSML｜invoke>`
    ]),
    ...n.finish()
  ]

  const toolErrors = events.filter((e) => e.type === 'toolError')
  t.is(toolErrors.length, 1, 'the runaway frame is reported once')
  t.is((toolErrors[0] as { error: { code: string } }).error.code, 'PARSE_ERROR')

  const content = n.getAccumulated().contentText
  t.is(content, opener + filler, 'the buffer is released as content, not dropped')

  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'a later well-formed frame still parses')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Tokyo' })
})

test('dsml streaming: a frame under the cap is still parsed normally', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const city = 'y'.repeat(MAX_TOOL_FRAME_CHARS - 200)
  const events = [
    ...pushAll(n, [
      '<｜DSML｜invoke name="get_weather">',
      `<｜DSML｜parameter name="city" string="true">${city}</｜DSML｜parameter>`,
      '</｜DSML｜invoke>'
    ]),
    ...n.finish()
  ]
  t.is(events.filter((e) => e.type === 'toolError').length, 0)
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1)
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city })
})

test('dsml streaming: wrapper-less invoke pushed one character at a time', (t) => {
  const n = createCompletionNormalizer(dsmlConfig())
  const text = `<｜DSML｜invoke name="get_weather"><｜DSML｜parameter name="city" string="true">Lima</｜DSML｜parameter></｜DSML｜invoke>`
  const events = [...pushAll(n, text.split('')), ...n.finish()]
  const toolEvents = events.filter((e) => e.type === 'toolCall')
  t.is(toolEvents.length, 1, 'frame detected across single-character pushes')
  t.alike((toolEvents[0] as { call: { arguments: unknown } }).call.arguments, { city: 'Lima' })
  t.is(n.getAccumulated().contentText, '', 'no marker leak')
})

const QWEN_CALL =
  '<tool_call>\n<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n</function>\n</tool_call>'

function qwenThinkingConfig(overrides?: Partial<NormalizerConfig>) {
  return baseConfig({
    capabilities: TEXT_PARSE_CAPS,
    tools: [GET_WEATHER_TOOL],
    toolDialect: 'qwen35',
    captureThinking: true,
    ...overrides
  })
}

function chunksOf(text: string, size: number) {
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

function joined(events: CompletionEvent[], type: string) {
  return texts(events, type).join('')
}

test('open <think>: a tool call ends the reasoning without </think>', (t) => {
  const raw = `<think>\nLet me check the weather.\n\n${QWEN_CALL}`
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const streamed = pushAll(n, chunksOf(raw, size))
    const call = { id: 'call_0', name: 'get_weather', arguments: { city: 'Paris' } }
    const events = [...streamed, ...n.finish({ toolCalls: [call], stopReason: 'eos' })]

    t.is(joined(events, 'thinkingDelta'), 'Let me check the weather.', `chunk ${size}: thinking`)
    t.is(joined(events, 'contentDelta'), '', `chunk ${size}: no content`)
    t.is(events.filter((e) => e.type === 'toolCall').length, 1, `chunk ${size}: not repeated`)
    t.is(events.filter((e) => e.type === 'toolError').length, 0, `chunk ${size}: no error`)
  }
})

test('open <think>: several tool calls and a late </think>', (t) => {
  const second = QWEN_CALL.replace('Paris', 'Lima')
  const raw = `<think>\nTwo cities.\n${QWEN_CALL}\n${second}\n</think>\n\nChecking both.`
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]

    t.is(joined(events, 'thinkingDelta'), 'Two cities.', `chunk ${size}: thinking`)
    t.is(joined(events, 'contentDelta'), 'Checking both.', `chunk ${size}: content`)
    t.is(events.filter((e) => e.type === 'toolCall').length, 2, `chunk ${size}: two calls`)
  }
})

test('open <think>: a complete call quoted in the reasoning is not made', (t) => {
  const hermesCall =
    '<tool_call>\n{"name": "get_weather", "arguments": {"city": "Paris"}}\n</tool_call>'
  for (const [toolDialect, call] of [
    ['hermes', hermesCall],
    ['qwen35', QWEN_CALL]
  ] as const) {
    const raw = `<think>\nI'd use ${call} once I know the city.\n</think>\n\nWhich city?`
    for (const size of [raw.length, 3, 1]) {
      const n = createCompletionNormalizer(qwenThinkingConfig({ toolDialect }))
      const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]
      const id = `${toolDialect} chunk ${size}`

      t.is(
        joined(events, 'thinkingDelta'),
        `I'd use ${call} once I know the city.`,
        `${id}: thinking`
      )
      t.is(joined(events, 'contentDelta'), 'Which city?', `${id}: content`)
      t.is(events.filter((e) => e.type === 'toolCall').length, 0, `${id}: no call`)
    }
  }
})

test('open <think>: a call drafted in the reasoning and then made is emitted once', (t) => {
  const raw = `<think>\nPlan: ${QWEN_CALL}\nLooks right.\n</think>\n\n${QWEN_CALL}`
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]

    t.is(events.filter((e) => e.type === 'toolCall').length, 1, `chunk ${size}: one call`)
    t.is(joined(events, 'contentDelta'), '', `chunk ${size}: no content`)
    t.ok(joined(events, 'thinkingDelta').endsWith('Looks right.'), `chunk ${size}: thinking`)
  }
})

test('open <think>: text after a call in a block that never closes is the reply', (t) => {
  const raw = `<think>\nLet me check.\n${QWEN_CALL}\nChecking Paris now.`
  const call = { id: 'call_0', name: 'get_weather', arguments: { city: 'Paris' } }
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [
      ...pushAll(n, chunksOf(raw, size)),
      ...n.finish({ toolCalls: [call], stopReason: 'eos' })
    ]

    t.is(events.filter((e) => e.type === 'toolCall').length, 1, `chunk ${size}: one call`)
    t.is(joined(events, 'contentDelta'), 'Checking Paris now.', `chunk ${size}: content`)
  }
})

test('open <think>: a call quoted in closed reasoning does not block the same call made later', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig({ toolDialect: 'pythonic' }))
  const raw = `<think>\nI'd use <|tool_call_start|>[get_weather(city="Paris")]<|tool_call_end|> once I know the city.\n</think>\n\n[get_weather(city="Paris")]`
  const call = { id: 'call_0', name: 'get_weather', arguments: { city: 'Paris' } }
  const events = [
    ...pushAll(n, chunksOf(raw, 3)),
    ...n.finish({ toolCalls: [call], stopReason: 'eos' })
  ]

  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
})

test('open <think>: a held call is returned to reasoning when the turn errors', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig())
  const events = [
    ...pushAll(n, [`<think>\nLet me check.\n${QWEN_CALL}`]),
    ...n.finish({ error: { message: 'boom' } })
  ]

  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
  t.ok(joined(events, 'thinkingDelta').endsWith('</tool_call>'))
})

test('open <think>: a partial marker buffered after a held call is kept on cutoff', (t) => {
  const raw = `<think>\nLet me check.\n${QWEN_CALL}\n</thi`
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'length' })]

    t.is(events.filter((e) => e.type === 'toolCall').length, 1, `chunk ${size}: one call`)
    t.ok(joined(events, 'thinkingDelta').endsWith('</thi'), `chunk ${size}: tail kept`)
    t.is(joined(events, 'contentDelta'), '', `chunk ${size}: no content`)
  }
})

test('open <think>: calls left in a block that never closes keep their order and count', (t) => {
  const callFor = (city: string) => QWEN_CALL.replace('Paris', city)
  for (const cities of [
    ['Paris', 'Rome'],
    ['Paris', 'Paris'],
    ['Paris', 'Rome', 'Oslo']
  ]) {
    const [first, ...rest] = cities.map(callFor)
    const raw = `<think>\n${first}\nAnd one more.\n${rest.join('\n')}`
    const parsed = cities.map((city, i) => ({
      id: `call_${i}`,
      name: 'get_weather',
      arguments: { city }
    }))
    for (const size of [raw.length, 3, 1]) {
      const n = createCompletionNormalizer(qwenThinkingConfig())
      const events = [
        ...pushAll(n, chunksOf(raw, size)),
        ...n.finish({ toolCalls: parsed, stopReason: 'eos' })
      ]
      const made = events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments['city']] : []))

      t.alike(made, cities, `${cities.join(',')} chunk ${size}`)
    }
  }
})

test('open <think>: a call recovered from an unclosed frame keeps its place after earlier ones', (t) => {
  const hermes = (city: string) =>
    `<tool_call>\n{"name": "get_weather", "arguments": {"city": "${city}"}}`
  const raw = `<think>\n${hermes('Paris')}\n</tool_call>\nAnd one more.\n${hermes('Rome')}`
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig({ toolDialect: 'hermes' }))
    const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]
    const made = events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments['city']] : []))

    t.alike(made, ['Paris', 'Rome'], `chunk ${size}`)
  }
})

test('open <think>: a call made after a quoted one is kept when the block closes', (t) => {
  const rome = QWEN_CALL.replace('Paris', 'Rome')
  const raw = `<think>\nNot ${QWEN_CALL} but this.\n${rome}\n</think>\n\n`
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]
    const made = events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments['city']] : []))

    t.alike(made, ['Rome'], `chunk ${size}`)
  }
})

test('open <think>: a call followed by more reasoning is not made when the turn is cancelled', (t) => {
  const rome = QWEN_CALL.replace('Paris', 'Rome')
  const quoted = `<think>\nI'd use ${QWEN_CALL} once I know the city.`
  for (const [raw, expected] of [
    [quoted, []],
    [`${quoted}\n${rome}`, ['Rome']]
  ] as const) {
    for (const size of [raw.length, 3, 1]) {
      const n = createCompletionNormalizer(qwenThinkingConfig())
      const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'cancelled' })]
      const made = events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments['city']] : []))

      t.alike(made, expected, `chunk ${size}`)
      t.is(joined(events, 'contentDelta'), '', `chunk ${size}: no content`)
    }
  }
})

test('open <think>: a mentioned <tool_call> stays reasoning', (t) => {
  const closed = '<think>\nI could emit a <tool_call> here, but no.\n</think>\n\nHello.'
  const unparsed = '<think>\nSyntax is <tool_call>name</tool_call>, noted.\n</think>\n\nHello.'
  for (const raw of [closed, unparsed]) {
    for (const size of [raw.length, 3, 1]) {
      const n = createCompletionNormalizer(qwenThinkingConfig())
      const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]

      t.ok(joined(events, 'thinkingDelta').includes('<tool_call>'), `chunk ${size}: kept`)
      t.is(joined(events, 'contentDelta'), 'Hello.', `chunk ${size}: content`)
      t.is(events.filter((e) => e.type === 'toolCall').length, 0, `chunk ${size}: no call`)
      t.is(events.filter((e) => e.type === 'toolError').length, 0, `chunk ${size}: no error`)
    }
  }
})

test('open <think>: a tool call cut off mid-frame returns to reasoning', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig())
  const raw = '<think>\nLet me check.\n<tool_call>\n<function=get_weather>\n<parameter=city>\nPar'
  const events = [...pushAll(n, chunksOf(raw, 3)), ...n.finish({ stopReason: 'length' })]

  t.ok(joined(events, 'thinkingDelta').endsWith('Par'))
  t.is(joined(events, 'contentDelta'), '')
  t.is(events.filter((e) => e.type === 'toolError').length, 0)
})

test('open <think>: an answer left in reasoning becomes content on a natural stop', (t) => {
  for (const stopReason of ['eos', 'stopSequence'] as const) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [
      ...pushAll(n, chunksOf('<think>\nDone. Created NOTES.md.', 3)),
      ...n.finish({ stopReason })
    ]

    t.is(joined(events, 'thinkingDelta'), 'Done. Created NOTES.md.', stopReason)
    t.alike(texts(events, 'contentDelta'), ['Done. Created NOTES.md.'], stopReason)
  }
})

test('open <think>: an empty tool frame stays reasoning', (t) => {
  const raw = '<think>\nplan <tool_call></tool_call> still reasoning\n</think>\n\nAnswer'
  for (const size of [raw.length, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [...pushAll(n, chunksOf(raw, size)), ...n.finish({ stopReason: 'eos' })]

    t.is(
      joined(events, 'thinkingDelta'),
      'plan <tool_call></tool_call> still reasoning',
      `chunk ${size}: thinking`
    )
    t.is(joined(events, 'contentDelta'), 'Answer', `chunk ${size}: content`)
    t.is(events.filter((e) => e.type === 'toolError').length, 0, `chunk ${size}: no error`)
  }
})

test('open <think>: an answer that mentions <tool_call> is still promoted', (t) => {
  const answer = 'The syntax starts with <tool_call> followed by the function name.'
  for (const size of [answer.length + 8, 3, 1]) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [
      ...pushAll(n, chunksOf(`<think>\n${answer}`, size)),
      ...n.finish({ stopReason: 'eos' })
    ]

    t.is(joined(events, 'thinkingDelta'), answer, `chunk ${size}: thinking`)
    t.is(joined(events, 'contentDelta'), answer, `chunk ${size}: content`)
    t.is(events.filter((e) => e.type === 'toolError').length, 0, `chunk ${size}: no error`)
  }
})

test('open <think>: only the unclosed block is promoted', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig())
  const events = [
    ...pushAll(n, ['<think>discarded plan</think><think>Final answer']),
    ...n.finish({ stopReason: 'eos' })
  ]

  t.is(joined(events, 'contentDelta'), 'Final answer')
})

test('open <think>: an abandoned tool frame does not mark later frames as reasoning', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig())
  const events = [
    ...pushAll(n, ['<think>\nplan\n<tool_call>', 'x'.repeat(MAX_TOOL_FRAME_CHARS + 1)]),
    ...pushAll(n, ['<tool_call>not a call</tool_call>']),
    ...n.finish({ stopReason: 'eos' })
  ]

  t.is(joined(events, 'thinkingDelta'), 'plan')
  t.is(events.filter((e) => e.type === 'toolError').length, 2, 'both frames report an error')
  t.ok(joined(events, 'contentDelta').endsWith('<tool_call>not a call</tool_call>'))
})

test('open <think>: reasoning is not promoted when the turn did not end on its own', (t) => {
  const raw = '<think>\nDone. Created NOTES.md.'
  const finishes = [
    { stopReason: 'length' as const },
    { stopReason: 'cancelled' as const },
    { error: { message: 'boom' } },
    {}
  ]
  for (const opts of finishes) {
    const n = createCompletionNormalizer(qwenThinkingConfig())
    const events = [...pushAll(n, [raw]), ...n.finish(opts)]
    t.is(joined(events, 'contentDelta'), '', JSON.stringify(opts))
  }
})

test('open <think>: reasoning is not promoted next to a tool call', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig({ toolDialect: 'json' }))
  const call = { id: 'call_0', name: 'get_weather', arguments: { city: 'Paris' } }
  const events = [
    ...pushAll(n, ['<think>\nCalling the tool.']),
    ...n.finish({ toolCalls: [call], stopReason: 'eos' })
  ]

  t.is(joined(events, 'contentDelta'), '')
  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
})

test('closed <think> with an empty answer is not promoted', (t) => {
  const n = createCompletionNormalizer(qwenThinkingConfig())
  const events = [
    ...pushAll(n, ['<think>\nNothing to add.\n</think>\n\n']),
    ...n.finish({ stopReason: 'eos' })
  ]

  t.is(joined(events, 'thinkingDelta'), 'Nothing to add.')
  t.is(joined(events, 'contentDelta'), '')
})

test('dialect thinking frames ignore tool openers and are not promoted', (t) => {
  const harmony = createCompletionNormalizer(qwenThinkingConfig({ toolDialect: 'harmony' }))
  const harmonyEvents = [
    ...pushAll(harmony, [
      '<|channel|>analysis<|message|>plan <|channel|>commentary to=functions.x rest'
    ]),
    ...harmony.finish({ stopReason: 'eos' })
  ]
  t.is(joined(harmonyEvents, 'contentDelta'), '')
  t.is(harmonyEvents.filter((e) => e.type === 'toolCall' || e.type === 'toolError').length, 0)

  const gemma = createCompletionNormalizer(qwenThinkingConfig({ toolDialect: 'gemma4' }))
  const gemmaEvents = [
    ...pushAll(gemma, ['<|channel>thought plan <|tool_call> rest']),
    ...gemma.finish({ stopReason: 'eos' })
  ]
  t.is(joined(gemmaEvents, 'contentDelta'), '')
  t.is(gemmaEvents.filter((e) => e.type === 'toolCall' || e.type === 'toolError').length, 0)
})

// --- inkling ---

function inklingConfig(overrides?: Partial<NormalizerConfig>) {
  return baseConfig({
    capabilities: TEXT_PARSE_CAPS,
    tools: [GET_WEATHER_TOOL],
    toolDialect: 'inkling',
    captureThinking: true,
    ...overrides
  })
}

const INKLING_THINK = '<|message_model|><|content_thinking|>Need the weather.<|end_message|>'
const INKLING_CALL =
  '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Tokyo"}}<|end_message|>'

function chars(text: string) {
  return text.split('')
}

test('inkling: reasoning and answer blocks split into thinking and content', (t) => {
  const n = createCompletionNormalizer(inklingConfig({ tools: [] }))
  const text = INKLING_THINK + '<|message_model|><|content_text|>It is sunny.<|end_message|>'
  const events = [...pushAll(n, chars(text)), ...n.finish({ stopReason: 'eos' })]
  t.is(n.getAccumulated().thinkingText, 'Need the weather.')
  t.is(n.getAccumulated().contentText, 'It is sunny.')
  t.absent(types(events).includes('toolCall'))
})

test('inkling: a call streamed char by char leaks no name or markers', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  const events = [
    ...pushAll(n, chars(INKLING_THINK + INKLING_CALL)),
    ...n.finish({ stopReason: 'eos' })
  ]
  const calls = events.filter((e) => e.type === 'toolCall') as Array<{
    call: { name: string; arguments: unknown }
  }>
  t.is(calls.length, 1)
  t.is(calls[0]!.call.name, 'get_weather')
  t.alike(calls[0]!.call.arguments, { city: 'Tokyo' })
  t.is(n.getAccumulated().contentText, '')
  t.is(n.getAccumulated().thinkingText, 'Need the weather.')
})

test('inkling: a one-word answer with no content marker is shown', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  pushAll(n, chars('<|message_model|>Hello'))
  n.finish({ stopReason: 'eos' })
  t.is(n.getAccumulated().contentText, 'Hello')
})

test('inkling: parallel calls are both made', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  const second = INKLING_CALL.replace(/Tokyo/g, 'Paris')
  const events = [...pushAll(n, chars(INKLING_CALL + second)), ...n.finish({ stopReason: 'eos' })]
  const calls = events.filter((e) => e.type === 'toolCall') as Array<{
    call: { arguments: unknown }
  }>
  t.alike(
    calls.map((c) => c.call.arguments),
    [{ city: 'Tokyo' }, { city: 'Paris' }]
  )
  t.is(n.getAccumulated().contentText, '')
})

test('inkling: an answer after a call makes it an example', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  const text = INKLING_CALL + '<|message_model|><|content_text|>Done.<|end_message|>'
  const events = [...pushAll(n, [text]), ...n.finish({ stopReason: 'eos' })]
  t.absent(types(events).includes('toolCall'))
  t.ok(n.getAccumulated().contentText.endsWith('Done.'))
})

test('inkling: without tools the markers are still stripped', (t) => {
  const n = createCompletionNormalizer(inklingConfig({ tools: [], captureThinking: false }))
  const text = INKLING_THINK + '<|message_model|><|content_text|>Hi there<|end_message|>'
  const events = [...pushAll(n, [text]), ...n.finish({ stopReason: 'eos' })]
  t.absent(types(events).includes('thinkingDelta'))
  t.is(texts(events, 'contentDelta').join(''), 'Hi there')
})

test('inkling: a call named only in its header keeps the name', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  const text =
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"args":{"city":"Rome"}}<|end_message|>'
  const events = [...pushAll(n, chars(text)), ...n.finish({ stopReason: 'eos' })]
  const calls = events.filter((e) => e.type === 'toolCall') as Array<{
    call: { name: string; arguments: unknown }
  }>
  t.is(calls.length, 1)
  t.is(calls[0]!.call.name, 'get_weather')
  t.alike(calls[0]!.call.arguments, { city: 'Rome' })
  t.absent(types(events).includes('toolError'))
  t.is(n.getAccumulated().contentText, '')
})

test('inkling: an empty call after a header is a toolError, not content', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  const text = '<|message_model|>get_weather<|content_invoke_tool_json|><|end_message|>'
  const events = [...pushAll(n, chars(text)), ...n.finish({ stopReason: 'eos' })]
  t.ok(types(events).includes('toolError'))
  t.absent(types(events).includes('toolCall'))
  t.is(n.getAccumulated().contentText, '')
})

test('inkling: a call quoted in an answer block streams as content and is not made', (t) => {
  const n = createCompletionNormalizer(inklingConfig())
  const text =
    '<|message_model|><|content_text|>Use <|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"X"}}<|end_message|>'
  const events = [
    ...pushAll(n, chars(text)),
    ...n.finish({
      stopReason: 'eos',
      toolCalls: parseToolCalls(text, [GET_WEATHER_TOOL], 'inkling').toolCalls
    })
  ]
  t.absent(types(events).includes('toolCall'))
})

function runInkling(text: string, tokens: string[]) {
  const n = createCompletionNormalizer(inklingConfig())
  const events = [
    ...pushAll(n, tokens),
    ...n.finish({
      stopReason: 'eos',
      toolCalls: parseToolCalls(text, [GET_WEATHER_TOOL], 'inkling').toolCalls
    })
  ]
  const calls = events.filter((e) => e.type === 'toolCall') as Array<{
    call: { name: string; arguments: unknown }
  }>
  return {
    calls: calls.map((c) => c.call.arguments),
    content: n.getAccumulated().contentText,
    thinking: n.getAccumulated().thinkingText ?? ''
  }
}

test('inkling: a header ends an answer block left open, so the call after it is made', (t) => {
  const text = '<|message_model|><|content_text|>Let me look.' + INKLING_CALL
  for (const tokens of [chars(text), [text]]) {
    const got = runInkling(text, tokens)
    t.alike(got.calls, [{ city: 'Tokyo' }])
    t.is(got.content, 'Let me look.')
  }
})

test('inkling: a header ends a reasoning block left open, so the call after it is made', (t) => {
  const text = '<|message_model|><|content_thinking|>Need the weather.' + INKLING_CALL
  for (const tokens of [chars(text), [text]]) {
    const got = runInkling(text, tokens)
    t.alike(got.calls, [{ city: 'Tokyo' }])
    t.is(got.thinking, 'Need the weather.')
    t.is(got.content, '')
  }
})

test('inkling: a header ends a reasoning block left open, so the answer after it is content', (t) => {
  const text =
    '<|message_model|><|content_thinking|>Greet them.<|message_model|><|content_text|>Hello!<|end_message|>'
  for (const tokens of [chars(text), [text]]) {
    const got = runInkling(text, tokens)
    t.alike(got.calls, [])
    t.is(got.thinking, 'Greet them.')
    t.is(got.content, 'Hello!')
  }
})

test('inkling: a block marker inside a reasoning block without a header stays reasoning', (t) => {
  const text =
    '<|message_model|><|content_thinking|>Use <|content_text|>later<|end_message|>' +
    '<|message_model|><|content_text|>Done.<|end_message|>'
  for (const tokens of [chars(text), [text]]) {
    const got = runInkling(text, tokens)
    t.is(got.thinking, 'Use <|content_text|>later')
    t.is(got.content, 'Done.')
  }
})

test('inkling: a call quoted with its header inside an answer block is made', (t) => {
  const text = '<|message_model|><|content_text|>Use ' + INKLING_CALL
  for (const tokens of [chars(text), [text]]) {
    const got = runInkling(text, tokens)
    t.alike(got.calls, [{ city: 'Tokyo' }])
    t.is(got.content, 'Use ')
  }
})

test('inkling: whitespace around a header name keeps both calls', (t) => {
  const text =
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Tokyo"}}<|end_message|>' +
    '<|message_model|>get_weather <|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Paris"}}<|end_message|>'
  for (const tokens of [chars(text), [text]]) {
    const n = createCompletionNormalizer(inklingConfig())
    const events = [
      ...pushAll(n, tokens),
      ...n.finish({
        stopReason: 'eos',
        toolCalls: parseToolCalls(text, [GET_WEATHER_TOOL], 'inkling').toolCalls
      })
    ]
    const calls = events.filter((e) => e.type === 'toolCall') as Array<{
      call: { arguments: unknown }
    }>
    t.alike(
      calls.map((c) => c.call.arguments),
      [{ city: 'Tokyo' }, { city: 'Paris' }]
    )
    t.is(n.getAccumulated().contentText, '')
  }
})

// --- GLM, DeepSeek V4.1 and Llama 3.x calls in their templates' formats ---

// As the llamacpp plugin does: stream in pieces, then finish with the calls
// parsed from the whole text.
function replayCalls(
  text: string,
  dialect: NonNullable<NormalizerConfig['toolDialect']>,
  size: number,
  tools: Tool[] = [GET_WEATHER_TOOL, ECHO_TOOL],
  captureThinking = true
) {
  const n = createCompletionNormalizer(
    baseConfig({
      capabilities: TEXT_PARSE_CAPS,
      tools,
      captureThinking,
      toolDialect: dialect
    })
  )
  const pieces: string[] = []
  for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size))
  const { toolCalls } = parseToolCalls(text, tools, dialect)
  const events = [
    ...pushAll(n, pieces),
    ...n.finish({ stopReason: 'eos', ...(toolCalls.length > 0 && { toolCalls }) })
  ]
  return {
    content: texts(events, 'contentDelta').join(''),
    thinking: texts(events, 'thinkingDelta').join(''),
    calls: events.flatMap((e) => (e.type === 'toolCall' ? [[e.call.name, e.call.arguments]] : [])),
    errors: events.filter((e) => e.type === 'toolError')
  }
}

const PIECE_SIZES = [1, 7, Number.MAX_SAFE_INTEGER]

const TEMPLATE_CALLS: Array<{
  label: string
  dialect: NonNullable<NormalizerConfig['toolDialect']>
  one: string
  two: string
}> = [
  {
    label: 'GLM-5.3',
    dialect: 'glm',
    one: '<think>Need the weather.</think><tool_call>get_weather<arg_key>city</arg_key><arg_value>Paris</arg_value></tool_call>',
    two:
      '<think>Two calls.</think><tool_call>get_weather<arg_key>city</arg_key><arg_value>Tokyo</arg_value></tool_call>\n' +
      '<tool_call>echo<arg_key>msg</arg_key><arg_value>Paris</arg_value></tool_call>'
  },
  {
    label: 'DeepSeek-V4.1',
    dialect: 'dsml',
    one: '<think>Need the weather.</think>\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="true">Paris</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>',
    two:
      '<think>Two calls.</think>\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="true">Tokyo</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n' +
      '<｜DSML｜ invoke name="echo">\n<｜DSML｜ parameter name="msg" string="true">Paris</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'
  },
  {
    label: 'Llama 3.x',
    dialect: 'hermes',
    one: '{"name": "get_weather", "parameters": {"city": "Paris"}}',
    two: '{"name": "get_weather", "parameters": {"city": "Tokyo"}}; {"name": "echo", "parameters": {"msg": "Paris"}}'
  }
]

for (const { label, dialect, one, two } of TEMPLATE_CALLS) {
  for (const size of PIECE_SIZES) {
    test(`${label} streaming (${size}-char pieces): calls made once, no markup in content`, (t) => {
      const single = replayCalls(one, dialect, size)
      t.alike(single.calls, [['get_weather', { city: 'Paris' }]])
      t.alike(single.errors, [])
      t.is(single.content, '')

      const parallel = replayCalls(two, dialect, size)
      t.alike(parallel.calls, [
        ['get_weather', { city: 'Tokyo' }],
        ['echo', { msg: 'Paris' }]
      ])
      t.alike(parallel.errors, [])
      t.is(parallel.content, '')
    })
  }
}

test('DSML streaming: every wrapper the parser reads makes its call', (t) => {
  for (const gap of ['', ' ']) {
    for (const block of ['tool_calls', 'function_calls', 'calls']) {
      const text =
        `<｜DSML｜${gap}${block}>\n<｜DSML｜${gap}invoke name="get_weather">\n` +
        `<｜DSML｜${gap}parameter name="city" string="true">Paris</｜DSML｜${gap}parameter>\n` +
        `</｜DSML｜${gap}invoke>\n</｜DSML｜${gap}${block}>`
      for (const size of PIECE_SIZES) {
        const out = replayCalls(text, 'dsml', size)
        const why = `${JSON.stringify(gap + block)} size=${size}`
        t.alike(out.calls, [['get_weather', { city: 'Paris' }]], why)
        t.is(out.content, '', why)
      }
    }
  }
})

test('GLM and DSML streaming: <think> text inside an argument value is kept', (t) => {
  const msg = '<think>keep</think>'
  const calls: Array<[NonNullable<NormalizerConfig['toolDialect']>, string]> = [
    [
      'glm',
      `<think>Echo it.</think><tool_call>echo<arg_key>msg</arg_key><arg_value>${msg}</arg_value></tool_call>`
    ],
    [
      'dsml',
      `<think>Echo it.</think>\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="echo">\n<｜DSML｜ parameter name="msg" string="true">${msg}</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>`
    ]
  ]
  for (const [dialect, text] of calls) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, dialect, size)
      t.alike(out.calls, [['echo', { msg }]], `${dialect} size=${size}`)
      t.alike(out.errors, [], `${dialect} size=${size}`)
      t.is(out.content, '', `${dialect} size=${size}`)
      t.is(out.thinking, 'Echo it.', `${dialect} size=${size}`)
    }
  }
})

test('GLM streaming: frame markup inside a string argument is part of it', (t) => {
  for (const msg of ['Use <tool_call> here', 'Close with </tool_call> then']) {
    const text = `<tool_call>echo<arg_key>msg</arg_key><arg_value>${msg}</arg_value></tool_call>`
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, 'glm', size)
      t.alike(out.calls, [['echo', { msg }]], `${msg} size=${size}`)
      t.alike(out.errors, [], `${msg} size=${size}`)
      t.is(out.content, '', `${msg} size=${size}`)
    }
  }
})

test('GLM streaming: a close tag inside a value is part of it under the hermes dialect', (t) => {
  const msg = 'Close with </tool_call> then'
  const text = `<tool_call>echo<arg_key>msg</arg_key><arg_value>${msg}</arg_value></tool_call>`
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.alike(out.calls, [['echo', { msg }]], `size=${size}`)
    t.alike(out.errors, [], `size=${size}`)
    t.is(out.content, '', `size=${size}`)
  }
})

test('hermes streaming: a value tag inside a JSON frame string does not hide the close', (t) => {
  const msg = 'Wrap it in <arg_value> tags'
  const text = `<tool_call>{"name": "echo", "arguments": {"msg": "${msg}"}}</tool_call>\nDone.`
  for (const dialect of ['hermes', 'glm'] as const) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, dialect, size)
      const label = `${dialect} size=${size}`
      if (dialect === 'hermes') {
        t.alike(out.calls, [['echo', { msg }]], label)
        t.is(out.content, '\nDone.', label)
      } else {
        // GLM ends the turn at a call, so text after one makes it an example.
        t.alike(out.calls, [], label)
        t.is(out.content, text, label)
      }
    }
  }
})

test('hermes streaming: a value tag not after a key does not hide the close', (t) => {
  const text = '<tool_call>echo {"msg": "Wrap it in <arg_value> tags"}</tool_call>\nDone.'
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.ok(out.content.endsWith('</tool_call>\nDone.'), `size=${size}`)
    t.ok(
      out.errors.every(
        (e) =>
          e.type === 'toolError' && e.error.message !== 'Incomplete tool call frame at stream end'
      ),
      `the frame closed at its close tag, size=${size}`
    )
  }
})

test('hermes streaming: a value tag inside a Qwen XML frame does not hide the close', (t) => {
  const msg = 'Wrap it in <arg_value> tags'
  const text = `<tool_call>\n<function=echo>\n<parameter=msg>\n${msg}\n</parameter>\n</function>\n</tool_call>\nDone.`
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.alike(out.calls, [['echo', { msg }]], `size=${size}`)
    t.is(out.content, '\nDone.', `size=${size}`)
  }
})

test('bare JSON streaming: reasoning shown as text between calls stays between them', (t) => {
  const call = (city: string) => `{"name": "get_weather", "parameters": {"city": "${city}"}}`
  const text = `${call('a')}<think>r</think>${call('b')}<think>s</think>${call('c')}`
  for (const size of PIECE_SIZES) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        toolDialect: 'hermes'
      })
    )
    const pieces: string[] = []
    for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size))
    const events = [...pushAll(n, pieces), ...n.finish({ stopReason: 'eos' })]
    const order = events.flatMap((e) =>
      e.type === 'toolCall'
        ? [String(e.call.arguments.city)]
        : e.type === 'contentDelta'
          ? [e.text]
          : []
    )
    t.alike(order, ['a', '<think>r</think>', 'b', '<think>s</think>', 'c'], `size=${size}`)
  }
})

test('bare JSON streaming: an envelope with an undeclared call makes the declared one', (t) => {
  const text =
    '{"tool_calls": [{"name": "get_weather", "arguments": {"city": "Tokyo"}}, {"name": "nope", "arguments": {}}]}'
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'json', size)
    t.alike(out.calls, [['get_weather', { city: 'Tokyo' }]], `size=${size}`)
    t.is(out.errors.length, 1, `size=${size}`)
    t.is(out.content, '', `size=${size}`)
  }
})

test('bare JSON streaming: an object whose first key is not a call key is text however it is split', (t) => {
  const text = '{"index": 0, "name": "get_weather", "arguments": {"city": "Paris"}}'
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.alike(out.calls, [], `size=${size}`)
    t.is(out.content, text, `size=${size}`)
  }
})

test('bare JSON streaming: a call before reasoning the turn ends in is made', (t) => {
  const text = '{"name": "get_weather", "parameters": {"city": "Paris"}}<think>more'
  for (const captureThinking of [true, false]) {
    const { toolCalls } = parseToolCalls(text, [GET_WEATHER_TOOL], 'hermes')
    t.is(toolCalls.length, 1, `final parse, captureThinking=${captureThinking}`)
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, 'hermes', size, [GET_WEATHER_TOOL], captureThinking)
      t.alike(out.calls, [['get_weather', { city: 'Paris' }]], `size=${size}`)
    }
  }
})

test('Llama 3.x streaming: the json dialect holds bare calls too', (t) => {
  for (const size of PIECE_SIZES) {
    const out = replayCalls(TEMPLATE_CALLS[2]!.two, 'json', size)
    t.is(out.calls.length, 2, `size=${size}`)
    t.is(out.content, '', `size=${size}`)
  }
})

test('bare JSON streaming: a {"tool_calls": […]} envelope is held, not streamed as text', (t) => {
  const text =
    '{"tool_calls": [{"name": "get_weather", "arguments": {"city": "Tokyo"}}, {"name": "echo", "arguments": {"msg": "Paris"}}]}'
  for (const dialect of ['json', 'hermes'] as const) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, dialect, size)
      t.alike(
        out.calls,
        [
          ['get_weather', { city: 'Tokyo' }],
          ['echo', { msg: 'Paris' }]
        ],
        `${dialect} size=${size}`
      )
      t.is(out.content, '', `${dialect} size=${size}`)
    }
  }
})

test('bare JSON streaming: an envelope streams as text where the dialect does not parse it', (t) => {
  const text = '{"tool_calls": [{"name": "get_weather", "arguments": {"city": "Tokyo"}}]}'
  for (const dialect of ['dsml', 'glm'] as const) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        captureThinking: true,
        toolDialect: dialect
      })
    )
    const early = texts(n.push(text.slice(0, 40)), 'contentDelta').join('')
    t.is(early, text.slice(0, 40), dialect)
  }
})

test('bare JSON streaming: reasoning not captured streams as text, the call after it is made', (t) => {
  const call = '{"name": "get_weather", "parameters": {"city": "Rome"}}'
  const tools = [GET_WEATHER_TOOL, ECHO_TOOL]
  for (const size of PIECE_SIZES) {
    for (const [text, content] of [
      [`<think>hmm</think>\n\n${call}`, '<think>hmm</think>'],
      [`<think>a</think>\n<think>b</think>\n${call}`, '<think>a</think>\n<think>b</think>'],
      [`\n<think>a {"name": "x"}</think>${call}`, '\n<think>a {"name": "x"}</think>']
    ]) {
      const out = replayCalls(text!, 'hermes', size, tools, false)
      t.alike(out.calls, [['get_weather', { city: 'Rome' }]], `size=${size}: ${text}`)
      t.is(out.content, content, `size=${size}: ${text}`)
    }
    for (const text of [
      `<think>hmm</think>\n\nThe call is ${call}`,
      `<think>hmm</think>${call} is how you would call it.`,
      '<b>bold</b> answer',
      '<think>cut off'
    ]) {
      const out = replayCalls(text, 'hermes', size, tools, false)
      t.alike(out.calls, [], `size=${size}: ${text}`)
      t.is(out.content, text, `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: reasoning not captured after or between calls keeps them calls', (t) => {
  const first = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  const second = '{"name": "get_weather", "parameters": {"city": "Rome"}}'
  const tools = [GET_WEATHER_TOOL, ECHO_TOOL]
  for (const size of PIECE_SIZES) {
    for (const [text, calls, content] of [
      [`${first}<think>more</think>; ${second}`, 2, '<think>more</think>'],
      [
        `${first}\n<think>a</think>\n<think>b</think>\n${second}\n`,
        2,
        '<think>a</think>\n<think>b</think>'
      ],
      [`${first}<think>Done.</think>`, 1, '<think>Done.</think>'],
      [`${first}<think>never closes`, 1, '<think>never closes']
    ] as const) {
      const out = replayCalls(text, 'hermes', size, tools, false)
      t.is(out.calls.length, calls, `size=${size}: ${text}`)
      t.alike(out.errors, [], `size=${size}: ${text}`)
      t.is(out.content, content, `size=${size}: ${text}`)
    }
    for (const text of [
      `${first}<think>Hm.</think> is how you call it.`,
      `${first}\n<think>more</think>\nOk then.`
    ]) {
      const example = replayCalls(text, 'hermes', size, tools, false)
      t.alike(example.calls, [], `size=${size}: ${text}`)
      t.is(example.content, text, `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: a cut-off object after a call is a call only if its key can be', (t) => {
  const call = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  for (const size of PIECE_SIZES) {
    for (const tail of ['{"answer"', '{"ans', '{"answer": 4']) {
      const out = replayCalls(call + tail, 'hermes', size)
      t.alike(out.calls, [], `size=${size}: ${tail}`)
      t.is(out.content, call + tail, `size=${size}: ${tail}`)
    }
    const cut = replayCalls(`${call}{"na`, 'hermes', size)
    t.alike(cut.calls, [['get_weather', { city: 'Paris' }]], `size=${size}`)
  }
})

test('bare JSON streaming: an answer that is not a call streams as text', (t) => {
  const cases = [
    '{"total": 3, "unit": "items"} is the summary.',
    '{"name": "Ada", "parameters": {"age": 36}}',
    '{"name": "get_weather", "parameters": {"city": "Paris"}} is how you would call it.',
    'The call is {"name": "get_weather", "parameters": {"city": "Paris"}}',
    '{"name": "get_weather", "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}',
    '{"name": "get_weather", "description": "Weather", "parameters": {"city": "Paris"}}'
  ]
  for (const text of cases) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, 'hermes', size)
      t.is(out.content, text, `size=${size}: ${text}`)
      t.alike(out.calls, [], `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: text after the first object is streamed as soon as it shows', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const held = pushAll(n, ['{"name": "get_weather", "parameters": {"city": "Paris"}}'])
  t.alike(texts(held, 'contentDelta'), [], 'a complete call is held')
  const released = pushAll(n, [' is the call.'])
  t.is(
    texts(released, 'contentDelta').join(''),
    '{"name": "get_weather", "parameters": {"city": "Paris"}} is the call.'
  )
})

test('bare JSON streaming: a call missing a required argument is a toolError, not a call', (t) => {
  const out = replayCalls('{"name": "get_weather", "parameters": {"country": "FR"}}', 'hermes', 7)
  t.alike(out.calls, [])
  t.is(out.errors.length, 1)
})

test('bare JSON streaming: a failed call beside a made one is a toolError', (t) => {
  const text =
    '{"name": "get_weather", "parameters": {"country": "FR"}}; {"name": "echo", "parameters": {"msg": "hi"}}'
  const out = replayCalls(text, 'hermes', 7)
  t.alike(out.calls, [['echo', { msg: 'hi' }]])
  t.is(out.errors.length, 1)
  t.is(out.content, '')
})

test('bare JSON streaming: dsml and glm hold bare calls, which their fallbacks parse', (t) => {
  for (const dialect of ['dsml', 'glm'] as const) {
    const out = replayCalls('{"name": "get_weather", "parameters": {"city": "Paris"}}', dialect, 7)
    t.alike(out.calls, [['get_weather', { city: 'Paris' }]], dialect)
    t.is(out.content, '', dialect)
  }
})

test('bare JSON streaming: a "type" key that is not "function" streams at once', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const events = pushAll(n, ['{"type": "report",', ' "summary": "ok"'])
  t.is(texts(events, 'contentDelta').join(''), '{"type": "report", "summary": "ok"')
})

test('bare JSON streaming: a failed turn returns the held text', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const text = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  const events = [...pushAll(n, [text]), ...n.finish({ error: { message: 'boom' } })]
  t.is(texts(events, 'contentDelta').join(''), text)
  t.is(events.filter((e) => e.type === 'toolCall').length, 0)
})

test('bare JSON streaming: a call cut off at the end is a toolError after the made ones', (t) => {
  const made = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  const cut = '{"name": "get_weather", "parameters": {"ci'
  for (const [text, callCount] of [
    [cut, 0],
    [`${made}; ${cut}`, 1]
  ] as const) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        toolDialect: 'hermes'
      })
    )
    const events = [...pushAll(n, [text]), ...n.finish({ stopReason: 'length' })]
    t.is(events.filter((e) => e.type === 'toolCall').length, callCount)
    const errors = events.filter((e) => e.type === 'toolError')
    t.is(errors.length, 1)
    t.is(texts(events, 'contentDelta').join(''), callCount > 0 ? cut : text)
  }
})

test('bare JSON streaming: a cut-off or broken call opening with an id is a toolError', (t) => {
  const cut = '{"id": "c1", "name": "get_weather", "parameters": {"ci'
  const broken = '{"id": "c1", "name": "get_weather", "parameters": {"city": "Paris",}}'
  for (const size of PIECE_SIZES) {
    for (const text of [cut, broken]) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [], `size=${size}: ${text}`)
      t.is(out.errors.length, 1, `size=${size}: ${text}`)
      t.is(out.content, text, `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: a cut-off or broken wrapped call is a toolError', (t) => {
  const cut = '{"type": "function", "function": {"name": "get_weather", "parameters": {"ci'
  const broken =
    '{"type": "function", "function": {"name": "get_weather", "parameters": {"city": "Paris",}}}'
  for (const size of PIECE_SIZES) {
    for (const text of [cut, broken]) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [], `size=${size}: ${text}`)
      t.is(out.errors.length, 1, `size=${size}: ${text}`)
      t.is(out.content, text, `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: a cut-off wrapped call to an undeclared tool is text', (t) => {
  for (const text of [
    '{"type": "function", "function": {"name": "nope", "parameters": {"ci',
    '{"type": "function", "name": "nope", "parameters": {"ci',
    '{"type": "function", "fun',
    '{"name": "get_weather", "parameters": {"city": "Rome"}}; {"type": "function", "function": {"name": "nope", "parameters": {"ci'
  ]) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [], `size=${size}: ${text}`)
      t.alike(out.errors, [], `size=${size}: ${text}`)
      t.is(out.content, text, `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: a held call goes out before a framed call that follows it', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const events = [
    ...pushAll(n, [
      '{"name": "get_weather", "parameters": {"city": "Paris"}}\n',
      '<tool_call>{"name": "get_weather", "arguments": {"city": "Rome"}}</tool_call>'
    ]),
    ...n.finish({ stopReason: 'eos' })
  ]
  const calls = events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments] : []))
  t.alike(calls, [{ city: 'Paris' }, { city: 'Rome' }])
})

test('bare JSON streaming: leading whitespace stays ahead of a bare <function=> block', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const block = '<function=get_weather>\n<parameter=city>\nParis\n</parameter>\n</function>'
  const events = [
    ...pushAll(n, ['\n', block, ' is an example.']),
    ...n.finish({ stopReason: 'eos' })
  ]
  t.is(texts(events, 'contentDelta').join(''), `\n${block} is an example.`)
})

test('bare JSON streaming: leading whitespace stays ahead of captured reasoning', (t) => {
  const answers = ['\n\nHi there', '\n\n{"name": "get_weather", "arguments": {"city": "Paris"}}']
  for (const answer of answers) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        toolDialect: 'hermes',
        captureThinking: true
      })
    )
    const events = [...pushAll(n, ['\n', '<think>r</think>', answer]), ...n.finish()]
    const order = events
      .filter(
        (e) => e.type === 'contentDelta' || e.type === 'thinkingDelta' || e.type === 'toolCall'
      )
      .map((e) => e.type)
    const isCall = answer.includes('{')
    t.is(order[0], 'contentDelta', answer)
    t.is(order[1], 'thinkingDelta', answer)
    t.is(texts(events, 'contentDelta').join(''), isCall ? '\n' : '\n\n\nHi there', answer)
    t.is(events.filter((e) => e.type === 'toolCall').length, isCall ? 1 : 0, answer)
  }
})

test('bare JSON streaming: a long open call is not rescanned on every token', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const started = Date.now()
  n.push('{"name": "get_weather", "parameters": {"city": "')
  for (let i = 0; i < 40_000; i++) n.push('abcd')
  const events = [...n.push('"}}'), ...n.finish({ stopReason: 'eos' })]
  t.ok(Date.now() - started < 1000, 'linear in the answer length')
  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
})

test('bare JSON streaming: the frame size limit applies to each call, not to all held calls', (t) => {
  const msg = 'a'.repeat(Math.ceil(MAX_TOOL_FRAME_CHARS * 0.6))
  const call = `{"name": "echo", "arguments": {"msg": "${msg}"}}`
  const out = replayCalls(`${call}; ${call}`, 'hermes', 65_536)
  t.is(out.calls.length, 2)
  t.is(out.content, '')
})

test('bare JSON streaming: an answer opening with id streams once the key after it is not a call key', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const early = pushAll(n, ['{"id": 42,', ' "title": "a long', ' answer"'])
  t.is(texts(early, 'contentDelta').join(''), '{"id": 42, "title": "a long answer"')
  for (const size of PIECE_SIZES) {
    const out = replayCalls(
      '{"id": "call_1", "type": "function", "name": "get_weather", "arguments": {"city": "Paris"}}',
      'hermes',
      size
    )
    t.alike(out.calls, [['get_weather', { city: 'Paris' }]], `size=${size}`)
    t.is(out.content, '', `size=${size}`)
  }
})

test('framed calls: an error beside a parsed call is reported, and the call is made', (t) => {
  const glm =
    '<tool_call>get_weather<arg_key>city</arg_key>' +
    '<tool_call>get_weather<arg_key>city</arg_key><arg_value>Rome</arg_value></tool_call>'
  const dsml =
    '<｜DSML｜ calls>\n<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="true">Rome</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n' +
    '<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="false">{bad</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'
  for (const [dialect, text] of [
    ['glm', glm],
    ['dsml', dsml]
  ] as const) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, dialect, size)
      t.alike(out.calls, [['get_weather', { city: 'Rome' }]], `${dialect} size=${size}`)
      t.is(out.errors.length, 1, `${dialect} size=${size}`)
    }
  }
})

test('framed calls: a block with an error beside a call is an example when prose follows', (t) => {
  const glm =
    '<tool_call>get_weather<arg_key>city</arg_key>' +
    '<tool_call>get_weather<arg_key>city</arg_key><arg_value>Rome</arg_value></tool_call>'
  const dsml =
    '<｜DSML｜ calls>\n<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="true">Rome</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n' +
    '<｜DSML｜ invoke name="get_weather">\n<｜DSML｜ parameter name="city" string="false">{bad</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'
  for (const [dialect, text] of [
    ['glm', glm],
    ['dsml', dsml]
  ] as const) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(`${text} is an example.`, dialect, size)
      t.alike(out.calls, [], `${dialect} size=${size}`)
      t.is(out.errors.length, 0, `${dialect} size=${size}`)
      t.ok(out.content.endsWith(' is an example.'), `${dialect} size=${size}`)
    }
  }
})

test('bare JSON streaming: calls with an error beside them are examples when prose follows', (t) => {
  const text =
    '{"name": "get_weather", "parameters": {"country": "FR"}}; {"name": "echo", "parameters": {"msg": "hi"}}'
  for (const after of ['\nThat is the format.', '<think>checking</think>That is the format.']) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(
        `${text}${after}`,
        'hermes',
        size,
        [GET_WEATHER_TOOL, ECHO_TOOL],
        false
      )
      t.alike(out.calls, [], `${JSON.stringify(after)} size=${size}`)
      t.is(out.errors.length, 0, `${JSON.stringify(after)} size=${size}`)
      t.ok(out.content.includes('"echo"'), `${JSON.stringify(after)} size=${size}`)
    }
  }
})

test('bare JSON streaming: a held error comes before the reasoning after its calls', (t) => {
  const text =
    '{"name": "get_weather", "parameters": {"country": "FR"}}; {"name": "echo", "parameters": {"msg": "hi"}}' +
    '<think>next</think>{"name": "echo", "parameters": {"msg": "yo"}}'
  for (const size of PIECE_SIZES) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL, ECHO_TOOL],
        captureThinking: false,
        toolDialect: 'hermes'
      })
    )
    const pieces: string[] = []
    for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size))
    const order: string[] = []
    for (const e of [...pushAll(n, pieces), ...n.finish({ stopReason: 'eos' })]) {
      if (e.type === 'toolCall') order.push(`call:${e.call.arguments.msg}`)
      else if (e.type === 'toolError') order.push('error')
      else if (e.type === 'contentDelta' && e.text.trim()) {
        if (order.at(-1) === 'reasoning') continue
        order.push('reasoning')
      }
    }
    t.alike(order, ['call:hi', 'error', 'reasoning', 'call:yo'], `size=${size}`)
  }
})

test('framed calls: reasoning shown as text after a block keeps its calls held', (t) => {
  const bad = '<tool_call>get_weather<arg_key>city</arg_key>'
  const rome =
    '<tool_call>get_weather<arg_key>city</arg_key><arg_value>Rome</arg_value></tool_call>'
  const echo = '<tool_call>echo<arg_key>msg</arg_key><arg_value>hi</arg_value></tool_call>'
  for (const size of PIECE_SIZES) {
    const mixed = replayCalls(`${bad}${rome}\n<think>more</think>`, 'glm', size, undefined, false)
    t.alike(mixed.calls, [['get_weather', { city: 'Rome' }]], `mixed size=${size}`)
    t.is(mixed.errors.length, 1, `mixed size=${size}`)
    t.is(mixed.content.trim(), '<think>more</think>', `mixed size=${size}`)

    const two = replayCalls(`${rome}<think>and</think>${echo}`, 'glm', size, undefined, false)
    t.alike(
      two.calls,
      [
        ['get_weather', { city: 'Rome' }],
        ['echo', { msg: 'hi' }]
      ],
      `two size=${size}`
    )
    t.is(two.content, '<think>and</think>', `two size=${size}`)

    const blocks = replayCalls(
      `${rome}\n<think>a</think>\n<think>b</think>`,
      'glm',
      size,
      undefined,
      false
    )
    t.alike(blocks.calls, [['get_weather', { city: 'Rome' }]], `blocks size=${size}`)
    t.is(blocks.content, '<think>a</think>\n<think>b</think>', `blocks size=${size}`)

    const open = replayCalls(`${rome}<think>still going</thi`, 'glm', size, undefined, false)
    t.alike(open.calls, [['get_weather', { city: 'Rome' }]], `open size=${size}`)
    t.is(open.content, '<think>still going</thi', `open size=${size}`)

    const example = replayCalls(
      `${rome}<think>hm</think> is the format.`,
      'glm',
      size,
      undefined,
      false
    )
    t.alike(example.calls, [], `example size=${size}`)
    t.ok(example.content.endsWith('<think>hm</think> is the format.'), `example size=${size}`)
  }
})

test('bare JSON streaming: a model-written id that is not a string is replaced', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const events = [
    ...n.push('{"id": 7, "name": "get_weather", "arguments": {"city": "Paris"}}'),
    ...n.finish({ stopReason: 'eos' })
  ]
  const calls = events.flatMap((e) => (e.type === 'toolCall' ? [e.call] : []))
  t.is(calls.length, 1)
  t.is(typeof calls[0]!.id, 'string')
})

test('bare JSON streaming: braces inside a long open call do not force rescans', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' })
  )
  const started = Date.now()
  n.push('{"name": "get_weather", "parameters": {"city": "')
  for (let i = 0; i < 40_000; i++) n.push('{a}[')
  const events = [...n.push('"}}'), ...n.finish({ stopReason: 'eos' })]
  t.ok(Date.now() - started < 1000, 'linear in the answer length')
  t.is(events.filter((e) => e.type === 'toolCall').length, 1)
})

test('bare JSON streaming: Llama 3.x calls wrapped as {"type", "function"} are made', (t) => {
  const text =
    '{"type": "function", "function": {"name": "get_weather", "parameters": {"city": "Tokyo"}}}; ' +
    '{"type": "function", "function": {"name": "echo", "parameters": {"msg": "Paris"}}}'
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.alike(
      out.calls,
      [
        ['get_weather', { city: 'Tokyo' }],
        ['echo', { msg: 'Paris' }]
      ],
      `size=${size}`
    )
    t.alike(out.errors, [], `size=${size}`)
    t.is(out.content, '', `size=${size}`)
  }
})

test('bare JSON streaming: finished calls are not rescanned as more arrive', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [ECHO_TOOL], toolDialect: 'hermes' })
  )
  const started = Date.now()
  const events: CompletionEvent[] = []
  for (let i = 0; i < 5_000; i++) {
    events.push(...n.push('{"name": "echo", "arguments": {"msg": "hi"}}'), ...n.push('; '))
  }
  events.push(...n.finish({ stopReason: 'eos' }))
  t.ok(Date.now() - started < 1000, 'linear in the number of calls')
  t.is(events.filter((e) => e.type === 'toolCall').length, 5_000)
})

test('bare JSON streaming: a call opening with "type" is held however it is split', (t) => {
  const text = '{"type": "function", "name": "get_weather", "parameters": {"city": "Paris"}}'
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.alike(out.calls, [['get_weather', { city: 'Paris' }]], `size=${size}`)
    t.is(out.content, '', `size=${size}`)
  }
})

test('bare JSON streaming: nothing is held without tools', (t) => {
  const n = createCompletionNormalizer(baseConfig({ toolDialect: 'hermes' }))
  const events = pushAll(n, ['{"a": 1'])
  t.is(texts(events, 'contentDelta').join(''), '{"a": 1')
})

test('bare JSON streaming: an answer is let out once its start rules out a call', (t) => {
  const cases: Array<[string, string]> = [
    ['{"answer": ["item 1", ', 'a first key no call has'],
    ['{"name": "Ada", "age": ', 'a name that is no declared tool'],
    ['{"name": 42, ', 'a name that is not a string'],
    ['{ 1', 'no key']
  ]
  for (const [text, why] of cases) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        toolDialect: 'hermes'
      })
    )
    t.is(texts(pushAll(n, [...text]), 'contentDelta').join(''), text, why)
  }
})

test('bare JSON streaming: a call is held while its start is still undecided', (t) => {
  for (const text of ['{"na', '{"name": "get_wea', '{"parameters": {"city": "Pa']) {
    const n = createCompletionNormalizer(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        toolDialect: 'hermes'
      })
    )
    t.alike(texts(pushAll(n, [...text]), 'contentDelta'), [], text)
  }
})

test('bare JSON streaming: a call followed by reasoning and prose is an example', (t) => {
  const call = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  for (const size of PIECE_SIZES) {
    const example = replayCalls(
      `${call}<think>Explain it.</think> is how you would call it.`,
      'hermes',
      size
    )
    t.alike(example.calls, [], `size=${size}`)
    t.alike(example.errors, [], `size=${size}`)
    t.is(example.content, `${call} is how you would call it.`, `size=${size}`)
    t.is(example.thinking, 'Explain it.', `size=${size}`)

    const made = replayCalls(`${call}<think>Done.</think>`, 'hermes', size)
    t.alike(made.calls, [['get_weather', { city: 'Paris' }]], `size=${size}`)
    t.is(made.content, '', `size=${size}`)
  }
})

test('bare JSON streaming: a malformed call does not drop the calls beside it', (t) => {
  const good = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  const bad = '{"name": "get_weather", "parameters": {"city": }}'
  for (const size of PIECE_SIZES) {
    for (const text of [`${good}; ${bad}`, `${bad}; ${good}`]) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [['get_weather', { city: 'Paris' }]], `size=${size}: ${text}`)
      t.is(out.errors.length, 1, `size=${size}: ${text}`)
      t.is(out.content, '', `size=${size}: ${text}`)
    }
    const alone = replayCalls(bad, 'hermes', size)
    t.alike(alone.calls, [], `size=${size}`)
    t.is(alone.errors.length, 1, `size=${size}`)
    t.is(alone.content, bad, `size=${size}`)
  }
})

test('bare JSON streaming: frame markers inside a string argument are part of it', (t) => {
  const msg = 'wrap reasoning in <think>…</think> and calls in <tool_call>…</tool_call>'
  const text = JSON.stringify({ name: 'echo', parameters: { msg } })
  for (const size of PIECE_SIZES) {
    const out = replayCalls(text, 'hermes', size)
    t.alike(out.calls, [['echo', { msg }]], `size=${size}`)
    t.alike(out.errors, [], `size=${size}`)
    t.is(out.content, '', `size=${size}`)
    t.is(out.thinking, '', `size=${size}`)
  }
})

test('bare JSON streaming: markers inside a string argument survive reasoning around the call', (t) => {
  const msg = '<think>keep</think>'
  const call = JSON.stringify({ name: 'echo', parameters: { msg } })
  for (const size of PIECE_SIZES) {
    for (const text of [
      `<think>reason</think>${call}`,
      `<think>a</think>\n<think>b</think>\n${call}`,
      `${call}<think>Done.</think>`,
      `<think>a</think>${call}\n<think>b</think>\n`
    ]) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [['echo', { msg }]], `size=${size}: ${text}`)
      t.alike(out.errors, [], `size=${size}: ${text}`)
      t.is(out.content, '', `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: calls separated by reasoning are all made, in order', (t) => {
  const first = '{"name": "get_weather", "parameters": {"city": "Tokyo"}}'
  const second = '{"name": "echo", "parameters": {"msg": "Paris"}}'
  for (const size of PIECE_SIZES) {
    for (const text of [
      `${first}<think>Now the second.</think>${second}`,
      `${first}\n<think>Now the second.</think>\n${second}\n<think>Done.</think>\n`,
      `${first}<think>Now the second.</think>; ${second}`,
      `${first}<think>One.</think>; <think>Two.</think>${second}`
    ]) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(
        out.calls,
        [
          ['get_weather', { city: 'Tokyo' }],
          ['echo', { msg: 'Paris' }]
        ],
        `size=${size}: ${text}`
      )
      t.alike(out.errors, [], `size=${size}: ${text}`)
      t.is(out.content, '', `size=${size}: ${text}`)
    }

    const example = replayCalls(
      `${first}<think>One more.</think>${second} is how you would call them.`,
      'hermes',
      size
    )
    t.alike(example.calls, [], `size=${size}`)
    t.is(example.content, `${first}${second} is how you would call them.`, `size=${size}`)

    const cut = replayCalls(
      `${first}<think>One more.</think>{"name": "echo", "param`,
      'hermes',
      size
    )
    t.alike(cut.calls, [['get_weather', { city: 'Tokyo' }]], `size=${size}`)
    t.is(cut.errors.length, 1, `size=${size}`)
  }
})

test('bare JSON streaming: a call after a failed one and reasoning is made, not shown', (t) => {
  const failed = '{"name": "get_weather", "parameters": {"country": "FR"}}'
  const msg = '<think>keep</think>'
  const second = JSON.stringify({ name: 'echo', parameters: { msg } })
  for (const size of PIECE_SIZES) {
    const out = replayCalls(`${failed}<think>Try the other.</think>${second}`, 'hermes', size)
    t.alike(out.calls, [['echo', { msg }]], `size=${size}`)
    t.is(out.errors.length, 1, `size=${size}`)
    t.is(out.content, failed, `size=${size}`)

    const prose = replayCalls(`${failed}<think>Hm.</think>Sorry about that.`, 'hermes', size)
    t.alike(prose.calls, [], `size=${size}`)
    t.is(prose.content, `${failed}Sorry about that.`, `size=${size}`)
  }
})

test('bare JSON streaming: a call beside one to an undeclared tool stays text', (t) => {
  const good = '{"name": "get_weather", "parameters": {"city": "Paris"}}'
  const unknown = '{"name": "get_forecast", "parameters": {"city": "Paris"}}'
  for (const size of PIECE_SIZES) {
    for (const text of [`${good}; ${unknown}`, `${unknown}; ${good}`]) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [], `size=${size}: ${text}`)
      t.alike(out.errors, [], `size=${size}: ${text}`)
      t.is(out.content, text, `size=${size}: ${text}`)
    }
  }
})

test('bare JSON streaming: a call written with escapes is still a call', (t) => {
  for (const text of [
    '{"name": "get_\\u0077eather", "parameters": {"city": "Paris"}}',
    '{"n\\u0061me": "get_weather", "parameters": {"city": "Paris"}}'
  ]) {
    for (const size of PIECE_SIZES) {
      const out = replayCalls(text, 'hermes', size)
      t.alike(out.calls, [['get_weather', { city: 'Paris' }]], `size=${size}: ${text}`)
      t.is(out.content, '', `size=${size}: ${text}`)
    }
  }
})

test('logprobs: scores ride on the content delta that carries their tokens', (t) => {
  const n = createCompletionNormalizer(
    baseConfig({ capabilities: THINKING_CAPS, captureThinking: true })
  )
  const score = (id: number, text: string) => ({
    id,
    text,
    logprob: -id,
    topLogprobs: [{ id, text, logprob: -id }]
  })
  const events: CompletionEvent[] = []
  for (const [id, text] of [
    [1, '<think>'],
    [2, 'hm'],
    [3, '</think>'],
    [4, 'Hi'],
    [5, '!']
  ] as const) {
    n.logprobs(score(id, text))
    events.push(...n.push(text))
  }
  n.logprobs(score(6, ''))
  events.push(...n.finish())

  t.is(n.getAccumulated().contentText, 'Hi!')
  t.ok(
    events.every((e) => e.type === 'contentDelta' || !('logprobs' in e)),
    'only content deltas carry scores'
  )
  const scored = events
    .filter((e) => e.type === 'contentDelta')
    .flatMap((e) => ('logprobs' in e && e.logprobs ? e.logprobs.map((s) => s.id) : []))
  t.ok(!scored.includes(2), 'the thinking token is not scored')
  t.ok(scored.includes(4) && scored.includes(5), 'both content tokens are scored')
  t.ok(!scored.includes(6), 'a score with no text after it is dropped')
})

test('logprobs: without scores a content delta has no logprobs key', (t) => {
  const n = createCompletionNormalizer(baseConfig())
  const events = [...n.push('Hi'), ...n.finish()]
  t.absent('logprobs' in events[0]!)
})

function scoredRun(config: NormalizerConfig, tokens: string[]) {
  const n = createCompletionNormalizer(config)
  const events: CompletionEvent[] = []
  tokens.forEach((text, id) => {
    n.logprobs({ id, text, logprob: -1, topLogprobs: [{ id, text, logprob: -1 }] })
    events.push(...n.push(text))
  })
  events.push(...n.finish({ stopReason: 'eos' }))
  return events.flatMap((e) =>
    e.type === 'contentDelta' ? [[e.text, (e.logprobs ?? []).map((s) => tokens[s.id])]] : []
  )
}

test('logprobs: framing the normalizer strips is never scored', (t) => {
  t.alike(
    scoredRun(inklingConfig({ tools: [] }), [
      '<|message_model|>',
      '<|content_text|>',
      'Hi',
      '!',
      '<|end_message|>'
    ]),
    [
      ['Hi', ['Hi']],
      ['!', ['!']]
    ]
  )
  t.alike(
    scoredRun(baseConfig({ toolDialect: 'harmony' }), [
      '<|channel|>',
      'final',
      '<|message|>',
      'Hi',
      '<|return|>'
    ]),
    [['Hi', ['Hi']]]
  )
  t.alike(
    scoredRun(baseConfig({ toolDialect: 'harmony', captureThinking: true }), [
      '<|channel|>',
      'analysis',
      '<|message|>',
      'hm',
      '<|end|>',
      '<|start|>assistant',
      '<|channel|>',
      'final',
      '<|message|>',
      'finally',
      '<|return|>'
    ]),
    [['finally', ['finally']]],
    'a reply that starts like the channel name is scored by its own token'
  )
})

test('logprobs: a token that printed nothing is scored with the next text', (t) => {
  t.alike(scoredRun(baseConfig(), ['', 'é', '!']), [
    ['é', ['', 'é']],
    ['!', ['!']]
  ])
})

test('logprobs: a token keeps its score when its leading whitespace is trimmed', (t) => {
  t.alike(
    scoredRun(baseConfig({ capabilities: THINKING_CAPS, captureThinking: true }), [
      '<think>',
      'hm',
      '</think>',
      '\n\n',
      ' Hi'
    ]),
    [['Hi', [' Hi']]]
  )
})

test('logprobs: a token held back in part is scored once, with its first text', (t) => {
  t.alike(
    scoredRun(baseConfig({ capabilities: THINKING_CAPS, captureThinking: true }), ['a<', 'b']),
    [
      ['a', ['a<']],
      ['<b', ['b']]
    ]
  )
})

test('logprobs: a buffered JSON reply keeps the score of every token', (t) => {
  const tokens = ['{"arguments":"', 'a', 'b', 'cd', 'abcd', '"}']
  t.alike(
    scoredRun(
      baseConfig({
        capabilities: TEXT_PARSE_CAPS,
        tools: [GET_WEATHER_TOOL],
        toolDialect: 'hermes'
      }),
      tokens
    ),
    [[tokens.join(''), tokens]]
  )
})

test('logprobs: a long buffered JSON reply is scored in linear time', (t) => {
  const tokens = ['{"arguments":"']
  for (let i = 0; i < 20_000; i++) tokens.push(` w${i}`)
  tokens.push('"}')
  const started = Date.now()
  const deltas = scoredRun(
    baseConfig({ capabilities: TEXT_PARSE_CAPS, tools: [GET_WEATHER_TOOL], toolDialect: 'hermes' }),
    tokens
  )
  t.ok(Date.now() - started < 1000, 'linear in the reply length')
  t.alike(deltas, [[tokens.join(''), tokens]])
})

// --- glimmer ---

const GLIMMER_THINK = ' to=self<|message|>Need the weather.<|eom|>'
const GLIMMER_CALL_BODY =
  '<atem:function_calls>\n<atem:invoke name="get_weather">\n<atem:parameter name="city">Tokyo</atem:parameter>\n</atem:invoke>\n</atem:function_calls>'
const GLIMMER_CALL = `<|start|>assistant to=get_weather<|message|>${GLIMMER_CALL_BODY}`

// Streams `text` whole and one character at a time, as the plugin does.
function runGlimmer(text: string, overrides?: Partial<NormalizerConfig>) {
  const config = baseConfig({
    capabilities: TEXT_PARSE_CAPS,
    tools: [GET_WEATHER_TOOL],
    toolDialect: 'glimmer',
    captureThinking: true,
    ...overrides
  })
  return [[text], chars(text)].map((tokens) => {
    const n = createCompletionNormalizer(config)
    const events = [
      ...pushAll(n, tokens),
      ...n.finish({
        stopReason: 'eos',
        toolCalls: parseToolCalls(text, config.tools, 'glimmer').toolCalls
      })
    ]
    return {
      content: n.getAccumulated().contentText,
      thinking: n.getAccumulated().thinkingText,
      cities: events.flatMap((e) => (e.type === 'toolCall' ? [e.call.arguments['city']] : [])),
      errors: events.filter((e) => e.type === 'toolError').length
    }
  })
}

test('glimmer: messages to self are reasoning and messages to the user are the answer', (t) => {
  for (const got of runGlimmer(GLIMMER_THINK + '<|start|>assistant to=user<|message|>Sunny.')) {
    t.alike(got, { content: 'Sunny.', thinking: 'Need the weather.', cities: [], errors: 0 })
  }
})

test('glimmer: commentary is shown and the calls after it are made', (t) => {
  const text =
    GLIMMER_THINK +
    '<|start|>assistant to=commentary<|message|>Checking.<|eom|>' +
    GLIMMER_CALL +
    '<|eom|>' +
    GLIMMER_CALL.replace('Tokyo', 'Paris')
  for (const got of runGlimmer(text)) {
    t.alike(got, {
      content: 'Checking.',
      thinking: 'Need the weather.',
      cities: ['Tokyo', 'Paris'],
      errors: 0
    })
  }
})

test('glimmer: a call quoted in reasoning or in the answer is not made', (t) => {
  const text = ` to=self<|message|>${GLIMMER_CALL_BODY}<|eom|><|start|>assistant to=user<|message|>Like ${GLIMMER_CALL_BODY}`
  for (const got of runGlimmer(text)) {
    t.alike(got, {
      content: `Like ${GLIMMER_CALL_BODY}`,
      thinking: GLIMMER_CALL_BODY,
      cities: [],
      errors: 0
    })
  }
})

test('glimmer: without tools or captureThinking only the answer is left', (t) => {
  const text = GLIMMER_THINK + '<|start|>assistant to=user<|message|>Hi there'
  for (const got of runGlimmer(text, { tools: [], captureThinking: false })) {
    t.is(got.content, 'Hi there')
    t.absent(got.thinking)
  }
})

test('glimmer: a reply with no message header is the answer', (t) => {
  for (const text of ['{"city":"Tokyo"}', 'Send it to=user today']) {
    for (const got of runGlimmer(text, { tools: [] })) t.is(got.content, text)
  }
})

test('glimmer: a turn cut off inside a message header shows no markup', (t) => {
  const cutHeaders = [
    '',
    ' to=us',
    ' to=get_weather<|message|>',
    GLIMMER_THINK + '<|start|>',
    GLIMMER_THINK + '<|start|>assistant to=us',
    GLIMMER_THINK + '<|start|>assistant to=get_weather<|message|>'
  ]
  for (const text of cutHeaders) {
    for (const got of runGlimmer(text)) t.is(got.content, '', JSON.stringify(text))
  }
})

test('glimmer: a call cut off mid-value is an error, not a call', (t) => {
  const text = GLIMMER_CALL.slice(10, GLIMMER_CALL.indexOf('kyo</atem'))
  for (const got of runGlimmer(text.slice(text.indexOf(' to=')))) {
    t.alike(got.cities, [])
    t.is(got.errors, 1)
  }
})

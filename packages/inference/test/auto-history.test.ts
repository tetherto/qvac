import test from 'brittle'
import { buildAutoCacheSaveHistory, getAutoCacheLookupHistory } from '@/utils/cache/auto-history'
import { buildFinalFromEvents } from '@/utils/aggregate-events'
import { normalizeAssistantCacheContent } from '@/utils/cache-normalize'
import { createCompletionNormalizer } from '@/utils/completion-normalizer'

test('auto kv-cache history: next-turn lookup matches prior saved turn', (t) => {
  const firstTurnHistory = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'What is the capital of France?' }
  ]

  const savedHistory = buildAutoCacheSaveHistory(firstTurnHistory, 'Paris.')
  const nextTurnHistory = [...savedHistory, { role: 'user', content: 'What about Germany?' }]

  t.alike(getAutoCacheLookupHistory(nextTurnHistory), savedHistory)
})

test('auto kv-cache history: no lookup target for first turn', (t) => {
  t.alike(
    getAutoCacheLookupHistory([{ role: 'user', content: 'What is the capital of France?' }]),
    []
  )
})

test('auto kv-cache history: lookup hits regardless of caller-side assistant trim', (t) => {
  const turn1 = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'What is the capital of France?' }
  ]

  const rawResponse = '  Paris.\n'
  const savedHistory = buildAutoCacheSaveHistory(turn1, rawResponse)

  const nextTurnTrimmed = [
    ...turn1,
    { role: 'assistant', content: rawResponse.trim() },
    { role: 'user', content: 'What about Germany?' }
  ]

  const nextTurnUntrimmed = [
    ...turn1,
    { role: 'assistant', content: rawResponse },
    { role: 'user', content: 'What about Germany?' }
  ]

  const savedKey = JSON.stringify(savedHistory)
  t.is(JSON.stringify(getAutoCacheLookupHistory(nextTurnTrimmed)), savedKey)
  t.is(JSON.stringify(getAutoCacheLookupHistory(nextTurnUntrimmed)), savedKey)
})

test('auto kv-cache history: lookup normalizes every assistant turn, not just the last', (t) => {
  const baseTurns = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Q1' }
  ]
  const afterTurn1 = buildAutoCacheSaveHistory(baseTurns, '  A1\n')
  const afterTurn1PlusUser = [...afterTurn1, { role: 'user', content: 'Q2' }]
  const afterTurn2 = buildAutoCacheSaveHistory(afterTurn1PlusUser, '\tA2 ')

  const turn3CallerHistory = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: '  A1\n' },
    { role: 'user', content: 'Q2' },
    { role: 'assistant', content: '\tA2 ' },
    { role: 'user', content: 'Q3' }
  ]

  t.is(JSON.stringify(getAutoCacheLookupHistory(turn3CallerHistory)), JSON.stringify(afterTurn2))
})

test('auto kv-cache history: normalizer is the single source of truth', (t) => {
  const raw = '  hello world\n\n'
  const normalized = normalizeAssistantCacheContent(raw)

  const saved = buildAutoCacheSaveHistory([{ role: 'user', content: 'hi' }], raw)
  t.is(saved[saved.length - 1].content, normalized)

  const lookup = getAutoCacheLookupHistory([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: raw },
    { role: 'user', content: 'next' }
  ])
  t.is(lookup[lookup.length - 1].content, normalized)
})

test('auto kv-cache history: think blocks normalize away on save and lookup', (t) => {
  const turn1 = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'What is the capital of France?' }
  ]

  const rawWithThink = '<think>Let me recall European capitals.</think>Paris.'
  const savedHistory = buildAutoCacheSaveHistory(turn1, rawWithThink)

  t.is(savedHistory[savedHistory.length - 1].content, 'Paris.')

  const nextTurnContentText = [
    ...turn1,
    { role: 'assistant', content: 'Paris.' },
    { role: 'user', content: 'What about Germany?' }
  ]

  const nextTurnRaw = [
    ...turn1,
    { role: 'assistant', content: rawWithThink },
    { role: 'user', content: 'What about Germany?' }
  ]

  const savedKey = JSON.stringify(savedHistory)
  t.is(JSON.stringify(getAutoCacheLookupHistory(nextTurnContentText)), savedKey)
  t.is(JSON.stringify(getAutoCacheLookupHistory(nextTurnRaw)), savedKey)
})

test('auto kv-cache history: multiple think blocks and surrounding whitespace', (t) => {
  const raw = '  <think>step 1</think>\n\nThe answer is <think>double-check</think>42.\n'

  const saved = buildAutoCacheSaveHistory([{ role: 'user', content: 'Q' }], raw)
  t.is(saved[saved.length - 1].content, 'The answer is 42.')

  const lookup = getAutoCacheLookupHistory([
    { role: 'user', content: 'Q' },
    { role: 'assistant', content: raw },
    { role: 'user', content: 'next' }
  ])
  t.is(lookup[lookup.length - 1].content, 'The answer is 42.')
})

test('auto kv-cache history: unclosed trailing think block normalizes away', (t) => {
  const rawUnclosed = 'Partial answer.<think>still thinking'
  const saved = buildAutoCacheSaveHistory([{ role: 'user', content: 'Q' }], rawUnclosed)
  t.is(saved[saved.length - 1].content, 'Partial answer.')

  const lookup = getAutoCacheLookupHistory([
    { role: 'user', content: 'Q' },
    { role: 'assistant', content: 'Partial answer.' },
    { role: 'user', content: 'next' }
  ])
  t.is(lookup[lookup.length - 1].content, 'Partial answer.')
})

test('auto kv-cache: final.cacheableAssistantContent matches server-saved assistant content', (t) => {
  const rawFromAddon = '  <think>reasoning</think>Paris.\n'
  const events = [
    { type: 'thinkingDelta' as const, seq: 0, text: 'reasoning' },
    { type: 'contentDelta' as const, seq: 1, text: 'Paris.' },
    {
      type: 'completionDone' as const,
      seq: 2,
      raw: { fullText: rawFromAddon }
    }
  ]
  const { final } = buildFinalFromEvents(events, new Map())

  const savedHistory = buildAutoCacheSaveHistory(
    [{ role: 'user', content: 'What is the capital of France?' }],
    rawFromAddon
  )
  const savedAssistantContent = savedHistory[savedHistory.length - 1]!.content

  t.is(
    final.cacheableAssistantContent,
    savedAssistantContent,
    'client-canonical and server-saved content must be byte-identical'
  )
})

test('auto kv-cache history: lookup leaves non-assistant messages untouched', (t) => {
  const userContent = '  raw user input\n'
  const lookup = getAutoCacheLookupHistory([
    { role: 'system', content: '  sys  ' },
    { role: 'user', content: userContent },
    { role: 'user', content: 'next' }
  ])

  t.is(lookup[0].content, '  sys  ')
  t.is(lookup[1].content, userContent)
})

const INKLING_THINK = '<|message_model|><|content_thinking|>Recall.<|end_message|>'
const inklingAnswer = (text: string) => `<|message_model|><|content_text|>${text}<|end_message|>`

// Raw Inkling turns and the answer the stream emits as content for each.
const INKLING_CASES: Array<[string, string, string]> = [
  ['reasoning and answer', INKLING_THINK + inklingAnswer('Paris'), 'Paris'],
  [
    'newline between answers',
    INKLING_THINK + inklingAnswer('A') + '\n' + inklingAnswer('B'),
    'A\nB'
  ],
  [
    'answer marker inside reasoning',
    '<|message_model|><|content_thinking|>Use <|content_text|>secret plan<|end_message|>' +
      inklingAnswer('Paris'),
    'Paris'
  ],
  [
    'tool text block',
    INKLING_THINK +
      '<|message_model|><|content_invoke_tool_text|>ran it<|end_message|>' +
      inklingAnswer('Done'),
    'ran itDone'
  ],
  ['answer cut off', INKLING_THINK + '<|message_model|><|content_text|>Partial ans', 'Partial ans'],
  ['reasoning cut off', '<|message_model|><|content_thinking|>still thinking', ''],
  [
    'reasoning left open before an answer',
    '<|message_model|><|content_thinking|>Greet them.' + inklingAnswer('Hello!'),
    'Hello!'
  ],
  [
    'answer left open before another answer',
    '<|message_model|><|content_text|>A' + inklingAnswer('B'),
    'AB'
  ]
]

test('auto kv-cache history: Inkling turns normalize to the streamed answer', (t) => {
  for (const [name, raw, answer] of INKLING_CASES) {
    t.is(normalizeAssistantCacheContent(raw), answer, name)

    const n = createCompletionNormalizer({
      capabilities: { toolCalling: 'none', thinkingFraming: 'thinkTags' },
      tools: [],
      captureThinking: true,
      emitRawDeltas: false,
      toolDialect: 'inkling'
    })
    n.push(raw)
    n.finish({ stopReason: 'eos' })
    t.is(normalizeAssistantCacheContent(n.getAccumulated().contentText), answer, `${name}: stream`)
  }
})

test('auto kv-cache history: an Inkling turn saves the key its answer looks up', (t) => {
  const turn1 = [{ role: 'user', content: 'Two capitals?' }]
  const raw = INKLING_THINK + inklingAnswer('Paris') + '\n' + inklingAnswer('Rome')
  const saved = buildAutoCacheSaveHistory(turn1, raw)

  for (const content of [raw, 'Paris\nRome']) {
    const lookup = getAutoCacheLookupHistory([
      ...turn1,
      { role: 'assistant', content },
      { role: 'user', content: 'And Germany?' }
    ])
    t.is(JSON.stringify(lookup), JSON.stringify(saved))
  }
})

test('auto kv-cache history: a call after an Inkling block left open keeps the streamed answer', (t) => {
  const call =
    '<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Lima"}}<|end_message|>'
  const cases: Array<[string, string]> = [
    ['<|message_model|><|content_text|>Let me look.' + call, 'Let me look.'],
    ['<|message_model|><|content_thinking|>Need the weather.' + call, ''],
    [
      call.slice(0, -'<|end_message|>'.length) +
        '<|message_model|><|content_text|>Done<|end_message|>',
      ''
    ]
  ]
  for (const [raw, answer] of cases) {
    const n = createCompletionNormalizer({
      capabilities: { toolCalling: 'textParse', thinkingFraming: 'thinkTags' },
      tools: [
        {
          type: 'function',
          name: 'get_weather',
          description: 'Weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      ],
      captureThinking: true,
      emitRawDeltas: false,
      toolDialect: 'inkling'
    })
    n.push(raw)
    n.finish({ stopReason: 'eos' })
    t.is(n.getAccumulated().contentText, answer, `${raw}: stream`)
    t.is(normalizeAssistantCacheContent(raw), answer, raw)
  }
})

test('auto kv-cache history: text quoting the Inkling header is kept', (t) => {
  const text = 'The header is <|message_model|>.'
  t.is(normalizeAssistantCacheContent(text), text)
})

const GLIMMER_THINK = ' to=self<|message|>Recall.<|eom|>'
const GLIMMER_ANSWER = '<|start|>assistant to=user<|message|>'

test('auto kv-cache history: Glimmer turns normalize to the streamed answer', (t) => {
  const cases: Array<[string, string, string]> = [
    ['reasoning and answer', GLIMMER_THINK + GLIMMER_ANSWER + 'Paris', 'Paris'],
    ['answer only', ' to=user<|message|>Paris', 'Paris'],
    [
      'answer quoting a header',
      GLIMMER_THINK + GLIMMER_ANSWER + 'Write to=self<|message|>',
      'Write to=self<|message|>'
    ],
    [
      'next header cut off',
      GLIMMER_THINK + GLIMMER_ANSWER + 'Paris<|eom|><|start|>assistant to=us',
      'Paris'
    ],
    ['next header only opened', GLIMMER_THINK + GLIMMER_ANSWER + 'Paris<|eom|><|start|>', 'Paris'],
    ['reasoning cut off', ' to=self<|message|>still thinking', ''],
    ['no header', 'Send it to=user today', 'Send it to=user today']
  ]
  for (const [name, raw, answer] of cases) {
    t.is(normalizeAssistantCacheContent(raw), answer, name)
    t.is(normalizeAssistantCacheContent(raw.trim()), answer, `${name}: trimmed`)

    const n = createCompletionNormalizer({
      capabilities: { toolCalling: 'none', thinkingFraming: 'thinkTags' },
      tools: [],
      captureThinking: true,
      emitRawDeltas: false,
      toolDialect: 'glimmer'
    })
    n.push(raw)
    n.finish({ stopReason: 'eos' })
    t.is(normalizeAssistantCacheContent(n.getAccumulated().contentText), answer, `${name}: stream`)
  }
})

test('auto kv-cache history: a Glimmer tool turn keeps its commentary only', (t) => {
  t.is(
    normalizeAssistantCacheContent(
      GLIMMER_THINK +
        '<|start|>assistant to=commentary<|message|>Checking.<|eom|>' +
        '<|start|>assistant to=get_weather<|message|><atem:function_calls>\n</atem:function_calls>'
    ),
    'Checking.'
  )
})

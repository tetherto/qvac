import test from 'brittle'
import {
  completionClientParamsSchema,
  completionOrchestrateRequestSchema,
  completionStreamRequestSchema,
  completionStreamResponseSchema,
  completionStatsSchema,
  generationParamsSchema,
  toolDialectSchema
} from '@/schemas/completion-stream'
import { toolSchema } from '@/schemas/tools'
import { REASONING_BUDGET_MAX } from '@/schemas/llamacpp-config'

test("completionStatsSchema: accepts backendDevice 'cpu', 'gpu' and 'npu'", (t) => {
  t.is(completionStatsSchema.safeParse({ backendDevice: 'cpu' }).success, true)
  t.is(completionStatsSchema.safeParse({ backendDevice: 'gpu' }).success, true)
  t.is(completionStatsSchema.safeParse({ backendDevice: 'npu' }).success, true)
})

test('completionStatsSchema: rejects unknown backendDevice values', (t) => {
  const result = completionStatsSchema.safeParse({ backendDevice: 'tpu' })
  t.is(result.success, false)
})

test('completionStatsSchema: backendDevice is optional', (t) => {
  const result = completionStatsSchema.safeParse({
    timeToFirstToken: 100,
    tokensPerSecond: 50
  })
  t.is(result.success, true)
})

test('generationParamsSchema: accepts reasoningBudget -1 and 0', (t) => {
  t.is(generationParamsSchema.safeParse({ reasoningBudget: -1 }).success, true)
  t.is(generationParamsSchema.safeParse({ reasoningBudget: 0 }).success, true)
})

test('generationParamsSchema: accepts named reasoningEffort levels', (t) => {
  for (const reasoningEffort of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    t.is(generationParamsSchema.safeParse({ reasoningEffort }).success, true, reasoningEffort)
  }
  for (const reasoningEffort of ['none', 'med', '', 128]) {
    t.is(generationParamsSchema.safeParse({ reasoningEffort }).success, false)
  }
})

test('generationParamsSchema: accepts positive reasoningBudget (token cap)', (t) => {
  t.is(generationParamsSchema.safeParse({ reasoningBudget: 1 }).success, true)
  t.is(generationParamsSchema.safeParse({ reasoningBudget: 128 }).success, true)
})

test('generationParamsSchema: rejects reasoningBudget other values', (t) => {
  t.is(generationParamsSchema.safeParse({ reasoningBudget: -2 }).success, false)
  t.is(generationParamsSchema.safeParse({ reasoningBudget: 0.5 }).success, false)
  t.is(
    generationParamsSchema.safeParse({
      reasoningBudget: REASONING_BUDGET_MAX + 1
    }).success,
    false
  )
})

test('generationParamsSchema: rejects remove_thinking_from_context', (t) => {
  t.is(generationParamsSchema.safeParse({ remove_thinking_from_context: true }).success, false)
})

test('toolDialectSchema: accepts qwen35, gemma4, dsml and inkling', (t) => {
  t.is(toolDialectSchema.safeParse('qwen35').success, true)
  t.is(toolDialectSchema.safeParse('gemma4').success, true)
  t.is(toolDialectSchema.safeParse('dsml').success, true)
  t.is(toolDialectSchema.safeParse('inkling').success, true)
})

test('toolDialectSchema: rejects unknown dialects', (t) => {
  t.is(toolDialectSchema.safeParse('unknown').success, false)
})

test('toolSchema: accepts non-string JSON Schema enum values', (t) => {
  const result = toolSchema.safeParse({
    type: 'function',
    name: 'get_sensor_readings_history_by_interval',
    description: 'Retrieve historical sensor readings.',
    parameters: {
      type: 'object',
      properties: {
        interval: {
          type: 'integer',
          description: 'The time interval in seconds for the data returned.',
          enum: [15, 120, 300, 900, 3600, 14400, 86400, 604800]
        },
        includeMeta: {
          type: 'boolean',
          enum: [true, false]
        }
      },
      required: ['interval']
    }
  })

  t.is(result.success, true)
})

test('completionStreamResponseSchema: round-trips backendDevice through completionStats event', (t) => {
  const result = completionStreamResponseSchema.safeParse({
    type: 'completionStream',
    done: true,
    events: [
      {
        type: 'completionStats',
        seq: 0,
        stats: {
          timeToFirstToken: 80,
          tokensPerSecond: 75,
          cacheTokens: 12,
          backendDevice: 'cpu'
        }
      },
      { type: 'completionDone', seq: 1 }
    ]
  })
  t.is(result.success, true)
  if (result.success) {
    const statsEvent = result.data.events.find((e) => e.type === 'completionStats')
    t.ok(statsEvent)
    if (statsEvent && 'stats' in statsEvent) {
      t.is(statsEvent.stats.backendDevice, 'cpu')
    }
  }
})

test('generationParamsSchema: accepts toolChoice modes and a tool name, rejects other shapes', (t) => {
  for (const toolChoice of ['auto', 'none', 'required', 'get_weather']) {
    t.is(generationParamsSchema.safeParse({ toolChoice }).success, true, toolChoice)
  }
  t.is(generationParamsSchema.safeParse({ toolChoice: '' }).success, false, 'empty string')
  t.is(
    generationParamsSchema.safeParse({ toolChoice: { type: 'function' } }).success,
    false,
    'OpenAI object form is mapped by the caller, not accepted here'
  )
})

test('generationParamsSchema: accepts a boolean parallelToolCalls only', (t) => {
  t.is(generationParamsSchema.safeParse({ parallelToolCalls: true }).success, true)
  t.is(generationParamsSchema.safeParse({ parallelToolCalls: false }).success, true)
  t.is(generationParamsSchema.safeParse({ parallelToolCalls: 'true' }).success, false)
})

const weatherTool = {
  type: 'function' as const,
  name: 'get_weather',
  description: 'Get weather for a city',
  parameters: { type: 'object' as const, properties: { city: { type: 'string' as const } } }
}

const baseCompletion = {
  modelId: 'model',
  history: [{ role: 'user', content: 'Weather in Lugano?' }],
  stream: true
}

test('completion schemas: prefill requires a cache and cannot force tool output', (t) => {
  const schemas = [
    [completionClientParamsSchema, {}],
    [completionStreamRequestSchema, { type: 'completionStream' }],
    [completionOrchestrateRequestSchema, { type: 'completionOrchestrate' }]
  ] as const
  for (const [schema, type] of schemas) {
    const base = { ...baseCompletion, ...type }
    for (const prefill of [undefined, false]) {
      t.ok(schema.safeParse({ ...base, prefill }).success)
    }
    for (const kvCache of [true, 'chat']) {
      const prime = { ...base, prefill: true, kvCache }
      t.ok(schema.safeParse(prime).success)
      for (const toolChoice of ['auto', 'none']) {
        t.ok(schema.safeParse({ ...prime, generationParams: { toolChoice } }).success)
      }
      for (const toolChoice of ['required', 'get_weather', 'tool_search']) {
        const tools = [weatherTool, { ...weatherTool, name: 'later', deferLoading: true }]
        const result = schema.safeParse({ ...prime, tools, generationParams: { toolChoice } })
        t.is(result.success, false)
        t.ok(
          !result.success && result.error.issues.some((issue) => issue.message.includes('prefill'))
        )
      }
    }
    for (const kvCache of [undefined, false]) {
      const result = schema.safeParse({ ...base, prefill: true, kvCache })
      t.ok(
        !result.success &&
          result.error.issues.some((issue) => issue.message.includes('prefill requires kvCache'))
      )
    }
    t.is(schema.safeParse({ ...base, prefill: true, kvCache: '' }).success, false)
    t.is(schema.safeParse({ ...base, prefill: 'true', kvCache: true }).success, false)
  }
})

function acceptsCompletion(params: Record<string, unknown>): boolean {
  return completionClientParamsSchema.safeParse({ ...baseCompletion, ...params }).success
}

test('completionClientParamsSchema: a demanding toolChoice needs matching tools', (t) => {
  t.is(
    acceptsCompletion({ generationParams: { toolChoice: 'required' } }),
    false,
    'required, no tools'
  )
  t.is(
    acceptsCompletion({ generationParams: { toolChoice: 'get_weather' } }),
    false,
    'name, no tools'
  )
  t.is(
    acceptsCompletion({ tools: [weatherTool], generationParams: { toolChoice: 'get_time' } }),
    false,
    'name not among the declared tools'
  )
  t.is(
    acceptsCompletion({ tools: [weatherTool], generationParams: { toolChoice: 'required' } }),
    true
  )
  t.is(
    acceptsCompletion({ tools: [weatherTool], generationParams: { toolChoice: 'get_weather' } }),
    true
  )
})

test('completionClientParamsSchema: auto and none need no tools', (t) => {
  t.is(acceptsCompletion({ generationParams: { toolChoice: 'auto' } }), true)
  t.is(acceptsCompletion({ generationParams: { toolChoice: 'none' } }), true)
})

// The orchestrate request is the entry point for the worker's tool loop, and
// the inner turn it dispatches is never re-parsed -- so an unmatched
// toolChoice has to be rejected here or it reaches the addon.
test('request schemas: every completion entry point rejects an unmatched toolChoice', (t) => {
  const cases = [
    { generationParams: { toolChoice: 'required' } },
    { generationParams: { toolChoice: 'get_weather' } },
    { tools: [weatherTool], generationParams: { toolChoice: 'get_time' } }
  ]
  const accepted = { tools: [weatherTool], generationParams: { toolChoice: 'get_weather' } }

  for (const params of cases) {
    t.is(
      completionStreamRequestSchema.safeParse({
        ...baseCompletion,
        type: 'completionStream',
        ...params
      }).success,
      false,
      `completionStream: ${JSON.stringify(params.generationParams)}`
    )
    t.is(
      completionOrchestrateRequestSchema.safeParse({
        ...baseCompletion,
        type: 'completionOrchestrate',
        ...params
      }).success,
      false,
      `completionOrchestrate: ${JSON.stringify(params.generationParams)}`
    )
  }

  t.is(
    completionStreamRequestSchema.safeParse({
      ...baseCompletion,
      type: 'completionStream',
      ...accepted
    }).success,
    true
  )
  t.is(
    completionOrchestrateRequestSchema.safeParse({
      ...baseCompletion,
      type: 'completionOrchestrate',
      ...accepted
    }).success,
    true
  )
})

test('toolSchema: deferLoading and group are optional and preserved', (t) => {
  const base = {
    type: 'function',
    name: 'create_issue',
    description: 'Open an issue',
    parameters: { type: 'object', properties: {} }
  }

  t.is(toolSchema.safeParse(base).success, true, 'a tool without them is unchanged')

  const parsed = toolSchema.safeParse({ ...base, deferLoading: true, group: 'github' })
  t.is(parsed.success, true)
  t.is(parsed.success && parsed.data.deferLoading, true)
  t.is(parsed.success && parsed.data.group, 'github')
})

test('completionClientParamsSchema: "tool_search" is reserved only when something defers', (t) => {
  const own = {
    type: 'function',
    name: 'tool_search',
    description: 'mine',
    parameters: { type: 'object', properties: {} }
  }
  const deferred = {
    type: 'function',
    name: 'create_issue',
    description: 'Open an issue',
    deferLoading: true,
    parameters: { type: 'object', properties: {} }
  }
  const base = { modelId: 'm', history: [{ role: 'user', content: 'hi' }], stream: true }

  t.is(
    completionClientParamsSchema.safeParse({ ...base, tools: [own] }).success,
    true,
    'a caller tool named tool_search is fine when nothing defers'
  )

  const result = completionClientParamsSchema.safeParse({ ...base, tools: [own, deferred] })
  t.is(result.success, false)
  t.ok(
    !result.success && result.error.issues.some((issue) => issue.message.includes('reserved')),
    'the message says the name is reserved'
  )
})

test('completionClientParamsSchema: toolChoice names the always-loaded tool over a deferred one', (t) => {
  const send = {
    type: 'function' as const,
    name: 'send',
    description: 'Send',
    parameters: { type: 'object' as const, properties: {} }
  }
  const result = completionClientParamsSchema.safeParse({
    modelId: 'm',
    history: [{ role: 'user', content: 'hi' }],
    stream: true,
    tools: [{ ...send, deferLoading: true }, send],
    generationParams: { toolChoice: 'send' }
  })
  t.ok(result.success)
})

test('completionClientParamsSchema: toolChoice cannot name a deferred tool', (t) => {
  const deferred = {
    type: 'function',
    name: 'create_issue',
    description: 'Open an issue',
    deferLoading: true,
    parameters: { type: 'object', properties: {} }
  }

  const named = completionClientParamsSchema.safeParse({
    modelId: 'm',
    history: [{ role: 'user', content: 'hi' }],
    stream: true,
    tools: [deferred],
    generationParams: { toolChoice: 'create_issue' }
  })
  t.is(named.success, false, 'its schema is not in the prompt, so it cannot be forced')

  const search = completionClientParamsSchema.safeParse({
    modelId: 'm',
    history: [{ role: 'user', content: 'hi' }],
    stream: true,
    tools: [deferred],
    generationParams: { toolChoice: 'tool_search' }
  })
  t.is(search.success, true, 'forcing a search is allowed when something defers')

  const noDefer = completionClientParamsSchema.safeParse({
    modelId: 'm',
    history: [{ role: 'user', content: 'hi' }],
    stream: true,
    tools: [{ ...deferred, deferLoading: false }],
    generationParams: { toolChoice: 'tool_search' }
  })
  t.is(noDefer.success, false, 'there is no search tool when nothing defers')
})

test('request schemas: single and orchestrated completion accept toolSearch and reject invalid limits', (t) => {
  const deferred = { ...weatherTool, deferLoading: true }
  const schemas = [
    [completionClientParamsSchema, {}],
    [completionStreamRequestSchema, { type: 'completionStream' }],
    [completionOrchestrateRequestSchema, { type: 'completionOrchestrate' }]
  ] as const
  for (const [schema, extra] of schemas) {
    const parse = (toolSearch: unknown) =>
      schema.safeParse({ ...baseCompletion, ...extra, tools: [deferred], toolSearch })
    const accepted = parse({ defaultLimit: 1, maxLimit: 2 })
    t.is(accepted.success, true)
    t.alike(accepted.success && accepted.data.toolSearch, { defaultLimit: 1, maxLimit: 2 })
    t.is(parse({}).success, true, 'both limits are optional')
    for (const invalid of [
      { defaultLimit: 0 },
      { maxLimit: 2.5 },
      { defaultLimit: 3, maxLimit: 2 },
      { defaultLimit: 9 },
      { max: 4 }
    ]) {
      t.is(parse(invalid).success, false, JSON.stringify(invalid))
    }
  }
})

test('generationParamsSchema: topLogprobs is an integer from 1 to 50', (t) => {
  for (const ok of [1, 5, 50]) {
    t.is(generationParamsSchema.safeParse({ topLogprobs: ok }).success, true, String(ok))
  }
  for (const bad of [0, 51, 2.5, -1]) {
    t.is(generationParamsSchema.safeParse({ topLogprobs: bad }).success, false, String(bad))
  }
})

test('request schemas: continueFinalMessage needs a trailing assistant message with content and without toolCalls', (t) => {
  const schemas = [
    [completionClientParamsSchema, {}],
    [completionStreamRequestSchema, { type: 'completionStream' }]
  ] as const
  const prefilled = [
    { role: 'user', content: 'Which agent?' },
    { role: 'assistant', content: '{"agent": "' }
  ]
  for (const [schema, extra] of schemas) {
    const parse = (history: unknown[]) =>
      schema.safeParse({
        ...baseCompletion,
        ...extra,
        history,
        generationParams: { continueFinalMessage: true }
      })
    t.is(parse(prefilled).success, true)
    t.is(parse(baseCompletion.history).success, false, 'a trailing user message is refused')
    t.is(
      parse([
        ...baseCompletion.history,
        { role: 'assistant', content: '', toolCalls: [{ name: 'get_weather', arguments: {} }] }
      ]).success,
      false,
      'a trailing tool call is refused'
    )
    t.is(
      parse([...baseCompletion.history, { role: 'assistant', content: '' }]).success,
      false,
      'an empty trailing message is refused'
    )
    t.is(
      schema.safeParse({
        ...baseCompletion,
        ...extra,
        generationParams: { continueFinalMessage: false }
      }).success,
      true,
      'false places no demand on the history'
    )
    for (const kvCache of [true, 'chat-1']) {
      const result = schema.safeParse({
        ...baseCompletion,
        ...extra,
        history: prefilled,
        kvCache,
        generationParams: { continueFinalMessage: true }
      })
      t.is(result.success, false, `kvCache ${String(kvCache)} is refused`)
      t.alike(result.error?.issues[0]?.path, ['kvCache'])
    }
    const withFormat = (responseFormat: unknown) =>
      schema.safeParse({
        ...baseCompletion,
        ...extra,
        history: prefilled,
        responseFormat,
        generationParams: { continueFinalMessage: true }
      })
    for (const responseFormat of [
      { type: 'json_object' },
      { type: 'json_schema', jsonSchema: { name: 'agent', schema: { type: 'object' } } }
    ]) {
      const result = withFormat(responseFormat)
      t.is(result.success, false, `${responseFormat.type} is refused`)
      t.alike(result.error?.issues[0]?.path, ['responseFormat'])
    }
    t.is(withFormat({ type: 'text' }).success, true, 'a text responseFormat is accepted')
  }
})

test('completionStreamResponseSchema: a contentDelta may carry token logprobs', (t) => {
  const entry = { id: 7, text: ' research', logprob: -0.25 }
  const delta = { type: 'contentDelta', seq: 0, text: ' research' }
  const parse = (event: unknown) =>
    completionStreamResponseSchema.safeParse({ type: 'completionStream', events: [event] })
  const result = parse({ ...delta, logprobs: [{ ...entry, topLogprobs: [entry] }] })
  t.is(result.success, true)
  t.alike(result.success && result.data.events[0], {
    ...delta,
    logprobs: [{ ...entry, topLogprobs: [entry] }]
  })
  t.is(parse(delta).success, true, 'logprobs is optional')
  t.is(parse({ ...delta, logprobs: [entry] }).success, false, 'each entry needs topLogprobs')
})

test('completionOrchestrateRequestSchema: continueFinalMessage cannot be combined with tools', (t) => {
  const request = {
    ...baseCompletion,
    type: 'completionOrchestrate',
    history: [
      { role: 'user', content: 'Weather in Lugano?' },
      { role: 'assistant', content: 'Let me' }
    ],
    generationParams: { continueFinalMessage: true }
  }
  t.is(
    completionOrchestrateRequestSchema.safeParse(request).success,
    true,
    'without tools it is accepted'
  )
  t.is(
    completionOrchestrateRequestSchema.safeParse({ ...request, tools: [weatherTool] }).success,
    false
  )
  t.is(
    completionStreamRequestSchema.safeParse({
      ...request,
      type: 'completionStream',
      tools: [weatherTool]
    }).success,
    true,
    'a single completion keeps tools'
  )
})

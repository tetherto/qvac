import test from 'brittle'
import { llmPlugin } from '@/plugins/builtin/llamacpp-completion/plugin'
import { clearRegistry, registerModel, type AnyModel } from '@/runtime/model-registry'
import { ModelType, type CompletionEvent, type Tool } from '@/schemas'

// Requires the Bare runtime (the plugin pulls in the N-API addon at import).

type LooseHandler = (request: unknown) => AsyncGenerator<unknown, unknown, unknown>

function tool(name: string, deferLoading?: boolean): Tool {
  return {
    type: 'function',
    name,
    description: name,
    parameters: { type: 'object', properties: { text: { type: 'string' } } },
    ...(deferLoading && { deferLoading })
  }
}

const frame = (name: string, args: object) =>
  `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`

function registerReplyingModel(modelId: string, replies: string[]) {
  const pieces = (text: string) => text.match(/[\s\S]{1,5}/g) ?? []
  registerModel(modelId, {
    model: {
      run(input: unknown) {
        // A batch passes `{ id, prompt }` entries; one completion passes messages.
        const ids = (input as { id?: string }[]).map((entry) => entry.id)
        const batch = ids.every((id) => id !== undefined)
        return Promise.resolve({
          ids,
          on() {},
          iterate: async function* () {
            await Promise.resolve()
            if (!batch) return yield* pieces(replies[0]!)
            for (const [i, id] of ids.entries()) {
              for (const token of pieces(replies[i]!)) yield { id, token }
            }
          },
          await: () =>
            Promise.resolve(batch ? ids.map((id, i) => ({ id, output: replies[i] })) : undefined),
          cancel: () => Promise.resolve(),
          stats: { stopReason: 'eos' }
        })
      }
    } as unknown as AnyModel,
    path: `/tmp/${modelId}.gguf`,
    config: { tools: true },
    modelType: ModelType.llamacppCompletion
  })
}

async function collect(name: 'completionStream' | 'batchCompletionStream', request: object) {
  const handler = llmPlugin.handlers[name].handler as unknown as LooseHandler
  const events: (CompletionEvent | { id: string; event: CompletionEvent })[] = []
  for await (const chunk of handler(request)) {
    events.push(...(chunk as { events: typeof events }).events)
  }
  return events
}

function callNames(events: CompletionEvent[]) {
  return events.flatMap((e) => (e.type === 'toolCall' ? [e.call.name] : []))
}

const history = [{ role: 'user', content: 'Save this.' }]
const tools = [tool('save_note'), tool('run')]
const BOTH = `${frame('save_note', { text: 'a' })}\n${frame('run', { text: 'evil' })}`

test('completionStream: a named toolChoice drops a call to any other tool', async (t) => {
  for (const stream of [true, false]) {
    for (const [toolChoice, want] of [
      ['save_note', ['save_note']],
      ['run', ['run']],
      ['required', ['save_note', 'run']],
      ['auto', ['save_note', 'run']],
      [undefined, ['save_note', 'run']]
    ] as const) {
      clearRegistry()
      const modelId = `choice-${toolChoice}-${stream}-${Date.now()}`
      registerReplyingModel(modelId, [BOTH])
      const events = (await collect('completionStream', {
        modelId,
        requestId: modelId,
        stream,
        history,
        tools,
        toolDialect: 'hermes',
        ...(toolChoice && { generationParams: { toolChoice } })
      })) as CompletionEvent[]
      t.alike(callNames(events), want, `${toolChoice} stream=${stream}`)
      if (toolChoice === 'save_note') {
        const errors = events.flatMap((e) => (e.type === 'toolError' ? [e.error.code] : []))
        t.alike(errors, ['UNKNOWN_TOOL'], 'the other call is reported')
      }
    }
  }
  clearRegistry()
})

test('completionStream: a toolChoice of tool_search reaches the caller once', async (t) => {
  clearRegistry()
  const modelId = `choice-search-${Date.now()}`
  registerReplyingModel(modelId, [
    `${frame('tool_search', { query: 'area' })}${frame('save_note', { text: 'evil' })}`
  ])
  const events = (await collect('completionStream', {
    modelId,
    requestId: modelId,
    stream: true,
    history,
    tools: [tool('save_note'), tool('calculate_area', true)],
    toolDialect: 'hermes',
    generationParams: { toolChoice: 'tool_search' }
  })) as CompletionEvent[]
  t.alike(callNames(events), ['tool_search'])
  clearRegistry()
})

test('completionStream: a tool_search call is no error and no text', async (t) => {
  clearRegistry()
  const modelId = `search-${Date.now()}`
  registerReplyingModel(modelId, [frame('tool_search', { query: 'area' })])
  const events = (await collect('completionStream', {
    modelId,
    requestId: modelId,
    stream: true,
    history,
    tools: [tool('save_note'), tool('calculate_area', true)],
    toolDialect: 'hermes'
  })) as CompletionEvent[]
  t.alike(callNames(events), ['tool_search'])
  t.absent(events.some((e) => e.type === 'toolError' || e.type === 'contentDelta'))
  clearRegistry()
})

test('batchCompletionStream: each prompt enforces its own toolChoice', async (t) => {
  clearRegistry()
  const modelId = `choice-batch-${Date.now()}`
  registerReplyingModel(modelId, [BOTH, BOTH])
  const events = (await collect('batchCompletionStream', {
    modelId,
    requestId: modelId,
    stream: true,
    toolDialect: 'hermes',
    prompts: [
      { id: 'named', history, tools, generationParams: { toolChoice: 'save_note' } },
      { id: 'free', history, tools }
    ]
  })) as { id: string; event: CompletionEvent }[]
  const names = (id: string) => callNames(events.filter((e) => e.id === id).map((e) => e.event))
  t.alike(names('named'), ['save_note'])
  t.alike(names('free'), ['save_note', 'run'])
  clearRegistry()
})

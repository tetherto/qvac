import test from 'brittle'
import { llmPlugin } from '@/plugins/builtin/llamacpp-completion/plugin'
import { clearRegistry, registerModel, type AnyModel } from '@/runtime/model-registry'
import { ModelType, type CompletionEvent } from '@/schemas'

// Requires the Bare runtime (the plugin pulls in the N-API addon at import).

type LooseHandler = (request: unknown) => AsyncGenerator<unknown, unknown, unknown>

function scores(id: number, text: string) {
  return {
    type: 'token_logprobs',
    id,
    text,
    logprob: -id,
    topLogprobs: [{ id, text, logprob: -id }]
  }
}

// Stand-in for the addon: each token's `logprobs` event precedes its output,
// and every output is ready before iterate() reads, so it reads them in bulk.
function registerScoringModel(modelId: string, seen: unknown[]) {
  registerModel(modelId, {
    model: {
      run(_prompt: unknown, opts?: { generationParams?: Record<string, unknown> }) {
        seen.push(opts?.generationParams)
        const listeners: Record<string, ((data: unknown) => void)[]> = {}
        const emit = (event: string, data?: unknown) => {
          for (const listener of listeners[event] ?? []) listener(data)
        }
        const outputs: string[] = []
        return Promise.resolve({
          on(event: string, listener: (data: unknown) => void) {
            ;(listeners[event] ??= []).push(listener)
          },
          iterate: async function* () {
            for (const [id, text] of [
              [1, 'Re'],
              [2, 'search']
            ] as const) {
              emit('logprobs', scores(id, text))
              outputs.push(text)
              emit('output', text)
            }
            emit('logprobs', scores(3, ''))
            await Promise.resolve()
            yield* outputs
          },
          await: () => Promise.resolve(),
          cancel: () => Promise.resolve(),
          stats: {}
        })
      }
    } as unknown as AnyModel,
    path: `/tmp/${modelId}.gguf`,
    config: {},
    modelType: ModelType.llamacppCompletion
  })
}

async function collect(request: Record<string, unknown>): Promise<CompletionEvent[]> {
  const handler = llmPlugin.handlers.completionStream.handler as unknown as LooseHandler
  const events: CompletionEvent[] = []
  for await (const frame of handler(request)) {
    events.push(...(frame as { events: CompletionEvent[] }).events)
  }
  return events
}

test('completion: each content delta carries the scores of its tokens, with the options mapped', async (t) => {
  clearRegistry()
  const modelId = `logprobs-${Date.now()}`
  const seen: unknown[] = []
  registerScoringModel(modelId, seen)

  const events = await collect({
    modelId,
    requestId: `${modelId}-1`,
    stream: true,
    history: [
      { role: 'user', content: 'Which agent?' },
      { role: 'assistant', content: '{"agent": "' }
    ],
    generationParams: { continueFinalMessage: true, topLogprobs: 1, predict: 2 }
  })

  t.is((seen[0] as { continue_final_message?: boolean }).continue_final_message, true)
  t.is((seen[0] as { top_logprobs?: number }).top_logprobs, 1)
  const deltas = events.filter((e) => e.type === 'contentDelta')
  t.alike(
    deltas.map((e) => [e.text, e.logprobs]),
    [
      [
        'Re',
        [{ id: 1, text: 'Re', logprob: -1, topLogprobs: [{ id: 1, text: 'Re', logprob: -1 }] }]
      ],
      [
        'search',
        [
          {
            id: 2,
            text: 'search',
            logprob: -2,
            topLogprobs: [{ id: 2, text: 'search', logprob: -2 }]
          }
        ]
      ]
    ],
    'the trailing score with no text is dropped'
  )
  clearRegistry()
})

test('completion: no scores without topLogprobs', async (t) => {
  clearRegistry()
  const modelId = `no-logprobs-${Date.now()}`
  const seen: unknown[] = []
  registerScoringModel(modelId, seen)

  const events = await collect({
    modelId,
    requestId: `${modelId}-1`,
    stream: false,
    history: [{ role: 'user', content: 'Hi' }]
  })

  t.is((seen[0] as { top_logprobs?: number }).top_logprobs, undefined)
  t.absent(events.some((e) => 'logprobs' in e))
  t.is(
    events
      .filter((e) => e.type === 'contentDelta')
      .map((e) => (e as { text: string }).text)
      .join(''),
    'Research'
  )
  clearRegistry()
})

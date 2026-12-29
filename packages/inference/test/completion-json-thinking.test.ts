import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import env from 'bare-env'
import test from 'brittle'
import { llmPlugin } from '@/plugins/builtin/llamacpp-completion/plugin'
import { clearRegistry, registerModel, type AnyModel } from '@/runtime/model-registry'
import { ModelType, type CompletionEvent } from '@/schemas'
import { buildFinalFromEvents } from '@/utils/aggregate-events'

// Requires the Bare runtime (the plugin pulls in the N-API addon at import).

type LooseHandler = (request: unknown) => AsyncGenerator<unknown, unknown, unknown>

const JSON_REPLY = '{"name": "Alice", "age": 30}'
const JSON_PIECES = ['{"name": ', '"Alice", ', '"age": 30}']
const OPENERS = ['<think>\n', '<|channel>thought\n']
const history = [{ role: 'user', content: 'Extract the person: Alice, 30.' }]
const responseFormat = { type: 'json_object' }

// Stand-in for the addon: `pieces` is what one reply streams.
function registerReplyingModel(modelId: string, pieces: string[], cacheHits: boolean[] = []) {
  registerModel(modelId, {
    model: {
      saveCache(cacheKey: string) {
        fs.mkdirSync(path.dirname(cacheKey), { recursive: true })
        fs.writeFileSync(cacheKey, 'kv-cache-bytes')
        return Promise.resolve()
      },
      run(input: unknown, opts?: { cacheKey?: string }) {
        if (opts?.cacheKey !== undefined) cacheHits.push(fs.existsSync(opts.cacheKey))
        const prompts = input as { id?: string }[]
        const ids = prompts.flatMap((prompt) => prompt.id ?? [])
        return Promise.resolve({
          ids,
          stats: {},
          iterate: async function* () {
            if (ids.length === 0) yield* pieces
            for (const chunk of pieces) for (const id of ids) yield { id, chunk }
          },
          await: () => Promise.resolve(ids.map((id) => ({ id, output: pieces.join('') }))),
          cancel: () => Promise.resolve()
        })
      }
    } as unknown as AnyModel,
    path: `/tmp/${modelId}.gguf`,
    config: {},
    modelType: ModelType.llamacppCompletion
  })
}

async function complete(request: Record<string, unknown>) {
  const handler = llmPlugin.handlers.completionStream.handler as unknown as LooseHandler
  const events: CompletionEvent[] = []
  for await (const frame of handler({ stream: true, history, ...request })) {
    events.push(...(frame as { events: CompletionEvent[] }).events)
  }
  return { events, final: buildFinalFromEvents(events, new Map()).final }
}

async function completeBatch(request: Record<string, unknown>) {
  const handler = llmPlugin.handlers.batchCompletionStream.handler as unknown as LooseHandler
  const events: { id: string; event: CompletionEvent }[] = []
  for await (const frame of handler({ stream: true, ...request })) {
    events.push(...(frame as { events: typeof events }).events)
  }
  return (id: string) =>
    buildFinalFromEvents(
      events.filter((e) => e.id === id).map((e) => e.event),
      new Map()
    ).final
}

test('completion: a JSON reply streams as content without the thinking opener', async (t) => {
  for (const opener of OPENERS) {
    for (const captureThinking of [false, true]) {
      clearRegistry()
      registerReplyingModel('json-single', [opener, ...JSON_PIECES])

      const { events, final } = await complete({
        modelId: 'json-single',
        responseFormat,
        captureThinking
      })

      t.is(final.contentText, JSON_REPLY)
      t.is(final.cacheableAssistantContent, JSON_REPLY)
      t.absent(final.thinkingText)
      t.is(final.stats?.emittedTokens, JSON_PIECES.length)
      t.ok(events.filter((e) => e.type === 'contentDelta').length > 1, 'arrives in pieces')
    }
  }
  clearRegistry()
})

test('batchCompletion: only the JSON prompt loses the thinking opener', async (t) => {
  for (const captureThinking of [false, true]) {
    clearRegistry()
    registerReplyingModel('json-batch', ['<think>\n', ...JSON_PIECES])

    const finalOf = await completeBatch({
      modelId: 'json-batch',
      captureThinking,
      prompts: [
        { id: 'text', history },
        { id: 'json', history, responseFormat }
      ]
    })

    t.is(finalOf('json').contentText, JSON_REPLY)
    t.is(finalOf('json').cacheableAssistantContent, JSON_REPLY)
    t.is(finalOf('text').raw.fullText, `<think>\n${JSON_REPLY}`)
  }
  clearRegistry()
})

test('completion: the turn after a JSON reply finds its auto cache', async (t) => {
  env['HOME'] = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-json-thinking-'))
  clearRegistry()
  const cacheHits: boolean[] = []
  registerReplyingModel('json-cache', ['<think>\n', ...JSON_PIECES], cacheHits)

  const request = { modelId: 'json-cache', kvCache: true, responseFormat }
  await complete(request)
  await complete({
    ...request,
    history: [
      ...history,
      { role: 'assistant', content: JSON_REPLY },
      { role: 'user', content: 'Now in one year.' }
    ]
  })

  t.alike(cacheHits, [false, true])
  clearRegistry()
})

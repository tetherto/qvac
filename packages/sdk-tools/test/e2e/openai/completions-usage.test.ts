import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CompletionRun, CompletionStats } from '@qvac/sdk'
import { openaiState } from '@/serve/extensions/openai/state'
import { JSON_HEADERS, collectSSE } from '../helpers/http.js'
import { createServer } from '../helpers/server.js'

function run(stats: CompletionStats): CompletionRun {
  async function* events() {
    yield { type: 'contentDelta', seq: 0, text: 'hello' }
    yield { type: 'completionStats', seq: 1, stats }
    yield { type: 'completionDone', seq: 2, stopReason: 'eos' }
  }
  return { requestId: 'usage', events: events() } as unknown as CompletionRun
}

async function server(t: Parameters<typeof createServer>[0], ...stats: CompletionStats[]) {
  const app = await createServer(t, {
    config: {
      serve: { models: { 'test-llm': { model: 'QWEN3_600M_INST_Q4', preload: false } } }
    },
    loadModelOverride: () => Promise.resolve('mock-model-id')
  })
  openaiState(app.qvac).completionOverride = () => run(stats.shift()!)
  return app
}

describe('serve: legacy completions usage', () => {
  for (const stream of [false, true]) {
    it(`includes the full prompt on a cache hit (stream=${stream})`, async (t) => {
      const app = await server(t, {
        promptTokens: 5,
        cacheTokens: 43,
        generatedTokens: 3,
        emittedTokens: 2
      })
      const res = await app.inject({
        method: 'POST',
        url: '/v1/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', prompt: 'Say hi', stream }
      })
      assert.equal(res.statusCode, 200, res.payload)
      const final = (stream ? collectSSE(res.payload).at(-2)?.data : res.json()) as {
        usage: unknown
      }
      assert.deepEqual(final.usage, { prompt_tokens: 40, completion_tokens: 2, total_tokens: 42 })
    })
  }

  it('sums each prompt without counting other concurrent requests', async (t) => {
    const app = await server(
      t,
      { promptTokens: 8, generatedTokens: 4 },
      { promptTokens: 7, cacheTokens: 100, generatedTokens: 2, avgConcurrentSeq: 2 },
      { emittedTokens: 3, cacheTokens: 90, generatedTokens: 4 }
    )
    const res = await app.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', prompt: ['one', 'two', 'three'] }
    })
    assert.equal(res.statusCode, 200, res.payload)
    assert.deepEqual(res.json().usage, {
      prompt_tokens: 15,
      completion_tokens: 9,
      total_tokens: 24
    })
  })
})

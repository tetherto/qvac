import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CompletionRun } from '@qvac/sdk'
import { createServer } from '../helpers/server.js'
import { openaiState } from '@/serve/extensions/openai/state'
import { JSON_HEADERS } from '../helpers/http.js'

const CONFIG = {
  serve: {
    models: {
      'test-llm': { model: 'QWEN3_600M_INST_Q4', preload: false, config: { ctxSize: 2048 } }
    }
  }
}

function stubRun(text: string): CompletionRun {
  async function* events(): AsyncGenerator<unknown> {
    yield { type: 'contentDelta', seq: 0, text }
    yield { type: 'completionDone', seq: 1, stopReason: 'eos' }
  }
  return {
    requestId: 'stop-request',
    events: events(),
    final: Promise.resolve(undefined),
    text: Promise.resolve(text),
    toolCalls: Promise.resolve([]),
    stats: Promise.resolve(undefined),
    tokenStream: (async function* () {})(),
    toolCallStream: (async function* () {})()
  } as unknown as CompletionRun
}

async function serverRecordingStream(t: Parameters<typeof createServer>[0]) {
  const app = await createServer(t, {
    config: CONFIG,
    loadModelOverride: () => Promise.resolve('mock-model-id')
  })
  const seen: (boolean | undefined)[] = []
  openaiState(app.qvac).completionOverride = ((params: { stream?: boolean }) => {
    seen.push(params.stream)
    return stubRun('no match here')
  }) as never
  return { app, seen }
}

// A non-streaming SDK run delivers its events only once generation ends, so a
// blocking request with `stop` must still stream from the SDK to stop early.
describe('serve: stop sequences on blocking requests', () => {
  for (const route of [
    { url: '/v1/chat/completions', body: { messages: [{ role: 'user', content: 'hi' }] } },
    { url: '/v1/completions', body: { prompt: 'hi' } }
  ]) {
    it(`${route.url} streams from the SDK only when stop is set`, { timeout: 15000 }, async (t) => {
      const { app, seen } = await serverRecordingStream(t)
      for (const stop of [['END'], undefined]) {
        const res = await app.inject({
          method: 'POST',
          url: route.url,
          headers: JSON_HEADERS,
          payload: { model: 'test-llm', ...route.body, ...(stop ? { stop } : {}) }
        })
        assert.equal(res.statusCode, 200, res.body)
        assert.equal(res.json().choices[0].finish_reason, 'stop')
      }
      assert.deepEqual(seen, [true, false])
    })
  }
})

describe('serve: stop sequences on a match', () => {
  it('cuts the text and cancels the run through the cancel seam', { timeout: 15000 }, async (t) => {
    const app = await createServer(t, {
      config: CONFIG,
      loadModelOverride: () => Promise.resolve('mock-model-id')
    })
    const cancelled: string[] = []
    const state = openaiState(app.qvac)
    state.completionOverride = (() => stubRun('keep this END drop this')) as never
    state.cancelOverride = ((opts: { requestId: string }) => {
      cancelled.push(opts.requestId)
      return Promise.resolve()
    }) as never
    const res = await app.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', prompt: 'hi', stop: 'END' }
    })
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.json().choices[0].text, 'keep this ')
    assert.equal(res.json().choices[0].finish_reason, 'stop')
    assert.deepEqual(cancelled, ['stop-request'])
  })
})

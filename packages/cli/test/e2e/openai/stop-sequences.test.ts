import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CompletionRun } from '@qvac/sdk'
import { createServer } from '../helpers/server.js'
import { openaiState } from '@/serve/extensions/openai/state'
import { JSON_HEADERS, collectSSE } from '../helpers/http.js'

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

    it(`${route.url} rejects more than 4 stop strings`, { timeout: 15000 }, async (t) => {
      const { app, seen } = await serverRecordingStream(t)
      const res = await app.inject({
        method: 'POST',
        url: route.url,
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', ...route.body, stop: ['a', 'b', 'c', 'd', 'e'] }
      })
      assert.equal(res.statusCode, 400, res.body)
      assert.deepEqual(res.json().error, {
        message: 'stop: Expected a string or an array of up to 4 strings.',
        type: 'invalid_request_error',
        code: 'invalid_request'
      })
      assert.deepEqual(seen, [])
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

function stubRound(text: string, toolCalls: unknown[] = []): CompletionRun {
  async function* events(): AsyncGenerator<unknown> {
    let seq = 0
    yield { type: 'contentDelta', seq: seq++, text }
    for (const call of toolCalls) yield { type: 'toolCall', seq: seq++, call }
    yield { type: 'completionDone', seq: seq++, stopReason: 'eos' }
  }
  return {
    requestId: `round-${text}`,
    events: events(),
    final: Promise.resolve(undefined)
  } as unknown as CompletionRun
}

describe('serve: stop sequences on a streamed chat', () => {
  const TOOL = {
    type: 'function',
    function: { name: 'weather', parameters: { type: 'object', properties: {} } },
    defer_loading: true
  }

  async function streamChat(
    t: Parameters<typeof createServer>[0],
    rounds: CompletionRun[],
    extra: Record<string, unknown>
  ) {
    const app = await createServer(t, {
      config: {
        serve: {
          models: {
            'test-llm': {
              model: 'QWEN3_600M_INST_Q4',
              preload: false,
              config: { ctxSize: 2048, tools: true }
            }
          }
        }
      },
      loadModelOverride: () => Promise.resolve('mock-model-id')
    })
    const cancelled: string[] = []
    const state = openaiState(app.qvac)
    let round = 0
    state.completionOverride = (() => rounds[round++]!) as never
    state.cancelOverride = ((opts: { requestId: string }) => {
      cancelled.push(opts.requestId)
      return Promise.resolve()
    }) as never
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: JSON_HEADERS,
      payload: {
        model: 'test-llm',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
        ...extra
      }
    })
    assert.equal(res.statusCode, 200, res.payload)
    const chunks = collectSSE(res.payload)
      .map((e) => e.data)
      .filter((d): d is { choices: Array<Record<string, unknown>> } => typeof d === 'object')
      .flatMap((d) => d.choices ?? [])
    const content = chunks
      .map((c) => (c['delta'] as { content?: string } | undefined)?.content ?? '')
      .join('')
    const finish = chunks.map((c) => c['finish_reason']).filter(Boolean)
    return { content, finish, cancelled, rounds: round }
  }

  it('emits a held-back tail that never completed a match', { timeout: 15000 }, async (t) => {
    const r = await streamChat(t, [stubRound('keep EN')], { stop: 'END' })
    assert.equal(r.content, 'keep EN')
    assert.deepEqual(r.finish, ['stop'])
    assert.deepEqual(r.cancelled, [])
  })

  it('matches a stop string split across tool_search rounds', { timeout: 15000 }, async (t) => {
    const r = await streamChat(
      t,
      [
        stubRound('a EN', [{ id: 'c1', name: 'tool_search', arguments: { query: 'weather' } }]),
        stubRound('D b')
      ],
      { stop: 'END', tools: [TOOL] }
    )
    assert.equal(r.rounds, 2)
    assert.equal(r.content, 'a ')
    assert.deepEqual(r.finish, ['stop'])
    assert.deepEqual(r.cancelled, ['round-D b'])
  })

  it('carries an unmatched tail into the next round', { timeout: 15000 }, async (t) => {
    const r = await streamChat(
      t,
      [
        stubRound('a EN', [{ id: 'c1', name: 'tool_search', arguments: { query: 'weather' } }]),
        stubRound('X b')
      ],
      { stop: 'END', tools: [TOOL] }
    )
    assert.equal(r.content, 'a ENX b')
    assert.deepEqual(r.finish, ['stop'])
    assert.deepEqual(r.cancelled, [])
  })
})

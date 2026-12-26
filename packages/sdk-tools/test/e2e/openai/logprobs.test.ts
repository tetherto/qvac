import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { CompletionRun } from '@qvac/sdk'
import { createServer } from '../helpers/server.js'
import { openaiState } from '@/serve/extensions/openai/state'
import { JSON_HEADERS, assertStatusAndError, collectSSE } from '../helpers/http.js'

const CONFIG = {
  serve: {
    models: {
      'test-llm': {
        model: 'QWEN3_600M_INST_Q4',
        preload: false,
        config: { ctxSize: 2048 }
      }
    }
  }
}

function server(t: Parameters<typeof createServer>[0]) {
  return createServer(t, {
    config: CONFIG,
    loadModelOverride: () => Promise.resolve('mock-model-id')
  })
}

const top = (text: string, logprob: number) => ({ id: text.length, text, logprob })

// A reasoning delta, then two content deltas carrying their tokens' scores.
function scoredRun(): CompletionRun {
  async function* events(): AsyncGenerator<unknown> {
    let seq = 0
    const scored = (text: string, logprob: number) => ({
      type: 'contentDelta',
      seq: seq++,
      text,
      logprobs: [
        { ...top(text, logprob), topLogprobs: [top(text, logprob), top('x', -3), top('yz', -4)] }
      ]
    })
    yield { type: 'thinkingDelta', seq: seq++, text: 'hm' }
    yield scored('Hi', -0.5)
    yield scored('!', -0.25)
    yield { type: 'completionStats', seq: seq++, stats: { emittedTokens: 2 } }
    yield { type: 'completionDone', seq: seq++, stopReason: 'eos' }
  }
  return {
    requestId: 'logprobs-request',
    events: events(),
    final: Promise.resolve(undefined),
    text: Promise.resolve('Hi!'),
    toolCalls: Promise.resolve([]),
    stats: Promise.resolve(undefined),
    tokenStream: (async function* () {})(),
    toolCallStream: (async function* () {})()
  } as unknown as CompletionRun
}

interface SeenRequest {
  generationParams?: { topLogprobs?: number }
}

async function serveScored(t: Parameters<typeof createServer>[0], seen: SeenRequest[]) {
  const app = await server(t)
  await app.ready()
  openaiState(app.qvac).completionOverride = (params) => {
    seen.push(params as SeenRequest)
    return scoredRun()
  }
  return app
}

const MESSAGES = [{ role: 'user', content: 'Say hi' }]

interface ChunkChoice {
  delta: { content?: string }
  logprobs?: { content: { token: string }[] }
}

describe('serve: logprobs', () => {
  it(
    'chat: logprobs and top_logprobs fill choices[].logprobs.content',
    { timeout: 15000 },
    async (t) => {
      const seen: SeenRequest[] = []
      const app = await serveScored(t, seen)
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', messages: MESSAGES, logprobs: true, top_logprobs: 2 }
      })

      assert.equal(res.statusCode, 200, res.payload)
      assert.equal(seen[0]?.generationParams?.topLogprobs, 2)
      assert.deepEqual(res.json().choices[0].logprobs, {
        content: [
          {
            token: 'Hi',
            logprob: -0.5,
            bytes: [72, 105],
            top_logprobs: [
              { token: 'Hi', logprob: -0.5, bytes: [72, 105] },
              { token: 'x', logprob: -3, bytes: [120] }
            ]
          },
          {
            token: '!',
            logprob: -0.25,
            bytes: [33],
            top_logprobs: [
              { token: '!', logprob: -0.25, bytes: [33] },
              { token: 'x', logprob: -3, bytes: [120] }
            ]
          }
        ],
        refusal: null
      })
    }
  )

  it(
    'chat: logprobs alone asks the SDK for one and reports none',
    { timeout: 15000 },
    async (t) => {
      const seen: SeenRequest[] = []
      const app = await serveScored(t, seen)
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', messages: MESSAGES, logprobs: true }
      })

      assert.equal(res.statusCode, 200, res.payload)
      assert.equal(seen[0]?.generationParams?.topLogprobs, 1)
      const content = res.json().choices[0].logprobs.content
      assert.deepEqual(
        content.map((entry: { top_logprobs: unknown[] }) => entry.top_logprobs),
        [[], []]
      )
    }
  )

  it(
    'chat: no logprobs requested leaves the SDK request and response alone',
    { timeout: 15000 },
    async (t) => {
      const seen: SeenRequest[] = []
      const app = await serveScored(t, seen)
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', messages: MESSAGES }
      })

      assert.equal(res.statusCode, 200, res.payload)
      assert.equal(seen[0]?.generationParams?.topLogprobs, undefined)
      assert.equal('logprobs' in res.json().choices[0], false)
    }
  )

  it('chat: a stop string drops the scores of the text it cuts', { timeout: 15000 }, async (t) => {
    const app = await serveScored(t, [])
    openaiState(app.qvac).cancelOverride = (() => Promise.resolve()) as never
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', messages: MESSAGES, logprobs: true, stop: '!' }
    })

    assert.equal(res.statusCode, 200, res.payload)
    assert.equal(res.json().choices[0].message.content, 'Hi')
    assert.deepEqual(
      res.json().choices[0].logprobs.content.map((entry: { token: string }) => entry.token),
      ['Hi']
    )
  })

  it(
    'chat: a streamed tail held for a stop string keeps its scores',
    { timeout: 15000 },
    async (t) => {
      const app = await serveScored(t, [])
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', messages: MESSAGES, stream: true, logprobs: true, stop: '!?' }
      })

      assert.equal(res.statusCode, 200, res.payload)
      const scored = collectSSE(res.payload)
        .map((event) => event.data)
        .filter((data) => data !== '[DONE]')
        .map((data) => (data as { choices: ChunkChoice[] }).choices[0]!)
        .filter((choice) => choice.delta.content)
        .map((choice) => [choice.delta.content, choice.logprobs?.content.map((e) => e.token)])
      assert.deepEqual(scored, [
        ['Hi', ['Hi']],
        ['!', ['!']]
      ])
    }
  )

  it(
    'chat: top_logprobs without logprobs returns 400 invalid_logprobs',
    { timeout: 15000 },
    async (t) => {
      const app = await serveScored(t, [])
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', messages: MESSAGES, top_logprobs: 2 }
      })
      assertStatusAndError(res, 400, 'invalid_logprobs')
    }
  )

  it('chat: top_logprobs above 20 returns 400 invalid_logprobs', { timeout: 15000 }, async (t) => {
    const app = await serveScored(t, [])
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', messages: MESSAGES, logprobs: true, top_logprobs: 21 }
    })
    assertStatusAndError(res, 400, 'invalid_logprobs')
  })

  it(
    'completions: logprobs above 5 returns 400 invalid_logprobs',
    { timeout: 15000 },
    async (t) => {
      const app = await serveScored(t, [])
      const res = await app.inject({
        method: 'POST',
        url: '/v1/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', prompt: 'Say hi', logprobs: 6 }
      })
      assertStatusAndError(res, 400, 'invalid_logprobs')
    }
  )

  for (const [url, body] of [
    ['/v1/chat/completions', { messages: MESSAGES, logprobs: true }],
    ['/v1/completions', { prompt: 'Say hi', logprobs: 1 }]
  ] as const) {
    it(
      `${url}: the add-on refusing scores returns 400 invalid_logprobs with its reason`,
      { timeout: 15000 },
      async (t) => {
        const message = 'generationParams.top_logprobs is not supported with speculative decoding'
        const app = await server(t)
        await app.ready()
        openaiState(app.qvac).completionOverride = () => {
          throw Object.assign(new Error(message), { name: 'RPCError' })
        }
        const res = await app.inject({
          method: 'POST',
          url,
          headers: JSON_HEADERS,
          payload: { model: 'test-llm', ...body }
        })
        assertStatusAndError(res, 400, 'invalid_logprobs')
        assert.equal((res.json() as { error: { message: string } }).error.message, message)
      }
    )
  }

  it(
    'chat: streaming carries the logprobs of each delta on its chunk',
    { timeout: 15000 },
    async (t) => {
      const app = await serveScored(t, [])
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: JSON_HEADERS,
        payload: { model: 'test-llm', messages: MESSAGES, stream: true, logprobs: true }
      })

      assert.equal(res.statusCode, 200, res.payload)
      const contentChunks = collectSSE(res.payload)
        .map((event) => event.data)
        .filter(
          (data): data is { choices: { delta: { content?: string }; logprobs?: unknown }[] } =>
            data !== '[DONE]' &&
            Boolean(
              (data as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta
                ?.content
            )
        )
      assert.deepEqual(
        contentChunks.map((chunk) => chunk.choices[0]!.logprobs),
        [
          {
            content: [{ token: 'Hi', logprob: -0.5, bytes: [72, 105], top_logprobs: [] }],
            refusal: null
          },
          {
            content: [{ token: '!', logprob: -0.25, bytes: [33], top_logprobs: [] }],
            refusal: null
          }
        ]
      )
    }
  )

  it('completions: logprobs n fills the legacy logprobs object', { timeout: 15000 }, async (t) => {
    const seen: SeenRequest[] = []
    const app = await serveScored(t, seen)
    const res = await app.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', prompt: 'Say hi', logprobs: 1 }
    })

    assert.equal(res.statusCode, 200, res.payload)
    assert.equal(seen[0]?.generationParams?.topLogprobs, 1)
    assert.deepEqual(res.json().choices[0].logprobs, {
      tokens: ['Hi', '!'],
      token_logprobs: [-0.5, -0.25],
      top_logprobs: [{ Hi: -0.5 }, { '!': -0.25 }],
      text_offset: [0, 2]
    })
  })

  it('completions: streaming offsets continue across chunks', { timeout: 15000 }, async (t) => {
    const app = await serveScored(t, [])
    const res = await app.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', prompt: 'Say hi', stream: true, logprobs: 0 }
    })

    assert.equal(res.statusCode, 200, res.payload)
    const offsets = collectSSE(res.payload)
      .map((event) => event.data)
      .filter((data) => data !== '[DONE]')
      .map(
        (data) =>
          (data as { choices: { logprobs: { text_offset: number[] } | null }[] }).choices[0]!
            .logprobs
      )
      .filter((logprobs) => logprobs !== null)
      .map((logprobs) => logprobs.text_offset)
    assert.deepEqual(offsets, [[0], [2]])
  })

  it('completions: no logprobs keeps logprobs null', { timeout: 15000 }, async (t) => {
    const app = await serveScored(t, [])
    const res = await app.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: JSON_HEADERS,
      payload: { model: 'test-llm', prompt: 'Say hi' }
    })
    assert.equal(res.statusCode, 200, res.payload)
    assert.equal(res.json().choices[0].logprobs, null)
  })
})

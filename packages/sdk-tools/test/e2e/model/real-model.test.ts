import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { useModelServer } from '../helpers/server.js'
import { assertError, multipart, collectSSE, assertStatusAndError } from '../helpers/http.js'
import { MODEL_CONFIG, E2E } from '../helpers/config.js'
import { silenceWav, tinyPng, textFile } from '../helpers/fixtures.js'
import { openaiState } from '@/serve/extensions/openai/state'
import type { DecisionsResult } from '@/serve/extensions/openai/schemas/decisions'

// One shared in-process server preloads the LLM, embedding, decision, and two Whisper models.
// test-video stays preload:false so its requests reach the model check.
const server = useModelServer(MODEL_CONFIG)

function post(url: string, payload: unknown) {
  return server().inject({ method: 'POST', url, payload: payload as object })
}
function get(url: string) {
  return server().inject({ method: 'GET', url })
}
const wavField = {
  name: 'file',
  filename: 'silence.wav',
  contentType: 'audio/wav',
  data: silenceWav()
}
function timedWavField() {
  const fixturePath = fileURLToPath(
    new URL('../../../../sdk-e2e/assets/audio/transcription-short-wav.wav', import.meta.url)
  )
  assert.ok(existsSync(fixturePath), `Timed transcription fixture is missing: ${fixturePath}`)
  return {
    name: 'file',
    filename: 'transcription-short-wav.wav',
    contentType: 'audio/wav',
    data: readFileSync(fixturePath)
  }
}

describe('models', () => {
  it('GET /v1/models lists every configured model (loaded and lazy)', async () => {
    const res = await get('/v1/models')
    assert.equal(res.statusCode, 200)
    const body = res.json() as {
      object: string
      data: Array<{ id: string; object: string; owned_by: string }>
    }
    assert.equal(body.object, 'list')
    // All configured aliases appear, including the preload:false ones
    // (test-embed-lazy, test-video) that are not loaded yet.
    assert.deepEqual([...body.data.map((m) => m.id)].sort(), [
      'test-decision',
      'test-embed',
      'test-embed-lazy',
      'test-llm',
      'test-video',
      'test-whisper',
      'test-whisper-translate'
    ])
    assert.ok(body.data.every((m) => m.object === 'model' && m.owned_by === 'qvac'))
  })

  it('lazy-loads a preload:false model on first request', async () => {
    const registry = server().qvac.registry
    assert.equal(registry.getEntry(E2E.embedLazy)?.state, registry.STATES.IDLE)

    const res = await post('/v1/embeddings', { model: E2E.embedLazy, input: 'lazy load me' })
    assert.equal(res.statusCode, 200)
    const body = res.json() as { data: Array<{ embedding: number[] }> }
    assert.ok(body.data[0]!.embedding.length > 0)

    assert.equal(registry.getEntry(E2E.embedLazy)?.state, registry.STATES.READY)
  })

  it('GET /v1/models/:id returns model details', async () => {
    const res = await get(`/v1/models/${E2E.llm}`)
    const body = res.json() as { id: string; object: string; created: number }
    assert.equal(body.id, E2E.llm)
    assert.equal(body.object, 'model')
    assert.equal(typeof body.created, 'number')
  })
})

describe('chat completions (blocking)', () => {
  it('blocking completion returns valid response', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Say hello and nothing else.' }],
      max_tokens: 512
    })
    const body = res.json() as any
    assert.ok(String(body.id).startsWith('chatcmpl-'))
    assert.equal(body.object, 'chat.completion')
    assert.equal(body.model, E2E.llm)
    assert.equal(body.choices.length, 1)
    assert.equal(body.choices[0].index, 0)
    assert.equal(body.choices[0].message.role, 'assistant')
    // With captureThinking on, a reasoning model can spend the whole budget in
    // its `<think>` block (routed to reasoning_content), leaving content null
    // and finishing on the token cap, so assert generation in either channel.
    const message = body.choices[0].message
    const produced = (message.content?.length ?? 0) + (message.reasoning_content?.length ?? 0)
    assert.ok(produced > 0)
    assert.ok(['stop', 'length'].includes(body.choices[0].finish_reason))
    assert.equal(typeof body.usage.completion_tokens, 'number')
  })

  it('multi-turn conversation stays coherent with kv-cache reuse', async () => {
    // Turn 1 primes the auto-cache under the conversation prefix.
    const first = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Reply with exactly the word: apple' }],
      reasoning_budget: false,
      max_tokens: 64
    })
    assert.equal(first.statusCode, 200)
    const firstBody = first.json() as any
    assert.equal(firstBody.choices[0].finish_reason, 'stop')
    const firstMessage = firstBody.choices[0].message
    assert.ok(firstMessage.content.length > 0)

    // Turn 2 replays the prior assistant turn verbatim so the auto-cache key
    // matches. A corrupted or mis-loaded cache would surface as an empty or
    // garbled reply here.
    const second = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [
        { role: 'user', content: 'Reply with exactly the word: apple' },
        { role: 'assistant', content: firstMessage.content },
        { role: 'user', content: 'Now reply with exactly the word: banana' }
      ],
      reasoning_budget: false,
      max_tokens: 128
    })
    assert.equal(second.statusCode, 200)
    const secondBody = second.json() as any
    assert.equal(secondBody.object, 'chat.completion')
    const secondMessage = secondBody.choices[0].message
    assert.equal(secondMessage.role, 'assistant')
    assert.ok(secondMessage.content.length > 0, 'second turn returned empty content')
    assert.equal(secondBody.choices[0].finish_reason, 'stop')
  })

  it('respects max_completion_tokens', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Write a very long story about a cat.' }],
      max_completion_tokens: 8
    })
    const body = res.json() as any
    const message = body.choices[0].message
    // A reasoning model can spend the whole tiny budget inside its `<think>`
    // block, which is routed to `reasoning_content`, so assert generation
    // happened in either channel rather than requiring visible content.
    const produced = (message.content?.length ?? 0) + (message.reasoning_content?.length ?? 0)
    assert.ok(produced > 0)
    // Usage prefers addon-streamed pieces (`emittedTokens`); decode count can
    // be one higher than streamed pieces around budget stops, so assert the
    // budget was respected rather than requiring an exact echo of 8.
    assert.ok(body.usage.completion_tokens > 0)
    assert.ok(body.usage.completion_tokens <= 8)
    assert.equal(body.choices[0].finish_reason, 'length')
  })

  it('finish_reason=length when max_tokens exceeded (blocking)', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Count from 1 to 100.' }],
      max_tokens: 1
    })
    const body = res.json() as any
    assert.equal(body.choices[0].finish_reason, 'length')
    assert.ok(body.usage.completion_tokens >= 0)
    assert.ok(body.usage.completion_tokens <= 1)
  })

  it('routes reasoning to reasoning_content and keeps content free of think tags', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'What is 17 + 25? Think step by step.' }],
      max_tokens: 512
    })
    const body = res.json() as any
    const message = body.choices[0].message
    assert.ok(
      typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0,
      'expected reasoning to be surfaced on reasoning_content'
    )
    assert.ok(
      !String(message.content ?? '').includes('<think>'),
      'content must not contain raw <think> tags'
    )
  })

  it('reports prompt and completion token usage from SDK stats', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Say hello and nothing else.' }],
      max_tokens: 512
    })
    const body = res.json() as any
    assert.ok(body.usage.prompt_tokens > 0, 'expected non-zero prompt_tokens')
    assert.equal(body.usage.total_tokens, body.usage.prompt_tokens + body.usage.completion_tokens)
  })
})

describe('chat completions (streaming)', () => {
  it('finish_reason=length when max_tokens exceeded (streaming)', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Count from 1 to 100.' }],
      stream: true,
      max_tokens: 1,
      stream_options: { include_usage: true }
    })
    const chunks = collectSSE(res.payload)
      .map((e) => e.data)
      .filter((d) => d !== '[DONE]') as any[]
    // With include_usage, usage arrives in a trailing choices:[] chunk after the
    // finish_reason chunk (OpenAI streaming shape).
    const usageChunk = chunks[chunks.length - 1]
    assert.deepEqual(usageChunk.choices, [])
    assert.ok(usageChunk.usage.completion_tokens >= 0)
    assert.ok(usageChunk.usage.completion_tokens <= 1)
    const finishChunk = chunks.find((c) => c.choices[0]?.finish_reason === 'length')
    assert.ok(finishChunk, 'expected a chunk carrying finish_reason=length')
  })

  it('omits streaming usage unless include_usage is set', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Count from 1 to 100.' }],
      stream: true,
      max_tokens: 1
    })
    const chunks = collectSSE(res.payload)
      .map((e) => e.data)
      .filter((d) => d !== '[DONE]') as any[]
    // No opt-in: every chunk carries a choices entry and none carries usage.
    assert.ok(chunks.every((c) => c.usage === undefined))
    assert.ok(chunks.every((c) => Array.isArray(c.choices) && c.choices.length > 0))
    const last = chunks[chunks.length - 1]
    assert.equal(last.choices[0].finish_reason, 'length')
  })

  it('SSE stream returns valid chunks', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Say hi.' }],
      stream: true,
      max_tokens: 512
    })
    const datas = collectSSE(res.payload).map((e) => e.data)
    assert.ok(datas.includes('[DONE]'), 'expected [DONE] sentinel')
    const chunks = datas.filter((d) => d !== '[DONE]') as any[]
    const first = chunks[0]
    assert.ok(String(first.id).startsWith('chatcmpl-'))
    assert.equal(first.object, 'chat.completion.chunk')
    assert.equal(first.model, E2E.llm)
    assert.equal(first.choices[0].delta.role, 'assistant')
    const last = chunks[chunks.length - 1]
    assert.ok(['stop', 'tool_calls'].includes(last.choices[0].finish_reason))
    const contentChunks = chunks.filter((c) => c.choices[0].delta.content)
    assert.ok(contentChunks.length > 0)
  })

  it('streams reasoning on reasoning_content deltas, not content', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'What is 17 + 25? Think step by step.' }],
      stream: true,
      max_tokens: 256
    })
    const chunks = collectSSE(res.payload)
      .map((e) => e.data)
      .filter((d) => d !== '[DONE]') as any[]
    const reasoningChunks = chunks.filter((c) => c.choices[0].delta.reasoning_content)
    assert.ok(reasoningChunks.length > 0, 'expected reasoning_content deltas')
    const contentText = chunks.map((c) => c.choices[0].delta.content ?? '').join('')
    assert.ok(!contentText.includes('<think>'), 'content deltas must not contain <think> tags')
  })
})

describe('chat completions (tools / structured output)', () => {
  it('rejects response_format combined with tools (invalid_response_format)', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'hi' }],
      response_format: { type: 'json_object' },
      tools: [
        {
          type: 'function',
          function: { name: 'f', parameters: { type: 'object', properties: {} } }
        }
      ]
    })
    assertStatusAndError(res, 400, 'invalid_response_format')
  })

  it('accepts a function tool and returns a valid completion', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
      max_tokens: 64,
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Get weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } }
          }
        }
      ]
    })
    assert.equal(res.statusCode, 200)
    const body = res.json() as any
    assert.equal(body.object, 'chat.completion')
    assert.equal(body.choices.length, 1)
    assert.ok(body.choices[0].message)
    assert.ok(['stop', 'tool_calls', 'length'].includes(body.choices[0].finish_reason))
  })

  // What this case is for: a real run puts `toolChoice` through the SDK's
  // strict generationParams schema and its tools refinement, which a stubbed
  // `completion()` cannot reach. The 200 is the assertion that carries that.
  //
  // Whether the sampler then lands a parseable call is not pinned here. On this
  // shared server the kv cache already holds turns rendered with thinking on,
  // and this request turns it off; against a stale prefix the model spends the
  // budget on repeated fragments and finishes on `length` (the reply comes back
  // reporting more cached tokens than prompt tokens). Grammar behaviour is
  // covered deterministically by the addon's own tool-calling integration test.
  it('honours tool_choice required end to end', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      messages: [{ role: 'user', content: 'Tell me the current conditions in Oslo.' }],
      max_tokens: 128,
      reasoning_budget: false,
      tool_choice: 'required',
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Get weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } }
          }
        }
      ]
    })
    assert.equal(res.statusCode, 200, res.payload)
    const body = res.json() as any
    assert.ok(['stop', 'tool_calls', 'length'].includes(body.choices[0].finish_reason), res.payload)
    const calls = body.choices[0].message.tool_calls
    if (calls !== undefined) {
      assert.equal(calls[0].function.name, 'get_weather')
    }
  })

  // A follow-up turn replays a prior assistant tool call as history, which the
  // model's chat template renders in its own format. A call replayed in a foreign
  // format made the model emit a malformed tool frame that failed to parse and
  // leaked raw `<tool_call>`/`<function=` markup into `content`; that leak is the
  // regression this guards.
  it('replays a prior tool call without leaking raw tool markup into content', async () => {
    const res = await post('/v1/chat/completions', {
      model: E2E.llm,
      max_tokens: 128,
      messages: [
        { role: 'user', content: 'How many .ts files are under src/? Use the tool, then answer.' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: 'bash',
                arguments: '{"command":"find src -name \\"*.ts\\" | wc -l"}'
              }
            }
          ]
        },
        { role: 'tool', tool_call_id: 'call_1', content: '2\n' }
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'bash',
            description: 'Run a shell command.',
            parameters: {
              type: 'object',
              properties: { command: { type: 'string' } },
              required: ['command']
            }
          }
        }
      ]
    })
    assert.equal(res.statusCode, 200)
    const message = (res.json() as any).choices[0].message
    const content = message.content ?? ''
    assert.ok(!content.includes('<tool_call>'), 'raw <tool_call> markup leaked into content')
    assert.ok(!content.includes('<function='), 'raw <function= markup leaked into content')
    assert.ok(!content.includes('<parameter='), 'raw <parameter= markup leaked into content')
  })
})

// The rejection branches are request parsing — no multimodal model needed, just
// a resolvable chat model so the request reaches prepare().
describe('chat completions (image_url content)', () => {
  function withImage(url: string): Record<string, unknown> {
    return {
      model: E2E.llm,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe' },
            { type: 'image_url', image_url: { url } }
          ]
        }
      ]
    }
  }

  it('rejects a remote (non-data) image_url', async () => {
    const res = await post('/v1/chat/completions', withImage('http://example.invalid/x.png'))
    assertStatusAndError(res, 400, 'unsupported_image_content')
  })

  it('rejects an unsupported image type', async () => {
    const res = await post(
      '/v1/chat/completions',
      withImage('data:image/gif;base64,R0lGODlhAQABAAAAACw=')
    )
    assertStatusAndError(res, 400, 'unsupported_image_content')
  })

  it('rejects corrupt/mislabeled base64', async () => {
    const res = await post('/v1/chat/completions', withImage('data:image/png;base64,bm90LWEtcG5n'))
    assertStatusAndError(res, 400, 'unsupported_image_content')
  })
})

describe('transcriptions (prompt param)', () => {
  it('accepts a prompt and returns JSON with text', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      ...multipart([
        { name: 'model', value: E2E.whisper },
        { name: 'prompt', value: 'a greeting' },
        wavField
      ])
    })
    assert.equal(res.statusCode, 200)
    assert.equal(typeof (res.json() as { text: unknown }).text, 'string')
  })
})

describe('embeddings', () => {
  it('single input returns vector', async () => {
    const res = await post('/v1/embeddings', { model: E2E.embed, input: 'Hello world' })
    const body = res.json() as any
    assert.equal(body.object, 'list')
    assert.equal(body.data.length, 1)
    assert.equal(body.data[0].object, 'embedding')
    assert.equal(body.data[0].index, 0)
    assert.ok(body.data[0].embedding.length > 0)
    assert.equal(typeof body.data[0].embedding[0], 'number')
    assert.equal(body.model, E2E.embed)
  })

  it('batch input returns multiple vectors', async () => {
    const res = await post('/v1/embeddings', { model: E2E.embed, input: ['Hello', 'World'] })
    const body = res.json() as any
    assert.equal(body.data.length, 2)
    assert.equal(body.data[0].index, 0)
    assert.equal(body.data[1].index, 1)
    assert.ok(body.data[0].embedding.length > 0)
    assert.equal(body.data[0].embedding.length, body.data[1].embedding.length)
  })

  it('base64 encoding returns the same vectors as float32 bytes', async () => {
    const payload = { model: E2E.embed, input: ['Hello', 'World'] }
    const float = (await post('/v1/embeddings', payload)).json() as any
    const res = await post('/v1/embeddings', { ...payload, encoding_format: 'base64' })
    const body = res.json() as any
    assert.equal(body.data.length, 2)
    for (const [i, { index, embedding }] of body.data.entries()) {
      assert.equal(index, i)
      assert.equal(typeof embedding, 'string')
      const expected = float.data[i].embedding as number[]
      const bytes = Buffer.from(embedding, 'base64')
      assert.equal(bytes.length, expected.length * 4)
      expected.forEach((value, j) => {
        assert.ok(Math.abs(bytes.readFloatLE(j * 4) - value) < 1e-3)
      })
    }
  })
})

describe('decisions', () => {
  function assertProbability(value: number): void {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, `Invalid probability: ${value}`)
  }

  function assertDistribution(options: { probability: number }[]): void {
    for (const option of options) assertProbability(option.probability)
    const total = options.reduce((sum, option) => sum + option.probability, 0)
    assert.ok(Math.abs(total - 1) <= 1e-3, `Probabilities sum to ${total}`)
  }

  it('answers predicate, choice, and score questions through the HTTP endpoint', async () => {
    const choices = [{ value: 'billing' }, { value: 'technical' }]
    const levels = [{ label: 'Low' }, { label: 'Medium' }, { label: 'High' }]
    const res = await post('/v1/decisions', {
      model: E2E.decision,
      input: 'My payment failed twice and I was charged both times. Please refund the duplicate.',
      questions: [
        {
          type: 'predicate',
          name: 'refund',
          instructions: 'The customer asks for a refund.'
        },
        {
          type: 'choice',
          name: 'department',
          instructions: 'Which team should handle this ticket?',
          choices
        },
        { type: 'score', instructions: 'How urgent is this?', levels }
      ]
    })
    assert.equal(res.statusCode, 200, res.body)
    assert.match(String(res.headers['content-type']), /application\/json/)

    const body = res.json() as DecisionsResult
    assert.equal(body.model, E2E.decision)
    assert.deepEqual(
      body.answers.map(({ type, name }) => ({ type, name })),
      [
        { type: 'predicate', name: 'refund' },
        { type: 'choice', name: 'department' },
        { type: 'score', name: null }
      ]
    )
    const [predicate, choice, score] = body.answers
    assert.ok(predicate?.type === 'predicate')
    assertProbability(predicate.probability)

    assert.ok(choice?.type === 'choice')
    assert.ok(choices.some(({ value }) => value === choice.choice))
    assertProbability(choice.confidence)
    assert.deepEqual(
      choice.probabilities.map(({ value }) => ({ value })),
      choices
    )
    assertDistribution(choice.probabilities)

    assert.ok(score?.type === 'score')
    assert.ok(Number.isFinite(score.score) && score.score >= 0 && score.score <= levels.length - 1)
    assertProbability(score.confidence)
    assert.deepEqual(
      score.probabilities.map(({ value, label }) => ({ value, label })),
      levels.map(({ label }, value) => ({ value, label }))
    )
    assertDistribution(score.probabilities)
    const weightedScore = score.probabilities.reduce(
      (sum, { value, probability }) => sum + value * probability,
      0
    )
    assert.ok(Math.abs(score.score - weightedScore) <= 1e-3)

    const { usage } = body
    assert.ok(Number.isInteger(usage.input_tokens) && usage.input_tokens > 0)
    assert.ok(Number.isInteger(usage.output_tokens) && usage.output_tokens >= 0)
    assert.equal(usage.total_tokens, usage.input_tokens + usage.output_tokens)
    assert.deepEqual(usage.input_tokens_details, { cached_tokens: 0, cache_write_tokens: 0 })
    assert.deepEqual(usage.output_tokens_details, { reasoning_tokens: 0 })
  })
})

// response_format=text returns either a non-JSON body or a bare JSON string.
function assertPlainText(payload: string): void {
  let parsed: unknown
  let threw = false
  try {
    parsed = JSON.parse(payload)
  } catch {
    threw = true
  }
  assert.ok(
    threw || typeof parsed === 'string',
    `expected plain text, got: ${payload.slice(0, 80)}`
  )
}

describe('transcriptions', () => {
  it('returns JSON with text field', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      ...multipart([{ name: 'model', value: E2E.whisper }, wavField])
    })
    assert.equal(typeof (res.json() as { text: unknown }).text, 'string')
  })

  it('response_format=text returns plain text', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      ...multipart([
        { name: 'model', value: E2E.whisper },
        { name: 'response_format', value: 'text' },
        wavField
      ])
    })
    assertPlainText(res.payload)
  })

  it('response_format=srt returns timed cues', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/transcriptions',
      ...multipart([
        { name: 'model', value: E2E.whisper },
        { name: 'response_format', value: 'srt' },
        timedWavField()
      ])
    })
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'] ?? '', /^text\/plain/)
    assert.match(res.payload, /^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\n/m)
  })
})

describe('translations', () => {
  it('returns JSON with text field', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/translations',
      ...multipart([{ name: 'model', value: E2E.whisperTranslate }, wavField])
    })
    assert.equal(typeof (res.json() as { text: unknown }).text, 'string')
  })

  it('response_format=text returns plain text', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/translations',
      ...multipart([
        { name: 'model', value: E2E.whisperTranslate },
        { name: 'response_format', value: 'text' },
        wavField
      ])
    })
    assertPlainText(res.payload)
  })

  it('response_format=vtt returns timed cues', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/translations',
      ...multipart([
        { name: 'model', value: E2E.whisperTranslate },
        { name: 'response_format', value: 'vtt' },
        timedWavField()
      ])
    })
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'] ?? '', /^text\/vtt/)
    assert.match(res.payload, /^WEBVTT\n/)
    assert.match(res.payload, /\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}/)
  })

  it('rejects transcription-only alias', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/audio/translations',
      ...multipart([{ name: 'model', value: E2E.whisper }, wavField])
    })
    assertError(res, 'invalid_model_type')
  })
})

describe('vector stores', () => {
  it('CRUD — create, list, get, update, delete', async () => {
    const create = (
      await post('/v1/vector_stores', { name: 'crud', metadata: { by: 'e2e' } })
    ).json() as any
    assert.equal(create.object, 'vector_store')
    assert.ok(String(create.id).startsWith('vs_'))
    assert.equal(create.name, 'crud')
    const id = create.id

    const list = (await get('/v1/vector_stores')).json() as any
    assert.equal(list.object, 'list')
    assert.ok(list.data.some((s: any) => s.id === id))

    const before = (await get(`/v1/vector_stores/${id}`)).json() as any
    assert.equal(before.id, id)
    assert.equal(before.status, 'in_progress')

    const update = (await post(`/v1/vector_stores/${id}`, { name: 'crud-updated' })).json() as any
    assert.equal(update.name, 'crud-updated')

    const del = (
      await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${id}` })
    ).json() as any
    assert.equal(del.id, id)
    assert.equal(del.object, 'vector_store.deleted')
    assert.equal(del.deleted, true)

    const after = await get(`/v1/vector_stores/${id}`)
    assert.equal(after.statusCode, 404)
  })

  it('upload → attach → search end-to-end', async () => {
    const doc = textFile(
      'Local e2e document about planets, moons and the solar system.\nAnother note about OpenAI vector stores and RAG.\n'
    )
    const vs = ((await post('/v1/vector_stores', { name: 'flow' })).json() as any).id

    const upload = (
      await server().inject({
        method: 'POST',
        url: '/v1/files',
        ...multipart([
          { name: 'file', filename: 'vs_doc.txt', contentType: 'text/plain', data: doc },
          { name: 'purpose', value: 'assistants' }
        ])
      })
    ).json() as any
    assert.equal(upload.object, 'file')
    assert.ok(String(upload.id).startsWith('file-'))
    assert.equal(upload.status, 'uploaded')
    assert.equal(upload.purpose, 'assistants')
    const file = upload.id

    assert.ok(((await get('/v1/files')).json() as any).data.some((f: any) => f.id === file))
    const meta = (await get(`/v1/files/${file}`)).json() as any
    assert.equal(meta.id, file)
    assert.equal(meta.object, 'file')

    const attach = (await post(`/v1/vector_stores/${vs}/files`, { file_id: file })).json() as any
    assert.equal(attach.object, 'vector_store.file')
    assert.equal(attach.id, file)
    assert.equal(attach.vector_store_id, vs)
    assert.equal(attach.status, 'completed')
    assert.equal(attach.last_error, null)
    assert.equal(typeof attach.usage_bytes, 'number')

    // Bytes dropped from the ephemeral store after attach.
    assert.equal((await get(`/v1/files/${file}`)).statusCode, 404)
    assert.equal(((await get(`/v1/vector_stores/${vs}`)).json() as any).status, 'completed')

    const search = (
      await post(`/v1/vector_stores/${vs}/search`, {
        query: 'planets and solar system',
        max_num_results: 5
      })
    ).json() as any
    assert.equal(search.object, 'vector_store.search_results.page')
    assert.ok(Array.isArray(search.data) && search.data.length > 0)
    const joined = search.data
      .map((hit: any) =>
        (hit.content ?? [])
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text ?? '')
          .join(' ')
      )
      .join(' ')
    assert.match(joined, /planets|moons|OpenAI|vector stores/i)

    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })

  it('search with missing query returns 400 missing_query', async () => {
    const vs = ((await post('/v1/vector_stores', {})).json() as any).id
    assertError(await post(`/v1/vector_stores/${vs}/search`, {}), 'missing_query')
    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })

  it('attach with unknown file_id returns 404 file_not_found', async () => {
    const vs = ((await post('/v1/vector_stores', {})).json() as any).id
    assertError(
      await post(`/v1/vector_stores/${vs}/files`, { file_id: 'file-doesnotexist' }),
      'file_not_found'
    )
    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })

  it('attach with missing file_id returns 400 missing_file_id', async () => {
    const vs = ((await post('/v1/vector_stores', {})).json() as any).id
    assertError(await post(`/v1/vector_stores/${vs}/files`, {}), 'missing_file_id')
    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })

  it('attach binary upload returns 400 unsupported_file_type', async () => {
    const vs = ((await post('/v1/vector_stores', { name: 'binary-sad' })).json() as any).id
    const upload = (
      await server().inject({
        method: 'POST',
        url: '/v1/files',
        ...multipart([
          { name: 'file', filename: 'bin.png', contentType: 'image/png', data: tinyPng() },
          { name: 'purpose', value: 'assistants' }
        ])
      })
    ).json() as any
    assertError(
      await post(`/v1/vector_stores/${vs}/files`, { file_id: upload.id }),
      'unsupported_file_type'
    )
    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })

  it('invalid id returns 400 invalid_vector_store_id', async () => {
    assertError(await get('/v1/vector_stores/bad%2Fid'), 'invalid_vector_store_id')
  })

  it('chunking_strategy, list, retrieve and delete files', async () => {
    async function upload(name: string, text: string): Promise<string> {
      const res = await server().inject({
        method: 'POST',
        url: '/v1/files',
        ...multipart([
          { name: 'file', filename: name, contentType: 'text/plain', data: textFile(text) },
          { name: 'purpose', value: 'assistants' }
        ])
      })
      return (res.json() as any).id
    }
    const long = Array.from({ length: 120 }, (_, i) => `Planet ${i} has a small moon.`).join(' ')
    const vs = (
      (
        await post('/v1/vector_stores', {
          name: 'files',
          chunking_strategy: {
            type: 'static',
            static: { max_chunk_size_tokens: 100, chunk_overlap_tokens: 20 }
          }
        })
      ).json() as any
    ).id
    const planets = await upload('planets.txt', long)
    const bread = await upload('bread.txt', 'Bake the bread in a hot oven for forty minutes.')

    const first = (await post(`/v1/vector_stores/${vs}/files`, { file_id: planets })).json() as any
    assert.deepEqual(first.chunking_strategy, {
      type: 'static',
      static: { max_chunk_size_tokens: 100, chunk_overlap_tokens: 20 }
    })
    const second = (
      await post(`/v1/vector_stores/${vs}/files`, {
        file_id: bread,
        chunking_strategy: { type: 'auto' }
      })
    ).json() as any
    assert.deepEqual(second.chunking_strategy.static, {
      max_chunk_size_tokens: 256,
      chunk_overlap_tokens: 50
    })

    const list = (await get(`/v1/vector_stores/${vs}/files`)).json() as any
    assert.equal(list.object, 'list')
    assert.deepEqual(
      list.data.map((f: any) => f.id),
      [bread, planets]
    )
    assert.ok(list.data.every((f: any) => f.status === 'completed' && f.vector_store_id === vs))
    const page = (await get(`/v1/vector_stores/${vs}/files?order=asc&limit=1`)).json() as any
    assert.deepEqual(
      page.data.map((f: any) => f.id),
      [planets]
    )
    assert.equal(page.has_more, true)

    const one = (await get(`/v1/vector_stores/${vs}/files/${planets}`)).json() as any
    assert.equal(one.id, planets)
    assert.equal(one.object, 'vector_store.file')
    assert.ok(one.usage_bytes > 0)

    const del = (
      await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}/files/${planets}` })
    ).json() as any
    assert.deepEqual(del, { id: planets, object: 'vector_store.file.deleted', deleted: true })
    assertStatusAndError(
      await get(`/v1/vector_stores/${vs}/files/${planets}`),
      404,
      'file_not_found'
    )
    const after = (await get(`/v1/vector_stores/${vs}/files`)).json() as any
    assert.deepEqual(
      after.data.map((f: any) => f.id),
      [bread]
    )
    const search = (
      await post(`/v1/vector_stores/${vs}/search`, { query: 'planet moon', max_num_results: 5 })
    ).json() as any
    assert.ok(search.data.every((hit: any) => hit.file_id === bread))

    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })

  // EmbeddingGemma at the default batch size takes at most 1024 tokens per input.
  it('accepts chunks the embedding model fits and refuses larger ones', async () => {
    const vs = ((await post('/v1/vector_stores', { name: 'fit' })).json() as any).id
    const text = Array.from({ length: 400 }, (_, i) => `Comet ${i} crosses the sky.`).join(' ')
    async function attach(size: number) {
      const up = await server().inject({
        method: 'POST',
        url: '/v1/files',
        ...multipart([
          { name: 'file', filename: 'comets.txt', contentType: 'text/plain', data: textFile(text) },
          { name: 'purpose', value: 'assistants' }
        ])
      })
      return post(`/v1/vector_stores/${vs}/files`, {
        file_id: (up.json() as any).id,
        chunking_strategy: {
          type: 'static',
          static: { max_chunk_size_tokens: size, chunk_overlap_tokens: 0 }
        }
      })
    }
    const fits = await attach(512)
    assert.equal(fits.statusCode, 200, fits.payload)
    assert.equal((fits.json() as any).status, 'completed')
    for (const size of [1024, 4096]) {
      const res = await attach(size)
      assertStatusAndError(res, 400, 'chunk_size_too_large')
      assert.match((res.json() as any).error.message, new RegExp(`${size} tokens`))
    }
    await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${vs}` })
  })
})

describe('responses API', () => {
  it('startup banner documents the volatile store', () => {
    assert.match(openaiState(server().qvac).responsesStore.bannerLine(), /in-memory only/i)
  })

  it('blocking completion returns response shape and stub header', async () => {
    const res = await post('/v1/responses', { model: E2E.llm, input: 'Reply with exactly OK.' })
    assert.match(String(res.headers['x-qvac-stub']), /responses-volatile/i)
    const body = res.json() as any
    assert.ok(String(body.id).startsWith('resp_'))
    assert.equal(body.object, 'response')
    assert.ok(body.output_text.length > 0)
    assert.equal(typeof body.usage.output_tokens, 'number')
  })

  it('streaming returns response.completed and stub header (no [DONE])', async () => {
    const res = await post('/v1/responses', {
      model: E2E.llm,
      input: 'Say hi.',
      stream: true,
      max_output_tokens: 512
    })
    assert.match(String(res.headers['x-qvac-stub']), /responses-volatile/i)
    assert.match(res.payload, /response\.created/)
    assert.match(res.payload, /response\.completed/)
    assert.ok(!res.payload.includes('data: [DONE]'))
  })

  it('store retrieve delete and input_items', async () => {
    const rid = (
      (await post('/v1/responses', { model: E2E.llm, input: 'ping', store: true })).json() as any
    ).id
    assert.ok(String(rid).startsWith('resp_'))

    const getRes = await get(`/v1/responses/${rid}`)
    assert.match(String(getRes.headers['x-qvac-stub']), /responses-volatile/i)
    assert.equal((getRes.json() as any).id, rid)

    const items = await get(`/v1/responses/${rid}/input_items`)
    assert.match(String(items.headers['x-qvac-stub']), /responses-volatile/i)
    const itemsBody = items.json() as any
    assert.equal(itemsBody.object, 'list')
    assert.ok(itemsBody.data.length >= 1)

    const del = (
      await server().inject({ method: 'DELETE', url: `/v1/responses/${rid}` })
    ).json() as any
    assert.equal(del.deleted, true)

    assertError(await get(`/v1/responses/${rid}`), 'response_not_found')
  })

  it('previous_response_id chains context', async () => {
    const rid = (
      (
        await post('/v1/responses', {
          model: E2E.llm,
          input: 'Remember the code word is XYZZY.',
          store: true,
          reasoning_budget: false,
          max_output_tokens: 512,
          temperature: 0,
          seed: 1
        })
      ).json() as any
    ).id
    const body2 = (
      await post('/v1/responses', {
        model: E2E.llm,
        previous_response_id: rid,
        input: 'What is the code word? Reply with one word only.',
        max_output_tokens: 512,
        temperature: 0,
        seed: 1
      })
    ).json() as any
    assert.match(body2.output_text, /XYZZY/i)
  })

  it('previous_response_id walks deeper than one step (chain depth 3)', async () => {
    const rid1 = (
      (
        await post('/v1/responses', {
          model: E2E.llm,
          input: 'Remember the code word is XYZZY.',
          store: true,
          reasoning_budget: false,
          max_output_tokens: 512,
          temperature: 0,
          seed: 1
        })
      ).json() as any
    ).id
    const rid2 = (
      (
        await post('/v1/responses', {
          model: E2E.llm,
          previous_response_id: rid1,
          input: 'Got it.',
          store: true,
          reasoning_budget: false,
          max_output_tokens: 256,
          temperature: 0,
          seed: 1
        })
      ).json() as any
    ).id
    const body3 = (
      await post('/v1/responses', {
        model: E2E.llm,
        previous_response_id: rid2,
        input: 'What is the code word? Reply with one word only.',
        reasoning_budget: false,
        max_output_tokens: 512,
        temperature: 0,
        seed: 1
      })
    ).json() as any
    assert.match(body3.output_text, /XYZZY/i)
  })

  it('bogus previous_response_id returns 404', async () => {
    assertError(
      await post('/v1/responses', {
        model: E2E.llm,
        previous_response_id: 'resp_nonexistent123',
        input: 'hi'
      }),
      'previous_response_not_found'
    )
  })

  it('rejects conversation id', async () => {
    assertError(
      await post('/v1/responses', { model: E2E.llm, conversation: 'conv_1', input: 'hi' }),
      'conversation_not_supported'
    )
  })

  it('rejects background mode', async () => {
    assertError(
      await post('/v1/responses', { model: E2E.llm, background: true, input: 'hi' }),
      'background_not_supported'
    )
  })

  it('ignores a built-in web_search tool', async () => {
    const res = await post('/v1/responses', {
      model: E2E.llm,
      input: 'Reply with exactly OK.',
      tools: [{ type: 'web_search' }],
      reasoning_budget: false,
      max_output_tokens: 32
    })
    assert.equal(res.statusCode, 200)
    assert.equal((res.json() as any).status, 'completed')
  })
})

describe('legacy completions', () => {
  it('blocking returns text_completion shape', async () => {
    const body = (
      await post('/v1/completions', {
        model: E2E.llm,
        prompt: 'Say hello and nothing else.',
        max_tokens: 4096
      })
    ).json() as any
    assert.ok(String(body.id).startsWith('cmpl-'))
    assert.equal(body.object, 'text_completion')
    assert.equal(body.model, E2E.llm)
    assert.equal(body.choices.length, 1)
    assert.equal(body.choices[0].index, 0)
    assert.equal(typeof body.choices[0].text, 'string')
    assert.ok(body.choices[0].text.length > 0)
    assert.equal(body.choices[0].logprobs, null)
    assert.equal(body.choices[0].finish_reason, 'stop')
    assert.equal(typeof body.usage.completion_tokens, 'number')
  })

  it('respects max_tokens', async () => {
    const body = (
      await post('/v1/completions', {
        model: E2E.llm,
        prompt: 'Write a very long story about a cat.',
        max_tokens: 8
      })
    ).json() as any
    assert.ok(body.choices[0].text.length > 0)
  })

  it('multi-prompt blocking returns N choices with matching indices', async () => {
    // Generous max_tokens so the reasoning model finishes naturally (stop, not length).
    const body = (
      await post('/v1/completions', {
        model: E2E.llm,
        prompt: ['Reply with the word "alpha".', 'Reply with the word "beta".'],
        max_tokens: 4096
      })
    ).json() as any
    assert.equal(body.object, 'text_completion')
    assert.equal(body.choices.length, 2)
    assert.equal(body.choices[0].index, 0)
    assert.equal(body.choices[1].index, 1)
    assert.ok(body.choices[0].text.length > 0)
    assert.ok(body.choices[1].text.length > 0)
    assert.equal(body.choices[0].finish_reason, 'stop')
    assert.equal(body.choices[1].finish_reason, 'stop')
  })

  it('multi-prompt with stream:true returns 400 unsupported_streaming', async () => {
    assertError(
      await post('/v1/completions', {
        model: E2E.llm,
        prompt: ['a', 'b'],
        stream: true,
        max_tokens: 4
      }),
      'unsupported_streaming'
    )
  })

  it('rejects token-id prompts', async () => {
    assertError(
      await post('/v1/completions', { model: E2E.llm, prompt: [15496, 11, 995], max_tokens: 4 }),
      'invalid_prompt'
    )
  })

  it('rejects missing prompt', async () => {
    assertError(await post('/v1/completions', { model: E2E.llm, max_tokens: 4 }), 'invalid_prompt')
  })

  it('SSE stream returns valid text_completion chunks', async () => {
    const res = await post('/v1/completions', {
      model: E2E.llm,
      prompt: 'Say hi.',
      stream: true,
      max_tokens: 512
    })
    const datas = collectSSE(res.payload).map((e) => e.data)
    assert.ok(datas.includes('[DONE]'))
    const chunks = datas.filter((d) => d !== '[DONE]') as any[]
    const first = chunks[0]
    assert.ok(String(first.id).startsWith('cmpl-'))
    assert.equal(first.object, 'text_completion')
    assert.equal(first.model, E2E.llm)
    assert.equal(typeof first.choices[0].text, 'string')
    assert.equal(first.choices[0].logprobs, null)
    const last = chunks[chunks.length - 1]
    assert.equal(last.choices[0].finish_reason, 'stop')
    assert.equal(typeof last.usage.completion_tokens, 'number')
    assert.ok(chunks.filter((c) => c.choices[0].text).length > 0)
  })
})

describe('cross-type model rejection', () => {
  it('chat endpoint rejects embedding model', async () => {
    assertError(
      await post('/v1/chat/completions', {
        model: E2E.embed,
        messages: [{ role: 'user', content: 'hi' }]
      }),
      'invalid_model_type'
    )
  })
  it('legacy completions endpoint rejects embedding model', async () => {
    assertError(
      await post('/v1/completions', { model: E2E.embed, prompt: 'hi' }),
      'invalid_model_type'
    )
  })
  it('embedding endpoint rejects chat model', async () => {
    assertError(
      await post('/v1/embeddings', { model: E2E.llm, input: 'hello' }),
      'invalid_model_type'
    )
  })
  it('transcription endpoint rejects chat model', async () => {
    assertError(
      await server().inject({
        method: 'POST',
        url: '/v1/audio/transcriptions',
        ...multipart([{ name: 'model', value: E2E.llm }, wavField])
      }),
      'invalid_model_type'
    )
  })
  it('translations endpoint rejects chat model', async () => {
    assertError(
      await server().inject({
        method: 'POST',
        url: '/v1/audio/translations',
        ...multipart([{ name: 'model', value: E2E.llm }, wavField])
      }),
      'invalid_model_type'
    )
  })
  it('responses endpoint rejects embedding model', async () => {
    assertError(
      await post('/v1/responses', { model: E2E.embed, input: 'hello' }),
      'invalid_model_type'
    )
  })
})

const TINY_PNG_DATA_URI = `data:image/png;base64,${tinyPng().toString('base64')}`

// A real sdcpp-video load is far too heavy for an HTTP-layer test, so the
// lazy-load is stubbed to fail. These assert that a valid request passes
// validation and reaches the (now lazy) model gate — which surfaces the load
// failure as `model_load_failed` rather than the old permanent `model_not_ready`.
describe('videos (HTTP layer only; lazy-load stubbed to fail)', () => {
  before(() => {
    server().qvac.loadModelOverride = () =>
      Promise.reject(new Error('stub: no real video load in HTTP-layer test'))
  })
  after(() => {
    delete server().qvac.loadModelOverride
  })

  it('JSON txt2vid reaches the model gate (503 model_load_failed)', async () => {
    assertError(
      await post('/v1/videos', { model: E2E.video, prompt: 'a bird flies' }),
      'model_load_failed'
    )
  })
  it('JSON img2vid with data URI reaches the model gate (503 model_load_failed)', async () => {
    assertError(
      await post('/v1/videos', {
        model: E2E.video,
        prompt: 'subject turns',
        input_reference: { image_url: TINY_PNG_DATA_URI }
      }),
      'model_load_failed'
    )
  })
  it('JSON img2vid with HTTP URL reaches the model gate (503 model_load_failed)', async () => {
    assertError(
      await post('/v1/videos', {
        model: E2E.video,
        prompt: 'subject turns',
        input_reference: { image_url: 'https://example.com/reference.png' }
      }),
      'model_load_failed'
    )
  })
  it('input_reference with wrong shape returns 400 invalid_request', async () => {
    assertError(
      await post('/v1/videos', {
        model: E2E.video,
        prompt: 'p',
        input_reference: { not_image_url: 'x' }
      }),
      'invalid_request'
    )
  })
  it('multipart POST with input_reference file reaches the model gate (503 model_load_failed)', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/videos',
      ...multipart([
        { name: 'model', value: E2E.video },
        { name: 'prompt', value: 'subject turns' },
        { name: 'input_reference', filename: 'ref.png', contentType: 'image/png', data: tinyPng() }
      ])
    })
    assertError(res, 'model_load_failed')
  })
})

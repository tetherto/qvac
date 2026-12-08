import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { RequestRejectedByPolicyError } from '@qvac/sdk'
import { createServer, useServer } from '../helpers/server.js'
import { openaiState } from '@/serve/extensions/openai/state'
import { JSON_HEADERS, assertStatusAndError, collectSSE } from '../helpers/http.js'

describe('serve: chat completions validation', () => {
  const server = useServer({ cors: true, corsOrigins: ['https://trusted.example'] })

  it('invalid JSON returns 400', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: JSON_HEADERS,
      payload: '{not valid json}'
    })
    assertStatusAndError(res, 400, 'invalid_json')
  })

  it('missing model returns 400', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { messages: [{ role: 'user', content: 'hi' }] }
    })
    assertStatusAndError(res, 400, 'missing_model')
  })

  it('missing messages returns 400', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'test' }
    })
    assertStatusAndError(res, 400, 'missing_messages')
  })

  it('rejects unknown reasoning effort before looking up the model', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'test',
        messages: [{ role: 'user', content: 'hi' }],
        reasoning_effort: 'extreme'
      }
    })
    assertStatusAndError(res, 400, 'invalid_reasoning_effort')
  })

  it('unknown model returns 404', async () => {
    const res = await server().inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'nonexistent', messages: [{ role: 'user', content: 'hi' }] }
    })
    assertStatusAndError(res, 404, 'model_not_found')
  })

  it('reports the model rejecting an otherwise valid effort level', async (t) => {
    const app = await createServer(t, {
      extensions: ['openai'],
      config: {
        serve: { models: { chat: { src: '/models/chat.gguf', type: 'llamacpp-completion' } } }
      },
      loadModelOverride: () => Promise.resolve('sdk-chat-id')
    })
    openaiState(app.qvac).completionOverride = (params) => {
      assert.deepEqual(params.generationParams, { reasoningEffort: 'high' })
      const error = new Error(
        'generationParams.reasoning_effort is unsupported by this chat template'
      )
      error.name = 'RPCError'
      throw error
    }
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'chat',
        messages: [{ role: 'user', content: 'hi' }],
        reasoning_effort: 'high'
      }
    })
    assertStatusAndError(res, 400, 'invalid_reasoning_effort')
  })

  async function rejectEffort(
    t: TestContext,
    message: string,
    body: Record<string, unknown> = { reasoning_effort: 'high' }
  ) {
    const app = await createServer(t, {
      extensions: ['openai'],
      config: {
        serve: { models: { chat: { src: '/models/chat.gguf', type: 'llamacpp-completion' } } }
      },
      loadModelOverride: () => Promise.resolve('sdk-chat-id')
    })
    openaiState(app.qvac).completionOverride = () => {
      throw Object.assign(new Error(message), { name: 'RPCError' })
    }
    return await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'chat', messages: [{ role: 'user', content: 'hi' }], ...body }
    })
  }

  it('passes on the add-on rejection of an effort level', async (t) => {
    const message =
      'generationParams.reasoning_effort is unsupported by this chat template (supported: low)'
    const res = await rejectEffort(t, message)
    assertStatusAndError(res, 400, 'invalid_reasoning_effort')
    assert.equal((res.json() as { error: { message: string } }).error.message, message)
  })

  it('sends an add-on effort rejection as an SSE error once streaming started', async (t) => {
    const message = 'generationParams.reasoning_effort is unsupported by this chat template'
    const res = await rejectEffort(t, message, { reasoning_effort: 'high', stream: true })
    assert.equal(res.statusCode, 200)
    const events = collectSSE(res.payload)
    const failure = events.find(
      (event) => typeof event.data === 'object' && event.data !== null && 'error' in event.data
    )
    assert.deepEqual(failure?.data, {
      error: { message, type: 'invalid_request_error', code: 'invalid_reasoning_effort' }
    })
    assert.equal(events.at(-1)?.data, '[DONE]')
  })

  it('rejects a level with reasoning off before a stream starts', async (t) => {
    const res = await rejectEffort(t, 'the model must not be called', {
      reasoning_effort: 'low',
      reasoning_budget: false,
      stream: true
    })
    assertStatusAndError(res, 400, 'invalid_reasoning_effort')
  })

  it('keeps the template exception out of a render failure', async (t) => {
    const res = await rejectEffort(
      t,
      'the chat template could not render the request with reasoning_effort: template secret'
    )
    assertStatusAndError(res, 400, 'invalid_reasoning_effort')
    assert.doesNotMatch(res.body, /template secret/)
  })

  it('rejects a level with reasoning off before calling the model', async (t) => {
    const res = await rejectEffort(t, 'the model must not be called', {
      reasoning_effort: 'low',
      reasoning_budget: false
    })
    assertStatusAndError(res, 400, 'invalid_reasoning_effort')
    assert.doesNotMatch(res.body, /must not be called/)
  })

  it('returns 429 when an existing chat route exceeds its model queue policy', async (t) => {
    const app = await createServer(t, {
      extensions: ['openai'],
      config: {
        serve: {
          models: {
            chat: { src: '/models/chat.gguf', type: 'llamacpp-completion', preload: false }
          }
        }
      },
      loadModelOverride: () => Promise.resolve('sdk-chat-id')
    })
    const busy = new RequestRejectedByPolicyError(
      'chat-overflow',
      'completion',
      'sdk-chat-id',
      'maxQueueDepthPerModel exceeded (depth=64, cap=64)'
    )
    openaiState(app.qvac).completionOverride = () => {
      throw busy
    }

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'chat', messages: [{ role: 'user', content: 'hi' }], stream: false }
    })
    assert.equal(res.statusCode, 429, res.body)
    assert.deepEqual(res.json().error, {
      message: busy.message,
      type: 'rate_limit_error',
      code: 'request_rejected_by_policy'
    })
  })
})

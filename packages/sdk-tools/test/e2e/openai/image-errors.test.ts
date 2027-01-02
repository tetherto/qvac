import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import type { CompletionEvent, CompletionFinal, CompletionRun } from '@qvac/sdk'
import { createServer } from '../helpers/server.js'
import { collectSSE } from '../helpers/http.js'

// Messages as the worker reports them, see packages/llm-llamacpp/addon/src/model-interface.
const TOO_LARGE =
  '[ImagePixelLimit] Image 9000 x 6000 exceeds the 50 MP limit. Increase image-max-megapixels to allow larger images.'
const CORRUPT =
  '[ImagePixelLimit] Unsupported or corrupt image: cannot determine dimensions before decoding.'
const FAILED_DECODE = '[MtmdLlm] Failed to load media from memory buffer\n'

function rpcError(message: string): Error {
  return Object.assign(new Error(message), { name: 'RPCError' })
}

async function completionServer(t: TestContext, error: Error) {
  const app = await createServer(t, {
    extensions: ['openai'],
    config: {
      serve: {
        models: {
          chat: {
            type: 'llamacpp-completion',
            src: 'hyper://example.invalid/chat',
            preload: false
          }
        }
      }
    }
  })
  app.addHook('onRequest', (req, _reply, done) => {
    req.bindCancel = () => {}
    done()
  })
  await app.ready()
  const entry = app.qvac.serveConfig.models.get('chat')!
  app.qvac.registry.register('chat', entry)
  app.qvac.registry.setReady('chat', 'sdk-chat')
  app.qvac.extensions.openai!.completionOverride = () => {
    // The image is decoded during prefill, so the events iterator rejects
    // before any content delta is emitted.
    async function* events(): AsyncGenerator<CompletionEvent> {
      throw error
    }
    const final: Promise<CompletionFinal> = Promise.reject(error)
    const text = final.then((result) => result.contentText)
    const toolCalls = final.then((result) => result.toolCalls)
    const stats = final.then((result) => result.stats)
    for (const aggregate of [final, text, toolCalls, stats]) aggregate.catch(() => {})
    return {
      requestId: 'image-request',
      events: events(),
      final,
      text,
      toolCalls,
      stats,
      tokenStream: (async function* () {
        throw error
      })(),
      toolCallStream: (async function* (): AsyncGenerator<never> {
        throw error
      })()
    } satisfies CompletionRun
  }
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  return { app, address }
}

function streamError(events: ReturnType<typeof collectSSE>): unknown {
  for (const event of events) {
    const data = event.data as Record<string, unknown> | string | null
    if (data === null || typeof data !== 'object') continue
    if ('error' in data) return data
    if (data['type'] === 'response.failed') {
      return { error: (data['response'] as Record<string, unknown>)['error'] }
    }
  }
  return undefined
}

const ROUTES = [
  {
    url: '/v1/chat/completions',
    input: { messages: [{ role: 'user', content: 'What is in this image?' }] }
  },
  { url: '/v1/completions', input: { prompt: 'What is in this image?' } },
  { url: '/v1/responses', input: { input: 'What is in this image?' } }
] as const

const CASES = [
  { name: 'an image over the megapixel limit', message: TOO_LARGE, code: 'image_too_large' },
  { name: 'a corrupt image', message: CORRUPT, code: 'invalid_image' },
  { name: 'an image that fails to decode', message: FAILED_DECODE, code: 'invalid_image' }
] as const

type ErrorBody = { error: { code: string; type: string; message: string } }

describe('serve: image errors from the addon', () => {
  for (const route of ROUTES) {
    for (const c of CASES) {
      for (const stream of [false, true]) {
        it('returns 400 for ' + c.name + ' on ' + route.url + ', stream=' + stream, async (t) => {
          const { app, address } = await completionServer(t, rpcError(c.message))
          const loggedErrors: string[] = []
          app.qvac.logger.error = (message) => loggedErrors.push(message)
          const response = await fetch(address + route.url, {
            method: 'POST',
            signal: AbortSignal.timeout(5000),
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'chat', ...route.input, stream })
          })

          let body: ErrorBody
          if (stream) {
            assert.equal(response.status, 200, 'SSE headers are already committed')
            const payload = await response.text()
            body = streamError(collectSSE(payload)) as ErrorBody
            assert.ok(body, 'the stream carries an error event')
          } else {
            assert.equal(response.status, 400)
            body = (await response.json()) as ErrorBody
          }

          assert.equal(body.error.code, c.code)
          assert.equal(body.error.type, 'invalid_request_error')
          assert.equal(body.error.message, c.message.trim())
          assert.deepEqual(loggedErrors, [], 'an image the client sent is not a server fault')
        })
      }
    }

    for (const stream of [false, true]) {
      it(
        'keeps 500 for an unrelated RPC error on ' + route.url + ', stream=' + stream,
        async (t) => {
          const { address } = await completionServer(t, rpcError('backend exploded'))
          const response = await fetch(address + route.url, {
            method: 'POST',
            signal: AbortSignal.timeout(5000),
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'chat', ...route.input, stream })
          })

          let body: ErrorBody
          if (stream) {
            assert.equal(response.status, 200)
            body = streamError(collectSSE(await response.text())) as ErrorBody
          } else {
            assert.equal(response.status, 500)
            body = (await response.json()) as ErrorBody
          }
          assert.equal(body.error.code, 'internal_error')
          assert.equal(body.error.type, 'server_error')
          assert.equal(body.error.message, 'An internal error occurred.')
        }
      )
    }
  }
})

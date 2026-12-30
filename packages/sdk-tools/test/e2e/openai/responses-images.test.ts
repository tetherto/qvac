import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { describe, it, type TestContext } from 'node:test'
import type { CompletionParams } from '@qvac/sdk'
import { openaiState } from '@/serve/extensions/openai/state'
import { assertStatusAndError } from '../helpers/http.js'
import { createServer } from '../helpers/server.js'

const JPEG_BASE64 = '/9j/4AAQSkZJRg=='
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG_BASE64}`

function withImage(image: Record<string, unknown>, role = 'user') {
  const content = [
    { type: 'input_text', text: 'What is in this picture?' },
    { type: 'input_image', detail: 'auto', ...image }
  ]
  return [{ role, content }]
}

async function startServer(t: TestContext, onCompletion: (params: CompletionParams) => void) {
  const app = await createServer(t, {
    extensions: ['openai'],
    config: {
      serve: { models: { chat: { src: '/models/chat.gguf', type: 'llamacpp-completion' } } }
    },
    loadModelOverride: () => Promise.resolve('sdk-chat-id')
  })
  openaiState(app.qvac).completionOverride = ((params: CompletionParams) => {
    onCompletion(params)
    return {
      requestId: 'image-request',
      events: (async function* () {
        yield { type: 'contentDelta', seq: 0, text: 'A cat.' }
        yield { type: 'completionDone', seq: 1, stopReason: 'eos' }
      })(),
      final: Promise.resolve({
        contentText: 'A cat.',
        toolCalls: [],
        raw: { fullText: 'A cat.' },
        stopReason: 'eos'
      })
    }
  }) as never
  return (payload: Record<string, unknown>, url = '/v1/responses') =>
    app.inject({ method: 'POST', url, payload: { model: 'chat', ...payload } })
}

describe('responses: images', () => {
  it('gives the model the image on the first turn and on a follow-up', async (t) => {
    const paths: string[] = []
    const post = await startServer(t, (params) => {
      const parts = params.history[0]!.content as Array<{ type: string; path?: string }>
      assert.deepEqual(
        parts.map((part) => part.type),
        ['text', 'media']
      )
      paths.push(parts[1]!.path!)
      assert.equal(readFileSync(paths.at(-1)!).toString('base64'), JPEG_BASE64)
    })

    const first = await post({ input: withImage({ image_url: JPEG_DATA_URL }) })
    assert.equal(first.statusCode, 200, first.body)
    const { id } = first.json() as { id: string }
    const second = await post({ input: 'What color is it?', previous_response_id: id })
    assert.equal(second.statusCode, 200, second.body)

    assert.equal(paths.length, 2)
    // The reply ends before the server removes its temporary files.
    await t.waitFor(() => assert.deepEqual(paths.filter(existsSync), []))
  })

  it('rejects an image it cannot give the model', async (t) => {
    const post = await startServer(t, () => assert.fail('the model must not be called'))
    for (const input of [
      withImage({ image_url: 'https://example.com/cat.png' }),
      withImage({ file_id: 'file-1' }),
      withImage({ image_url: JPEG_DATA_URL }, 'developer')
    ]) {
      assertStatusAndError(await post({ input }), 400, 'unsupported_image_content')
    }
  })

  it('says when the model does not read images, on chat completions too', async (t) => {
    const post = await startServer(t, () => {
      const message = 'Media not supported by text-only models'
      throw Object.assign(new Error(message), { name: 'RPCError' })
    })
    const responses = await post({ input: withImage({ image_url: JPEG_DATA_URL }) })
    assertStatusAndError(responses, 400, 'unsupported_input')
    const content = [{ type: 'image_url', image_url: { url: JPEG_DATA_URL } }]
    const chat = await post({ messages: [{ role: 'user', content }] }, '/v1/chat/completions')
    assertStatusAndError(chat, 400, 'unsupported_input')
  })
})

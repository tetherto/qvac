import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { TextToSpeechStreamFailedError } from '@qvac/sdk'
import type { textToSpeech, textToSpeechStream } from '@qvac/sdk'
import { createServer } from '../helpers/server.js'
import { assertStatusAndError } from '../helpers/http.js'
import { openaiState } from '@/serve/extensions/openai/state'

// What Qwen3TtsModel.cpp throws for a checkpoint without instruction support.
const REJECTION =
  'this Qwen3-TTS checkpoint takes no instruct; style instructions need a 1.7B CustomVoice or a VoiceDesign checkpoint'

function speechModel(config: Record<string, unknown>) {
  return {
    model: 'TTS_EN_SUPERTONIC_Q4_0',
    type: 'tts',
    preload: false,
    config: { ttsEngine: 'qwen3-tts', ...config }
  }
}

const CONFIG = {
  serve: {
    models: {
      preset: speechModel({ voice: 'ryan' }),
      styled: speechModel({ instruct: 'A warm low voice.' }),
      cloned: speechModel({ referenceAudioSrc: './me.wav' })
    }
  }
}

interface Call {
  instruct?: string
}

// Stands in for the SDK on both paths, failing with `message` when set. The
// plain call rejects with the worker's error; the stream session wraps it.
async function serverWith(t: TestContext, message?: string) {
  const app = await createServer(t, {
    config: CONFIG,
    loadModelOverride: () => Promise.resolve('mock-model-id')
  })
  await app.ready()
  const calls: Call[] = []
  const workerError = Object.assign(new Error(message), { name: 'RPCError' })
  const state = openaiState(app.qvac)

  async function* samples() {
    await Promise.resolve()
    if (message !== undefined) throw workerError
    yield 1
  }
  async function* frames() {
    await Promise.resolve()
    if (message !== undefined) throw new TextToSpeechStreamFailedError(message, workerError)
    yield { type: 'textToSpeechStream', buffer: [1], sampleRate: 24000, done: true }
  }
  state.textToSpeechOverride = ((params: Call) => {
    calls.push(params)
    return {
      requestId: 'req-test',
      bufferStream: samples(),
      done: Promise.resolve(true),
      sampleRate: Promise.resolve(24000)
    }
  }) as unknown as typeof textToSpeech
  state.textToSpeechStreamOverride = ((params: Call) => {
    calls.push(params)
    return Promise.resolve({
      requestId: 'req-test',
      write() {},
      end() {},
      destroy() {},
      [Symbol.asyncIterator]: frames
    })
  }) as unknown as typeof textToSpeechStream
  return { app, calls }
}

function speak(
  app: Awaited<ReturnType<typeof serverWith>>['app'],
  streamFormat: string,
  model: string,
  instructions?: string
) {
  return app.inject({
    method: 'POST',
    url: '/v1/audio/speech',
    payload: {
      model,
      input: 'Hello.',
      stream_format: streamFormat,
      ...(instructions !== undefined ? { instructions } : {})
    }
  })
}

for (const streamFormat of ['audio', 'sse']) {
  describe(`serve: Qwen3-TTS instructions, stream_format=${streamFormat}`, () => {
    it('forwards them next to a configured preset voice', async (t) => {
      const { app, calls } = await serverWith(t)
      const res = await speak(app, streamFormat, 'preset', ' Sad, quiet whisper. ')
      assert.equal(res.statusCode, 200, res.payload)
      assert.equal(calls[0]?.instruct, 'Sad, quiet whisper.')
      assert.equal(res.headers['x-qvac-ignored-params'], undefined)
    })

    for (const model of ['styled', 'cloned']) {
      it(`ignores them when the alias configures its own (${model})`, async (t) => {
        const { app, calls } = await serverWith(t)
        const res = await speak(app, streamFormat, model, 'Sad, quiet whisper.')
        assert.equal(res.statusCode, 200, res.payload)
        assert.equal(calls[0]?.instruct, undefined)
        assert.equal(res.headers['x-qvac-ignored-params'], 'instructions')
      })
    }

    it('returns 400 when the checkpoint takes none', async (t) => {
      const { app } = await serverWith(t, REJECTION)
      const res = await speak(app, streamFormat, 'preset', 'Sad, quiet whisper.')
      assertStatusAndError(res, 400, 'unsupported_instructions')
    })

    it('keeps a rejected alias config a server error', async (t) => {
      const { app } = await serverWith(t, REJECTION)
      const res = await speak(app, streamFormat, 'styled')
      assertStatusAndError(res, 500, 'internal_error')
    })

    it('keeps any other engine failure a server error', async (t) => {
      const { app } = await serverWith(t, 'engine exploded')
      const res = await speak(app, streamFormat, 'preset', 'Sad, quiet whisper.')
      assertStatusAndError(res, 500, 'internal_error')
    })
  })
}

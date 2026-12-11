import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPiperClient } from 'qvac-tts-piper'

test('optional client operations route to the worker that owns the model', async () => {
  const calls = []
  const piper = createPiperClient({
    invokePlugin(call) {
      calls.push(call)
      return Promise.resolve(call.handler)
    }
  })
  for (const [method, handler, options] of [
    ['getVoiceInfo', 'voiceInfo', { modelId: 'a' }],
    ['cancelSpeech', 'cancelSpeech', { modelId: 'b' }],
    ['cancelRequest', 'cancelRequest', { modelId: 'a', requestId: 'stop-me' }],
    [
      'synthesizeToFile',
      'synthesizeToFile',
      { modelId: 'b', requestId: 'clip', ids: [1, 4, 2], pauseMs: 100 }
    ]
  ]) {
    assert.equal(await piper[method](options), handler)
    assert.deepEqual(calls.at(-1), { modelId: options.modelId, handler, params: options })
  }
  assert.equal(calls.length, 4)
})

test('client operations propagate SDK errors to the caller', async () => {
  const error = new Error('voice has been unloaded')
  const piper = createPiperClient({
    invokePlugin: async () => {
      throw error
    }
  })
  await assert.rejects(piper.getVoiceInfo({ modelId: 'gone' }), (caught) => caught === error)
})

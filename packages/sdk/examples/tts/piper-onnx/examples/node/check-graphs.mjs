// Run in the same configured Linux consumer as check.mjs, with generated test graphs.
import assert from 'node:assert/strict'
import path from 'node:path'
import * as sdk from '@qvac/sdk'
import { createPiperClient } from 'qvac-tts-piper'

if (!process.argv[2]) throw new Error('Usage: node check-graphs.mjs TEST_GRAPH_DIRECTORY')
const dir = path.resolve(process.argv[2])
const voiceConfig = {
  audio: { sample_rate: 16000 },
  phoneme_type: 'text',
  phoneme_id_map: { _: [0], '^': [1], $: [2], a: [3] }
}
const load = (name) =>
  sdk.loadModel({
    modelType: 'tts-piper',
    modelSrc: path.join(dir, name + '.onnx'),
    modelConfig: { voiceConfig }
  })
const cases = []
const piper = createPiperClient(sdk)
let modelId
try {
  for (const [name, expected] of [
    ['stereo', /mono waveform/i],
    ['wrong-token-type', /type or rank/],
    ['wrong-scales', /input shape/]
  ]) {
    await assert.rejects(load(name), expected)
    cases.push(name)
  }
  for (const name of ['non-finite', 'mono', 'mono4']) {
    modelId = await load(name)
    const reply = sdk.textToSpeech({ modelId, inputType: 'text', text: 'A', stream: false })
    if (name === 'non-finite') {
      await assert.rejects(reply.buffer, /non-finite/i)
    } else {
      assert.deepEqual(Array.from(await reply.buffer), [-32768, -16384, 16383, 32767])
      const info = await piper.getVoiceInfo({ modelId })
      assert.equal(info.sampleRate, 16000)
    }
    await sdk.unloadModel({ modelId, autoClose: false })
    modelId = undefined
    cases.push(name)
  }
  console.log(JSON.stringify({ passed: cases }))
} finally {
  try {
    if (modelId) await sdk.unloadModel({ modelId })
  } finally {
    await sdk.close()
  }
}

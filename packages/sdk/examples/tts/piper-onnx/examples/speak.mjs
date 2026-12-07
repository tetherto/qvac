// Run with Bare. Supply a local Piper voice and its .onnx.json sidecar.
// The stock English fixture uses /həloʊ/ (hello), already phonemized.
import fs from 'bare-fs'
import { close, plugins } from '@qvac/inference'
import { PIPER_MODEL_TYPE, pcm16Wav } from 'qvac-tts-piper'
import piper from 'qvac-tts-piper/plugin'

async function speak () {
  const [modelSrc, configSrc, output, phonemes = 'həlˈoʊ'] = Bare.argv.slice(2)
  if (!modelSrc || !configSrc || !output) throw new Error('Expected MODEL CONFIG OUTPUT.wav [PHONEMES]')
  const sdk = plugins([piper])
  let modelId
  try {
    const started = Date.now()
    modelId = await sdk.loadModel({ modelType: PIPER_MODEL_TYPE, modelSrc, modelConfig: { configSrc } })
    const ready = Date.now()
    const info = await sdk.invokePlugin({ modelId, handler: 'voiceInfo', params: { modelId } })
    const requested = Date.now()
    const samples = await sdk.textToSpeech({ modelId, text: phonemes, inputType: 'phonemes', stream: false }).buffer
    if (!samples.length || !samples.some(sample => Math.abs(sample) > 16)) throw new Error('Empty or silent audio')
    fs.writeFileSync(output, pcm16Wav(samples, info.sampleRate))
    console.log(JSON.stringify({ sampleRate: info.sampleRate, samples: samples.length, coldLoadMs: ready - started, newTextMs: Date.now() - requested }))
  } finally {
    try {
      if (modelId) await sdk.unloadModel({ modelId })
    } finally {
      await close()
    }
  }
}

try {
  await speak()
  Bare.exit(0)
} catch (error) {
  console.error('✖', error?.message ?? error)
  Bare.exit(1)
}

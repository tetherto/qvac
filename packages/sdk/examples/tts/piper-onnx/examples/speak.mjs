// Run with Bare. Supply a local Piper voice and its .onnx.json sidecar.
// The stock English fixture uses /həloʊ/ (hello), already phonemized.
import fs from 'bare-fs'
import { close, plugins } from '@qvac/inference'
import { PIPER_MODEL_TYPE, pcm16Wav } from 'qvac-tts-piper'
import piper from 'qvac-tts-piper/plugin'

async function speak() {
  const [modelSrc, configSrc, output, phonemes = 'həlˈoʊ'] = Bare.argv.slice(2)
  if (!modelSrc || !configSrc || !output) {
    throw new Error('Expected MODEL CONFIG OUTPUT.wav [PHONEMES]')
  }
  const sdk = plugins([piper])
  let modelId
  try {
    const started = Date.now()
    modelId = await sdk.loadModel({
      modelType: PIPER_MODEL_TYPE,
      modelSrc,
      modelConfig: { configSrc }
    })
    const ready = Date.now()
    const requested = Date.now()
    const speech = sdk.textToSpeech({
      modelId,
      text: phonemes,
      inputType: 'phonemes',
      stream: false
    })
    const samples = await speech.buffer
    const newTextMs = Date.now() - requested
    const sampleRate = await speech.sampleRate
    if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
      throw new Error('Missing speech sample rate')
    }
    if (!samples.length || !samples.some((sample) => Math.abs(sample) > 16)) {
      throw new Error('Empty or silent audio')
    }
    fs.writeFileSync(output, pcm16Wav(samples, sampleRate))
    console.log(
      JSON.stringify({
        sampleRate,
        samples: samples.length,
        coldLoadMs: ready - started,
        newTextMs
      })
    )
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

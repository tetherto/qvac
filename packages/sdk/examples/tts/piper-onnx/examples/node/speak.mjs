import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { loadModel, invokePlugin, textToSpeech, unloadModel, close } from '@qvac/sdk'
import { PIPER_MODEL_TYPE, pcm16Wav } from 'qvac-tts-piper'

const [model, config, destination, phonemes = 'həlˈoʊ'] = process.argv.slice(2)
if (!model || !config || !destination) throw new Error('Usage: node speak.mjs MODEL CONFIG OUTPUT.wav [PHONEMES]')
let modelId
try {
  const start = performance.now()
  modelId = await loadModel({ modelType: PIPER_MODEL_TYPE, modelSrc: resolve(model), modelConfig: { configSrc: resolve(config) } })
  const ready = performance.now()
  const { sampleRate } = await invokePlugin({ modelId, handler: 'voiceInfo', params: { modelId } })
  const requested = performance.now()
  const pcm = await textToSpeech({ modelId, text: phonemes, inputType: 'phonemes', stream: false }).buffer
  if (!pcm.length || !pcm.some(sample => Math.abs(sample) > 16)) throw new Error('Empty or silent waveform')
  await writeFile(destination, pcm16Wav(pcm, sampleRate))
  console.log(JSON.stringify({ sampleRate, samples: pcm.length, coldLoadMs: ready - start, newTextMs: performance.now() - requested }))
} finally {
  try { if (modelId) await unloadModel({ modelId }) } finally { await close() }
}

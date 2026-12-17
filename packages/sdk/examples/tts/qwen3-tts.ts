import {
  loadModel,
  textToSpeech,
  unloadModel,
  type ModelProgressUpdate,
  type TtsQwen3TtsLoadConfig
} from '@qvac/sdk'
import { createWav, playAudio, int16ArrayToBuffer, createWavHeader } from './utils.js'

// Qwen3-TTS (GGML): a checkpoint is two GGUFs from the same conversion, the
// talker (the primary modelSrc) and its projector (`mmproj-…`, which holds the
// speaker encoder, code predictor and waveform decoder). Output is 24 kHz mono.
//
// What picks the voice depends on the checkpoint:
//   - Base (0.6B, 1.7B): clones `referenceAudioSrc`; add `referenceText`, the
//     recording's exact transcript, for transcript-conditioned cloning.
//   - CustomVoice: a preset `voice` stored in the projector, plus an optional
//     `instruct` delivery style on 1.7B.
//   - VoiceDesign (1.7B): `instruct` describes the voice to create.
//
// Usage: node qwen3-tts.ts <talker.gguf> <mmproj.gguf> [reference.wav] [reference transcript]
// Without a reference recording the script loads a CustomVoice checkpoint's
// first preset speaker; with one it clones that voice on a Base checkpoint.
const [talker, projector, referenceAudioSrc, referenceText] = process.argv.slice(2)
if (!talker || !projector) {
  console.error(
    'Usage: qwen3-tts <talker.gguf> <mmproj.gguf> [reference.wav] [reference transcript]'
  )
  process.exit(1)
}

// Only a fallback: the engine reports the rate it actually produced.
const QWEN3_TTS_SAMPLE_RATE = 24000

const modelConfig: TtsQwen3TtsLoadConfig = {
  ttsEngine: 'qwen3-tts',
  qwen3TtsCodecModelSrc: projector,
  language: 'english',
  ...(referenceAudioSrc ? { referenceAudioSrc } : {}),
  ...(referenceAudioSrc && referenceText ? { referenceText } : {}),
  seed: 1234
}

try {
  const modelId = await loadModel({
    modelSrc: talker,
    modelType: 'tts',
    modelConfig,
    onProgress: (p: ModelProgressUpdate) => {
      const mb = (n: number) => (n / 1e6).toFixed(1)
      const line = `▸ Loading ${p.percentage.toFixed(0)}% (${mb(p.downloaded)}/${mb(p.total)} MB)`
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
      if (p.percentage >= 100) process.stderr.write('\n')
    }
  })

  console.log(`▸ Model loaded: ${modelId}`)

  // Every sentence job streams its PCM as the engine decodes it.
  console.log('▸ Streaming Qwen3-TTS Text-to-Speech...')
  const started = Date.now()
  const result = textToSpeech({
    modelId,
    text: 'Hello! This voice was synthesized on this device. The second sentence starts while you listen to the first.',
    stream: true
  })

  const samples: number[] = []
  for await (const sample of result.bufferStream) {
    if (samples.length === 0) console.log(`▸ First audio after ${Date.now() - started} ms`)
    samples.push(sample)
  }

  const sampleRate = (await result.sampleRate) ?? QWEN3_TTS_SAMPLE_RATE
  const stats = await result.stats
  console.log(
    `▸ TTS complete: ${samples.length} samples, ${stats?.generatedFrames ?? '?'} codec frames, RTF ${stats?.realTimeFactor?.toFixed(2) ?? '?'}`
  )

  createWav(samples, sampleRate, 'qwen3-tts-output.wav')
  console.log('▸ Audio saved to qwen3-tts-output.wav')

  console.log('▸ Playing audio...')
  const audioData = int16ArrayToBuffer(samples)
  const wavBuffer = Buffer.concat([createWavHeader(audioData.length, sampleRate), audioData])
  playAudio(wavBuffer)
  console.log('▸ Audio playback complete')

  await unloadModel({ modelId })
  console.log('▸ Model unloaded')
  process.exit(0)
} catch (error) {
  console.error('✖', error)
  process.exit(1)
}

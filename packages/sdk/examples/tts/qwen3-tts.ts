import {
  close,
  loadModel,
  textToSpeech,
  unloadModel,
  type ModelProgressUpdate,
  type TtsQwen3TtsLoadConfig,
  TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M,
  TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0,
  TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_TALKER_BF16,
  TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_MMPROJ_BF16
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
// Usage: node qwen3-tts.ts [reference.wav] [reference transcript]
// With a reference recording the script clones that voice on the 1.7B Base
// checkpoint (Q4_K_M talker, Q8_0 projector). Without one it loads the 1.7B
// CustomVoice checkpoint (BF16, about 4.1 GB) and speaks with its first preset
// speaker.
const [referenceAudioSrc, referenceText] = process.argv.slice(2)
const [talker, projector] = referenceAudioSrc
  ? [TTS_QWEN3_TTS_12HZ_1_7B_BASE_TALKER_Q4_K_M, TTS_QWEN3_TTS_12HZ_1_7B_BASE_MMPROJ_Q8_0]
  : [
      TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_TALKER_BF16,
      TTS_QWEN3_TTS_12HZ_1_7B_CUSTOMVOICE_MMPROJ_BF16
    ]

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

async function main(): Promise<void> {
  const modelId = await loadModel({
    modelSrc: talker,
    modelType: 'tts',
    modelConfig,
    onProgress: (p: ModelProgressUpdate) => {
      const mb = (n: number) => (n / 1e6).toFixed(1)
      const line = `▸ Downloading ${p.percentage.toFixed(0)}% (${mb(p.downloaded)}/${mb(p.total)} MB)`
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
      if (p.percentage >= 100) process.stderr.write('\n')
    }
  })
  console.log(`▸ Model loaded: ${modelId}`)

  try {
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
  } finally {
    // Runs when synthesis, the file write or playback throws too.
    await unloadModel({ modelId })
    console.log('▸ Model unloaded')
  }
}

try {
  await main()
} catch (error) {
  console.error('✖', error)
  process.exitCode = 1
} finally {
  try {
    await close()
  } catch (error) {
    console.error('✖ Cleanup failed:', error)
    process.exitCode = 1
  }
}

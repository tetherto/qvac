import test from 'brittle'
import Buffer from 'bare-buffer'
import { registerModel, unregisterModel } from '@/runtime/model-registry'
import { textToSpeech } from '@/plugins/builtin/tts-ggml/ops/text-to-speech'
import { textToSpeechStream } from '@/plugins/builtin/tts-ggml/ops/text-to-speech-stream'
import { withDecodedTtsPcm } from '@/schemas/tts-pcm'

// Audio8 0.14 emits several codec windows from one sentence. A window must
// reach the caller before synthesis finishes, without a final waveform replay.
for (const mode of ['stream', 'sentence', 'duplex'] as const) {
  test(`Audio8 ${mode}: forwards codec windows before completion without replay`, async (t) => {
    const modelId = `audio8-${mode}`
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const calls: unknown[] = []
    const response = {
      stats: { totalSamples: 4, codecSidecarLoaded: 1, codecOnCoreml: 1 },
      async *iterate() {
        yield { outputArray: new Int16Array([10, 20]), sampleRate: 44100, chunkIndex: 0 }
        await gate
        yield {
          outputArray: new Int16Array([30, 40]),
          sampleRate: 44100,
          chunkIndex: 1,
          isLast: true
        }
      }
    }
    const model = {
      getEngineType: () => 'audio8',
      async cancel() {},
      async run(job: unknown) {
        calls.push(job)
        return response
      },
      async runStream(text: string) {
        calls.push(text)
        return response
      },
      async runStreaming(source: AsyncIterable<string>) {
        for await (const text of source) calls.push(text)
        return response
      }
    }
    registerModel(modelId, {
      model: model as never,
      path: '/tmp/audio8-lm-q8_0.gguf',
      config: { ttsEngine: 'audio8' },
      modelType: 'tts-ggml'
    })
    const op =
      mode === 'duplex'
        ? textToSpeechStream(
            { type: 'textToSpeechStream', modelId, inputType: 'text' },
            (async function* () {
              yield Buffer.from('One unsplit sentence.')
            })()
          )
        : textToSpeech({
            type: 'textToSpeech',
            modelId,
            inputType: 'text',
            text: 'One unsplit sentence.',
            stream: true,
            sentenceStream: mode === 'sentence'
          })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const first = await Promise.race([
        op.next(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('First codec window was buffered')), 1000)
        })
      ])
      clearTimeout(timer)
      t.is(first.done, false)
      if (first.done) throw new Error('Expected a codec window before the terminal frame')
      // Int16 engine audio travels as base64 `pcm`; the samples are the same.
      t.is(typeof first.value.pcm, 'string', 'int16 window is carried as pcm')
      t.alike(withDecodedTtsPcm(first.value), {
        buffer: [10, 20],
        sampleRate: 44100,
        chunkIndex: 0
      })
      release()
      const second = await op.next()
      if (second.done) throw new Error('Expected the final codec window before the terminal frame')
      t.alike(withDecodedTtsPcm(second.value), {
        buffer: [30, 40],
        sampleRate: 44100,
        chunkIndex: 1,
        isLast: true
      })
      const terminal = await op.next()
      t.is(terminal.done, true, 'no waveform replay after the final codec window')
      if (!terminal.done) throw new Error('Expected terminal stats after the final window')
      t.alike(terminal.value.stats, {
        totalSamples: 4,
        codecSidecarLoaded: 1,
        codecOnCoreml: 1
      })
      t.alike(
        calls,
        mode === 'stream'
          ? [{ input: 'One unsplit sentence.', type: 'text', streamOutput: true }]
          : ['One unsplit sentence.']
      )
    } finally {
      clearTimeout(timer)
      release()
      await op.return({ modelExecutionMs: 0 })
      unregisterModel(modelId)
    }
  })
}

// Qwen3-TTS streams its PCM natively per sentence job, like Audio8: `stream:
// true` hands the text to `run({ streamOutput: true })` and every window the
// engine yields reaches the caller as it arrives.
test('Qwen3-TTS stream: runs the sentence jobs with streamOutput and forwards each window', async (t) => {
  const modelId = 'qwen3-tts-stream'
  const calls: unknown[] = []
  const model = {
    getEngineType: () => 'qwen3-tts',
    async cancel() {},
    async run(job: unknown) {
      calls.push(job)
      return {
        stats: { totalSamples: 4, generatedFrames: 2, firstAudioMs: 90 },
        async *iterate() {
          yield { outputArray: new Int16Array([1, 2]), sampleRate: 24000, chunkIndex: 0 }
          yield {
            outputArray: new Int16Array([3, 4]),
            sampleRate: 24000,
            chunkIndex: 1,
            isLast: true
          }
        }
      }
    }
  }
  registerModel(modelId, {
    model: model as never,
    path: '/tmp/qwen3-tts-base-q4_k_m.gguf',
    config: { ttsEngine: 'qwen3-tts' },
    modelType: 'tts-ggml'
  })
  const op = textToSpeech({
    type: 'textToSpeech',
    modelId,
    inputType: 'text',
    text: 'One sentence. Another one.',
    stream: true,
    sentenceStream: false,
    voice: 'Vivian'
  })
  try {
    const windows: unknown[] = []
    let next = await op.next()
    while (!next.done) {
      windows.push(withDecodedTtsPcm(next.value))
      next = await op.next()
    }
    t.alike(windows, [
      { buffer: [1, 2], sampleRate: 24000, chunkIndex: 0 },
      { buffer: [3, 4], sampleRate: 24000, chunkIndex: 1, isLast: true }
    ])
    t.alike(next.value.stats, { totalSamples: 4, generatedFrames: 2, firstAudioMs: 90 })
    t.alike(calls, [
      { input: 'One sentence. Another one.', type: 'text', voice: 'Vivian', streamOutput: true }
    ])
  } finally {
    await op.return({ modelExecutionMs: 0 })
    unregisterModel(modelId)
  }
})

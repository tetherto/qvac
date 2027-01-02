import test from 'brittle'
import { withDecodedTtsPcm } from '@/schemas/tts-pcm'
import { registerModel, unregisterModel } from '@/runtime/model-registry'
import { textToSpeech } from '@/plugins/builtin/tts-ggml/ops/text-to-speech'

// `stream: false` collects one buffer. A text longer than one engine job can
// speak has to go through the sentence chunker, or the end of it is lost.

const SENTENCE = 'The heating system in the building will be replaced in March.'
const LONG_TEXT = Array(6).fill(SENTENCE).join(' ')

async function collect(
  engine: string,
  text: string,
  config: Record<string, unknown> = {},
  options: Record<string, unknown> = {}
) {
  const modelId = `tts-long-text-${engine}`
  const jobs: Record<string, unknown>[] = []
  registerModel(modelId, {
    model: {
      getEngineType: () => engine,
      async cancel() {},
      async run(job: Record<string, unknown>) {
        jobs.push(job)
        return {
          async *iterate() {
            yield { outputArray: Int16Array.from([1, 2]), sampleRate: 44100 }
            if (job['streamOutput']) yield { outputArray: Int16Array.from([3]), sampleRate: 44100 }
          }
        }
      }
    } as never,
    path: '/tmp/tts.gguf',
    config: { ttsEngine: engine, ...config },
    modelType: 'tts-ggml'
  })
  try {
    const frames = []
    for await (const frame of textToSpeech({
      type: 'textToSpeech',
      modelId,
      inputType: 'text',
      text,
      stream: false,
      sentenceStream: false,
      ...options
    })) {
      frames.push(withDecodedTtsPcm(frame).buffer)
    }
    return { jobs, frames }
  } finally {
    unregisterModel(modelId)
  }
}

test('stream: false speaks a long text sentence by sentence and joins the audio', async (t) => {
  const korean = Array(8).fill('공사는 약 두 주 동안 계속됩니다.').join(' ')
  for (const [text, language] of [
    [LONG_TEXT, 'en'],
    [korean, 'ko']
  ] as const) {
    const { jobs, frames } = await collect('supertonic', text, { language })
    t.alike(jobs, [{ input: text, type: 'text', streamOutput: true }], language)
    t.alike(frames, [[1, 2, 3]], 'one buffer with every chunk')
  }
})

test('stream: false keeps a text in one job up to the chunk size', async (t) => {
  const text = `${SENTENCE} ${SENTENCE}`
  const { jobs, frames } = await collect('supertonic', text)
  t.alike(jobs, [{ input: text, type: 'text' }])
  t.alike(frames, [[1, 2]])

  const smaller = await collect('supertonic', text, {}, { sentenceStreamMaxChunkScalars: 80 })
  t.alike(smaller.jobs, [{ input: text, type: 'text', streamOutput: true, maxChunkScalars: 80 }])
})

test('stream: false keeps a long text in one job where the engine or the config asks for it', async (t) => {
  for (const [engine, config] of [
    ['cosyvoice3', {}],
    ['moss', {}],
    ['chatterbox', { maxSentenceChars: 180 }],
    ['chatterbox', { nPredict: 2500 }],
    ['audio8', { maxFrames: 2000 }]
  ] as const) {
    const { jobs } = await collect(engine, LONG_TEXT, config)
    t.alike(jobs, [{ input: LONG_TEXT, type: 'text' }], engine)
  }
})

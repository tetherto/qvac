import test from 'brittle'
import Buffer from 'bare-buffer'
import { unregisterAddonLogger } from '@/logging/index'
import { getRequestRegistry } from '@/runtime/index'
import {
  type AnyModel,
  getModelConfig,
  registerModel,
  unregisterModel
} from '@/runtime/model-registry'
import { ttsPlugin } from '@/plugins/builtin/tts-ggml/plugin'
import { supportedLanguage } from '@/plugins/builtin/tts-ggml/ops/supertonic-language'
import { textToSpeech } from '@/plugins/builtin/tts-ggml/ops/text-to-speech'
import { textToSpeechStream } from '@/plugins/builtin/tts-ggml/ops/text-to-speech-stream'

const modelId = 'supertonic-language'
const russian = 'Привет, мир! Сегодня прекрасная погода.'
const english = 'The quick brown fox jumps over the lazy dog.'
const french = 'Bonjour, le soleil brille et les oiseaux chantent dans le jardin.'

type TestContext = { teardown(cleanup: () => void): void }
type Emit = (addon: unknown, event: string, data: unknown, error: null) => void

async function voice(
  t: TestContext,
  language = 'auto',
  onLoad?: (language: string) => void,
  finishJob?: Promise<void>
) {
  const config = { ttsEngine: 'supertonic', language }
  const path = '/models/supertonic3-q4_0.gguf'
  const { model } = ttsPlugin.createModel({ modelId, modelPath: path, modelConfig: config })
  const events: string[] = []
  // Exercise the addon's real reload, sentence buffering and dispatch without weights.
  Object.assign(model, {
    _createAddon(options: { language: string }, emit: Emit) {
      return {
        async activate() {
          onLoad?.(options.language)
          events.push(options.language)
        },
        async runJob({ input }: { input: string }) {
          events.push(input)
          emit(this, 'AudioResult', { outputArray: new Int16Array([1]) }, null)
          if (finishJob) await finishJob
          setImmediate(() => emit(this, 'RuntimeStats', { totalSamples: 1 }, null))
        },
        async destroyInstance() {}
      }
    }
  })
  registerModel(modelId, { model: model as AnyModel, path, config, modelType: 'tts-ggml' })
  t.teardown(() => {
    unregisterModel(modelId)
    unregisterAddonLogger(modelId)
  })
  await model.load()
  return events
}

async function drain(stream: AsyncGenerator<unknown, unknown, unknown>) {
  for await (const _ of stream) {
    /* drain */
  }
}

async function speak(text: string, options = { stream: false, sentenceStream: false }) {
  await drain(textToSpeech({ type: 'textToSpeech', modelId, text, inputType: 'text', ...options }))
}

test('Supertonic auto switches only between languages, not between requests', async (t) => {
  const events = await voice(t)
  await speak(english)
  await speak(russian)
  await speak(russian, { stream: true, sentenceStream: false })
  await speak(english, { stream: true, sentenceStream: true })
  t.alike(events, ['en', english, 'ru', russian, russian, 'en', english])
  t.alike(getModelConfig(modelId), { ttsEngine: 'supertonic', language: 'auto' })
})

test('Supertonic keeps an explicit language even for foreign text', async (t) => {
  const events = await voice(t, 'fr')
  await speak(russian)
  t.alike(events, ['fr', russian])
})

test('Supertonic auto takes the first supported candidate or falls back to English', (t) => {
  t.is(supportedLanguage([{ code: 'sr' }, { code: 'ru' }, { code: 'uk' }]), 'ru')
  t.is(supportedLanguage([{ code: 'und' }]), 'en')
})

test('Supertonic auto preserves short words and uses English for undetermined input', async (t) => {
  const events = await voice(t)
  await speak(french)
  await speak('42.')
  t.alike(events, ['en', 'fr', french, 'en', '42.'])
  for (const word of ['Bonjour!', 'Ура!', 'Да. 東京']) {
    await speak(word)
    t.is(events.at(-1), word)
  }
})

test('Supertonic auto retries the native load after a failed switch', async (t) => {
  const events = await voice(t, 'auto', (language) => {
    if (language === 'ru') throw new Error('reload failed')
  })
  await t.exception(speak(russian), /reload failed/)
  await speak(english)
  t.alike(events, ['en', 'en', english])
})

const duplex = { type: 'textToSpeechStream', modelId, inputType: 'text' } as const

function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}

test('Supertonic auto detects a streamed sentence, not partial UTF-8 or a number', async (t) => {
  const events = await voice(t)
  async function* input() {
    yield Buffer.from('1.')
    const bytes = Buffer.from(russian)
    yield Buffer.from(bytes.subarray(0, 1))
    yield Buffer.from(bytes.subarray(1, 2))
    const space = bytes.indexOf(' ')
    yield Buffer.from(bytes.subarray(2, space))
    yield Buffer.from(bytes.subarray(space))
    yield Buffer.from(english)
  }
  await drain(textToSpeechStream(duplex, input()))
  t.alike(events, ['en', 'ru', '1.', russian, english])
})

test('Supertonic auto sees unterminated text arriving during numeric lookahead', async (t) => {
  t.timeout(5000)
  const events = await voice(t)
  const text = 'Привет мир сегодня прекрасная погода'
  const pause = gate()
  async function* input() {
    yield Buffer.from('1.')
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    yield Buffer.from(` ${text}`)
    await pause.wait
  }
  const stream = textToSpeechStream({ ...duplex, flushAfterMs: 40 }, input())
  t.absent((await stream.next()).done)
  t.alike(events, ['en', 'ru', '1.'])
  pause.open()
  await drain(stream)
  t.alike(events, ['en', 'ru', '1.', text])
})

test('Supertonic auto selects the same first sentence across coalesced writes', async (t) => {
  const events = await voice(t)
  const first = 'Привет, мир!'
  const combined = `${first} ${english}`
  async function* input(...parts: string[]) {
    for (const part of parts) yield Buffer.from(part)
  }
  await drain(textToSpeechStream(duplex, input(first, ` ${english}`)))
  await drain(textToSpeechStream(duplex, input(combined)))
  t.alike(events, ['en', 'ru', first, english, combined])
})

test('Supertonic auto flushes an idle prefix once and buffers later fragments normally', async (t) => {
  t.timeout(5000)
  const pause = gate()
  const events = await voice(t, 'auto', (language) => {
    // The switch starts when the first timeout expires. A second idle interval
    // would merge the next sentence into the one that was already due.
    if (language === 'ru') pause.open()
  })
  const text = 'Сегодня прекрасная погода'
  async function* input() {
    yield Buffer.from(text)
    await pause.wait
    yield Buffer.from(' Идём')
    yield Buffer.from(' гулять!')
  }
  await drain(textToSpeechStream({ ...duplex, flushAfterMs: 20 }, input()))
  t.alike(events, ['en', 'ru', text, 'Идём гулять!'])
})

test('Supertonic auto keeps later idle boundaries while the prefix is being spoken', async (t) => {
  t.timeout(5000)
  const speaking = gate()
  const finish = gate()
  const events = await voice(t, 'auto', undefined, finish.wait)
  async function* input() {
    yield Buffer.from('Hello world')
    await speaking.wait
    yield Buffer.from(' later')
    await finish.wait
    yield Buffer.from(' text!')
  }
  const stream = textToSpeechStream({ ...duplex, flushAfterMs: 10 }, input())
  t.absent((await stream.next()).done)
  speaking.open()
  await new Promise<void>((resolve) => setTimeout(resolve, 40))
  finish.open()
  await drain(stream)
  t.alike(events, ['en', 'Hello world', 'later', 'text!'])
})

test('Supertonic auto drops prefetched text when the consumer leaves early', async (t) => {
  t.timeout(5000)
  const events = await voice(t)
  const speaking = gate()
  const buffered = gate()
  async function* input() {
    yield Buffer.from('42.')
    await speaking.wait
    yield Buffer.from('Later!')
    buffered.open()
  }
  for await (const _ of textToSpeechStream({ ...duplex, flushAfterMs: 10 }, input())) {
    speaking.open()
    await buffered.wait
    break
  }
  await speak(english)
  t.alike(events, ['en', '42.', english])
})

test('Supertonic auto respects Korean chunk limits and explicit overrides', async (t) => {
  const events = await voice(t)
  const text = '안녕하세요'.repeat(30)
  async function* input() {
    yield Buffer.from(text)
  }
  await drain(textToSpeechStream(duplex, input()))
  await drain(textToSpeechStream({ ...duplex, maxBufferScalars: 200 }, input()))
  t.alike(events, ['en', 'ko', text.slice(0, 120), text.slice(120), text])
})

test('Supertonic auto counts Unicode scalars when looking past a numeric prefix', async (t) => {
  const events = await voice(t)
  const marker = '𝟙'.repeat(40)
  async function* input() {
    yield Buffer.from(marker)
    yield Buffer.from(russian)
  }
  await drain(
    textToSpeechStream({ ...duplex, accumulateSentences: false, maxBufferScalars: 80 }, input())
  )
  t.alike(events, ['en', 'ru', marker, russian])
})

test('Supertonic auto flushes a number on idle and keeps the pending input', async (t) => {
  t.timeout(5000)
  const events = await voice(t)
  const pause = gate()
  async function* input() {
    yield Buffer.from('42.')
    await pause.wait
    yield Buffer.from(english)
  }
  const stream = textToSpeechStream({ ...duplex, flushAfterMs: 10 }, input())
  t.absent((await stream.next()).done)
  t.alike(events, ['en', '42.'])
  pause.open()
  await drain(stream)
  t.alike(events, ['en', '42.', english])
})

test('Supertonic auto releases idle input when a language switch fails', async (t) => {
  t.timeout(5000)
  let fail = false
  const events = await voice(t, 'auto', () => {
    if (fail) throw new Error('reload failed')
  })
  await speak(russian)
  fail = true
  async function* idle() {
    yield Buffer.from('42.')
    await new Promise<void>(() => {})
  }
  const stream = textToSpeechStream(
    { ...duplex, accumulateSentences: false, flushAfterMs: 10 },
    idle()
  )
  await t.exception(stream.next(), /reload failed/)
  fail = false
  await speak(english)
  t.alike(events, ['en', 'ru', russian, 'en', english])
})

test('Supertonic auto speaks an open input before a queued request changes language', async (t) => {
  const events = await voice(t)
  async function* input() {
    yield Buffer.from(russian)
    yield Buffer.from(' Спасибо!')
  }
  const stream = textToSpeechStream({ ...duplex, accumulateSentences: false }, input())
  t.absent((await stream.next()).done)
  t.alike(events, ['en', 'ru', russian])
  const queued = speak(english)
  await drain(stream)
  await queued
  t.alike(events, ['en', 'ru', russian, 'Спасибо!', 'en', english])
})

test('Supertonic auto discards the buffered sentence on cancel after a list marker', async (t) => {
  const events = await voice(t)
  async function* input() {
    yield Buffer.from('1.')
    yield Buffer.from(russian)
    yield Buffer.from(english)
  }
  const stream = textToSpeechStream(duplex, input())
  t.absent((await stream.next()).done)
  t.is(getRequestRegistry().cancel({ modelId }), 1)
  await drain(stream)
  t.alike(events, ['en', 'ru', '1.'])
})

test('Supertonic auto does not synthesize when cancelled during a reload', async (t) => {
  const events = await voice(t, 'auto', (language) => {
    if (language === 'en') return
    getRequestRegistry().cancel({ modelId })
    if (language === 'fr') throw new Error('activation cancelled')
  })
  await speak(russian)
  await t.execution(speak(french))
  await speak(english)
  t.alike(events, ['en', 'ru', 'en', english])
})

test('Supertonic auto can cancel while waiting for the first utterance', async (t) => {
  t.timeout(5000)
  const events = await voice(t)
  const reading = gate()
  async function* idle() {
    reading.open()
    await new Promise<void>(() => {})
    yield Buffer.from(russian)
  }
  const stream = textToSpeechStream(duplex, idle())
  const pending = stream.next()
  await reading.wait
  t.is(getRequestRegistry().cancel({ modelId }), 1)
  t.is((await pending).done, true)
  t.alike(events, ['en'])
})

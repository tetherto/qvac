import type TTSGgml from '@qvac/tts-ggml'
import {
  accumulateTextStream,
  buildSentenceEndTester,
  DEFAULT_FLUSH_AFTER_MS,
  defaultMaxBufferScalars
} from '@qvac/tts-ggml/text-stream-accumulator'
import type { AbortSignal } from 'bare-abort-controller'
import { TextToSpeechFailedError } from '@/errors/index'
import type { RequestContext } from '@/runtime/index'
import { TTS_SUPERTONIC_LANGUAGES, type TextToSpeechStreamRequest } from '@/schemas/text-to-speech'

type SelectLanguage = (text: string, signal: AbortSignal) => Promise<string | undefined>
const supported = new Set<string>(TTS_SUPERTONIC_LANGUAGES)

// The model id describes the caller's `auto` config, not the current native load.
const selectors = new WeakMap<object, SelectLanguage>()

export function supportedLanguage(candidates: { code: string }[]): string {
  return candidates.find(({ code }) => supported.has(code))?.code ?? 'en'
}

export function enableAutoLanguage(model: Pick<TTSGgml, 'reload'>): void {
  let current: string | undefined = 'en'
  selectors.set(model, async (text, signal) => {
    const { detectMultiple } = await import('@qvac/langdetect-text').catch((cause: unknown) => {
      throw new TextToSpeechFailedError('Supertonic auto requires @qvac/langdetect-text', cause)
    })
    if (signal.aborted) return

    // Like the addon's multilingual example, pick the best supported candidate.
    const language = supportedLanguage(detectMultiple(text, 5))
    if (language === current) return current

    // The TTS request owns the model slot. A failed reload leaves the addon unloaded.
    try {
      await model.reload({ language })
      current = language
    } catch (error) {
      current = undefined
      if (!signal.aborted) throw error
    }
    return current
  })
}

export function autoLanguage(model: object): SelectLanguage | undefined {
  return selectors.get(model)
}

export async function selectStreamLanguage(
  select: SelectLanguage,
  fragments: AsyncGenerator<string, void>,
  request: TextToSpeechStreamRequest,
  ctx: RequestContext
) {
  const source = replay()
  ctx.scope.defer(async () => {
    // Closing the input alone would let the addon speak already prefetched text.
    await Promise.all([source.return(), fragments.return()])
  })

  const {
    sentenceDelimiterPreset = 'multilingual',
    flushAfterMs = DEFAULT_FLUSH_AFTER_MS,
    maxBufferScalars
  } = request
  const sentenceEnds = buildSentenceEndTester({ sentenceDelimiterPreset })
  const limit = maxBufferScalars ?? defaultMaxBufferScalars()
  const prefix: string[] = []
  let pending: Promise<IteratorResult<string, void>> | undefined
  let sample = ''
  let hasLetters = false
  let flush: Promise<void> | undefined
  let size = 0
  lookahead: while (!ctx.signal.aborted) {
    const read = fragments.next()
    const next = await (flush ? Promise.race([read, flush]) : read)
    if (!next) {
      pending = read
      break
    }
    if (next.done) break
    // A write may contain several sentences. Limit only the detection sample.
    prefix.push(next.value)
    for (const scalar of next.value) {
      sample += scalar
      hasLetters ||= /\p{L}/u.test(scalar)
      if (++size >= limit || (hasLetters && sentenceEnds(scalar))) break lookahead
    }
    if (hasLetters && request.accumulateSentences === false) break
    flush ??= new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, flushAfterMs)
      ctx.scope.defer(() => clearTimeout(timer))
    })
  }
  const language = sample && !ctx.signal.aborted ? await select(sample, ctx.signal) : undefined

  async function* buffered() {
    yield* prefix
    prefix.length = 0
  }

  async function* remaining() {
    if (pending) {
      const next = await pending
      pending = undefined
      if (next.done) return
      yield next.value
    }
    yield* fragments
  }

  const options =
    pending && language && request.accumulateSentences !== false
      ? {
          language,
          sentenceDelimiterPreset,
          flushAfterMs,
          ...(maxBufferScalars !== undefined && { maxBufferScalars })
        }
      : undefined
  async function* replay() {
    if (!options) {
      yield* buffered()
      yield* remaining()
      return
    }

    // The prefix is already due. Start the next idle timer while it is spoken.
    const tail = accumulateTextStream(remaining(), options)
    const first = tail.next()
    void first.catch(() => {}) // Observe failures now and propagate them in order below.
    try {
      yield* accumulateTextStream(buffered(), options)
      const next = await first
      if (next.done) return
      yield next.value
      yield* tail
    } finally {
      await tail.return()
    }
  }
  return {
    source,
    signal: ctx.signal,
    ...(options && { accumulateSentences: false })
  }
}

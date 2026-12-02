import { cancel, textToSpeechStream, transcribeStream } from '@qvac/sdk'
import type { TextToSpeechStreamResponse, TranscribeSegment } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import { int16SamplesToBuffer } from '@/serve/lib/pcm'

// The SDK's textToSpeechStream session rejects these engines.
export const BATCH_ONLY_TTS_ENGINES: ReadonlySet<string> = new Set(['moss-sfx', 'moss-speech'])

// Model types whose plugin serves transcribeStream.
export const STREAMING_TRANSCRIPTION_TYPES: ReadonlySet<string> = new Set([
  'whisper',
  'whispercpp-transcription',
  'parakeet',
  'parakeet-transcription'
])

// Adapters between a WebSocket connection and the SDK's duplex sessions. They
// know nothing about frames: the route turns their callbacks into messages.

export interface TranscriptionSink {
  delta(text: string): void
  done(text: string): void
}

export interface TranscriptionPipeOptions {
  modelId: string
  prompt?: string
  sink: TranscriptionSink
  streamFn?: typeof transcribeStream
}

export interface AudioPipe<Input> {
  write(input: Input): void
  /** No more input; `done` settles once the model has answered the rest. */
  end(): void
  /** The client is gone: stop the run and drop whatever it still produces. */
  abort(): void
  /** Settles after the sink's last call; rejects when the run fails. */
  done: Promise<void>
}

export async function openTranscriptionPipe(
  opts: TranscriptionPipeOptions
): Promise<AudioPipe<Uint8Array>> {
  const session = await (opts.streamFn ?? transcribeStream)({
    modelId: opts.modelId,
    metadata: true,
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {})
  })
  let ended = false
  let aborted = false

  async function run(): Promise<void> {
    let text = ''
    try {
      for await (const segment of session) {
        if (aborted) continue
        const delta = segmentDelta(segment, text.length === 0)
        if (delta.length === 0) continue
        text += delta
        opts.sink.delta(delta)
      }
    } catch (err) {
      // `destroy()` tears the response stream down under the loop.
      if (aborted) return
      throw err
    }
    if (aborted) return
    opts.sink.done(text)
  }

  return {
    write(chunk) {
      if (!ended) session.write(chunk)
    },
    end() {
      if (ended) return
      ended = true
      session.end()
    },
    // The session has no request id to cancel; the worker aborts the run once
    // its stream closes, instead of working through the queued audio.
    abort() {
      if (aborted) return
      aborted = true
      ended = true
      session.destroy()
    },
    done: run()
  }
}

/**
 * A segment's text as it extends the transcript so far. Whisper text keeps the
 * engine's own spacing, as `transcribe()` joins it; Parakeet text is trimmed
 * and spaced by `startsWord`. The transcript never starts with whitespace.
 */
export function segmentDelta(segment: TranscribeSegment, first: boolean): string {
  if (segment.startsWord === undefined) return first ? segment.text.trimStart() : segment.text
  const text = segment.text.trim()
  if (text.length === 0) return ''
  return first || !segment.startsWord ? text : ` ${text}`
}

export interface SpeechSink {
  /** Called once, before the first audio, with the rate the engine emits. */
  start(sampleRate: number): void
  /** Little-endian signed 16-bit mono PCM. The next frame waits for a returned promise. */
  audio(pcm: Buffer): void | Promise<void>
  done(): void
}

export interface SpeechPipeOptions {
  modelId: string
  instruct?: string
  sink: SpeechSink
  /** Used only when the engine reports no rate of its own. */
  fallbackSampleRate: number
  streamFn?: typeof textToSpeechStream
  cancelFn?: typeof cancel
}

export async function openSpeechPipe(opts: SpeechPipeOptions): Promise<AudioPipe<string>> {
  const session = await (opts.streamFn ?? textToSpeechStream)({
    modelId: opts.modelId,
    inputType: 'text',
    ...(opts.instruct !== undefined ? { instruct: opts.instruct } : {})
  })
  let ended = false
  let aborted = false

  async function run(): Promise<void> {
    let started = false
    for await (const frame of session as AsyncIterable<TextToSpeechStreamResponse>) {
      if (!aborted && frame.buffer.length > 0) {
        if (!started) {
          started = true
          opts.sink.start(frame.sampleRate ?? opts.fallbackSampleRate)
        }
        await opts.sink.audio(int16SamplesToBuffer(frame.buffer))
      }
      if (frame.done) break
    }
    if (aborted) return
    if (!started) {
      throw new HttpError(502, 'speech_empty', 'Speech synthesis returned no audio samples.')
    }
    opts.sink.done()
  }

  return {
    write(text) {
      if (!ended && text.length > 0) session.write(text)
    },
    end() {
      if (ended) return
      ended = true
      session.end()
    },
    abort() {
      if (aborted) return
      aborted = true
      ended = true
      session.end()
      // Fire-and-forget: the run may already have finished on its own.
      ;(opts.cancelFn ?? cancel)({ requestId: session.requestId }).catch(() => {})
    },
    done: run()
  }
}

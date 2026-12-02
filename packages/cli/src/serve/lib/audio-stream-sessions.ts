import { cancel, textToSpeechStream, transcribeStream } from '@qvac/sdk'
import type { TextToSpeechStreamResponse } from '@qvac/sdk'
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
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {})
  })
  let ended = false
  let aborted = false

  async function run(): Promise<void> {
    const texts: string[] = []
    for await (const text of session) {
      if (aborted) continue
      texts.push(text.trim())
      opts.sink.delta(text)
    }
    if (aborted) return
    // Each segment carries its own edge whitespace, or none at all on some engines.
    opts.sink.done(texts.filter((text) => text.length > 0).join(' '))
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
    // The session has no request id to cancel. Ending the input lets the
    // worker finish the audio it already has, which the loop then drops.
    abort() {
      aborted = true
      if (!ended) {
        ended = true
        session.end()
      }
    },
    done: run()
  }
}

export interface SpeechSink {
  /** Called once, before the first audio, with the rate the engine emits. */
  start(sampleRate: number): void
  /** Little-endian signed 16-bit mono PCM. */
  audio(pcm: Buffer): void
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
        opts.sink.audio(int16SamplesToBuffer(frame.buffer))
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

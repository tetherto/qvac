import {
  errorResponseSchema,
  textToSpeechStreamResponseSchema,
  textToSpeechStreamRequestSchema,
  ttsClientParamsSchema,
  type TtsClientParams,
  type TtsClientParamsInput,
  type TtsRequest,
  type RPCOptions,
  type TtsResponse,
  type TextToSpeechStreamRequest,
  type TextToSpeechStreamResponse,
  type TextToSpeechStreamClientParams,
  type TextToSpeechStreamSession,
  type TextToSpeechStreamResult,
  type TtsSentenceChunkUpdate,
  type TtsStats,
  withDecodedTtsPcm,
  decodeTtsPcm
} from '@qvac/inference/surface'
import { stream as streamRpc, duplex, type DuplexReadable } from '@/client/rpc/rpc-client'
import { getClientLogger } from '@/logging'
import { TextToSpeechStreamFailedError } from '@/utils/errors-client'
import { reconstructError } from '@/client/rpc/rpc-error'
import { parseClientInput } from '@/client/parse-input'
import { generateClientRequestId } from '@/client/api/client-request-id'

const logger = getClientLogger()

/**
 * Fan-out queue that lets multiple consumers iterate the same TTS response
 * stream independently. Items are retained only until every active subscriber
 * has consumed them, then trimmed from the queue.
 *
 * The source is injected as an `AsyncIterable<TtsResponse>` so this class can
 * be unit-tested directly against the real implementation (without mocking
 * the RPC layer). Production callsites adapt `streamRpc(...)` via
 * `ttsResponseSource()` below.
 *
 * Exported for test use; not part of the public SDK surface.
 */
export class TtsMulticast {
  private readonly queue: TtsResponse[] = []
  private readonly waiters: Array<() => void> = []
  private readonly subscriberIndexes: number[] = []
  private ended = false
  private fatal: Error | undefined
  private readonly resolvePumpDone: (value: boolean) => void
  private readonly rejectPumpDone: (err: unknown) => void

  readonly done: Promise<boolean>

  constructor(source: AsyncIterable<TtsResponse>) {
    let resolve!: (value: boolean) => void
    let reject!: (err: unknown) => void
    this.done = new Promise<boolean>((r, rj) => {
      resolve = r
      reject = rj
    })
    // Silence unhandled-rejection warnings when the caller never awaits
    // `done` (e.g. only iterates the buffer stream). Re-awaits still get the
    // rejection because the underlying promise state is unchanged.
    this.done.catch(() => {})
    this.resolvePumpDone = resolve
    this.rejectPumpDone = reject
    void this.pump(source)
  }

  subscribe(): AsyncGenerator<TtsResponse> {
    const subIdx = this.subscriberIndexes.length
    this.subscriberIndexes.push(0)
    return this.drain(subIdx)
  }

  private notify(): void {
    for (const fn of this.waiters.splice(0)) fn()
  }

  private trimConsumed(): void {
    if (this.subscriberIndexes.length === 0) return
    // `Number.POSITIVE_INFINITY` marks an unsubscribed slot; ignore those when
    // computing how far every live subscriber has advanced.
    const minIndex = Math.min(...this.subscriberIndexes)
    if (!Number.isFinite(minIndex)) return
    if (minIndex > 0) {
      this.queue.splice(0, minIndex)
      for (let j = 0; j < this.subscriberIndexes.length; j++) {
        const v = this.subscriberIndexes[j] ?? 0
        if (Number.isFinite(v)) this.subscriberIndexes[j] = v - minIndex
      }
    }
  }

  private unsubscribe(subIdx: number): void {
    // Park the slot at +Infinity instead of splicing so every other
    // subscriber's `subIdx` stays valid. `trimConsumed` filters these out.
    this.subscriberIndexes[subIdx] = Number.POSITIVE_INFINITY
    this.trimConsumed()
  }

  private async pump(source: AsyncIterable<TtsResponse>): Promise<void> {
    try {
      for await (const response of source) {
        // The server owns this response schema; per-frame Zod .parse() adds
        // non-trivial CPU overhead for large sentences with many PCM frames.
        // Rely on the discriminated union narrowing at the RPC boundary and
        // skip re-validation here.
        this.queue.push(response)
        this.notify()
        if (response.done) break
      }
    } catch (e) {
      this.fatal = e instanceof Error ? e : new Error(String(e))
    } finally {
      this.ended = true
      this.notify()
      if (this.fatal) {
        // Reject rather than resolving false so callers awaiting `done`
        // with no iteration — and callers iterating drain() — both see the
        // real error instead of a silent sentinel.
        this.rejectPumpDone(this.fatal)
      } else {
        this.resolvePumpDone(true)
      }
    }
  }

  private async *drain(subIdx: number): AsyncGenerator<TtsResponse> {
    // If the consumer breaks out of a `for await` (or calls `.return()` /
    // throws), this generator's finally block runs; release the slot so it
    // no longer pins `trimConsumed`'s min-index and the queue can be GC'd.
    try {
      while (true) {
        while ((this.subscriberIndexes[subIdx] ?? 0) < this.queue.length) {
          const currentIdx = this.subscriberIndexes[subIdx] ?? 0
          const item = this.queue[currentIdx] as TtsResponse
          this.subscriberIndexes[subIdx] = currentIdx + 1
          this.trimConsumed()
          yield item
        }
        if (this.fatal) throw this.fatal
        if (this.ended) return
        await new Promise<void>((resolve) => {
          this.waiters.push(resolve)
        })
      }
    } finally {
      this.unsubscribe(subIdx)
    }
  }
}

function buildTtsRequest(params: TtsClientParams, requestId: string): TtsRequest {
  return {
    ...params,
    type: 'textToSpeech',
    requestId
  }
}

function buildTextToSpeechStreamRequest(
  params: TextToSpeechStreamClientParams,
  requestId: string
): TextToSpeechStreamRequest {
  return {
    type: 'textToSpeechStream',
    modelId: params.modelId,
    requestId,
    inputType: params.inputType ?? 'text',
    ...(params.accumulateSentences !== undefined && {
      accumulateSentences: params.accumulateSentences
    }),
    ...(params.sentenceDelimiterPreset !== undefined && {
      sentenceDelimiterPreset: params.sentenceDelimiterPreset
    }),
    ...(params.maxBufferScalars !== undefined && {
      maxBufferScalars: params.maxBufferScalars
    }),
    ...(params.flushAfterMs !== undefined && {
      flushAfterMs: params.flushAfterMs
    }),
    ...(params.description !== undefined && { description: params.description }),
    ...(params.voiceDescription !== undefined && { voiceDescription: params.voiceDescription }),
    ...(params.voice !== undefined && { voice: params.voice }),
    ...(params.emotion !== undefined && { emotion: params.emotion }),
    ...(params.pitch !== undefined && { pitch: params.pitch }),
    ...(params.pace !== undefined && { pace: params.pace }),
    ...(params.expressivity !== undefined && { expressivity: params.expressivity }),
    ...(params.noise !== undefined && { noise: params.noise }),
    ...(params.reverb !== undefined && { reverb: params.reverb }),
    ...(params.quality !== undefined && { quality: params.quality }),
    // Per-request voice controls: CosyVoice3's and Qwen3-TTS's instruct, Audio8's
    // and Qwen3-TTS's reference pair.
    ...(params.instruct !== undefined && { instruct: params.instruct }),
    ...(params.referenceAudioSrc !== undefined && {
      referenceAudioSrc: params.referenceAudioSrc
    }),
    ...(params.referenceText !== undefined && { referenceText: params.referenceText })
  }
}

/**
 * Converts text to speech audio using a loaded TTS model.
 *
 * Three modes selected by `params.stream` and `params.sentenceStream`:
 *
 * - `stream: false` — collect all PCM samples and resolve once via
 *   `result.buffer` (`Promise<number[]>`). `bufferStream` is empty.
 * - `stream: true` (default) — yield PCM through `result.chunkStream`
 *   (`AsyncGenerator<Int16Array>`, one chunk per frame) or
 *   `result.bufferStream` (`AsyncGenerator<number>`, one sample at a time).
 *   `buffer` resolves to an empty array.
 * - `stream: true, sentenceStream: true` — also exposes `result.chunkUpdates`
 *   (`AsyncGenerator<TtsSentenceChunkUpdate>`) so callers can mux per-sentence
 *   metadata with the audio. Multiple consumers can iterate the response
 *   independently via the underlying `TtsMulticast`.
 *
 * MOSS models stream natively rather than by sentence: under `stream: true`
 * the whole text is one synthesis whose audio arrives every
 * `streamChunkTokens` codec frames (in one piece when that is unset), so
 * `durationTokens` and a MOSS-TTSD dialogue's reference transcripts apply to
 * the text as a whole. `sentenceStream: true` still splits a single-speaker
 * text; a dialogue rejects it. `sentenceStreamLocale` and
 * `sentenceStreamMaxChunkScalars` configure that splitting, so a MOSS request
 * rejects them unless it sets `sentenceStream: true`.
 *
 * `result.done` resolves to `true` when synthesis completes cleanly, `false`
 * if the consumer breaks out before the terminal frame, or rejects on a
 * pipeline error. Awaiting `done` is safe even when no stream is iterated.
 *
 * `result.sampleRate` resolves from the first audio frame (so it can be awaited
 * before draining the audio); `result.stats` and `result.stopReason` resolve
 * from the terminal frame. All three resolve — with `undefined` when the run
 * produced none — rather than reject. In `stream: true` mode (the default) the
 * run starts lazily: nothing is sent until `chunkStream` or `bufferStream` is
 * first iterated, so
 * `done`, `sampleRate`, `stats` and `stopReason` stay pending until then. In
 * `stream: false` and `sentenceStream: true` modes the run starts immediately.
 * Read `sampleRate` rather than assuming the engine default: `outputSampleRate`
 * and the LavaSR enhancer both change it.
 *
 * @param params - TTS request parameters (see `TtsClientParamsInput`).
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @returns A `TextToSpeechStreamResult` with `chunkStream`, `bufferStream`, `buffer`, `done`,
 *          `sampleRate`, `stats`, and (when `sentenceStream: true`)
 *          `chunkUpdates`.
 * @throws {TextToSpeechStreamFailedError} When `sentenceStream: true` is paired
 *         with `stream: false`, or when the underlying RPC stream errors.
 */
export function textToSpeech(
  params: TtsClientParamsInput,
  options?: RPCOptions
): TextToSpeechStreamResult {
  const parsed: TtsClientParams = parseClientInput(ttsClientParamsSchema, params)

  if (parsed.sentenceStream && !parsed.stream) {
    throw new TextToSpeechStreamFailedError(
      'textToSpeech: `sentenceStream: true` requires `stream: true`'
    )
  }

  // Minted client-side and surfaced synchronously on the result, the same way
  // `transcribe()` / `completion()` do, so a caller can cancel a run it has
  // only just started.
  const requestId = parsed.requestId ?? generateClientRequestId()
  const request = buildTtsRequest(parsed, requestId)

  if (parsed.stream && parsed.sentenceStream) {
    return sentenceStreamTts(request, options)
  }

  if (parsed.stream) {
    return plainStreamTts(request, options)
  }

  return collectTts(request, options)
}

// Adapts the raw RPC stream into the filtered `TtsResponse` source the
// multicast expects. Kept here (not inlined) so the multicast can be
// constructed in tests with a hand-rolled source instead.
async function* ttsResponseSource(
  request: TtsRequest,
  options: RPCOptions | undefined,
  side: TtsSideChannel
): AsyncGenerator<TtsResponse> {
  try {
    for await (const raw of streamRpc(request, options)) {
      if (raw.type !== 'textToSpeech') continue
      const response = withDecodedTtsPcm(raw)
      side.observe(response)
      yield response
    }
  } finally {
    // Reached on normal end, on error, and when the multicast's pump breaks
    // out on the terminal frame.
    side.settle()
  }
}

/**
 * The output rate and the runtime stats ride the response frames, but the
 * three result shapes below expose PCM through generators a caller may abandon
 * early. This collects both off the frames as they pass and hands them back as
 * promises that always RESOLVE — with `undefined` when the run produced none —
 * so `await result.sampleRate` can never hang or reject on its own.
 */
export type TtsSideChannel = {
  text: Promise<string | undefined>
  sampleRate: Promise<number | undefined>
  stats: Promise<TtsStats | undefined>
  stopReason: Promise<'completed' | 'cancelled' | undefined>
  speechTokenIds: Promise<number[] | undefined>
  observe(response: TtsResponse): void
  settle(): void
}

/** Exported for test use; not part of the public SDK surface. */
export function createTtsSideChannel(): TtsSideChannel {
  let resolveText!: (value: string | undefined) => void
  const text = new Promise<string | undefined>((resolve) => {
    resolveText = resolve
  })
  let seenText: string | undefined
  let resolveSampleRate!: (value: number | undefined) => void
  let resolveStats!: (value: TtsStats | undefined) => void
  let resolveStopReason!: (value: 'completed' | 'cancelled' | undefined) => void
  let resolveSpeechTokenIds!: (value: number[] | undefined) => void
  const sampleRate = new Promise<number | undefined>((resolve) => {
    resolveSampleRate = resolve
  })
  const stats = new Promise<TtsStats | undefined>((resolve) => {
    resolveStats = resolve
  })
  const stopReason = new Promise<'completed' | 'cancelled' | undefined>((resolve) => {
    resolveStopReason = resolve
  })
  const speechTokenIds = new Promise<number[] | undefined>((resolve) => {
    resolveSpeechTokenIds = resolve
  })

  let seenSampleRate: number | undefined
  let latestStats: TtsStats | undefined
  let seenStopReason: 'completed' | 'cancelled' | undefined
  // CosyVoice3 hands back one array per native synthesis; the chunked paths
  // run one per sentence, so the run's trajectory is their concatenation.
  let seenSpeechTokenIds: number[] | undefined
  let settled = false

  return {
    text,
    sampleRate,
    stats,
    stopReason,
    speechTokenIds,
    observe(response) {
      if (response.text !== undefined) seenText = response.text
      // Resolve on the FIRST frame that carries a rate, not at end of stream:
      // a caller opening an audio device wants it before draining the audio.
      // Promise resolution is idempotent, so settle() can still resolve the
      // undefined fallback for a run that never reported one.
      if (seenSampleRate === undefined && response.sampleRate !== undefined) {
        seenSampleRate = response.sampleRate
        resolveSampleRate(seenSampleRate)
      }
      if (response.stats !== undefined) latestStats = response.stats
      if (response.stopReason !== undefined) seenStopReason = response.stopReason
      if (response.speechTokenIds !== undefined) {
        // Append into one owned array: a spread per frame would copy every
        // token collected so far on each sentence of a long stream.
        seenSpeechTokenIds ??= []
        for (const id of response.speechTokenIds) seenSpeechTokenIds.push(id)
      }
    },
    settle() {
      if (settled) return
      settled = true
      resolveText(seenText)
      resolveSampleRate(seenSampleRate)
      resolveStats(latestStats)
      resolveStopReason(seenStopReason)
      resolveSpeechTokenIds(seenSpeechTokenIds)
    }
  }
}

function sentenceStreamTts(
  request: TtsRequest,
  options: RPCOptions | undefined
): TextToSpeechStreamResult {
  const side = createTtsSideChannel()
  const multicast = new TtsMulticast(ttsResponseSource(request, options, side))
  // Subscribe eagerly, synchronously — before pump() can push its first
  // item — so both subscribers see the full queue from index 0. If we
  // deferred subscribing until the generators were iterated, the first
  // consumer could trim the queue before the second ever registered,
  // silently dropping earlier frames.
  const audio = sentenceAudioViews(multicast.subscribe())
  const chunkSubscription = multicast.subscribe()

  return {
    bufferStream: audio.bufferStream,
    chunkStream: audio.chunkStream,
    chunkUpdates: sentenceChunkUpdates(chunkSubscription),
    buffer: Promise.resolve([]),
    done: multicast.done,
    requestId: request.requestId as string,
    text: side.text,
    sampleRate: side.sampleRate,
    stats: side.stats,
    stopReason: side.stopReason,
    speechTokenIds: side.speechTokenIds
  }
}

// Both audio views share ONE multicast subscription, so an un-iterated
// `chunkStream` cannot pin the queue for a caller that drains `bufferStream`
// and `chunkUpdates` only. Exported for test use; not part of the public
// surface.
export function sentenceAudioViews(subscription: AsyncGenerator<TtsResponse>): {
  bufferStream: AsyncGenerator<number>
  chunkStream: AsyncGenerator<Int16Array>
} {
  const chunkStream = pcmChunksOf(subscription)
  return { bufferStream: samplesOf(chunkStream), chunkStream }
}

export async function* pcmChunksOf(source: AsyncIterable<TtsResponse>): AsyncGenerator<Int16Array> {
  for await (const m of source) {
    if (m.buffer.length > 0) {
      yield Int16Array.from(m.buffer)
    }
    if (m.done) break
  }
}

export async function* samplesOf(chunks: AsyncIterable<Int16Array>): AsyncGenerator<number> {
  for await (const chunk of chunks) {
    yield* chunk
  }
}

async function* sentenceChunkUpdates(
  source: AsyncGenerator<TtsResponse>
): AsyncGenerator<TtsSentenceChunkUpdate> {
  for await (const m of source) {
    const hasAudio = m.buffer.length > 0
    const hasMeta =
      m.chunkIndex !== undefined ||
      (typeof m.sentenceChunk === 'string' && m.sentenceChunk.length > 0) ||
      m.speechTokenIds !== undefined
    if (hasAudio || hasMeta) {
      yield {
        buffer: hasAudio ? [...m.buffer] : [],
        ...(m.sampleRate !== undefined ? { sampleRate: m.sampleRate } : {}),
        ...(m.chunkIndex !== undefined ? { chunkIndex: m.chunkIndex } : {}),
        ...(typeof m.sentenceChunk === 'string' && m.sentenceChunk.length > 0
          ? { sentenceChunk: m.sentenceChunk }
          : {}),
        ...(m.isLast !== undefined ? { isLast: m.isLast } : {}),
        ...(m.speechTokenIds !== undefined ? { speechTokenIds: m.speechTokenIds } : {})
      }
    }
    if (m.done) break
  }
}

function plainStreamTts(
  request: TtsRequest,
  options: RPCOptions | undefined
): TextToSpeechStreamResult {
  let resolveDone!: (value: boolean) => void
  let rejectDone!: (err: unknown) => void
  const done = new Promise<boolean>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })
  done.catch(() => {})
  const side = createTtsSideChannel()
  // Both views share one lazy run; iterating either starts it.
  const chunkStream = plainTtsChunkStream(request, options, resolveDone, rejectDone, side)

  return {
    bufferStream: samplesOf(chunkStream),
    chunkStream,
    buffer: Promise.resolve([]),
    done,
    requestId: request.requestId as string,
    text: side.text,
    sampleRate: side.sampleRate,
    stats: side.stats,
    stopReason: side.stopReason,
    speechTokenIds: side.speechTokenIds
  }
}

async function* plainTtsChunkStream(
  request: TtsRequest,
  options: RPCOptions | undefined,
  resolveDone: (value: boolean) => void,
  rejectDone: (err: unknown) => void,
  side: TtsSideChannel
): AsyncGenerator<Int16Array> {
  let settled = false
  try {
    for await (const raw of streamRpc(request, options)) {
      if (raw.type !== 'textToSpeech') continue
      // See TtsMulticast.pump — skip per-frame Zod validation; the server is
      // the source of truth for this wire shape.
      // The side channel reads text, rate, stats and stopReason, never the
      // audio, so a `pcm` frame is decoded straight to the typed array callers
      // get instead of through an intermediate `number[]`.
      side.observe(raw)
      const chunk = raw.pcm !== undefined ? decodeTtsPcm(raw.pcm) : Int16Array.from(raw.buffer)
      if (chunk.length > 0) {
        yield chunk
      }
      if (raw.done) {
        settled = true
        resolveDone(true)
      }
    }
  } catch (e) {
    if (!settled) {
      settled = true
      rejectDone(e)
    }
    throw e
  } finally {
    // Consumer broke out of the for-await before `done` arrived; resolve
    // with `false` so `await result.done` never hangs.
    if (!settled) resolveDone(false)
    side.settle()
  }
}

function collectTts(
  request: TtsRequest,
  options: RPCOptions | undefined
): TextToSpeechStreamResult {
  let resolveDone!: (value: boolean) => void
  let rejectDone!: (err: unknown) => void
  const done = new Promise<boolean>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })
  done.catch(() => {})

  const side = createTtsSideChannel()

  return {
    bufferStream: emptyBufferStream(),
    chunkStream: emptyChunkStream(),
    buffer: collectTtsBuffer(request, options, resolveDone, rejectDone, side),
    done,
    requestId: request.requestId as string,
    text: side.text,
    sampleRate: side.sampleRate,
    stats: side.stats,
    stopReason: side.stopReason,
    speechTokenIds: side.speechTokenIds
  }
}

async function* emptyBufferStream(): AsyncGenerator<number> {
  // Non-streaming mode exposes no incremental buffer stream.
}

async function* emptyChunkStream(): AsyncGenerator<Int16Array> {}

async function collectTtsBuffer(
  request: TtsRequest,
  options: RPCOptions | undefined,
  resolveDone: (value: boolean) => void,
  rejectDone: (err: unknown) => void,
  side: TtsSideChannel
): Promise<number[]> {
  let buffer: number[] = []
  try {
    for await (const raw of streamRpc(request, options)) {
      if (raw.type !== 'textToSpeech') continue
      const response = withDecodedTtsPcm(raw)
      side.observe(response)
      buffer = buffer.concat(response.buffer)
      if (response.done) {
        resolveDone(true)
        break
      }
    }
    return buffer
  } catch (e) {
    rejectDone(e)
    throw e
  } finally {
    side.settle()
  }
}

export function encodeTextToSpeechFragment(textFragment: string | Uint8Array) {
  return typeof textFragment === 'string' ? new TextEncoder().encode(textFragment) : textFragment
}

/**
 * Duplex session: write UTF-8 text fragments (e.g. LLM token deltas) via `write`. Each string or
 * Uint8Array should be a complete UTF-8 fragment. The worker forwards them to the TTS streaming handler
 * (optional sentence accumulation via request fields). Iterate the session for `TextToSpeechStreamResponse`
 * lines (PCM in `buffer`, optional `chunkIndex` / `sentenceChunk`) until `done`.
 *
 * @param params - The loaded TTS model, input mode, buffering controls, and
 *   optional voice settings.
 * @param options - Optional timeout, profiling, and connection settings.
 * @returns A single-consumer duplex session for writing text fragments and
 *   iterating PCM response frames.
 * @throws {TextToSpeechStreamFailedError} When the session is iterated more
 *   than once, receives a server error, or is written after closing.
 */
export async function textToSpeechStream(
  params: TextToSpeechStreamClientParams,
  options?: RPCOptions
): Promise<TextToSpeechStreamSession> {
  const requestId = params.requestId ?? generateClientRequestId()
  const request = parseClientInput(
    textToSpeechStreamRequestSchema,
    buildTextToSpeechStreamRequest(params, requestId)
  )

  const { requestStream, responseStream } = await duplex(request, options)

  const responses = parseTextToSpeechStreamLines(responseStream)
  let consumed = false
  // `closed` flips on `end()` or `destroy()`. Without this guard a late
  // `write()` would propagate a raw Bare/Node "write after end" stream error
  // to the caller. Throwing a typed SDK error keeps the duplex session
  // surface predictable.
  let closed = false

  return {
    requestId,
    write(textFragment: string | Uint8Array) {
      if (closed) {
        throw new TextToSpeechStreamFailedError(
          'TextToSpeechStreamSession.write() called after end()/destroy()'
        )
      }
      requestStream.write(encodeTextToSpeechFragment(textFragment))
    },
    end() {
      if (closed) return
      closed = true
      requestStream.end()
    },
    destroy() {
      closed = true
      requestStream.destroy()
      responseStream.destroy()
    },
    [Symbol.asyncIterator]() {
      if (consumed) {
        // Return an iterator whose first .next() rejects asynchronously so
        // `for await` surfaces the error in the normal async-iteration
        // control flow instead of a synchronous throw from the iterator
        // protocol (which callers commonly forget to wrap in try/catch).
        return {
          next(): Promise<IteratorResult<TextToSpeechStreamResponse>> {
            return Promise.reject(
              new TextToSpeechStreamFailedError(
                'TextToSpeechStreamSession can only be iterated once'
              )
            )
          }
        } as AsyncIterator<TextToSpeechStreamResponse>
      }
      consumed = true
      return responses
    }
  }
}

export async function* parseTextToSpeechStreamLines(
  responseStream: DuplexReadable
): AsyncGenerator<TextToSpeechStreamResponse, void, unknown> {
  let buf = ''

  for await (const chunk of responseStream) {
    buf += chunk.toString()
    const lines = buf.split('\n')
    buf = lines.pop() || ''

    for (const line of lines) {
      const yielded = processTextToSpeechStreamLine(line)
      if (yielded === undefined) continue
      yield yielded
      // Close the stream after the terminal frame so consumers don't
      // depend on the server closing the socket to stop iteration.
      if (yielded.done) return
    }
  }

  if (buf.trim()) {
    const yielded = processTextToSpeechStreamLine(buf)
    if (yielded !== undefined) {
      yield yielded
    }
  }
}

function processTextToSpeechStreamLine(line: string): TextToSpeechStreamResponse | undefined {
  if (!line.trim()) {
    return undefined
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    logger.warn('textToSpeechStream: malformed JSON from server:', line)
    return undefined
  }

  const obj = parsed as Record<string, unknown>
  if (obj['type'] === 'error') {
    // The worker's error rides along as `cause` so its code survives.
    const frame = errorResponseSchema.safeParse(parsed)
    if (frame.success) {
      throw new TextToSpeechStreamFailedError(frame.data.message, reconstructError(frame.data))
    }
    throw new TextToSpeechStreamFailedError((obj['message'] as string) ?? 'Unknown server error')
  }

  return withDecodedTtsPcm(textToSpeechStreamResponseSchema.parse(parsed))
}

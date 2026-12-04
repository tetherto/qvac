import {
  errorResponseSchema,
  transcribeResponseSchema,
  transcribeStreamResponseSchema,
  type TranscribeRequest,
  type TranscribeResponse,
  type TranscribeClientParams,
  type RPCOptions,
  type TranscribeSegment,
  type TranscribeStreamRequest,
  type TranscribeStreamClientParams,
  type TranscribeStreamSession,
  type TranscribeStreamMetadataSession,
  type TranscribeStreamConversationSession,
  type TranscribeStreamEvent,
  type TranscribeStreamResponse,
  type TranscribeStats,
  type InferenceBackendDiagnostics
} from '@qvac/inference/surface'
import { stream, duplex, type DuplexReadable } from '@/client/rpc/rpc-client'
import { getClientLogger } from '@/logging'
import { TranscriptionFailedError } from '@/utils/errors-client'
import { reconstructError } from '@/client/rpc/rpc-error'
import { decoratePromise } from '@/utils/decorate-promise'
import { generateClientRequestId } from '@/client/api/client-request-id'

const logger = getClientLogger()

type TranscribeDuplexFactory = (
  request: TranscribeStreamRequest,
  options?: RPCOptions
) => ReturnType<typeof duplex>

function buildTranscribeRequest(
  params: TranscribeClientParams,
  requestId: string
): TranscribeRequest {
  return {
    type: 'transcribe',
    modelId: params.modelId,
    audioChunk:
      typeof params.audioChunk === 'string'
        ? { type: 'filePath', value: params.audioChunk }
        : { type: 'base64', value: params.audioChunk.toString('base64') },
    ...(params.prompt !== undefined && params.prompt !== null && { prompt: params.prompt }),
    ...(params.hotwords !== undefined && { hotwords: params.hotwords }),
    ...(params.maxNewTokens !== undefined && { maxNewTokens: params.maxNewTokens }),
    ...(params.metadata === true && { metadata: true }),
    requestId
  }
}

/**
 * Transcribe audio and return the complete text. Accepts either a file
 * path or an audio buffer.
 *
 * @param params - Transcription parameters.
 * @param params.modelId - The identifier of the transcription model to use
 * @param params.audioChunk - Audio input as either a file path (string) or audio buffer
 * @param params.prompt - Optional initial prompt to guide the transcription
 * @param params.metadata - When true, resolves to an array of transcript
 *                          segments (`{ text, startMs, endMs, append, id }`,
 *                          plus `isEndOfTurn` and `startsWord` on parakeet, and
 *                          `language`, `noSpeechProb`, `speakerTurnNext` and
 *                          `tokens` on whisper when the engine reports them)
 *                          instead of joined text.
 * @param options - Optional RPC options including per-call profiling
 * @returns A promise (decorated with `requestId`) resolving to the
 *          complete transcribed text, or — when `metadata` is true —
 *          the list of transcript segments in emission order. The
 *          `requestId` is reachable synchronously so callers can target
 *          this in-flight transcription with `cancel({ requestId })`
 *          before `await` resolves. `stats` resolves to the terminal engine
 *          statistics, including Parakeet's per-run Core ML usage.
 */
type TranscribeCall<T> = Promise<T> & {
  requestId: string
  stats: Promise<TranscribeStats | undefined>
}

export function transcribe(
  params: TranscribeClientParams & { metadata: true },
  options?: RPCOptions
): TranscribeCall<TranscribeSegment[]>
export function transcribe(
  params: TranscribeClientParams,
  options?: RPCOptions
): TranscribeCall<string>
export function transcribe(
  params: TranscribeClientParams,
  options?: RPCOptions
): TranscribeCall<string | TranscribeSegment[]> {
  return createTranscribeCall(params, options)
}

export function createTranscribeCall(
  params: TranscribeClientParams,
  options?: RPCOptions,
  responseStream: typeof stream = stream
): TranscribeCall<string | TranscribeSegment[]> {
  // Client-generated id surfaced synchronously on the returned promise
  // — same shape as `loadModel` / `downloadAsset` / `completion`. The
  // CLI cancel bridge in `qvac serve` binds `req.on('close')` to
  // `cancel({ requestId })` immediately after the call returns so a
  // client disconnect aborts the in-flight transcription.
  const requestId = generateClientRequestId()
  let resolveStats: (value: TranscribeStats | undefined) => void = () => {}
  let rejectStats: (error: unknown) => void = () => {}
  const stats = new Promise<TranscribeStats | undefined>((resolve, reject) => {
    resolveStats = resolve
    rejectStats = reject
  })
  stats.catch(() => {})
  const inner = runTranscribe(params, requestId, options, resolveStats, responseStream)
  inner.then(() => resolveStats(undefined), rejectStats)
  return decoratePromise(inner, { requestId, stats })
}

async function runTranscribe(
  params: TranscribeClientParams,
  requestId: string,
  options: RPCOptions | undefined,
  onStats: (stats: TranscribeStats | undefined) => void,
  responseStream: typeof stream
): Promise<string | TranscribeSegment[]> {
  const request = buildTranscribeRequest(params, requestId)

  if (params.metadata === true) {
    const segments: TranscribeSegment[] = []
    for await (const response of responseStream(request, options)) {
      if (response.type === 'transcribe') {
        const parsed = transcribeResponseSchema.parse(response)

        if (parsed.segment) {
          segments.push(parsed.segment)
        }

        if (parsed.done) {
          onStats(parsed.stats)
          break
        }
      }
    }
    return segments
  }

  let fullText = ''
  for await (const response of responseStream(request, options)) {
    if (response.type === 'transcribe') {
      const parsed = transcribeResponseSchema.parse(response)

      if (parsed.text) {
        fullText += parsed.text
      }

      if (parsed.done) {
        onStats(parsed.stats)
        break
      }
    }
  }
  return fullText
}

/**
 * @deprecated Pass audio via `transcribe()` instead. This overload will be
 * removed in the next major version.
 *
 * Streaming transcription with upfront audio: sends full audio, yields text
 * chunks as they arrive.
 *
 * @overloadLabel "Upfront audio (deprecated)"
 * @param params - Transcription parameters including audio source.
 * @param options - Optional RPC options including per-call profiling.
 * @returns An async generator yielding text chunks as they become available.
 */
export function transcribeStream(
  params: TranscribeClientParams & { metadata: true },
  options?: RPCOptions
): AsyncGenerator<TranscribeSegment>
export function transcribeStream(
  params: TranscribeClientParams,
  options?: RPCOptions
): AsyncGenerator<string>

/**
 * Opens a bidirectional streaming transcription session. Audio is streamed
 * in via `write()`, and transcription text is yielded as the model's VAD
 * detects complete speech segments.
 *
 * The returned session is single-use. Attempting to iterate a second
 * time will throw a `TranscriptionFailedError`.
 *
 * @overloadLabel "Bidirectional session"
 * @param params - Streaming transcription parameters.
 * @param params.modelId - The loaded transcription model to use
 * @param params.prompt - Optional initial prompt to guide transcription
 * @param params.metadata - When true, the session yields transcript segment
 *                          objects (`{ text, startMs, endMs, append, id }`,
 *                          plus `isEndOfTurn` and `startsWord` on parakeet, and
 *                          `language`, `noSpeechProb`, `speakerTurnNext` and
 *                          `tokens` on whisper when the engine reports them)
 *                          instead of plain text.
 * @param options - Optional RPC options including per-call profiling.
 * @returns A session object: call `write(audioChunk)` with a `Uint8Array`
 *          (Node `Buffer` is a `Uint8Array` subtype) to feed audio,
 *          iterate with `for await (...)` to receive transcription, and
 *          `end()` to signal end of audio. After consuming the iterator,
 *          await `session.stats` for terminal engine statistics.
 */
export function transcribeStream(
  params: TranscribeStreamClientParams & { emitVadEvents: true },
  options?: RPCOptions
): Promise<TranscribeStreamConversationSession>
export function transcribeStream(
  params: TranscribeStreamClientParams & {
    parakeetStreamingConfig: NonNullable<TranscribeStreamClientParams['parakeetStreamingConfig']>
  },
  options?: RPCOptions
): Promise<TranscribeStreamConversationSession>
export function transcribeStream(
  params: TranscribeStreamClientParams & { metadata: true },
  options?: RPCOptions
): Promise<TranscribeStreamMetadataSession>
export function transcribeStream(
  params: TranscribeStreamClientParams,
  options?: RPCOptions
): Promise<TranscribeStreamSession>

export function transcribeStream(
  params: TranscribeClientParams | TranscribeStreamClientParams,
  options?: RPCOptions
):
  | AsyncGenerator<string>
  | AsyncGenerator<TranscribeSegment>
  | Promise<TranscribeStreamSession>
  | Promise<TranscribeStreamMetadataSession>
  | Promise<TranscribeStreamConversationSession> {
  if ('audioChunk' in params && params.audioChunk !== undefined) {
    logger.warn('transcribeStream() with audioChunk is deprecated — use transcribe() instead.')
    if (params.metadata === true) {
      return transcribeStreamWithAudioMetadata(params, options)
    }
    return transcribeStreamWithAudio(params, options)
  }
  const streamParams = params as TranscribeStreamClientParams
  if (streamParams.emitVadEvents === true || streamParams.parakeetStreamingConfig !== undefined) {
    return transcribeStreamDuplexConversation(streamParams, options)
  }
  if (streamParams.metadata === true) {
    return transcribeStreamDuplexMetadata(streamParams, options)
  }
  return transcribeStreamDuplex(streamParams, options)
}

/**
 * Streams `transcribe` wire responses for an upfront-audio request and yields
 * the value extracted from each response frame until `done` is seen.
 */
async function* streamTranscribeValues<T>(
  params: TranscribeClientParams,
  options: RPCOptions | undefined,
  extract: (parsed: TranscribeResponse) => T | undefined
): AsyncGenerator<T> {
  const request = buildTranscribeRequest(params, generateClientRequestId())

  for await (const response of stream(request, options)) {
    if (response.type === 'transcribe') {
      const parsed = transcribeResponseSchema.parse(response)
      const value = extract(parsed)
      if (value !== undefined) yield value
      if (parsed.done) break
    }
  }
}

function transcribeStreamWithAudio(
  params: TranscribeClientParams,
  options?: RPCOptions
): AsyncGenerator<string> {
  return streamTranscribeValues(params, options, (parsed) =>
    parsed.text ? parsed.text : undefined
  )
}

function transcribeStreamWithAudioMetadata(
  params: TranscribeClientParams,
  options?: RPCOptions
): AsyncGenerator<TranscribeSegment> {
  return streamTranscribeValues(params, options, (parsed) => parsed.segment)
}

function buildTranscribeStreamRequest(
  params: TranscribeStreamClientParams
): TranscribeStreamRequest {
  return {
    type: 'transcribeStream',
    modelId: params.modelId,
    ...(params.prompt && { prompt: params.prompt }),
    ...(params.metadata === true && { metadata: true }),
    ...(params.emitVadEvents === true && { emitVadEvents: true }),
    ...(params.endOfTurnSilenceMs !== undefined && {
      endOfTurnSilenceMs: params.endOfTurnSilenceMs
    }),
    ...(params.vadRunIntervalMs !== undefined && {
      vadRunIntervalMs: params.vadRunIntervalMs
    }),
    ...(params.parakeetStreamingConfig && {
      parakeetStreamingConfig: params.parakeetStreamingConfig
    })
  }
}

/**
 * Shared duplex session factory. The per-call line processor decides whether
 * to surface strings or segments; `sessionName` is only used to label the
 * "already iterated" error so callers see the correct session type.
 */
export async function createTranscribeStreamSession<T>(
  params: TranscribeStreamClientParams,
  options: RPCOptions | undefined,
  process: (
    line: string,
    onTerminal: (
      stats: TranscribeStats | undefined,
      diagnostics: InferenceBackendDiagnostics | undefined
    ) => void
  ) => T | undefined | null,
  sessionName: string,
  duplexFactory: TranscribeDuplexFactory = duplex
): Promise<{
  stats: Promise<TranscribeStats | undefined>
  diagnostics: Promise<InferenceBackendDiagnostics | undefined>
  write(audioChunk: Uint8Array): void
  end(): void
  destroy(): void
  [Symbol.asyncIterator](): AsyncIterator<T>
}> {
  const request = buildTranscribeStreamRequest(params)

  const { requestStream, responseStream } = await duplexFactory(request, options)

  let statsSettled = false
  let resolveStatsPromise: (stats: TranscribeStats | undefined) => void = () => {}
  let rejectStatsPromise: (error: unknown) => void = () => {}
  const stats = new Promise<TranscribeStats | undefined>((resolve, reject) => {
    resolveStatsPromise = resolve
    rejectStatsPromise = reject
  })
  stats.catch(() => {})

  function resolveStats(value: TranscribeStats | undefined) {
    if (statsSettled) return
    statsSettled = true
    resolveStatsPromise(value)
  }

  function rejectStats(error: unknown) {
    if (statsSettled) return
    statsSettled = true
    rejectStatsPromise(error)
  }

  // Settled from the same terminal frame as `stats`, and on the same paths:
  // resolved empty when the stream closes without one, rejected on error.
  let diagnosticsSettled = false
  let resolveDiagnosticsPromise: (value: InferenceBackendDiagnostics | undefined) => void = () => {}
  let rejectDiagnosticsPromise: (error: unknown) => void = () => {}
  const diagnostics = new Promise<InferenceBackendDiagnostics | undefined>((resolve, reject) => {
    resolveDiagnosticsPromise = resolve
    rejectDiagnosticsPromise = reject
  })
  diagnostics.catch(() => {})

  function resolveDiagnostics(value: InferenceBackendDiagnostics | undefined) {
    if (diagnosticsSettled) return
    diagnosticsSettled = true
    resolveDiagnosticsPromise(value)
  }

  function rejectDiagnostics(error: unknown) {
    if (diagnosticsSettled) return
    diagnosticsSettled = true
    rejectDiagnosticsPromise(error)
  }

  function resolveTerminal(
    statsValue: TranscribeStats | undefined,
    diagnosticsValue: InferenceBackendDiagnostics | undefined
  ) {
    resolveStats(statsValue)
    resolveDiagnostics(diagnosticsValue)
  }

  function resolveEmptyTerminal() {
    resolveTerminal(undefined, undefined)
  }

  function rejectTerminal(error: unknown) {
    rejectStats(error)
    rejectDiagnostics(error)
  }

  function processResponse(line: string) {
    return process(line, resolveTerminal)
  }

  const responses = parseLines(
    responseStream,
    processResponse,
    resolveEmptyTerminal,
    rejectTerminal
  )
  let consumed = false

  return {
    stats,
    diagnostics,
    write(audioChunk: Uint8Array) {
      requestStream.write(audioChunk)
    },
    end() {
      requestStream.end()
    },
    destroy() {
      resolveEmptyTerminal()
      requestStream.destroy()
      responseStream.destroy()
    },
    [Symbol.asyncIterator]() {
      if (consumed) {
        throw new TranscriptionFailedError(`${sessionName} can only be iterated once`)
      }
      consumed = true
      return responses
    }
  }
}

function transcribeStreamDuplex(
  params: TranscribeStreamClientParams,
  options?: RPCOptions
): Promise<TranscribeStreamSession> {
  return createTranscribeStreamSession(params, options, processLine, 'TranscribeStreamSession')
}

function transcribeStreamDuplexMetadata(
  params: TranscribeStreamClientParams,
  options?: RPCOptions
): Promise<TranscribeStreamMetadataSession> {
  return createTranscribeStreamSession(
    params,
    options,
    processLineMetadata,
    'TranscribeStreamMetadataSession'
  )
}

function transcribeStreamDuplexConversation(
  params: TranscribeStreamClientParams,
  options?: RPCOptions
): Promise<TranscribeStreamConversationSession> {
  const wantsMetadata = params.metadata === true
  return createTranscribeStreamSession(
    params,
    options,
    (line, onTerminal) => processLineConversation(line, wantsMetadata, onTerminal),
    'TranscribeStreamConversationSession'
  )
}

/**
 * Line-delimited parser: reads newline-separated frames from a duplex
 * response stream, passes each non-empty line through `process`, and yields
 * whatever values it returns. `null` from `process` terminates the stream.
 */
async function* parseLines<T>(
  responseStream: DuplexReadable,
  process: (line: string) => T | undefined | null,
  onClose: () => void,
  onError: (error: unknown) => void
): AsyncGenerator<T> {
  let buf = ''

  try {
    for await (const chunk of responseStream) {
      buf += chunk.toString()
      const lines = buf.split('\n')
      buf = lines.pop() || ''

      for (const line of lines) {
        const result = process(line)
        if (result === null) return
        if (result !== undefined) yield result
      }
    }

    // Process any residual data after stream ends
    if (buf.trim()) {
      const result = process(buf)
      if (result !== null && result !== undefined) yield result
    }
  } catch (error) {
    onError(error)
    throw error
  } finally {
    onClose()
  }
}

function parseResponseLine(line: string): TranscribeStreamResponse | null {
  if (!line.trim()) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    logger.warn('transcribeStream: malformed JSON from server:', line)
    return null
  }

  const obj = parsed as Record<string, unknown>
  if (obj['type'] === 'error') {
    // The worker's error rides along as `cause` so its code survives.
    const frame = errorResponseSchema.safeParse(parsed)
    if (frame.success) {
      throw new TranscriptionFailedError(frame.data.message, reconstructError(frame.data))
    }
    throw new TranscriptionFailedError((obj['message'] as string) ?? 'Unknown server error')
  }

  return transcribeStreamResponseSchema.parse(parsed)
}

/**
 * Shared wire-frame decoder. Returns `null` for the terminal `done` frame,
 * `undefined` for frames the caller should skip, or the value extracted from
 * the frame.
 */
function processWith<T>(
  line: string,
  extract: (response: TranscribeStreamResponse) => T | undefined,
  onTerminal: (
    stats: TranscribeStats | undefined,
    diagnostics: InferenceBackendDiagnostics | undefined
  ) => void
): T | undefined | null {
  const response = parseResponseLine(line)
  if (response === null) return undefined
  if (response.error) throw new TranscriptionFailedError(response.error)
  if (response.done) {
    onTerminal(response.stats, response.diagnostics)
    return null
  }
  return extract(response)
}

export function processLine(
  line: string,
  onTerminal: (
    stats: TranscribeStats | undefined,
    diagnostics: InferenceBackendDiagnostics | undefined
  ) => void
): string | undefined | null {
  return processWith(
    line,
    (response) => (response.text?.trim() ? response.text : undefined),
    onTerminal
  )
}

function processLineMetadata(
  line: string,
  onTerminal: (
    stats: TranscribeStats | undefined,
    diagnostics: InferenceBackendDiagnostics | undefined
  ) => void
): TranscribeSegment | undefined | null {
  return processWith(line, (response) => response.segment, onTerminal)
}

export function processLineConversation(
  line: string,
  wantsMetadata: boolean,
  onTerminal: (
    stats: TranscribeStats | undefined,
    diagnostics: InferenceBackendDiagnostics | undefined
  ) => void
): TranscribeStreamEvent | undefined | null {
  return processWith(
    line,
    (response) => {
      if (response.vad) {
        return {
          type: 'vad',
          speaking: response.vad.speaking,
          probability: response.vad.probability,
          ...(response.vad.source && { source: response.vad.source }),
          ...(response.vad.timestamp !== undefined && { timestamp: response.vad.timestamp }),
          ...(response.vad.chunkIndex !== undefined && { chunkIndex: response.vad.chunkIndex }),
          ...(response.vad.speakerId !== undefined && { speakerId: response.vad.speakerId })
        }
      }
      if (response.endOfTurn) {
        if (response.endOfTurn.source === 'whisper') {
          return {
            type: 'endOfTurn',
            source: 'whisper',
            silenceDurationMs: response.endOfTurn.silenceDurationMs
          }
        }
        const { timestamp, chunkIndex, confidence } = response.endOfTurn
        return {
          type: 'endOfTurn',
          source: 'parakeet',
          ...(timestamp !== undefined && { timestamp }),
          ...(chunkIndex !== undefined && { chunkIndex }),
          ...(confidence !== undefined && { confidence })
        }
      }
      if (wantsMetadata) {
        if (response.segment) {
          return { type: 'segment', segment: response.segment }
        }
        return undefined
      }
      if (response.text && response.text.trim()) {
        return { type: 'text', text: response.text }
      }
      return undefined
    },
    onTerminal
  )
}

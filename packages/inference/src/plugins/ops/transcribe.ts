import { requestParent, type PluginHandlerContext } from '@/schemas/plugin'
import { type AnyModel, getModel, getModelConfig, getModelEntry } from '@/runtime/model-registry'
import {
  ModelType,
  type TranscribeParams,
  type TranscribeSegment,
  type TranscribeStats,
  type TranscribeStreamEvent,
  type WhisperConfig,
  type AudioFormat,
  type ParakeetStreamingRunConfig
} from '@/schemas/index'
import type ASRGgml from '@qvac/asr-ggml'
import type Buffer from 'bare-buffer'
import { createAudioStream } from '@/utils/audio-input'
import { untilAborted } from '@/utils/until-aborted'
import { getEngineLogger } from '@/logging/index'
import { InferenceCancelledError, TranscriptionFailedError } from '@/errors/index'
import type { TranscribeResponse } from '@/utils/addon-responses'
import { nowMs } from '@/profiling/index'
import { buildStreamResult } from '@/profiling/model-execution'
import { buildAsrBackendDiagnostics } from '@/utils/asr-diagnostics'
import type { InferenceBackendDiagnostics } from '@/schemas/index'
import {
  assertMetadataSupported,
  toTranscribeSegment,
  type AsrAddonSegment
} from '@/utils/transcribe-metadata'
import { joinSegmentText } from '@/utils/transcript-text'
import { getRequestRegistry, withRequestContext } from '@/runtime/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { isEndOfTurnEvent, isVadEvent, toEndOfTurnEvent, toVadStateEvent } from '@/utils/asr-events'
import { buildWhisperReloadConfig } from '@/plugins/builtin/asr-ggml/config'

export { assertMetadataSupported, toTranscribeSegment, type AsrAddonSegment }

type StreamingSegment = ASRGgml.TranscriptionSegment
type StreamingModelOutput = ASRGgml.ASRStreamOutput

interface StreamingModelResponse {
  stats?: TranscribeResponse['stats']
  iterate(): AsyncIterable<StreamingModelOutput>
  await(): Promise<unknown>
}

interface WhisperRunStreamingOpts {
  emitVadEvents?: boolean
  endOfTurnSilenceMs?: number
  vadRunIntervalMs?: number
}

type ParakeetRunStreamingOpts = ParakeetStreamingRunConfig

type RunStreamingOpts = WhisperRunStreamingOpts | ParakeetRunStreamingOpts

interface StreamableModel {
  runStreaming(
    audioStream: AsyncIterable<Buffer>,
    opts?: RunStreamingOpts
  ): Promise<StreamingModelResponse>
}

async function* iterateAll<T>(source: AsyncIterable<T>): AsyncGenerator<T> {
  yield* source
}

function hasRunStreaming(model: AnyModel): model is AnyModel & StreamableModel {
  return 'runStreaming' in model && typeof model.runStreaming === 'function'
}

const SILENCE_MARKERS: Record<string, string> = {
  [ModelType.whispercppTranscription]: '[BLANK_AUDIO]',
  [ModelType.parakeetTranscription]: '[No speech detected]'
}

/**
 * Engines whose native segment text can arrive trimmed (MOSS segments, Parakeet
 * speaker turns), so plain text joins the segments with `joinSegmentText`.
 * whisper.cpp segments carry their own leading
 * space and, with `maxLen`, can split mid-word or before punctuation, so
 * whisper keeps the verbatim join.
 */
const TRIMMED_SEGMENT_ENGINES: readonly string[] = [
  ModelType.parakeetTranscription,
  ModelType.mossTranscribe
]

function getEngineModelType(modelId: string): string {
  const entry = getModelEntry(modelId)
  if (!entry) return ''
  return entry.local.modelType
}

function getAudioFormat(modelId: string, engineType: string): AudioFormat {
  if (engineType === ModelType.whispercppTranscription) {
    const config = getModelConfig(modelId) as WhisperConfig
    return (config.audioFormat as AudioFormat) || 's16le'
  }
  return 's16le'
}

async function applyPrompt(
  modelId: string,
  prompt: string | undefined,
  engineType: string
): Promise<WhisperConfig | null> {
  if (engineType !== ModelType.whispercppTranscription || !prompt) {
    return null
  }

  const model = getModel(modelId)
  if (typeof model.reload !== 'function') return null

  const originalConfig = getModelConfig(modelId) as WhisperConfig
  await model.reload(buildWhisperReloadConfig({ ...originalConfig, initialPrompt: prompt }))

  return originalConfig
}

async function restorePrompt(modelId: string, originalConfig: WhisperConfig): Promise<void> {
  const model = getModel(modelId)
  if (typeof model.reload !== 'function') return

  await model.reload(buildWhisperReloadConfig({ ...originalConfig, initialPrompt: '' }))
}

type TranscribeReturn = {
  modelExecutionMs: number
  stats?: TranscribeStats
  diagnostics?: InferenceBackendDiagnostics
}

function mapTranscribeStats(stats: TranscribeResponse['stats']): TranscribeStats {
  return {
    ...(stats?.audioDurationMs !== undefined && {
      audioDuration: stats.audioDurationMs
    }),
    ...(stats?.realTimeFactor !== undefined && {
      realTimeFactor: stats.realTimeFactor
    }),
    ...(stats?.tokensPerSecond !== undefined && {
      tokensPerSecond: stats.tokensPerSecond
    }),
    ...(stats?.totalTokens !== undefined && {
      totalTokens: stats.totalTokens
    }),
    ...(stats?.totalSegments !== undefined && {
      totalSegments: stats.totalSegments
    }),
    ...(stats?.whisperEncodeMs !== undefined && {
      whisperEncodeTime: stats.whisperEncodeMs
    }),
    ...(stats?.whisperDecodeMs !== undefined && {
      whisperDecodeTime: stats.whisperDecodeMs
    }),
    ...(stats?.encoderMs !== undefined && {
      encoderTime: stats.encoderMs
    }),
    ...(stats?.decoderMs !== undefined && {
      decoderTime: stats.decoderMs
    }),
    ...(stats?.melSpecMs !== undefined && {
      melSpecTime: stats.melSpecMs
    }),
    ...(stats?.backendDevice !== undefined && {
      backendDevice: stats.backendDevice
    }),
    ...(stats?.backendId !== undefined && {
      backendId: stats.backendId
    }),
    ...(stats?.gpuUnsupported !== undefined && {
      gpuUnsupported: stats.gpuUnsupported
    }),
    ...(stats?.gpuMemTotalMb !== undefined && {
      gpuMemTotalMb: stats.gpuMemTotalMb
    }),
    ...(stats?.gpuMemFreeMb !== undefined && {
      gpuMemFreeMb: stats.gpuMemFreeMb
    }),
    ...(stats?.totalTime !== undefined && { totalTime: stats.totalTime }),
    ...(stats?.totalWallMs !== undefined && { totalWallMs: stats.totalWallMs }),
    ...(stats?.totalSamples !== undefined && { totalSamples: stats.totalSamples }),
    ...(stats?.processCalls !== undefined && { processCalls: stats.processCalls }),
    ...(stats?.whisperSampleMs !== undefined && {
      whisperSampleMs: stats.whisperSampleMs
    }),
    ...(stats?.whisperBatchdMs !== undefined && {
      whisperBatchdMs: stats.whisperBatchdMs
    }),
    ...(stats?.whisperPromptMs !== undefined && {
      whisperPromptMs: stats.whisperPromptMs
    }),
    ...(stats?.totalTranscriptions !== undefined && {
      totalTranscriptions: stats.totalTranscriptions
    }),
    ...(stats?.modelLoadMs !== undefined && { modelLoadMs: stats.modelLoadMs }),
    ...(stats?.totalEncodedFrames !== undefined && {
      totalEncodedFrames: stats.totalEncodedFrames
    }),
    ...(stats?.encoderOnCoreml !== undefined && {
      encoderOnCoreml: stats.encoderOnCoreml
    }),
    ...(stats?.encoderUsedCoreml !== undefined && {
      encoderUsedCoreml: stats.encoderUsedCoreml
    }),
    ...(stats?.decoderUsedCoreml !== undefined && {
      decoderUsedCoreml: stats.decoderUsedCoreml
    }),
    ...(stats?.aoscActive !== undefined && { aoscActive: stats.aoscActive }),
    // MOSS-Transcribe-Diarize reports its counters under its own names. Its
    // stage timings land on the shared encoder/decoder fields and its segment
    // count on `totalSegments`; the token counts and prefill are MOSS-only.
    ...(stats?.segments !== undefined && { totalSegments: stats.segments }),
    ...(stats?.encodeMs !== undefined && { encoderTime: stats.encodeMs }),
    ...(stats?.decodeMs !== undefined && { decoderTime: stats.decodeMs }),
    ...(stats?.prefillMs !== undefined && { prefillTime: stats.prefillMs }),
    ...(stats?.audioTokens !== undefined && { audioTokens: stats.audioTokens }),
    ...(stats?.promptTokens !== undefined && { promptTokens: stats.promptTokens }),
    ...(stats?.generatedTokens !== undefined && {
      generatedTokens: stats.generatedTokens
    })
  }
}

export function transcribe(
  params: TranscribeParams & { metadata: true },
  requestId?: string,
  sessionId?: string,
  context?: PluginHandlerContext
): AsyncGenerator<TranscribeSegment, TranscribeReturn, void>
export function transcribe(
  params: TranscribeParams,
  requestId?: string,
  sessionId?: string,
  context?: PluginHandlerContext
): AsyncGenerator<string, TranscribeReturn, void>
export async function* transcribe(
  params: TranscribeParams,
  requestId?: string,
  sessionId?: string,
  context?: PluginHandlerContext
): AsyncGenerator<string | TranscribeSegment, TranscribeReturn, void> {
  const { modelId, metadata } = params

  // Open a request-scoped lifecycle. The registry routes
  // `cancel({ requestId })` and `cancel({ modelId, kind: "transcribe" })`
  // through this context. Falls back to a generated id if the
  // caller didn't send one.
  await using ctx = await getRequestRegistry().begin({
    requestId: requestId ?? generateRandomRequestId(),
    sessionId,
    ...requestParent(context),
    kind: 'transcribe',
    modelId
  })
  // A request cancelled while it queued holds no slot; the model-wide
  // `addon.cancel()` below would stop the job that does.
  if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
  const requestLogger = withRequestContext(getEngineLogger(), ctx)

  const engineType = getEngineModelType(modelId)
  const hasMossOptions = params.hotwords !== undefined || params.maxNewTokens !== undefined
  if (engineType !== ModelType.mossTranscribe && hasMossOptions) {
    throw new TranscriptionFailedError(
      'hotwords and maxNewTokens require a MOSS-Transcribe-Diarize model'
    )
  }
  if (
    engineType === ModelType.mossTranscribe &&
    params.prompt !== undefined &&
    params.hotwords?.length
  ) {
    throw new TranscriptionFailedError('MOSS prompt cannot be combined with hotwords')
  }
  assertMetadataSupported(modelId, engineType, metadata)
  const silenceMarker = SILENCE_MARKERS[engineType] ?? ''
  const segmentsAreTrimmed = TRIMMED_SEGMENT_ENGINES.includes(engineType)
  const audioFormat = getAudioFormat(modelId, engineType)

  const originalConfig = await applyPrompt(modelId, params.prompt, engineType)
  if (originalConfig) {
    // `restorePrompt` runs on every exit path — happy, throw, cancel —
    // via the scope. LIFO unwinding pairs with the addon-cancel detach
    // below.
    ctx.scope.defer(() => restorePrompt(modelId, originalConfig))
  }

  const model = getModel(modelId)

  // Hard-cancel wiring: whisper.cpp / parakeet expose model-wide
  // `addon.cancel()`. The listener forwards an abort so the
  // currently-running transcription stops decoding ASAP. The
  // `if (ctx.signal.aborted) break` guard inside the iterate loop is
  // the soft-cancel safety net for the case where the abort fires
  // between the addon flag flipping and the iterator's next pull.
  const onAbort = () => {
    const addon = model.addon
    if (addon?.cancel) {
      addon.cancel.call(addon).catch((err: unknown) => {
        requestLogger.warn(
          `[cancel] addon.cancel() rejected during abort for modelId=${modelId}: ${err instanceof Error ? err.message : String(err)}`
        )
      })
    }
  }
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  if (ctx.signal.aborted) onAbort()
  ctx.scope.defer(() => {
    ctx.signal.removeEventListener('abort', onAbort)
  })

  const audioStream = await createAudioStream(params.audioChunk, audioFormat)

  const modelStart = nowMs()
  const runOptions =
    engineType === ModelType.mossTranscribe
      ? {
          ...(params.prompt !== undefined && { prompt: params.prompt }),
          ...(params.hotwords !== undefined && { hotwords: params.hotwords }),
          ...(params.maxNewTokens !== undefined && { maxNewTokens: params.maxNewTokens })
        }
      : undefined
  const response = (await model.run(audioStream, runOptions)) as unknown as TranscribeResponse

  for await (const output of response.iterate()) {
    if (ctx.signal.aborted) break
    // Counted before filtering: an update that carries only silence yields nothing.
    ctx.touch()
    requestLogger.debug('Streaming Transcription Update:', output)

    const chunks = (Array.isArray(output) ? output : [output]) as AsrAddonSegment[]

    if (metadata) {
      for (const chunk of chunks) {
        if (!carriesSegment(chunk, silenceMarker)) continue
        yield toTranscribeSegment(chunk)
      }
      continue
    }

    const spoken = chunks.filter((chunk) => !silenceMarker || !chunk.text.includes(silenceMarker))
    const text = segmentsAreTrimmed
      ? joinSegmentText(spoken)
      : spoken.map((chunk) => chunk.text).join('')

    if (text.trim()) {
      yield text
    }
  }
  const modelExecutionMs = nowMs() - modelStart
  const mapped = mapTranscribeStats(response.stats)
  const diagnostics = buildAsrBackendDiagnostics(mapped)
  return {
    ...buildStreamResult(modelExecutionMs, mapped),
    ...(diagnostics && { diagnostics })
  }
}

export interface TranscribeStreamOpts {
  emitVadEvents?: boolean
  endOfTurnSilenceMs?: number
  vadRunIntervalMs?: number
  parakeetStreamingConfig?: ParakeetStreamingRunConfig
}

function buildRunStreamingOpts(
  engineType: string,
  opts?: TranscribeStreamOpts
): RunStreamingOpts | undefined {
  if (engineType === ModelType.parakeetTranscription) {
    return opts?.parakeetStreamingConfig
  }

  const runOpts: WhisperRunStreamingOpts = {}
  if (opts?.emitVadEvents) runOpts.emitVadEvents = true
  if (opts?.endOfTurnSilenceMs !== undefined) {
    runOpts.endOfTurnSilenceMs = opts.endOfTurnSilenceMs
  }
  if (opts?.vadRunIntervalMs !== undefined) {
    runOpts.vadRunIntervalMs = opts.vadRunIntervalMs
  }
  return runOpts
}

export function transcribeStream(
  modelId: string,
  audioInputStream: AsyncIterable<Buffer>,
  prompt: string | undefined,
  metadata: true,
  opts?: TranscribeStreamOpts,
  requestId?: string,
  sessionId?: string,
  context?: PluginHandlerContext
): AsyncGenerator<TranscribeSegment | TranscribeStreamEvent, TranscribeReturn, void>
export function transcribeStream(
  modelId: string,
  audioInputStream: AsyncIterable<Buffer>,
  prompt?: string,
  metadata?: boolean,
  opts?: TranscribeStreamOpts,
  requestId?: string,
  sessionId?: string,
  context?: PluginHandlerContext
): AsyncGenerator<string | TranscribeStreamEvent, TranscribeReturn, void>
export async function* transcribeStream(
  modelId: string,
  audioInputStream: AsyncIterable<Buffer>,
  prompt?: string,
  metadata?: boolean,
  opts?: TranscribeStreamOpts,
  requestId?: string,
  sessionId?: string,
  context?: PluginHandlerContext
): AsyncGenerator<string | TranscribeSegment | TranscribeStreamEvent, TranscribeReturn, void> {
  // Same `kind: "transcribe"` as the unary variant — the registry
  // doesn't distinguish streaming vs non-streaming variants of the same
  // operation, so `cancel({ modelId, kind: "transcribe" })` cancels
  // either shape.
  await using ctx = await getRequestRegistry().begin({
    requestId: requestId ?? generateRandomRequestId(),
    sessionId,
    ...requestParent(context),
    kind: 'transcribe',
    modelId
  })
  if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
  const requestLogger = withRequestContext(getEngineLogger(), ctx)

  const engineType = getEngineModelType(modelId)
  assertMetadataSupported(modelId, engineType, metadata)
  const silenceMarker = SILENCE_MARKERS[engineType] ?? ''

  const originalConfig = await applyPrompt(modelId, prompt, engineType)
  if (originalConfig) {
    ctx.scope.defer(() => restorePrompt(modelId, originalConfig))
  }

  const model = getModel(modelId)

  if (!hasRunStreaming(model)) {
    throw new TranscriptionFailedError(`Model ${modelId} does not support streaming transcription`)
  }

  // A streaming session ends when its input ends, so an abort ends the input
  // and the session drains the audio it already has, yielding nothing more.
  // The model-wide `addon.cancel()` the unary path uses is not safe here: a
  // parakeet stream cancelled that way leaves its stream state to the next
  // session, whose output starts with the cancelled session's audio and never
  // ends.
  const input = untilAborted(iterateAll(audioInputStream), ctx.signal)

  const runOpts = buildRunStreamingOpts(engineType, opts)
  const modelStart = nowMs()
  const response = await model.runStreaming(input, runOpts)

  for await (const output of response.iterate()) {
    if (ctx.signal.aborted) continue
    // Counted before filtering: an update that carries only silence yields nothing.
    ctx.touch()
    requestLogger.debug('Live Transcription Update:', output)

    if (!Array.isArray(output)) {
      if (isVadEvent(output)) {
        yield {
          type: 'vad',
          ...toVadStateEvent(output)
        }
        continue
      }
      if (isEndOfTurnEvent(output)) {
        const event = toEndOfTurnEvent(output)
        if (event) {
          yield {
            type: 'endOfTurn',
            ...event
          }
        }
        continue
      }
      yield* emitSegment(output, metadata, silenceMarker)
      continue
    }

    for (const segment of output) {
      yield* emitSegment(segment, metadata, silenceMarker)
    }
  }

  await response.await()
  const modelExecutionMs = nowMs() - modelStart
  const mapped = mapTranscribeStats(response.stats)
  const diagnostics = buildAsrBackendDiagnostics(mapped)
  return {
    ...buildStreamResult(modelExecutionMs, mapped),
    ...(diagnostics && { diagnostics })
  }
}

/**
 * Whether a native segment becomes a metadata segment. Text-less segments are
 * dropped, except an explicit final marker: parakeet streaming closes a chunk
 * with `isFinal: true` and no text, and that marker is the only finality signal
 * the caller gets for the chunk.
 */
function carriesSegment(
  segment: { text: string; isFinal?: boolean },
  silenceMarker: string
): boolean {
  if (!segment.text) return segment.isFinal === true
  return !silenceMarker || !segment.text.includes(silenceMarker)
}

function* emitSegment(
  segment: StreamingSegment,
  metadata: boolean | undefined,
  silenceMarker: string
): Generator<string | TranscribeSegment | TranscribeStreamEvent> {
  if (metadata) {
    if (carriesSegment(segment, silenceMarker)) yield toTranscribeSegment(segment)
    return
  }
  if (!segment.text) {
    return
  }
  if (silenceMarker && segment.text.includes(silenceMarker)) {
    return
  }
  if (segment.text.trim()) {
    yield segment.text
  }
}

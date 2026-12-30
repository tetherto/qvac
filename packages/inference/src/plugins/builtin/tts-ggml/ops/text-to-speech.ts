import type { PluginHandlerContext } from '@/schemas/plugin'
import { getMossJobOptions } from './moss-options'
import type { AbortSignal } from 'bare-abort-controller'
import { splitTtsText } from '@qvac/tts-ggml/text-chunker'
import { getModel, getModelConfig } from '@/runtime/model-registry'
import { ttsRequestSchema, type TtsRequest, type TtsStats } from '@/schemas/index'
import { nowMs } from '@/profiling/index'
import { buildStreamResult, hasDefinedValues } from '@/profiling/model-execution'
import type { TtsResponse, TtsStats as AddonTtsStats } from '@/utils/addon-responses'
import { PluginRequestValidationFailedError, TextToSpeechFailedError } from '@/errors/index'
import {
  type TtsStreamChunk,
  type TtsOpYield,
  carriesSpeechTokenIds,
  collectTtsStats,
  chunkMetadata,
  concatPcm,
  pcmFrame
} from '@/utils/tts-stats'
import {
  assertParlerJobOptionsSupported,
  getParlerJobOptions,
  getTtsEngineType,
  type ParlerJobOptions
} from '@/plugins/builtin/tts-ggml/ops/parler-options'
import { bindTtsCancel, cancelIfAborted } from '@/plugins/builtin/tts-ggml/ops/cancel-binding'
import {
  assertVoiceJobOptionsSupported,
  resolveVoiceJobOptions,
  type VoiceJobOptions
} from '@/plugins/builtin/tts-ggml/ops/voice-options'

type RunStreamModel = {
  runStream: (
    text: string,
    options?: ParlerJobOptions & VoiceJobOptions & { locale?: string; maxChunkScalars?: number }
  ) => Promise<{
    iterate: () => AsyncIterable<TtsStreamChunk>
    stats?: AddonTtsStats
  }>
}

function hasRunStream(model: unknown): model is RunStreamModel {
  return (
    typeof model === 'object' &&
    model !== null &&
    'runStream' in model &&
    typeof (model as RunStreamModel).runStream === 'function'
  )
}

/** What the handler turns into the terminal frame. */
export type TtsOpResult = { modelExecutionMs: number; stats?: TtsStats; cancelled?: boolean }

function finish(
  modelStart: number,
  response: { stats?: AddonTtsStats },
  cancelled: boolean
): TtsOpResult {
  const stats = collectTtsStats(response)
  return {
    ...buildStreamResult(nowMs() - modelStart, hasDefinedValues(stats) ? stats : undefined),
    ...(cancelled ? { cancelled: true } : {})
  }
}

// The addon fails the response with its own 'Job cancelled' error once a
// cancel lands on a live job. After an abort that is the expected way out,
// not a failure to surface.
function rethrowUnlessCancelled(error: unknown, signal: AbortSignal) {
  if (!signal.aborted) throw error
}

// Engines whose single job ends after 24 to 41 s of audio by default, however
// long the text is. CosyVoice3's cap grows with the text, and replaying its
// `speechTokenIds` needs the single job.
const CAPPED_ENGINES = ['audio8', 'chatterbox', 'parler', 'qwen3-tts', 'supertonic']

function exceedsOneJob(engine: string | undefined, request: TtsRequest) {
  if (!CAPPED_ENGINES.includes(engine ?? '')) return false
  const config = (getModelConfig(request.modelId) ?? {}) as {
    language?: string
    maxSentenceChars?: number
    nPredict?: number
    maxFrames?: number
  }
  // The caller already chose how one job handles a long text.
  if (config.maxSentenceChars || config.nPredict || config.maxFrames) return false
  const { text = '', sentenceStreamLocale, sentenceStreamMaxChunkScalars } = request
  const chunks = splitTtsText(text, {
    language: config.language ?? 'en',
    ...(sentenceStreamLocale !== undefined ? { locale: sentenceStreamLocale } : {}),
    ...(sentenceStreamMaxChunkScalars !== undefined
      ? { maxScalars: sentenceStreamMaxChunkScalars }
      : {})
  })
  return chunks.length > 1
}

export async function* textToSpeech(
  params: TtsRequest,
  context?: PluginHandlerContext
): AsyncGenerator<TtsOpYield, TtsOpResult> {
  const request = ttsRequestSchema.parse(params)
  const {
    modelId,
    text = '',
    stream,
    sentenceStream,
    sentenceStreamLocale,
    sentenceStreamMaxChunkScalars
  } = request
  const parlerJobOptions = getParlerJobOptions(request)

  const model = getModel(modelId)
  const mossJobOptions = getMossJobOptions(model, request)
  assertParlerJobOptionsSupported(model, parlerJobOptions, 'textToSpeech')
  assertVoiceJobOptionsSupported(model, request, 'textToSpeech')

  // MOSS streams natively: one job over the whole text, emitting a chunk every
  // `streamChunkTokens` codec frames while the backbone is still generating.
  // The sentence chunker behind `streamOutput` would restart the prompt per
  // sentence, which a MOSS-TTSD dialogue cannot do (every job has to open
  // with the reference transcripts, so the addon rejects it) and which would
  // apply `durationTokens` to each sentence rather than to the text.
  // `sentenceStream: true` still asks for the chunker explicitly.
  const nativeStream = stream && !sentenceStream && getTtsEngineType(model) === 'moss'
  // The chunker is what reads these, so on the native path they would be
  // dropped without a trace.
  if (
    nativeStream &&
    (sentenceStreamLocale !== undefined || sentenceStreamMaxChunkScalars !== undefined)
  ) {
    throw new PluginRequestValidationFailedError(
      'textToSpeech',
      'sentenceStreamLocale and sentenceStreamMaxChunkScalars need the sentence chunker; MOSS streams the whole text natively, so they only apply with sentenceStream: true'
    )
  }

  await using ctx = await bindTtsCancel(
    model,
    modelId,
    request.requestId,
    request.sessionId,
    context
  )
  if (ctx.signal.aborted) return { ...buildStreamResult(0), cancelled: true }

  // Resolved inside the request context: an uncached remote reference
  // recording downloads here, and a cancel has to be able to stop that.
  const voiceJobOptions = await resolveVoiceJobOptions(request, {
    signal: ctx.signal,
    scope: ctx.scope,
    requestId: ctx.requestId,
    sessionId: ctx.sessionId
  })
  if (voiceJobOptions === null) return { ...buildStreamResult(0), cancelled: true }

  const modelStart = nowMs()

  if (sentenceStream) {
    if (!hasRunStream(model)) {
      throw new TextToSpeechFailedError('sentenceStream requires a TTS model with runStream')
    }

    const streamOpts =
      sentenceStreamLocale !== undefined ||
      sentenceStreamMaxChunkScalars !== undefined ||
      Object.keys(parlerJobOptions).length > 0 ||
      Object.keys(voiceJobOptions).length > 0
        ? {
            ...(sentenceStreamLocale !== undefined ? { locale: sentenceStreamLocale } : {}),
            ...(sentenceStreamMaxChunkScalars !== undefined
              ? { maxChunkScalars: sentenceStreamMaxChunkScalars }
              : {}),
            ...parlerJobOptions,
            ...voiceJobOptions
          }
        : undefined

    const response = await model.runStream(text, streamOpts)

    if (!stream) {
      const parts: ArrayLike<number>[] = []
      let sampleRate: number | undefined
      const speechTokenIds: number[] = []
      let sawSpeechTokenIds = false
      try {
        for await (const data of response.iterate()) {
          if (await cancelIfAborted(model, ctx.signal)) continue
          ctx.touch()
          // lunte-disable-next-line eqeqeq -- `!= null` intentionally matches null and undefined
          if (data.outputArray != null) {
            sampleRate ??= data.sampleRate
            parts.push(data.outputArray)
          }
          if (data.speechTokenIds !== undefined) {
            sawSpeechTokenIds = true
            speechTokenIds.push(...data.speechTokenIds)
          }
        }
      } catch (error) {
        rethrowUnlessCancelled(error, ctx.signal)
      }
      // A cancelled collect must not hand back a partial buffer as if complete.
      if (ctx.signal.aborted) return finish(modelStart, response, true)
      yield {
        ...pcmFrame(concatPcm(parts)),
        ...(sampleRate !== undefined ? { sampleRate } : {}),
        ...(sawSpeechTokenIds ? { speechTokenIds } : {})
      }
      return finish(modelStart, response, false)
    }

    try {
      for await (const data of response.iterate()) {
        if (await cancelIfAborted(model, ctx.signal)) continue
        // lunte-disable-next-line eqeqeq -- `== null` intentionally matches null and undefined
        if (data.outputArray == null) continue
        // An empty chunk is a native end marker, unless it carries the run's
        // speech tokens (CosyVoice3 native streaming), which the caller wants.
        if (data.outputArray.length === 0 && !carriesSpeechTokenIds(data)) continue
        yield { ...pcmFrame(data.outputArray), ...chunkMetadata(data) }
      }
    } catch (error) {
      rethrowUnlessCancelled(error, ctx.signal)
    }
    return finish(modelStart, response, ctx.signal.aborted)
  }

  const engine = getTtsEngineType(model)
  const batchEngine = engine === 'moss-sfx' || engine === 'moss-speech'
  const sentenceChunked =
    (stream && !nativeStream && !batchEngine) || (!stream && exceedsOneJob(engine, request))

  const response = (await model.run({
    input: text,
    // The addon's job field is `type`, and its native layer accepts only
    // 'text' (AddonJs.hpp runJob) — the addon's own streaming paths hard-code
    // it. Pin it here too, so the request's `inputType` (which the schema
    // does not constrain) behaves the same on every path.
    type: 'text',
    ...(sentenceChunked ? { streamOutput: true } : {}),
    // `run({ streamOutput: true })` runs the same chunker as `runStream()`, so
    // the chunking knobs apply here too — they used to be honoured only on the
    // sentenceStream path.
    ...(sentenceChunked && sentenceStreamLocale !== undefined
      ? { locale: sentenceStreamLocale }
      : {}),
    ...(sentenceChunked && sentenceStreamMaxChunkScalars !== undefined
      ? { maxChunkScalars: sentenceStreamMaxChunkScalars }
      : {}),
    ...parlerJobOptions,
    ...voiceJobOptions,
    ...mossJobOptions
  })) as unknown as TtsResponse

  if (!stream || batchEngine) {
    const parts: ArrayLike<number>[] = []
    let sampleRate: number | undefined
    let replyText: string | undefined
    // CosyVoice3 batch output carries the run's speech tokens with the PCM;
    // under native chunk streaming they arrive on the final empty chunk.
    const speechTokenIds: number[] = []
    let sawSpeechTokenIds = false

    try {
      for await (const data of response.iterate()) {
        if (await cancelIfAborted(model, ctx.signal)) continue
        ctx.touch()
        sampleRate ??= data.sampleRate
        if (data.text !== undefined) replyText = data.text
        if (data.speechTokenIds !== undefined) {
          sawSpeechTokenIds = true
          speechTokenIds.push(...data.speechTokenIds)
        }
        parts.push(data.outputArray)
      }
    } catch (error) {
      rethrowUnlessCancelled(error, ctx.signal)
    }
    if (ctx.signal.aborted) return finish(modelStart, response, true)
    yield {
      ...pcmFrame(concatPcm(parts)),
      ...(sampleRate !== undefined ? { sampleRate } : {}),
      ...(replyText !== undefined ? { text: replyText } : {}),
      ...(sawSpeechTokenIds ? { speechTokenIds } : {})
    }
    return finish(modelStart, response, false)
  }

  try {
    for await (const data of response.iterate()) {
      if (await cancelIfAborted(model, ctx.signal)) continue
      yield { ...pcmFrame(data.outputArray), ...chunkMetadata(data) }
    }
  } catch (error) {
    rethrowUnlessCancelled(error, ctx.signal)
  }
  return finish(modelStart, response, ctx.signal.aborted)
}

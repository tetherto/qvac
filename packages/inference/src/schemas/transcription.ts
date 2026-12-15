import { z } from 'zod'
import type ASRGgml from '@qvac/asr-ggml'
import type Buffer from 'bare-buffer'
import {
  inferenceBackendDiagnosticsSchema,
  type InferenceBackendDiagnostics
} from '@/schemas/system-resources'
import { trackedRequestSchema } from '@/schemas/request-base'

export const audioInputSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('base64'),
    value: z.string()
  }),
  z.strictObject({
    type: z.literal('filePath'),
    value: z.string()
  })
])

const transcribeBaseSchema = z.strictObject({
  modelId: z.string(),
  /**
   * Initial Whisper context or replacement MOSS transcription instruction.
   * MOSS prompts cannot be combined with hotwords. Ignored by Parakeet.
   */
  prompt: z.string().optional(),
  metadata: z.boolean().optional()
})

function utf8Length(value: string): number {
  let bytes = 0
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
  }
  return bytes
}

export const transcribeParamsSchema = transcribeBaseSchema.extend({
  audioChunk: audioInputSchema,
  hotwords: z
    .array(
      z
        .string()
        .min(1)
        .refine((value) => utf8Length(value) <= 64, 'Hotword exceeds 64 UTF-8 bytes')
    )
    .max(64)
    .optional()
    .describe('MOSS names and domain terms; at most 64 entries of 64 UTF-8 bytes each.'),
  maxNewTokens: z
    .number()
    .int()
    .min(0)
    .max(2147483647)
    .optional()
    .describe('MOSS generated-token limit; 0 uses the model default.')
})

export const transcribeStatsSchema = z.object({
  audioDuration: z.number().optional(),
  realTimeFactor: z.number().optional(),
  tokensPerSecond: z.number().optional(),
  totalTokens: z.number().optional(),
  totalSegments: z.number().optional(),
  whisperEncodeTime: z.number().optional(),
  whisperDecodeTime: z.number().optional(),
  encoderTime: z
    .number()
    .optional()
    .describe('Parakeet encoder time, or the MOSS audio-encoder time, in ms.'),
  decoderTime: z
    .number()
    .optional()
    .describe('Parakeet decoder time, or the MOSS decode time, in ms.'),
  melSpecTime: z.number().optional(),
  // Backend selection captured once at model load.
  // `0` CPU / `1` GPU; `backendId` codes the GPU family (see the addon's
  // BackendId enum). gpu memory fields are `-1` when the backend exposes
  // no accounting, and absent entirely for the parakeet engine.
  backendDevice: z.number().optional(),
  backendId: z.number().optional(),
  gpuUnsupported: z.number().optional(),
  gpuMemTotalMb: z.number().optional(),
  gpuMemFreeMb: z.number().optional(),

  // Shared engine counters.
  totalTime: z.number().optional().describe('Total native inference time for the run, in ms.'),
  totalWallMs: z
    .number()
    .optional()
    .describe('Wall-clock time spent inside the native engine for the run, in ms.'),
  totalSamples: z.number().optional().describe('Audio samples processed across the run.'),
  processCalls: z
    .number()
    .optional()
    .describe('Native `process()` invocations made across the run.'),

  // whisper.cpp stage timings: the whisper engine and the BCI engine, which
  // runs on the same decoder.
  whisperSampleMs: z.number().optional().describe('Whisper: sampling time, in ms.'),
  whisperBatchdMs: z.number().optional().describe('Whisper: batched-decode time, in ms.'),
  whisperPromptMs: z.number().optional().describe('Whisper: prompt-processing time, in ms.'),

  // Parakeet-only counters.
  totalTranscriptions: z
    .number()
    .optional()
    .describe('Parakeet: transcriptions produced across the session.'),
  modelLoadMs: z.number().optional().describe('Parakeet: model load time, in ms.'),
  totalEncodedFrames: z
    .number()
    .optional()
    .describe('Parakeet: encoder frames produced across the run.'),
  encoderOnCoreml: z
    .number()
    .optional()
    .describe('Parakeet: `1` when a Core ML encoder sidecar loaded, `0` otherwise.'),
  encoderUsedCoreml: z
    .number()
    .optional()
    .describe(
      'Parakeet offline ASR: `1` when this run used Core ML for encoding, `0` on fallback.'
    ),
  decoderUsedCoreml: z
    .number()
    .optional()
    .describe(
      'Parakeet offline ASR: `1` when every transcription in the run decoded on the Core ML TDT decoder sidecar, `0` when any decoded on ggml.'
    ),
  aoscActive: z
    .number()
    .optional()
    .describe(
      'Parakeet Sortformer streaming: `1` when the v2.1 AOSC speaker cache was active, `0` otherwise.'
    ),

  // MOSS-Transcribe-Diarize counters. Its encode and decode timings arrive on
  // `encoderTime` / `decoderTime`, and its segment count on `totalSegments`.
  prefillTime: z.number().optional().describe('MOSS: prompt prefill time, in ms.'),
  audioTokens: z.number().optional().describe('MOSS: audio tokens fed to the decoder.'),
  promptTokens: z.number().optional().describe('MOSS: prompt tokens prefilled before decoding.'),
  generatedTokens: z.number().optional().describe('MOSS: tokens the decoder generated.')
})

/**
 * The addon's own `BackendId` members, as a key→value record. A type-only
 * import, so the schema never loads the addon at runtime.
 */
type AddonBackendIds = {
  readonly [K in keyof typeof ASRGgml.BackendId]: (typeof ASRGgml.BackendId)[K]
}

/**
 * Compute backends the ASR engines report through `stats.backendId`, as the
 * addon's `BackendId` enum defines them. Exported so callers can decode the
 * number instead of hardcoding it.
 *
 * Kept as a literal because it feeds the contract, and checked against the
 * addon's enum by `satisfies`: a backend the addon adds or removes is a compile
 * error here rather than a silently short vocabulary.
 */
export const ASR_BACKEND_IDS = Object.freeze({
  CPU: 0,
  Metal: 1,
  CUDA: 2,
  Vulkan: 3,
  OpenCL: 4,
  WebGPU: 5,
  Other: 99
} as const satisfies AddonBackendIds)

export type AsrBackendId = (typeof ASR_BACKEND_IDS)[keyof typeof ASR_BACKEND_IDS]

export const transcribeSpeakerSegmentSchema = z.object({
  speakerId: z.number().int().nonnegative(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative()
})

export type TranscribeSpeakerSegment = z.infer<typeof transcribeSpeakerSegmentSchema>

export const transcribeTokenSchema = z.object({
  text: z.string(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  probability: z.number().min(0).max(1).describe('Decoder probability of the token (0–1).')
})

export type TranscribeToken = z.infer<typeof transcribeTokenSchema>

export const transcribeSegmentSchema = z.object({
  text: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  append: z.boolean(),
  id: z.number(),
  speakerId: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Zero-based speaker id for diarized transcription.'),
  speaker: z.string().optional().describe('MOSS speaker label, such as S01.'),
  speakerSegments: z
    .array(transcribeSpeakerSegmentSchema)
    .optional()
    .describe(
      'Offline Sortformer/Nemotron diarization turns, with zero-based speaker ids and millisecond timestamps. Turns may overlap.'
    ),
  isEndOfTurn: z
    .boolean()
    .optional()
    .describe(
      'Segment ends on a recognized end-of-utterance boundary. Parakeet engine only (EOU-capable checkpoints); absent on whisper.'
    ),
  startsWord: z
    .boolean()
    .optional()
    .describe(
      'Segment begins a new SentencePiece word, for joining partial segments without splitting words. Parakeet engine only; absent on whisper.'
    ),
  language: z
    .string()
    .optional()
    .describe(
      "Language the segment's window was decoded in, as an ISO 639-1 code such as `en`; the detected language under `language: 'auto'`. Whisper engine only."
    ),
  noSpeechProb: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      "Probability (0–1) that the segment's window holds no speech, the value `noSpeechThold` is compared against. Whisper engine only."
    ),
  speakerTurnNext: z
    .boolean()
    .optional()
    .describe(
      'A speaker turn follows this segment. Whisper engine only, with `tdrzEnable` on a tinydiarize model.'
    ),
  tokens: z
    .array(transcribeTokenSchema)
    .optional()
    .describe(
      'Decoded text tokens with millisecond timing and probability; special tokens are left out. Whisper engine only, with `tokenTimestamps`.'
    ),
  tokenIds: z
    .array(z.number().int())
    .optional()
    .describe('Native token ids of the segment. Parakeet streaming only.'),
  isFinal: z
    .boolean()
    .optional()
    .describe(
      'Native finality of the segment, including empty final markers; prefer it over non-empty text to detect a finalized chunk. Parakeet streaming only.'
    ),
  chunkIndex: z
    .number()
    .int()
    .optional()
    .describe(
      'Native streaming chunk index the segment belongs to; `-1` when unknown. Parakeet streaming only.'
    ),
  eotConfidence: z
    .number()
    .optional()
    .describe(
      'Native end-of-turn confidence of the segment; may be `0` when the model reports none. Parakeet EOU streaming only.'
    )
})

export const vadStateEventSchema = z.object({
  speakerId: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Dominant speaker for Parakeet diarization activity; omitted when unavailable.'),
  speaking: z.boolean(),
  probability: z.number(),
  timestamp: z
    .number()
    .optional()
    .describe('Parakeet: event time in seconds from the start of the streaming session.'),
  chunkIndex: z
    .number()
    .int()
    .optional()
    .describe('Parakeet: native streaming chunk index of the event; `-1` when unavailable.'),
  source: z
    .enum(['silero', 'energy', 'sortformer'])
    .optional()
    .describe(
      "Detector behind the event: `'silero'` for Whisper, `'energy'` for Parakeet energy VAD, or `'sortformer'` for Sortformer speaker activity."
    )
})

export const whisperEndOfTurnEventSchema = z.object({
  source: z.literal('whisper'),
  silenceDurationMs: z.number()
})

export const parakeetEndOfTurnEventSchema = z.object({
  source: z.literal('parakeet'),
  timestamp: z
    .number()
    .optional()
    .describe('Native event time in seconds from the start of the streaming session.'),
  chunkIndex: z
    .number()
    .int()
    .optional()
    .describe('Native streaming chunk index of the boundary; `-1` when unknown.'),
  confidence: z
    .number()
    .optional()
    .describe('Native end-of-turn confidence reported by the EOU model.')
})

const endOfTurnDiscriminatedSchema = z.discriminatedUnion('source', [
  whisperEndOfTurnEventSchema,
  parakeetEndOfTurnEventSchema
])

/** Legacy whisper wire frames omitted `source` and only sent `silenceDurationMs`. */
function normalizeEndOfTurnWire(value: unknown) {
  if (
    typeof value === 'object' &&
    value !== null &&
    !('source' in value) &&
    typeof (value as { silenceDurationMs?: unknown }).silenceDurationMs === 'number'
  ) {
    return {
      source: 'whisper' as const,
      silenceDurationMs: (value as { silenceDurationMs: number }).silenceDurationMs
    }
  }
  return value
}

export const endOfTurnEventSchema = z.preprocess(
  normalizeEndOfTurnWire,
  endOfTurnDiscriminatedSchema
)

export const transcribeRequestSchema = transcribeParamsSchema
  .extend({
    type: z.literal('transcribe')
  })
  .extend(trackedRequestSchema.shape)

const transcriptionResultBase = z.object({
  text: z.string().optional(),
  done: z.boolean().optional(),
  stats: transcribeStatsSchema.optional(),
  error: z.string().optional(),
  segment: transcribeSegmentSchema.optional(),
  vad: vadStateEventSchema.optional(),
  endOfTurn: endOfTurnEventSchema.optional(),
  diagnostics: inferenceBackendDiagnosticsSchema
    .optional()
    .describe(
      'Backend selection detail for the completed run, on the terminal frame. Carries the same payload the engine attaches to the internal diagnostics symbol, so an RPC client can read it.'
    )
})

export const transcribeResponseSchema = transcriptionResultBase.extend({
  type: z.literal('transcribe')
})

export type AudioInput = z.infer<typeof audioInputSchema>
export type TranscribeParams = z.infer<typeof transcribeParamsSchema>
export type TranscribeSegment = z.infer<typeof transcribeSegmentSchema>
export type TranscribeClientParams = {
  modelId: string
  audioChunk: string | Buffer
  hotwords?: string[]
  maxNewTokens?: number
  prompt?: string
  metadata?: boolean
}
export type TranscribeRequest = z.infer<typeof transcribeRequestSchema>
export type TranscribeResponse = z.infer<typeof transcribeResponseSchema>

/**
 * Per-call overrides for parakeet's duplex streaming session.
 *
 * Each field maps to its `streaming*`-prefixed counterpart in
 * `modelConfig` (see `parakeetRuntimeConfigSchema`). The `streaming`
 * prefix is intentionally dropped here because every field on this
 * object is already namespaced under the `parakeetStreamingConfig`
 * field of `transcribeStream({ ... })`. Any field omitted falls back
 * to the load-time value.
 */
export const parakeetStreamingRunConfigSchema = z.strictObject({
  chunkMs: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Streaming decode window in ms. Omit to inherit streamingChunkMs from modelConfig, or the native model default when neither is set. Offline TDT push streams default to 30000 and reject windows below 30000; this is independent of the size of audio writes. Cache-aware models use their own cadence.'
    ),
  historyMs: z.number().int().positive().optional(),
  leftContextMs: z.number().int().nonnegative().optional(),
  rightLookaheadMs: z.number().int().nonnegative().optional(),
  emitPartials: z.boolean().optional(),
  emitEnergyVad: z.boolean().optional(),
  energyVadThresholdDb: z.number().optional(),
  energyVadWindowMs: z.number().int().positive().optional(),
  energyVadHangoverMs: z.number().int().nonnegative().optional(),
  emitSpeakerVad: z.boolean().optional(),
  diarizationThreshold: z.number().min(0).max(1).optional(),
  diarizationMinSegmentMs: z.number().int().nonnegative().optional(),
  spkCacheEnable: z.boolean().optional(),
  spkCacheLen: z.number().int().positive().optional(),
  fifoLen: z.number().int().positive().optional(),
  chunkLeftContextMs: z.number().int().nonnegative().optional(),
  chunkRightContextMs: z.number().int().nonnegative().optional(),
  spkCacheUpdatePeriod: z.number().int().positive().optional()
})

export type ParakeetStreamingRunConfig = z.infer<typeof parakeetStreamingRunConfigSchema>

export const transcribeStreamRequestSchema = transcribeBaseSchema
  .extend({
    type: z.literal('transcribeStream'),
    emitVadEvents: z.boolean().optional(),
    endOfTurnSilenceMs: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Silence (ms) before an endOfTurn event fires. 0 or unset disables end-of-turn detection entirely. Whisper engine only.'
      ),
    vadRunIntervalMs: z.number().int().positive().optional(),
    parakeetStreamingConfig: parakeetStreamingRunConfigSchema.optional()
  })
  .extend(trackedRequestSchema.shape)

export const transcribeStreamResponseSchema = transcriptionResultBase.extend({
  type: z.literal('transcribeStream')
})

export type TranscribeStreamRequest = z.infer<typeof transcribeStreamRequestSchema>
export type TranscribeStreamResponse = z.infer<typeof transcribeStreamResponseSchema>

export type TranscribeStreamClientParams = {
  modelId: string
  prompt?: string
  metadata?: boolean
  emitVadEvents?: boolean
  endOfTurnSilenceMs?: number
  vadRunIntervalMs?: number
  parakeetStreamingConfig?: ParakeetStreamingRunConfig
}

export interface TranscribeStreamSession {
  stats: Promise<TranscribeStats | undefined>
  /** Backend selection detail for the session, settled from the same terminal frame as `stats`. */
  diagnostics: Promise<InferenceBackendDiagnostics | undefined>
  write(audioChunk: Uint8Array): void
  end(): void
  destroy(): void
  [Symbol.asyncIterator](): AsyncIterator<string>
}

export interface TranscribeStreamMetadataSession {
  stats: Promise<TranscribeStats | undefined>
  /** Backend selection detail for the session, settled from the same terminal frame as `stats`. */
  diagnostics: Promise<InferenceBackendDiagnostics | undefined>
  write(audioChunk: Uint8Array): void
  end(): void
  destroy(): void
  [Symbol.asyncIterator](): AsyncIterator<TranscribeSegment>
}

export type VadStateEvent = z.infer<typeof vadStateEventSchema>
export type WhisperEndOfTurnEvent = z.infer<typeof whisperEndOfTurnEventSchema>
export type ParakeetEndOfTurnEvent = z.infer<typeof parakeetEndOfTurnEventSchema>
export type EndOfTurnEvent = z.infer<typeof endOfTurnEventSchema>

export type TranscribeStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'segment'; segment: TranscribeSegment }
  | ({ type: 'vad' } & VadStateEvent)
  | ({ type: 'endOfTurn' } & EndOfTurnEvent)

export interface TranscribeStreamConversationSession {
  stats: Promise<TranscribeStats | undefined>
  /** Backend selection detail for the session, settled from the same terminal frame as `stats`. */
  diagnostics: Promise<InferenceBackendDiagnostics | undefined>
  write(audioChunk: Uint8Array): void
  end(): void
  destroy(): void
  [Symbol.asyncIterator](): AsyncIterator<TranscribeStreamEvent>
}

export type TranscribeStats = z.infer<typeof transcribeStatsSchema>

/**
 * Shared engine-agnostic types for the unified `@qvac/asr-ggml` surface.
 */
/** One diarized speaker turn (Sortformer). Times in seconds. */
export interface SpeakerSegment {
    speakerId: number;
    start: number;
    end: number;
}
/** Offline diarization probabilities in native frame-major order. */
export interface SpeakerProbabilities {
    values: Float32Array;
    frames: number;
    speakers: number;
    frameStrideSeconds: number;
}
/** MOSS generation progress; this is a token budget, not an audio percentage. */
export interface MossTranscribeProgress {
    generatedTokens: number;
    maxNewTokens: number;
}
/** One decoded Whisper text token (special tokens are left out). */
export interface TranscriptionToken {
    text: string;
    /** Token start time in seconds. */
    start: number;
    /** Token end time in seconds. */
    end: number;
    probability: number;
}
/**
 * A single transcription segment. Core fields are shared by every engine;
 * engine-specific extras pass through untouched via the index signature.
 */
export interface TranscriptionSegment {
    text: string;
    /** Segment start time in seconds. */
    start?: number;
    /** Segment end time in seconds. */
    end?: number;
    id?: number;
    /** Parakeet: segment continues the previous one instead of replacing it. */
    toAppend?: boolean;
    /** Parakeet: segment ends on a recognized end-of-utterance boundary. */
    isEndOfTurn?: boolean;
    /** Parakeet: segment begins a new SentencePiece word. */
    startsWord?: boolean;
    /** Parakeet streaming: native token IDs for this segment. */
    tokenIds?: number[];
    /** Native Parakeet streaming stage times, in milliseconds. */
    encoderMs?: number;
    decoderMs?: number;
    /** MOSS: actual encoder route for this transcription (including mixed fallback). */
    encoderBackend?: string;
    /** Standalone batch diarization, requested with includeSpeakerProbabilities. */
    speakerProbabilities?: SpeakerProbabilities;
    /** Parakeet streaming: explicit native finality, including empty final markers. */
    isFinal?: boolean;
    /** Parakeet streaming: native chunk index. */
    chunkIndex?: number;
    /** Parakeet EOU streaming: native end-of-turn confidence. */
    eotConfidence?: number;
    /** Parakeet Sortformer streaming: speaker of this diarization segment. */
    speakerId?: number;
    /**
     * Parakeet Sortformer offline: every diarized turn, matching the
     * `"Speaker N: start - end"` lines of `text`.
     */
    speakerSegments?: SpeakerSegment[];
    /**
     * MOSS-Transcribe-Diarize: the model's speaker label (`"S01"`, `"S02"`,
     * ...); `speakerId` carries the same speaker 0-based.
     */
    speaker?: string;
    /** Whisper: language the window was decoded in (e.g. `"en"`). */
    language?: string;
    /** Whisper: probability that the segment's window holds no speech. */
    noSpeechProb?: number;
    /** Whisper with `tdrz_enable`: a speaker turn follows this segment. */
    speakerTurnNext?: boolean;
    /** Whisper with `token_timestamps`: per-token text, timing, probability. */
    tokens?: TranscriptionToken[];
    [key: string]: unknown;
}
/**
 * Typed voice-activity event, emitted on each speech/silence transition.
 * `"silero"`: whisper streaming VAD (`score` is the speech probability).
 * `"energy"`: parakeet ASR energy detector (`score` is the window RMS).
 * `"sortformer"`: parakeet Sortformer speaker activity (`score` is the
 * highest speaker probability; `speakerId` is the dominant speaker on
 * entering speech).
 */
export interface VadEvent {
    type: "vad";
    speaking: boolean;
    score: number;
    source: "silero" | "energy" | "sortformer";
    /** Parakeet: seconds from the start of the streaming session. */
    timestamp?: number;
    /** Native chunk index; -1 when the native event has no chunk. */
    chunkIndex?: number;
    /** Parakeet Sortformer: dominant speaker when speech starts. */
    speakerId?: number;
}
/** Typed end-of-turn event. */
export interface EndOfTurnEvent {
    type: "endOfTurn";
    /** Present for `source: "vad-silence"` only. */
    silenceDurationMs?: number;
    source: "vad-silence" | "model-eou";
    /** Native Parakeet event time, in seconds from the streaming session start. */
    timestamp?: number;
    /** Native chunk index; -1 when unknown. */
    chunkIndex?: number;
    /** Native Parakeet end-of-turn confidence. */
    confidence?: number;
}
export type ASRRunOutput = TranscriptionSegment[] | TranscriptionSegment;
export type ASRStreamOutput = TranscriptionSegment[] | TranscriptionSegment | VadEvent | EndOfTurnEvent;
/** Numeric code identifying the compute backend selected by the engine. */
export declare enum BackendId {
    CPU = 0,
    Metal = 1,
    CUDA = 2,
    Vulkan = 3,
    OpenCL = 4,
    WebGPU = 5,
    Other = 99
}
/**
 * Backend information reported by the native engine. The core keys and
 * `modelType` are shared cross-engine; the `gpuMem*` extras are whisper-only.
 */
export interface BackendInfo {
    backendDevice: string;
    backendId: number;
    backendName: string;
    backendDescription: string;
    encoderBackend: string;
    encoderOnCoreml: boolean;
    /**
     * Loaded model family: `"whisper"`, or parakeet's detected type
     * (`"ctc"`, `"tdt"`, `"rnnt"`, `"eou"`, `"nemotron"`, `"sortformer"`,
     * `"nemotron-diarization"`).
     */
    modelType?: string;
    /** Whether the loaded Parakeet checkpoint supports a cache-aware ASR stream. */
    supportsCacheAwareStreaming?: boolean;
    gpuMemTotalMb?: number;
    gpuMemFreeMb?: number;
}
/** Runtime-statistics fields shared by the Whisper and Parakeet engines. */
export interface RuntimeStatsCore {
    backendId: number;
    backendDevice: number;
    totalTime: number;
    audioDurationMs: number;
    totalSamples: number;
    totalTokens: number;
    processCalls: number;
    totalWallMs: number;
}
/** Runtime statistics returned by the native Whisper model. */
export interface WhisperRuntimeStats extends RuntimeStatsCore {
    tokensPerSecond: number;
    realTimeFactor: number;
    totalSegments: number;
    whisperSampleMs: number;
    whisperEncodeMs: number;
    whisperDecodeMs: number;
    whisperBatchdMs: number;
    whisperPromptMs: number;
    gpuMemTotalMb: number;
    gpuMemFreeMb: number;
}
/** Runtime statistics returned by the native Parakeet model. */
export interface ParakeetRuntimeStats extends RuntimeStatsCore {
    totalTranscriptions: number;
    modelLoadMs: number;
    melSpecMs: number;
    encoderMs: number;
    decoderMs: number;
    totalEncodedFrames: number;
    gpuUnsupported: number;
    encoderOnCoreml: number;
    encoderUsedCoreml?: number;
    /**
     * After a job with offline transcription: 1 when every transcription
     * decoded on the batched Core ML TDT decoder, 0 when any decoded on ggml.
     */
    decoderUsedCoreml?: number;
    segmentPlanMs?: number;
    assembleMs?: number;
    /**
     * After a job with offline transcription: where its encoder ran,
     * `"ggml"`, a Core ML label (`"coreml-ane"`, `"coreml-all"`,
     * `"coreml-cpu-gpu"`, `"coreml-cpu"`), or `"mixed"` when calls or windows
     * ran on both.
     */
    encoderBackend?: string;
    /**
     * After a job with batch diarization, or a speaker-attributed job: where
     * the diarization network ran, with the same labels as `encoderBackend`.
     */
    diarizerBackend?: string;
    /**
     * With either label: 1 when a call in the job ran on ggml only because its
     * Core ML sidecar was still loading or being generated, else 0.
     */
    coremlPending?: number;
    /** Sortformer only: 1 when the v2.1 AOSC speaker cache was active. */
    aoscActive?: number;
}
/**
 * One Core ML sidecar in the engine's status, as the engine reports it
 * (schema 1, snake_case keys).
 */
export interface CoremlSidecarStatus {
    stage?: string;
    function?: string;
    /** `queued`, `loading`, `ready`, `failed`, `retired`, `absent`, ... */
    state?: string;
    /** `prebuilt`, `cached`, `generated` or `none`. */
    route?: string;
    compute_units?: string;
    label?: string;
    error?: string | null;
    error_class?: string | null;
    [key: string]: unknown;
}
/**
 * The engine's Core ML status (schema 1). `{}` from builds without Core ML.
 */
export interface CoremlStatus {
    schema?: number;
    engine?: string;
    cache_dir?: string;
    generation?: {
        supported?: boolean;
        reason?: string | null;
    };
    stages?: CoremlSidecarStatus[];
    [key: string]: unknown;
}
/** One prewarm request group: success when every sidecar reached ready. */
export interface CoremlPrewarmResult {
    group?: string;
    success?: boolean;
    /** No sidecar to prepare (no sidecar, no template, or no Core ML build). */
    nothing_to_prepare?: boolean;
    slots?: CoremlSidecarStatus[];
    skipped_route_none?: CoremlSidecarStatus[];
    [key: string]: unknown;
}
/**
 * Core ML state of a loaded Parakeet model: `model` for the model itself,
 * `speakerAttribution` for its speaker-attribution diarizer when one is
 * configured.
 */
export interface CoremlReport<T> {
    model: T;
    speakerAttribution?: T;
}
/** MOSS uses its native per-transcription counts and timings. */
export interface MossTranscribeRuntimeStats {
    backendId: number;
    backendDevice: number;
    /** Wall time in seconds. */
    totalTime: number;
    realTimeFactor: number;
    audioDurationMs: number;
    segments: number;
    audioTokens: number;
    promptTokens: number;
    generatedTokens: number;
    encodeMs: number;
    prefillMs: number;
    decodeMs: number;
    encoderOnCoreml: number;
    encoderUsedCoreml?: number;
}
export type RuntimeStats = WhisperRuntimeStats | ParakeetRuntimeStats | MossTranscribeRuntimeStats;
export interface InferenceClientState {
    configLoaded: boolean;
    weightsLoaded: boolean;
    destroyed: boolean;
}
/**
 * A single audio chunk at the public boundary. The chunk's class decides
 * its interpretation: `Float32Array` = f32 samples in [-1, 1];
 * `Int16Array` = s16 samples; `Uint8Array` = raw bytes whose encoding is
 * `s16le` by default (whisper's `audio_format` config key can switch the
 * byte interpretation to `f32le`). 16 kHz mono always.
 */
export type AudioChunk = Float32Array | Int16Array | Uint8Array;
export type AudioInput = AudioChunk | AudioChunk[] | Iterable<AudioChunk> | AsyncIterable<AudioChunk> | Iterable<number>;

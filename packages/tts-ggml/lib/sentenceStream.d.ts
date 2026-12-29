import type { QvacResponse } from "@qvac/infer-base";
import type { TTSJobData } from "../tts";
import type { JobFields } from "./jobFields";
import type { NativeOutputChunk, NativeStats, RunStreamingOptions, RuntimeStats, SentenceStreamChunkMeta, SentenceStreamOptions, TextStreamInput, TTSOutputChunk } from "./types";
export type SentenceStreamResponse = QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>;
export interface ChunkResolver {
    resolve(): void;
    reject(error: unknown): void;
}
/**
 * Stats a stream keeps from the last chunk that reported them instead of
 * summing: where the synthesis ran, whether the Audio8 codec used its Core ML
 * sidecar, and which Parler sidecars were still loaded.
 */
export declare const LAST_REPORTED_STREAM_STATS: readonly ["backendDevice", "backendId", "gpuUnsupported", "enhancerBackendDevice", "enhancerBackendId", "denoiserBackendDevice", "denoiserBackendId", "codecSidecarLoaded", "codecOnCoreml", "decoderSidecarLoaded", "dacSidecarLoaded", "coremlStatus"];
export type LastReportedStreamStat = (typeof LAST_REPORTED_STREAM_STATS)[number];
/**
 * Stats a stream keeps at the lowest value any chunk reported. Complete
 * Core ML execution requires every sentence to have used it: a capacity
 * fallback can leave the sidecar attached for the next sentence.
 */
export declare const EVERY_CHUNK_STREAM_STATS: readonly ["decoderOnCoreml", "dacOnCoreml"];
export type EveryChunkStreamStat = (typeof EVERY_CHUNK_STREAM_STATS)[number];
/** Stats a stream keeps at the highest value any chunk reported. */
export declare const ANY_CHUNK_STREAM_STATS: readonly ["coremlPending"];
export type AnyChunkStreamStat = (typeof ANY_CHUNK_STREAM_STATS)[number];
/**
 * Where each Core ML-capable stage ran. A stream keeps the label every chunk
 * agreed on, and reports `mixed` once two chunks differ.
 */
export declare const BACKEND_LABEL_STREAM_STATS: readonly ["decoderBackend", "dacBackend", "s3genBackend", "vocoderBackend", "codecBackend", "flowLmBackend", "mimiBackend", "frontendBackend", "f0Backend", "hiftBackend", "tokenizerBackend", "ditBackend", "vaeBackend"];
export type BackendLabelStreamStat = (typeof BACKEND_LABEL_STREAM_STATS)[number];
export interface StreamAccumulator extends Partial<Pick<RuntimeStats, LastReportedStreamStat | EveryChunkStreamStat | AnyChunkStreamStat | BackendLabelStreamStat>> {
    firstAudioMs?: number;
    totalTime: number;
    audioDurationMs: number;
    totalSamples: number;
    generatedFrames: number;
}
export interface SentenceStreamContext {
    textStreamMode?: boolean;
    asyncTextSource?: AsyncIterable<string>;
    chunks: string[];
    chunkIdx: number;
    acc: StreamAccumulator;
    chunkResolver: ChunkResolver | null;
    jobFields?: JobFields;
    /**
     * Closes a text stream's source (calls its iterator's `return()`), so an
     * abort releases a live source that is waiting for its next fragment.
     */
    closeSource?: () => void;
}
/** The error an aborted request fails with, as QvacResponse builds it. */
export declare function abortError(signal: AbortSignal): Error;
export declare function normalizeError(error: unknown): string | Error;
export declare function ttsOutputDebugString(data: unknown): string;
export declare function isAudioOutputEvent(data: unknown): data is NativeOutputChunk;
export declare function isStatsEvent(data: unknown): data is NativeStats;
/**
 * What `tokensPerSecond` counts. Audio8 paces on the codec frame grid and
 * reports frames per second in batch synthesis; the text-paced engines report
 * characters per second. Streaming has to keep the same unit as `run()` or the
 * number silently changes meaning between the two entry points.
 */
export declare function emptyStreamAccumulator(): StreamAccumulator;
export declare function computeSentenceStreamStats(chunks: string[], accumulator: StreamAccumulator, countsFrames: boolean): RuntimeStats;
export declare function resolveRunStreamingOptions(textStream: TextStreamInput, options: RunStreamingOptions): Required<Pick<RunStreamingOptions, "accumulateSentences" | "sentenceDelimiterPreset" | "flushAfterMs">> & Pick<RunStreamingOptions, "maxBufferScalars" | "sentenceDelimiter">;
export declare function normalizeTextStream(textStream: TextStreamInput): AsyncIterable<string>;
/** `run({ streamOutput: true })` splits its text, so it needs a non-empty string. */
export declare function requireStreamOutputText(input: unknown): string;
/** The sentence chunks of `text`; an input that yields none is an error. */
export declare function splitSentenceChunks(text: string, options: SentenceStreamOptions, language: string | undefined): string[];
/** What the stream driver needs from the wrapper that owns the job handler. */
export interface SentenceStreamHost {
    /** Opens the response the whole stream reports through; `signal` fails it on abort. */
    startJob(signal?: AbortSignal): SentenceStreamResponse;
    /**
     * Starts the chunk's native job unless `cancelled()` turns true while it
     * waits for an earlier abort to settle; resolves to whether it started.
     */
    dispatchJob(job: TTSJobData, cancelled?: () => boolean): Promise<boolean>;
    endJob(stats: RuntimeStats | NativeStats): void;
    failJob(error: string | Error): void;
    /**
     * Audio8 and MOSS report `tokensPerSecond` as codec frames per second, so
     * the streaming aggregate has to count frames too rather than characters.
     */
    countsFrames(): boolean;
}
/**
 * Drives one sentence stream at a time. The wrapper routes native output and
 * stats events here while a context is active; a newer stream, a cancel or a
 * reload replaces or clears the context, and the driver of the old stream
 * notices and stops.
 */
export declare class SentenceStreamer {
    private readonly host;
    /** The active stream, or null between streams. */
    ctx: SentenceStreamContext | null;
    constructor(host: SentenceStreamHost);
    streamChunks(chunks: string[], jobFields?: JobFields, signal?: AbortSignal): SentenceStreamResponse;
    streamText(source: AsyncIterable<string>, jobFields?: JobFields, signal?: AbortSignal): SentenceStreamResponse;
    rejectActiveChunk(error: unknown): void;
    fail(reason: string | Error): void;
    enrich(data: NativeOutputChunk): TTSOutputChunk & SentenceStreamChunkMeta;
    /**
     * Folds a chunk's stats into the aggregate and releases the chunk; after the
     * last pre-chunked sentence, ends the job. Returns false when no stream is
     * active, so the caller can end a plain job with the stats as they are.
     */
    onStats(data: NativeStats): boolean;
    /**
     * An abort ends the stream where it is: the chunk in flight is released and
     * no further chunk is dispatched. The response fails with the abort reason
     * on its own, and the host stops the native work.
     */
    private stopOnAbort;
    private abort;
    private driveChunks;
    private driveText;
    private synthesizeChunk;
}

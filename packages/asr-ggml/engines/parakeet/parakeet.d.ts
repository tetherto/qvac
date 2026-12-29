import { END_OF_INPUT } from "../../lib/constants";
import type { BackendInfo, CoremlPrewarmResult, CoremlReport, CoremlStatus } from "../../lib/types";
import { type ParakeetCoremlOptions, type ParakeetSpeakerAttributionConfig } from "./options";
export type { BackendInfo };
export interface ParakeetConfigurationParams extends ParakeetCoremlOptions {
    /** Unified native `createInstance` dispatch key. */
    engineType?: string;
    modelPath?: string;
    maxThreads?: number;
    useGPU?: boolean;
    /** Native ggml backend selector. */
    backend?: string;
    speakerAttribution?: ParakeetSpeakerAttributionConfig;
    sampleRate?: number;
    channels?: number;
    captionEnabled?: boolean;
    timestampsEnabled?: boolean;
    seed?: number;
    /**
     * Indic CTC language id, Nemotron locale alias, or the full TranscribePsy
     * EU route (`"en"`, `"other"`, `"auto"`); empty selects auto.
     */
    language?: string;
    streaming?: boolean;
    /**
     * Decode window in milliseconds. Omit or set to 0 for the model default.
     * Offline TDT push streams default to 30000 ms and require at least 30000 ms.
     * Full TranscribePsy EU and TranscribePsy 2 default to 2000 ms. Nemotron
     * defaults to 320 ms
     * (80, 160, 320, 560, or 1120 ms). Unified RNN-T defaults to 560 ms
     * (80, 160, 560, or 1040 ms). Other Unified values snap down to a trained cadence.
     */
    streamingChunkMs?: number;
    streamingHistoryMs?: number;
    streamingEmitPartials?: boolean;
    streamingEnergyVad?: boolean;
    streamingEnergyVadThresholdDb?: number;
    streamingEnergyVadWindowMs?: number;
    streamingEnergyVadHangoverMs?: number;
    streamingSpeakerVad?: boolean;
    streamingLeftContextMs?: number;
    streamingRightLookaheadMs?: number;
    streamingSpkCacheEnable?: boolean;
    streamingSpkCacheLen?: number;
    streamingFifoLen?: number;
    streamingChunkLeftContextMs?: number;
    streamingChunkRightContextMs?: number;
    streamingSpkCacheUpdatePeriod?: number;
    diarizationThreshold?: number;
    diarizationMinSegmentMs?: number;
    prewarm?: boolean;
    prewarmAudioSeconds?: number;
    longFormWindowFrames?: number;
    longFormContextFrames?: number;
    cleanMode?: boolean;
    /** @deprecated Ignored. Native backend discovery is automatic. */
    backendsDir?: string;
    openclCacheDir?: string;
}
/** Native Core ML report: the engines' JSON, parsed by the interface. */
interface NativeCoremlReport {
    model: string;
    speakerAttribution?: string;
}
export interface CoremlPrewarmOptions {
    /** Sidecars to request (default `"all"`). */
    scope?: "none" | "minimal" | "predicted" | "all";
    /** Settle only once every requested sidecar is ready or has failed. */
    wait?: boolean;
}
export interface StreamingConfig {
    chunkMs?: number;
    historyMs?: number;
    leftContextMs?: number;
    rightLookaheadMs?: number;
    emitPartials?: boolean;
    emitEnergyVad?: boolean;
    energyVadThresholdDb?: number;
    energyVadWindowMs?: number;
    energyVadHangoverMs?: number;
    emitSpeakerVad?: boolean;
    diarizationThreshold?: number;
    diarizationMinSegmentMs?: number;
    spkCacheEnable?: boolean;
    spkCacheLen?: number;
    fifoLen?: number;
    chunkLeftContextMs?: number;
    chunkRightContextMs?: number;
    spkCacheUpdatePeriod?: number;
}
export interface WeightData {
    filename: string;
    chunk: Uint8Array;
    completed: boolean;
    progress?: number;
    size?: number;
}
export type AudioInput = Float32Array | Int16Array | ArrayBuffer | ArrayBufferView;
export type AppendData = {
    type: "audio";
    data?: ArrayBufferLike;
} | {
    type: typeof END_OF_INPUT;
    job?: Record<string, unknown>;
};
export type ParakeetOutputCallback = (addon: unknown, event: unknown, jobId: number, data: unknown, error: unknown) => void;
export type ParakeetStateCallback = (addon: ParakeetInterface, newState: string) => void;
type NativeOutputCallback = (addon: unknown, event: unknown, data: unknown, error: unknown) => void;
interface StreamingTeardown {
    cleaned?: unknown;
    audioDurationMs?: unknown;
    totalSamples?: unknown;
}
export interface ParakeetBinding {
    createInstance(owner: ParakeetInterface, configurationParams: ParakeetConfigurationParams, outputCallback: NativeOutputCallback, stateCallback: ParakeetStateCallback | null): object;
    loadWeights(handle: object | null, weightsData: WeightData): Promise<boolean>;
    /** Parakeet loads on a worker thread and returns a Promise. */
    activate(handle: object | null): Promise<void> | void;
    getBackendInfo(handle: object): BackendInfo | null;
    getCoremlStatus(handle: object): NativeCoremlReport | null;
    coremlPrewarm(handle: object, options: CoremlPrewarmOptions): Promise<NativeCoremlReport>;
    runJob(handle: object | null, data: {
        type: "audio";
        input: Float32Array;
    } | Record<string, unknown>): boolean;
    cancel(handle: object | null): Promise<void>;
    destroyInstance(handle: object): void;
    startStreaming(handle: object | null, config: StreamingConfig): void;
    appendStreamingAudio(handle: object | null, data: {
        type: "audio";
        input: Float32Array;
    }): boolean;
    endStreaming(handle: object | null): StreamingTeardown | undefined;
}
/**
 * Low-level interface between the Bare addon (C++) and the JavaScript runtime.
 * The model type is auto-detected from the loaded GGUF metadata.
 */
export declare class ParakeetInterface {
    private readonly _binding;
    private readonly _outputCallback;
    private readonly _stateCallback;
    private _handle;
    private _state;
    private _nextJobId;
    private _activeJobId;
    private _onCancelComplete;
    private _onStreamEndComplete;
    private _endStreamingInFlight;
    private _bufferedAudio;
    private _bufferedBytes;
    private _config;
    /** The native handle whose activate() is still running, if any. */
    private _activatingHandle;
    /** coremlPrewarm() calls still running; teardown waits for them. */
    private _pendingPrewarms;
    constructor(binding: ParakeetBinding, configurationParams: ParakeetConfigurationParams, outputCallback: ParakeetOutputCallback, stateCallback?: ParakeetStateCallback | null);
    private _setState;
    private _createNativeInstance;
    private _looksLikeVadEvent;
    private _looksLikeStats;
    private _looksLikeTranscript;
    private _mapAddonEvent;
    private _resolvePendingCancel;
    private _resolveStreamEndWaiter;
    private _addonOutputCallback;
    private _emitSyntheticError;
    loadWeights(weightsData: WeightData): Promise<boolean>;
    /**
     * Loads the model. The native engine is built on a worker thread, so the
     * JS event loop keeps running; jobs and streaming sessions are refused
     * until it settles. Rejects when the load fails, or when `destroyInstance()`
     * or `reload()` replaced the instance before the load finished.
     */
    activate(): Promise<void>;
    /**
     * Throws while `activate()` runs, so a batch `run()` is refused before it
     * starts a response or reads any audio.
     */
    assertNotLoading(): void;
    getBackendInfo(): BackendInfo | null;
    /**
     * The engines' Core ML status, or `null` before the model has loaded
     * (including while `activate()` runs) and after it is destroyed.
     */
    getCoremlStatus(): CoremlReport<CoremlStatus> | null;
    /**
     * Requests Core ML sidecars as a prewarm group on a worker thread and
     * resolves with each engine's group result. Rejects with `INVALID_CONFIG`
     * for unknown options, and with `FAILED_TO_GET_STATUS` when the model is
     * not loaded, `destroyInstance()` or `reload()` stopped it, or the native
     * request fails.
     */
    coremlPrewarm(options?: CoremlPrewarmOptions): Promise<CoremlReport<CoremlPrewarmResult>>;
    /**
     * Drops audio buffered for a job that never reached native, because its
     * source failed before end-of-input. Unlike `cancel()`, it emits nothing:
     * the caller fails the request with the source's own error.
     */
    discardBufferedAudio(): void;
    append(data: AppendData): Promise<number>;
    private _submitBufferedJob;
    private _bufferAudioChunk;
    status(): Promise<string>;
    pause(): Promise<void>;
    stop(): Promise<void>;
    cancel(jobId?: number): Promise<void>;
    reload(configurationParams: ParakeetConfigurationParams): Promise<void>;
    unloadWeights(): Promise<never>;
    load(configurationParams: ParakeetConfigurationParams): Promise<void>;
    unload(): Promise<void>;
    destroyInstance(): Promise<void>;
    runJob(data: Record<string, unknown>): Promise<boolean>;
    startStreaming(config?: StreamingConfig): Promise<number>;
    appendStreamingAudio(data: AudioInput): Promise<boolean>;
    endStreaming(): Promise<void>;
    cancelStreaming(): Promise<void>;
    private _normalizeAudioInput;
    private _concatBufferedAudio;
}

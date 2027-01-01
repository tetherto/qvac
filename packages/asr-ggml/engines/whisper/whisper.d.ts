import { type WhisperConfigurationParams } from "./configChecker";
import { type ByteFormat } from "../../lib/audio";
import type { BackendInfo } from "../../lib/types";
declare const state: Readonly<{
    LOADING: "loading";
    LISTENING: "listening";
    PROCESSING: "processing";
    IDLE: "idle";
    PAUSED: "paused";
    STOPPED: "stopped";
}>;
type AddonState = (typeof state)[keyof typeof state];
type NativeHandle = object;
export interface AudioData {
    type: string;
    input?: Uint8Array;
    audio_format?: string;
}
export interface StreamingConfig {
    vadModelPath?: string;
    vadThreshold?: number;
    minSilenceDurationMs?: number;
    minSpeechDurationMs?: number;
    maxSpeechDurationS?: number;
    speechPadMs?: number;
    samplesOverlap?: number;
    emitVadEvents?: boolean;
    endOfTurnSilenceMs?: number;
    vadRunIntervalMs?: number;
    jobId?: number;
}
export type WhisperOutputCallback = (addon: unknown, event: string, jobId: number, data: unknown, error: string | null) => void;
export type TransitionCallback = (addon: WhisperInterface, newState: string) => void;
type NativeOutputCallback = (addon: unknown, event: unknown, data: unknown, error: unknown) => void;
interface StreamingTeardown {
    cleaned?: unknown;
    audioDurationMs?: unknown;
    totalSamples?: unknown;
}
export interface WhisperBinding {
    createInstance(owner: WhisperInterface, configurationParams: WhisperConfigurationParams, outputCb: NativeOutputCallback, transitionCb: TransitionCallback | null): NativeHandle;
    reload?(handle: NativeHandle, configurationParams: WhisperConfigurationParams): Promise<void> | void;
    loadWeights(handle: NativeHandle, weightsData: unknown): void;
    activate(handle: NativeHandle): Promise<void> | void;
    cancel(handle: NativeHandle): Promise<void> | void;
    runJob(handle: NativeHandle, data: AudioData): boolean;
    destroyInstance(handle: NativeHandle): Promise<void> | void;
    startStreaming(handle: NativeHandle, config: StreamingConfig): void;
    appendStreamingAudio(handle: NativeHandle, data: AudioData): boolean;
    endStreaming(handle: NativeHandle): StreamingTeardown | undefined;
    /** Optional until the unified native verb lands; feature-detected. */
    getBackendInfo?(handle: NativeHandle): BackendInfo | null;
}
export declare class WhisperInterface {
    _binding: WhisperBinding;
    _outputCb: WhisperOutputCallback | null;
    _transitionCb: TransitionCallback | null;
    _nextJobId: number;
    _activeJobId: number | null;
    _bufferedAudio: Uint8Array[];
    _bufferedBytes: number;
    _state: AddonState;
    _audioFormat: string;
    /** Byte format the *caller* supplies; see `setSourceByteFormat`. */
    _sourceByteFormat: ByteFormat;
    _handle: NativeHandle | null;
    _pendingStreamTeardown: StreamingTeardown | null;
    private _destroying;
    constructor(binding: WhisperBinding, configurationParams: WhisperConfigurationParams, outputCb: WhisperOutputCallback | null, transitionCb?: TransitionCallback | null);
    /**
     * Declares how the *caller* supplies audio bytes, which is what
     * `MAX_BUFFERED_BYTES` is denominated in. `append()` receives f32 samples
     * (the driver normalizes everything before the wire), so the byte budget it
     * enforces is the source budget scaled by the source→wire expansion factor:
     * `s16le` input may buffer 2x `MAX_BUFFERED_BYTES` of f32 wire bytes, which
     * is the same 500 MB — the same ~4.55 h of 16 kHz mono — the pre-merge
     * whisper package accepted before it moved the s16→f32 conversion into JS.
     */
    setSourceByteFormat(byteFormat: ByteFormat): void;
    /** `MAX_BUFFERED_BYTES` expressed in buffered (f32) wire bytes. */
    _maxBufferedWireBytes(): number;
    _setState(newState: AddonState): void;
    _addonOutputCallback(addon: unknown, event: unknown, data: unknown, error: unknown): void;
    _mergeStreamTeardown(data: unknown): unknown;
    _emitTranscript(addon: unknown, jobId: number, data: unknown): void;
    _emitSegments(addon: unknown, jobId: number, segments: unknown[]): void;
    _emitSyntheticError(jobId: number, error: string): void;
    unload(): Promise<void>;
    load(configurationParams: WhisperConfigurationParams): Promise<void>;
    reload(configurationParams: WhisperConfigurationParams): Promise<void>;
    loadWeights(weightsData: unknown): Promise<void>;
    unloadWeights(): Promise<boolean>;
    activate(): Promise<void>;
    pause(): Promise<never>;
    stop(): Promise<never>;
    cancel(jobId?: number): Promise<void>;
    /**
     * Drops audio buffered for a job that never reached native, because its
     * source failed before end-of-input. Unlike `cancel()`, it emits nothing:
     * the caller fails the request with the source's own error.
     */
    discardBufferedAudio(): void;
    append(data: AudioData): Promise<number>;
    status(): Promise<string>;
    /**
     * Overlapping calls share one destroy: the browser binding's finishes
     * asynchronously, and the handle must reach it once.
     */
    destroyInstance(): Promise<void>;
    private _destroyInstance;
    runJob(data: AudioData): Promise<boolean>;
    startStreaming(config?: StreamingConfig): void;
    appendStreamingAudio(data: AudioData): boolean;
    endStreaming(): void;
    getBackendInfo(): BackendInfo | null;
    finishStreaming(): void;
    _drainBufferedAudio(): Uint8Array;
    _concatBufferedAudio(): Uint8Array;
    private _requiredHandle;
}
export {};

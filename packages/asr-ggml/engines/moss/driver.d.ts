import type { QvacResponse } from "@qvac/infer-base";
import { ParakeetInterface, type ParakeetConfigurationParams } from "../parakeet/parakeet";
import type { ASRRunOutput, AudioInput, BackendInfo, MossTranscribeProgress } from "../../lib/types";
import type { ASRGgmlFiles, ASRRunOptions, AsrDriver, DriverContext, NormalizedAudioStream, StreamingSession } from "../types";
export declare const ENGINE_MOSS_TRANSCRIBE: "moss-transcribe";
/** MOSS-Transcribe-Diarize load-time configuration. */
export interface MossTranscribeConfig {
    /** Maximum CPU threads for inference (0 lets the engine pick). */
    maxThreads?: number;
    /** Select the GPU automatically when backend is auto (default: false). */
    useGPU?: boolean;
    /**
     * Native backend selector: auto (default), cpu, cuda, vulkan, metal, or an
     * exact ggml device name such as CUDA0. Explicit selection overrides
     * useGPU and fails at load if unavailable.
     */
    backend?: string;
    /**
     * Directory scanned, as given, for dynamically-loaded ggml backend
     * libraries. Unset uses the backends the `@qvac/fabric` runtime ships.
     */
    backendsDir?: string;
}
/** MOSS-Transcribe-Diarize branch of the discriminated engine-config union. */
export interface MossTranscribeEngineConfig {
    engine: typeof ENGINE_MOSS_TRANSCRIBE;
    mossTranscribeConfig?: MossTranscribeConfig;
}
/**
 * Per-call MOSS-Transcribe-Diarize options for `run(audio, options)`. Each is
 * optional; unset fields keep the model's defaults.
 */
export interface MossTranscribeRunOptions {
    /**
     * Names, brands and domain terms likely to appear in the audio; the model
     * spells them as given. Up to 64 entries of up to 64 UTF-8 bytes each.
     */
    hotwords?: string[];
    /** Replaces the default transcription instruction (excludes `hotwords`). */
    prompt?: string;
    /** Bound on generated tokens (0 or unset = model default). */
    maxNewTokens?: number;
    onProgress?: (progress: MossTranscribeProgress) => void;
}
/** Preserve native selector names; availability is checked by the engine. */
export declare function mossTranscribeBackend(value: unknown): string;
/** Validates the per-call options and returns the fields the native job reads. */
export declare function mossTranscribeJobFields(options?: ASRRunOptions | null): Record<string, unknown>;
/**
 * MOSS-Transcribe-Diarize engine driver: one pass over a whole recording
 * that returns timestamped, speaker-labelled segments. Backed by the
 * speech-cpp parakeet engine's MOSS transcriber through the shared native
 * binding; there is no streaming and no native reload.
 */
export declare class MossTranscribeDriver implements AsrDriver {
    readonly engineType: "moss-transcribe";
    readonly supportsReload = false;
    addon?: ParakeetInterface;
    params: MossTranscribeConfig;
    private progressFailed;
    /** Native cancellation started by a throwing progress callback. */
    private progressCancel;
    private onProgress?;
    private readonly ctx;
    private readonly _files;
    constructor(ctx: DriverContext, files: ASRGgmlFiles, config: MossTranscribeEngineConfig);
    validateConfig(): void;
    normalizeAudio(input: AudioInput): NormalizedAudioStream;
    load(): Promise<void>;
    unload(): Promise<void>;
    reload(): Promise<void>;
    cancelActive(jobId?: number): Promise<void>;
    status(): Promise<string>;
    getBackendInfo(): BackendInfo | null;
    run(audio: NormalizedAudioStream, options?: ASRRunOptions): Promise<QvacResponse<ASRRunOutput>>;
    /**
     * True while `response` is still the job this driver is serving. A
     * caller's audio source outlives its request: once the request is
     * cancelled, failed or replaced by a newer run, its pump must not append
     * to, complete or fail whatever job is current now.
     */
    private _owns;
    /**
     * A batch source threw (or end-of-input was refused) before its audio
     * reached native. Drop what it buffered, then fail it: the queue slot it
     * releases on settle must not hand the next run a half-filled buffer. A
     * request that was already cancelled or replaced has settled, and the
     * current job belongs to someone else, so its late failure is ignored.
     */
    private _abandonBatch;
    createStreamingSession(): Promise<StreamingSession>;
    _pumpBatchAudio(audio: NormalizedAudioStream, response: QvacResponse<ASRRunOutput>, job: Record<string, unknown>): Promise<void>;
    _buildConfigurationParams(): ParakeetConfigurationParams;
    _createAddon(configurationParams: ParakeetConfigurationParams): ParakeetInterface;
    private _outputCallback;
    private _failProgress;
    private _requireAddon;
}

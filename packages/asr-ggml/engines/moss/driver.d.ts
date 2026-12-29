import type { ParakeetConfigurationParams } from "../parakeet/parakeet";
import type { MossTranscribeProgress } from "../../lib/types";
import type { ASRGgmlFiles, ASRRunOptions, DriverContext } from "../types";
import { WholeRecordingDriver } from "../wholeRecordingDriver";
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
    /** @deprecated Ignored. Native backend discovery is automatic. */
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
 * binding.
 */
export declare class MossTranscribeDriver extends WholeRecordingDriver {
    readonly engineType: "moss-transcribe";
    params: MossTranscribeConfig;
    private readonly _files;
    constructor(ctx: DriverContext, files: ASRGgmlFiles, config: MossTranscribeEngineConfig);
    validateConfig(): void;
    _buildConfigurationParams(): ParakeetConfigurationParams;
    protected _jobFields(options: ASRRunOptions | null): Record<string, unknown>;
}

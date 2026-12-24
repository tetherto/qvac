import type { ParakeetConfigurationParams } from "../parakeet/parakeet";
import type { ASRGgmlFiles, ASRRunOptions, DriverContext } from "../types";
import { WholeRecordingDriver } from "../wholeRecordingDriver";
export declare const ENGINE_COHERE_TRANSCRIBE: "cohere-transcribe";
/** The languages Cohere Transcribe 2.0 and 2.0 Nano were trained on. */
export declare const COHERE_TRANSCRIBE_LANGUAGES: readonly ["ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh"];
export type CohereTranscribeLanguage = "auto" | (typeof COHERE_TRANSCRIBE_LANGUAGES)[number];
/** Cohere Transcribe 2.0 load-time configuration. */
export interface CohereTranscribeConfig {
    /** Maximum CPU threads for inference (0 lets the engine pick). */
    maxThreads?: number;
    /** Select the GPU automatically when backend is auto (default: false). */
    useGPU?: boolean;
    /**
     * Native backend selector: auto (default), cpu, cuda, vulkan, metal, opencl,
     * or an exact ggml device name such as CUDA0. Explicit selection overrides
     * useGPU and fails at load if unavailable.
     */
    backend?: string;
}
/** Cohere Transcribe 2.0 branch of the discriminated engine-config union. */
export interface CohereTranscribeEngineConfig {
    engine: typeof ENGINE_COHERE_TRANSCRIBE;
    cohereTranscribeConfig?: CohereTranscribeConfig;
}
/** Per-call Cohere Transcribe 2.0 options for `run(audio, options)`. */
export interface CohereTranscribeRunOptions {
    /** Spoken language; `"auto"` (default) lets the model detect it. */
    language?: CohereTranscribeLanguage;
    /** Leave out fillers and repeated words (default: false, verbatim). */
    clean?: boolean;
}
/** Validates the per-call options and returns the fields the native job reads. */
export declare function cohereTranscribeJobFields(options?: ASRRunOptions | null): Record<string, unknown>;
/**
 * Cohere Transcribe 2.0 engine driver: the native side cuts a recording into
 * chunks of at most 35 s and returns one text segment per chunk. Backed by the
 * Cohere support in @qvac/fabric's libllama and libmtmd.
 */
export declare class CohereTranscribeDriver extends WholeRecordingDriver {
    readonly engineType: "cohere-transcribe";
    params: CohereTranscribeConfig;
    private readonly _files;
    constructor(ctx: DriverContext, files: ASRGgmlFiles, config: CohereTranscribeEngineConfig);
    validateConfig(): void;
    _buildConfigurationParams(): ParakeetConfigurationParams;
    protected _jobFields(options: ASRRunOptions | null): Record<string, unknown>;
}

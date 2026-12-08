import type { QvacResponse } from "@qvac/infer-base";
import { ParakeetInterface, type CoremlPrewarmOptions, type ParakeetConfigurationParams, type StreamingConfig } from "./parakeet";
import type { ASRRunOutput, ASRStreamOutput, AudioInput, BackendInfo, CoremlPrewarmResult, CoremlReport, CoremlStatus } from "../../lib/types";
import type { ASRGgmlFiles, ASRGgmlReloadConfig, ASRRunOptions, ASRStreamingOptions, AsrDriver, DriverContext, NormalizedAudioStream, StreamingSession } from "../types";
import { type ParakeetCoremlOptions, type ParakeetSpeakerAttributionConfig } from "./options";
export type { ParakeetCoremlOptions, ParakeetSpeakerAttributionConfig, } from "./options";
export type { CoremlPrewarmOptions } from "./parakeet";
/**
 * Parakeet-specific configuration options. CTC, TDT, RNN-T, EOU, Nemotron,
 * and Sortformer are auto-detected from the loaded GGUF metadata.
 */
export interface ParakeetConfig {
    /** Maximum CPU threads for inference (0 lets the engine pick). */
    maxThreads?: number;
    /** Enable the linked ggml GPU backend (Metal / Vulkan / OpenCL). */
    useGPU?: boolean;
    /** Native ggml backend name or exact device name; omitted preserves automatic selection. */
    backend?: string;
    /** Combine this ASR model with a separate diarization model in batch run(). */
    speakerAttribution?: ParakeetSpeakerAttributionConfig;
    /** Audio sample rate in Hz (default: 16000; engine assumes 16 kHz). */
    sampleRate?: number;
    /** Number of audio channels (default: 1, must be mono). */
    channels?: number;
    /** Enable caption/subtitle mode (default: false). */
    captionEnabled?: boolean;
    /** Include timestamps in output (default: true). */
    timestampsEnabled?: boolean;
    /** Random seed for reproducibility (-1 for random, default: -1). */
    seed?: number;
    /**
     * Indic CTC language id or Nemotron locale alias (for example `"en-US"`,
     * `"hi-IN"`, or `"auto"`). Empty selects `"auto"` for Nemotron and keeps
     * full-vocabulary greedy decode for CTC. Full TranscribePsy EU takes
     * `"en"`, `"other"`, or `"auto"` (also when empty).
     */
    language?: string;
    /**
     * Open a long-lived streaming session at load time. Cross-append state is
     * preserved within one `run()` call, but not across separate calls.
     */
    streaming?: boolean;
    /**
     * Decode window in milliseconds. Omit or set to 0 for the model default.
     * Offline TDT push streams default to 30000 ms and require at least 30000 ms.
     * Full TranscribePsy EU defaults to 2000 ms. Nemotron defaults to 320 ms
     * (80, 160, 320, 560, or 1120 ms). Unified RNN-T defaults to 560 ms
     * (80, 160, 560, or 1040 ms). Other Unified values snap down to a trained cadence.
     */
    streamingChunkMs?: number;
    /** Sortformer rolling-history window in ms (default: 30000). */
    streamingHistoryMs?: number;
    /** Emit partial segments before chunk boundaries (default: true). */
    streamingEmitPartials?: boolean;
    /**
     * Run the energy detector on ASR streaming sessions and emit
     * `{ type: "vad", source: "energy" }` events on each speech/silence
     * transition (default: false). CTC, TDT, RNN-T, and Nemotron only.
     */
    streamingEnergyVad?: boolean;
    /** Energy-VAD speech threshold in dBFS RMS (default: -35). */
    streamingEnergyVadThresholdDb?: number;
    /** Energy-VAD RMS window in ms (default: 30; speech-cpp caps it at 1000). */
    streamingEnergyVadWindowMs?: number;
    /** Silence required before leaving the speaking state, in ms (default: 200). */
    streamingEnergyVadHangoverMs?: number;
    /**
     * Sortformer streaming: emit `{ type: "vad", source: "sortformer" }`
     * events when speech starts or stops, tagged with the dominant speaker
     * (default: false).
     */
    streamingSpeakerVad?: boolean;
    /** ASR encoder left-context window in milliseconds. */
    streamingLeftContextMs?: number;
    /**
     * ASR encoder right-lookahead window in milliseconds. Unified RNN-T
     * cache-aware streaming supports 0, 80, 160, 240, 320, 560, or 1040 ms and
     * snaps any other value down to the nearest trained right context.
     */
    streamingRightLookaheadMs?: number;
    /** Enable v2.1 Sortformer AOSC speaker-cache streaming (default: true). */
    streamingSpkCacheEnable?: boolean;
    /** AOSC long-term speaker-cache rows (default: 188). */
    streamingSpkCacheLen?: number;
    /** AOSC FIFO warmup buffer rows (default: 188). */
    streamingFifoLen?: number;
    /** AOSC encoder left-context window in ms (default: 80 for Sortformer, 0 for Nemotron 3 Diarization). */
    streamingChunkLeftContextMs?: number;
    /** AOSC encoder right-context window in ms (default: 560). */
    streamingChunkRightContextMs?: number;
    /** AOSC FIFO-overflow pop-out count (default: 144). */
    streamingSpkCacheUpdatePeriod?: number;
    /**
     * Speaker-activity threshold, 0..1, for offline and streaming diarization
     * (default: 0.641 for Sortformer, 0.5 for Nemotron 3 Diarization).
     */
    diarizationThreshold?: number;
    /** Shortest diarization segment reported, in ms (default: 510 for Sortformer, 200 for Nemotron 3 Diarization). */
    diarizationMinSegmentMs?: number;
    /**
     * Run one synthetic encoder pass at load so the first request does not pay
     * the GPU shader/kernel compile (default: false). The pass runs on ggml;
     * Core ML sidecars are requested through `coreml.prewarm`.
     */
    prewarm?: boolean;
    /**
     * Length of the prewarm pass in seconds of audio (default: 1); must be
     * greater than 0 when `prewarm` is on.
     */
    prewarmAudioSeconds?: number;
    /**
     * Offline long-form encoder window in encoder frames: 0 = auto (default),
     * > 0 = explicit ceiling, < 0 = always single pass (can run out of memory
     * on long inputs).
     */
    longFormWindowFrames?: number;
    /**
     * Context each long-form window shares with its neighbours, in encoder
     * frames: 0 = auto (default), < 0 = none.
     */
    longFormContextFrames?: number;
    /**
     * Directory containing dynamically-loaded ggml backend libraries. Defaults
     * to the backends the `@qvac/fabric` runtime ships.
     */
    backendsDir?: string;
    /**
     * Persistent directory for ggml-opencl's compiled program-binary cache.
     * Android-only; ignored on other platforms.
     */
    openclCacheDir?: string;
    /**
     * Apple Core ML: let the engine generate the Core ML sidecars a model is
     * missing, from its GGUF, in the background into `coremlCacheDir` (default:
     * false). Until a sidecar is ready, calls run on ggml and report
     * `coremlPending`. Without it nothing is generated, and sidecars next to the
     * GGUF or already in the cache directory are still used. Ignored on builds
     * without Core ML.
     */
    useCoreML?: boolean;
    /**
     * Apple Core ML: directory for generated sidecars and load hints. Omitted
     * falls back to the `QVAC_COREML_CACHE_DIR` environment variable; with
     * neither, nothing is generated.
     */
    coremlCacheDir?: string;
    /** Apple Core ML: advanced options; see `ParakeetCoremlOptions`. */
    coreml?: ParakeetCoremlOptions;
}
/** Parakeet branch of the discriminated engine-config union. */
export interface ParakeetEngineConfig {
    engine: "parakeet";
    parakeetConfig?: ParakeetConfig;
}
/** Per-call overrides for a duplex streaming session. */
export type ParakeetStreamingRunConfig = StreamingConfig;
export interface ParakeetReloadConfig {
    parakeetConfig?: Partial<ParakeetConfig>;
}
/** Rejects per-call `run()` options on an engine that takes none. */
export declare function assertNoRunOptions(options: ASRRunOptions, engine: string): void;
/**
 * Parakeet engine driver: owns the `ParakeetInterface`, the parakeet event
 * mapping, and the parakeet streaming lifecycle. Backed by
 * speech-cpp; accepts CTC, TDT, RNN-T, EOU, Nemotron, and Sortformer GGUF
 * checkpoints.
 */
export declare class ParakeetDriver implements AsrDriver {
    readonly engineType: "parakeet";
    readonly supportsReload = true;
    addon?: ParakeetInterface;
    params: ParakeetConfig;
    private readonly ctx;
    private readonly _files;
    constructor(ctx: DriverContext, files: ASRGgmlFiles, config: ParakeetEngineConfig);
    validateConfig(params?: ParakeetConfig): void;
    normalizeAudio(input: AudioInput): NormalizedAudioStream;
    load(): Promise<void>;
    unload(): Promise<void>;
    reload(newConfig?: ASRGgmlReloadConfig): Promise<void>;
    cancelActive(jobId?: number): Promise<void>;
    status(): Promise<string>;
    getBackendInfo(): BackendInfo | null;
    getCoremlStatus(): CoremlReport<CoremlStatus> | null;
    coremlPrewarm(options?: CoremlPrewarmOptions): Promise<CoremlReport<CoremlPrewarmResult>>;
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
    createStreamingSession(audio: NormalizedAudioStream, opts?: ASRStreamingOptions): Promise<StreamingSession>;
    /**
     * The cadence the native session will run at, following its own fallback
     * rules: a run-level `chunkMs` of 0 is ignored (`applyStreamingOverrides`),
     * a load-time `streamingChunkMs` of 0 means the model default
     * (`resolveStreamingChunkMs`). `undefined` = the model default, which is
     * always a trained cadence.
     */
    _effectiveStreamingChunkMs(runChunkMs: number | undefined): number | undefined;
    /**
     * Nemotron's cache-aware encoder only runs at its trained chunk cadences;
     * the engine rejects any other `chunkMs` when the session opens. Reject it
     * here first, before a response is started, so the run settles with a
     * configuration error instead of a failed session start.
     */
    _assertNemotronChunkMs(chunkMs: number | undefined): void;
    _validateStreamingOptions(opts: ASRStreamingOptions): ParakeetStreamingRunConfig;
    _pumpBatchAudio(audio: NormalizedAudioStream, response: QvacResponse<ASRRunOutput>, includeSpeakerProbabilities?: boolean): Promise<void>;
    _pumpStreamingAudio(audio: NormalizedAudioStream, response: QvacResponse<ASRStreamOutput>, markClosing: () => void): Promise<void>;
    _buildConfigurationParams(): ParakeetConfigurationParams;
    _createAddon(configurationParams: ParakeetConfigurationParams): ParakeetInterface;
    private _outputCallback;
    private _requireAddon;
}

import { QvacResponse } from "@qvac/infer-base";
import { type CoremlPrewarmResult, type CoremlPrewarmScope, type CoremlStatus } from "./lib/coreml";
import * as errorModule from "./lib/error";
import type * as Fit from "./lib/fit";
import { type EngineType } from "./lib/engineIds";
import type * as PublicTypes from "./lib/types";
import type { InferenceState, RunStreamingOptions, SentenceStreamChunkMeta, SentenceStreamOptions, TextStreamInput, TTSGgmlOptions, TTSOutputChunk, TTSRunInput, VoiceControlsCatalog } from "./lib/types";
/**
 * GGML-backed TTS via the `tts-cpp` library. Wraps the chatterbox,
 * supertonic, parler, cosyvoice3, audio8, moss, pocket and qwen3-tts engines
 * behind a single engine-agnostic JavaScript surface. Engine type is auto-detected from
 * `files` or selected explicitly with `engine`.
 *
 * Owns a persistent native engine: model weights and voice-conditioning
 * tensors are loaded once by `load()` and reused by `run()`, `runStream()`,
 * and `runStreaming()`.
 */
declare class TTSGgml {
    static readonly inferenceManagerConfig: {
        noAdditionalDownload: boolean;
    };
    static readonly ENGINE_CHATTERBOX = "chatterbox";
    static readonly ENGINE_SUPERTONIC = "supertonic";
    static readonly ENGINE_COSYVOICE3 = "cosyvoice3";
    static readonly ENGINE_PARLER = "parler";
    static readonly ENGINE_AUDIO8 = "audio8";
    static readonly ENGINE_MOSS = "moss";
    static readonly ENGINE_MOSS_SFX = "moss-sfx";
    static readonly ENGINE_MOSS_SPEECH = "moss-speech";
    static readonly ENGINE_POCKET = "pocket";
    static readonly ENGINE_QWEN3_TTS = "qwen3-tts";
    opts: object;
    exclusiveRun: boolean;
    logger: object;
    state: InferenceState;
    addon: unknown;
    private readonly _job;
    /** The one slot every synthesis entry point takes under `exclusiveRun`. */
    private readonly _exclusive;
    /** The native cancel the last abort started; the exclusive slot waits for it. */
    /**
     * An abort's native cancel and the cancelled job's last report, or null.
     * The cancel stops whatever native job is running and the late report goes
     * to whichever response is active, so until both are done nothing is
     * dispatched and native reports are not routed.
     */
    private _abortSettling;
    /** The last non-Pocket reload; the next one starts after it has settled. */
    private _reloading;
    private readonly _nativeJobs;
    /** Everything resolved from the constructor options; reload rewrites parts of it. */
    private readonly _setup;
    private readonly _sentenceStream;
    private readonly _events;
    /** The Pocket execution rules, or null for every other engine. */
    private readonly _pocket;
    private _lazySessionLoading;
    constructor(options?: TTSGgmlOptions);
    getEngineType(): EngineType;
    getApiDefinition(): string;
    getState(): InferenceState;
    load(..._args: unknown[]): Promise<void>;
    private _loadModel;
    /**
     * Run text-to-speech. With `{ streamOutput: true }`, splits `input` into
     * chunks and emits PCM through `response.onUpdate` for each chunk.
     */
    run(input: TTSRunInput & {
        streamOutput: true;
    }): Promise<QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>>;
    run(input: TTSRunInput): Promise<QvacResponse<TTSOutputChunk>>;
    /**
     * Chunked streaming synthesis. Equivalent to
     * `run({ input: text, streamOutput: true, ...options })`.
     */
    runStream(text: string, options?: SentenceStreamOptions): Promise<QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>>;
    /**
     * Streaming text in and streaming audio out. Each flushed string is one
     * native job and emits PCM through `response.onUpdate`.
     *
     * For `AsyncIterable` inputs, `accumulateSentences` defaults to `true` so
     * small streamed fragments are coalesced.
     */
    runStreaming(textStream: TextStreamInput, options?: RunStreamingOptions): Promise<QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>>;
    /**
     * Starts a request. Under `exclusiveRun` it waits for the slot and keeps it
     * until its response settles; otherwise it starts at once.
     */
    private _startExclusive;
    /**
     * Opens the job's response. An abort fails it with the signal's reason and
     * stops the native work it started. An already-aborted request gets a
     * response of its own, so it never replaces the active one.
     */
    private _startJob;
    private _nativeIdle;
    /** Waits out every abort still cancelling its native job. */
    private _abortSettled;
    private _runStreamOrchestrator;
    private _load;
    private _buildTtsParams;
    /** A native instance that reports through this wrapper's output callback. */
    private _spawnAddon;
    private _createAddon;
    unload(): Promise<void>;
    /**
     * Non-Pocket reload, unload and destroy run one at a time, in call order:
     * a teardown that overlapped a reload could otherwise finish first and let
     * the reload install a live addon on an unloaded or destroyed instance.
     */
    private _serializeLifecycle;
    private _unloadModel;
    /** Destroys the native instance; the wrapper is unloaded from then on. */
    private _releaseAddon;
    destroy(): Promise<void>;
    private _withPocketLifecycle;
    private _runInternal;
    private _addonOutputCallback;
    /**
     * Starts the native job unless `cancelled()` reports that its request was
     * aborted while it waited. Resolves to whether the job was started.
     */
    private _dispatchJob;
    warmUp(text: string): Promise<void>;
    cancel(): Promise<void>;
    reload(newConfig?: Record<string, unknown>): Promise<void>;
    private _reloadModel;
    /**
     * The engine's Core ML status: tts-cpp's schema-1 JSON with the cache
     * directory, whether this host can generate sidecars, and per stage
     * function its state, route, compute units and label. Null while no model
     * is loaded, in builds without Core ML, and for the engines that are not on
     * the shared Core ML runtime (Pocket, MOSS and Qwen3-TTS).
     */
    getCoremlStatus(): Promise<CoremlStatus | null>;
    /**
     * Requests another group of Core ML sidecars (`minimal` / `predicted`: the
     * engine's minimal set; `all`: every function; `none`: nothing) and, with
     * `wait`, resolves once every one of them is ready or failed. Null for
     * Parler, which has no prewarm entry point (its `coremlPrewarm` /
     * `coremlWait` construction options still apply), and for Pocket, MOSS and
     * Qwen3-TTS. Rejects while no model is loaded, while it loads, and while a
     * synthesis is running. unload(), reload() and destroy() stop a prewarm
     * that is still waiting: it rejects with FAILED_TO_GET_STATUS, and the
     * teardown resolves once it has, so its model is released first.
     */
    coremlPrewarm(scope?: CoremlPrewarmScope, wait?: boolean): Promise<CoremlPrewarmResult | null>;
    static getModelKey(_params?: unknown): string;
    /**
     * tts-cpp's canonical emotion / pace vocabulary and each engine's supported
     * subset, read from the native library without loading a model. Engines are
     * keyed by engine type, so tts-cpp's `cosyvoice` appears as `cosyvoice3`;
     * an engine this package does not wrap keeps its tts-cpp name.
     */
    static getVoiceControls(): VoiceControlsCatalog;
    private _requireAddon;
    private _optionalAddon;
    private _getLogger;
}
declare namespace TTSGgml {
    export import QvacErrorAddonTTSGgml = errorModule.QvacErrorAddonTTSGgml;
    export import ERR_CODES = errorModule.ERR_CODES;
    type TTSGgmlFiles = PublicTypes.TTSGgmlFiles;
    type TTSGgmlRuntimeConfig = PublicTypes.TTSGgmlRuntimeConfig;
    type TTSGgmlOptions = PublicTypes.TTSGgmlOptions;
    type LavaSREnhancerOptions = PublicTypes.LavaSREnhancerOptions;
    type LavaSRCoreMLComputeUnits = PublicTypes.LavaSRCoreMLComputeUnits;
    type LavaSRCoreMLOptions = PublicTypes.LavaSRCoreMLOptions;
    type LavaSRDenoiserOptions = PublicTypes.LavaSRDenoiserOptions;
    type RuntimeStats = PublicTypes.RuntimeStats;
    type TTSOutputChunk = PublicTypes.TTSOutputChunk;
    type SentenceStreamChunkMeta = PublicTypes.SentenceStreamChunkMeta;
    type SentenceStreamOptions = PublicTypes.SentenceStreamOptions;
    type RunStreamingOptions = PublicTypes.RunStreamingOptions;
    type TextStreamInput = PublicTypes.TextStreamInput;
    type TTSRunInput = PublicTypes.TTSRunInput;
    type InferenceState = PublicTypes.InferenceState;
    type CosyvoiceInstruct = PublicTypes.CosyvoiceInstruct;
    type VoiceControlsCatalog = PublicTypes.VoiceControlsCatalog;
    type CoremlFields = PublicTypes.CoremlFields;
    type CoremlRuntimeOptions = PublicTypes.CoremlRuntimeOptions;
    type CoremlUse = PublicTypes.CoremlUse;
    type CoremlGenerate = PublicTypes.CoremlGenerate;
    type CoremlWait = PublicTypes.CoremlWait;
    type CoremlPrewarmScope = PublicTypes.CoremlPrewarmScope;
    type CoremlComputeUnits = PublicTypes.CoremlComputeUnits;
    type CoremlStatus = PublicTypes.CoremlStatus;
    type CoremlStageStatus = PublicTypes.CoremlStageStatus;
    type CoremlPrewarmResult = PublicTypes.CoremlPrewarmResult;
    type TtsFitEngine = Fit.TtsFitEngine;
    type TtsFitRequest = Fit.TtsFitRequest;
    type PocketFitRequest = Fit.PocketFitRequest;
    type TtsFitResult = Fit.TtsFitResult;
    type TtsFitStatus = Fit.TtsFitStatus;
    type TtsFitDevice = Fit.TtsFitDevice;
    type TtsFitStats = Fit.TtsFitStats;
    type TtsFitUnknownReason = Fit.TtsFitUnknownReason;
    type TtsFitCoreml = Fit.TtsFitCoreml;
    type SupertonicFitRequest = Fit.SupertonicFitRequest;
    type ParlerFitRequest = Fit.ParlerFitRequest;
    type ChatterboxFitRequest = Fit.ChatterboxFitRequest;
    type Audio8FitRequest = Fit.Audio8FitRequest;
    type MossFitRequest = Fit.MossFitRequest;
    type MossSoundEffectFitRequest = Fit.MossSoundEffectFitRequest;
    type CosyvoiceFitRequest = Fit.CosyvoiceFitRequest;
    const assessFit: typeof Fit.assessFit;
}
export = TTSGgml;

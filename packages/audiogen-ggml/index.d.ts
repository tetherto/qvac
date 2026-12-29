import { type QvacResponse } from '@qvac/infer-base';
import QvacLogger = require('@qvac/logging');
import { AudioEditOperationType, AudioGenInterface, RepaintMode } from './audiogen';
import { type DitVariant } from './models';
import { type EncodeOptions, type EncodedAudio, type OutputFormat } from './lib/audio-format';
import { type AudiogenCoremlComputeUnits, type AudiogenCoremlConfig, type AudiogenCoremlGroupResult, type AudiogenCoremlStatus, type AudiogenVaeBackend } from './lib/coreml';
export declare const ENGINE_ACESTEP = "acestep";
export declare const ENGINE_MINIMAX = "minimax";
export declare const MINIMAX_FRAMES_PER_SECOND = 25;
export declare const MINIMAX_DEFAULT_MAX_FRAMES = 300;
export type AudioGenEngine = typeof ENGINE_ACESTEP | typeof ENGINE_MINIMAX;
/** MiniMax compute device, see `AudioGenRuntimeConfig.device`. */
export type AudiogenMinimaxDevice = 'cpu' | 'gpu' | 'auto';
/** Allowed devices for Apple's full MiniMax Core ML runtime. */
export type AudiogenMinimaxCoreMLComputeUnits = 'CPU_ONLY' | 'CPU_AND_GPU' | 'CPU_AND_NE' | 'ALL';
/** Model file paths for ACE-Step or MiniMax-Music3. */
export interface AudioGenFiles {
    /** Directory holding the four ACE-Step GGUFs (engine auto-classifies them). */
    modelDir?: string;
    /** Explicit text-encoder GGUF path. */
    textEncModel?: string;
    /** Explicit LM GGUF path. */
    lmModel?: string;
    /** Explicit MiniMax synthesis GGUF path. */
    synthModel?: string;
    /** Explicit DiT GGUF path (wins over `ditVariant`). */
    ditModel?: string;
    /** Selects the DiT GGUF from `modelDir` when `ditModel` is not given. */
    ditVariant?: DitVariant;
    /** Explicit VAE GGUF path. */
    vaeModel?: string;
}
/**
 * Runtime knobs handed to the native engine. The `coreml*` keys of
 * `AudiogenCoremlConfig` are the ACE-Step VAE decoder's Core ML sidecar;
 * MiniMax rejects them, except `coremlComputeUnits`.
 */
export interface AudioGenRuntimeConfig extends Omit<AudiogenCoremlConfig, 'coremlComputeUnits'> {
    /** 0 = engine auto-picks per DiT architecture (turbo 8 / sft 50). */
    inferenceSteps?: number;
    /** MiniMax flow classifier-free guidance scale; 0 uses the model default. */
    cfgScale?: number;
    /** 0 = engine auto-picks per DiT architecture (turbo 3.0 / sft 1.0). */
    shift?: number;
    /**
     * Run on a GPU backend (CUDA, Vulkan, Metal, ...) when one is usable; falls
     * back to CPU otherwise — `stats.backendDevice` reports the backend actually
     * in use. MiniMax puts the whole model pair on the device (~22 GB for f16).
     */
    useGPU?: boolean;
    /**
     * MiniMax only, instead of `useGPU`: `'gpu'` requires a usable GPU and fails
     * `load()` otherwise, `'auto'` (what `useGPU: true` means) falls back to the
     * CPU, `'cpu'` never touches a GPU.
     */
    device?: AudiogenMinimaxDevice;
    /** MiniMax only: compiled full Core ML profile directory on the inference host (macOS 15+). */
    coremlProfileDir?: string;
    /**
     * ACE-Step: the VAE decoder's compute units (`all`, `cpu_and_ane`,
     * `cpu_and_gpu`, `cpu_only`; default the template's `all`). MiniMax: the
     * explicit Core ML device policy (`CPU_ONLY`, `CPU_AND_GPU`, `CPU_AND_NE`,
     * `ALL`); requires coremlProfileDir.
     */
    coremlComputeUnits?: AudiogenCoremlComputeUnits | AudiogenMinimaxCoreMLComputeUnits;
    /** MiniMax only: compiled conditioner .mlmodelc; the remaining stages use device/useGPU. */
    coremlConditionerPath?: string;
    /** ACE-Step primary backend name or device name; empty/auto preserves native selection. */
    backend?: string;
    /** ACE-Step LM backend, selected independently from the primary backend. */
    lmBackend?: string;
    /** ACE-Step diagnostics: existing directory receiving native intermediate tensor dumps. */
    dumpStagesDir?: string;
    /** ACE-Step only: GPU layers to offload when `useGPU` is set (99 = all). */
    nGpuLayers?: number;
    /** 0 = engine auto-picks. */
    threads?: number;
    /** @deprecated Ignored. Native backend discovery is automatic. */
    backendsDir?: string;
}
export interface AudioGenOptions {
    /** Music engine. Inferred as MiniMax when `synthModel` is present. */
    engine?: AudioGenEngine;
    /** Local GGUF paths for the selected engine. */
    files?: AudioGenFiles;
    /** Runtime knobs (steps, shift, GPU, threads). */
    config?: AudioGenRuntimeConfig;
    /** Underlying logger; wrapped by a level-gated QvacLogger (defaults to off). */
    logger?: QvacLogger.LoggerInterface;
}
export interface GenerateOptions {
    lyrics?: string;
    seed?: number;
    vocalLanguage?: string;
    /** Beats per minute; 0/undefined lets the LM infer it. */
    bpm?: number;
    /** Key + scale, e.g. "C minor". */
    keyscale?: string;
    /** Time signature, e.g. "4/4". */
    timesignature?: string;
    /** Append BPM/tempo, time signature and key to the internal conditioning caption. */
    augmentCaptionWithMetadata?: boolean;
    /**
     * Target length in seconds. ACE-Step takes 0 to 600, where 0 lets the LM
     * decide; MiniMax converts it to 25 semantic frames per second.
     */
    duration?: number;
    /** MiniMax semantic-frame cap. Cannot be combined with `duration`. */
    maxFrames?: number;
    /**
     * Diffusion steps for this generation, 0..1000; omit to keep
     * `config.inferenceSteps`. 0 is the engine default: MiniMax 20 flow steps,
     * ACE-Step 8 on turbo DiTs and 50 on base/sft.
     */
    inferenceSteps?: number;
    /** MiniMax flow classifier-free guidance scale for this generation. */
    cfgScale?: number;
    /**
     * ACE-Step DiT timestep shift for this generation; omit to keep
     * `config.shift`. 0 is the engine default: 3.0 on turbo DiTs, 1.0 on
     * base/sft.
     */
    shift?: number;
    /** LM sampling temperature (ACE-Step default: 0.85). */
    lmTemperature?: number;
    /** LM nucleus-sampling probability (ACE-Step default: 0.9). */
    lmTopP?: number;
    /** LM top-k cutoff; 0 disables top-k filtering. */
    lmTopK?: number;
    /** Classifier-free guidance scale used by the LM. */
    lmCfgScale?: number;
    /** Allow the LM to infer missing metadata before semantic-code generation. */
    lmPhase1?: boolean;
    /**
     * Simple Mode: treat the caption as a short natural-language query and let
     * the LM compose the full request before synthesis — a detailed caption,
     * lyrics, and any metadata left unset (bpm, keyscale, timesignature,
     * vocalLanguage, and duration when 0). Options you set are kept. Requires
     * `text2music` with no `audioCodes`; leave `lyrics` unset for LM-written
     * vocals or pass `'[Instrumental]'` for an instrumental song.
     */
    simpleMode?: boolean;
    /**
     * Query Rewriting: the LM FORMAT pass rewrites the caption into a detailed
     * musical description before synthesis, preserving the lyric content and
     * filling any metadata left unset. Unlike Simple Mode — which expands a bare
     * query and writes lyrics from scratch — this takes caption AND lyrics as
     * input, so real `lyrics` are required (`'[Instrumental]'` belongs to Simple
     * Mode) and the two options are mutually exclusive. Requires
     * `taskType: 'text2music'`; faithful rewriting needs the 1.7B LM.
     */
    rewriteQuery?: boolean;
    /**
     * Percentile loudness normalization on the generated audio (default true):
     * the 99.999th-percentile sample scales to full scale and the tiny tail
     * above it clips, matching the reference loudness; the result is then
     * scaled to a 0.9 peak for int16 headroom. Set false for the raw engine
     * output at its own gain: samples the VAE leaves outside [-1, 1] saturate
     * at int16 full scale. Audio edits and lego stems are never normalized, so
     * a stem keeps its mix gain relative to the source.
     */
    normalizeLoudness?: boolean;
    /**
     * Synchronized lyric timestamps: after synthesis, the engine aligns the
     * lyrics with the generated audio and delivers karaoke-style LRC text in
     * `stats.lrc` with an alignment confidence in `stats.lyricsScore`. Requires
     * lyrics to align: pass `lyrics` (or let Simple Mode write them) —
     * instrumental requests are rejected. Requires `taskType: 'text2music'`.
     */
    generateLrc?: boolean;
    /**
     * Teacher-forced LM quality scoring of the generated audio codes against
     * the request: `stats.qualityScore` reports a weighted [0, 1] score
     * (caption/lyrics PMI plus metadata recall) at the cost of extra LM
     * forwards after code generation — made for ranking a batch of takes.
     * Requires the LM code path, so `taskType` must be `'text2music'`.
     */
    computeQualityScore?: boolean;
    /** Apply official ACE-Step Haar DCW correction during DiT sampling (default: true). */
    dcwEnabled?: boolean;
    /** DCW low-frequency correction strength (official default: 0.05). */
    dcwScaler?: number;
    /** DCW high-frequency correction strength (official default: 0.02). */
    dcwHighScaler?: number;
    /** Frozen ACE-Step semantic codes; when present, skips the LM stage. */
    audioCodes?: Int32Array;
    /**
     * Optional timbre reference: interleaved stereo float PCM at 48 kHz.
     * Empty / omitted keeps the engine's canonical silence reference.
     */
    referenceAudio?: Float32Array;
    /**
     * Source / cover audio (same layout as `referenceAudio`). Required when
     * `taskType` is `"cover"`, `"cover-nofsq"`, or `"lego"`.
     */
    sourceAudio?: Float32Array;
    /**
     * Task discriminator. Supported today: `"text2music"` (default) |
     * `"cover-nofsq"` | `"lego"`. `"cover"` (FSQ roundtrip) is accepted but not
     * implemented in the engine yet. `"lego"` generates a new instrument layer
     * that follows `sourceAudio` and returns only that layer; it requires the
     * base DiT variant (turbo and sft are rejected by the engine).
     */
    taskType?: 'text2music' | 'cover' | 'cover-nofsq' | 'lego';
    /**
     * Lego target layer. Required when `taskType` is `"lego"`; one of
     * vocals|backing_vocals|drums|bass|guitar|keyboard|percussion|strings|
     * synth|fx|brass|woodwinds.
     */
    track?: string;
    /**
     * DiT classifier-free guidance scale. 0 (default) resolves automatically:
     * 1.0 on turbo variants (CFG disabled), 7.0 on base/sft. Values > 1 run
     * CFG via APG and double the DiT cost per step.
     */
    guidanceScale?: number;
    /**
     * Fraction of DiT steps that keep the source context (0..1). Default 1.0.
     * Below 1 the engine follows the source for that fraction of the run, then
     * finishes freely on a silence context.
     */
    audioCoverStrength?: number;
    /**
     * Blend initial DiT noise toward clean source latents (0..1). 0 = pure noise;
     * 1 ≈ source latent. Default 0.
     */
    coverNoiseStrength?: number;
}
/** PCM accepted by the source-driven editing API. */
export interface AudioEditSource {
    /**
     * Interleaved stereo PCM. Float32 samples must be finite and in `[-1, 1]`.
     * Int16 output chunks can be reused directly.
     */
    pcm: Float32Array | Int16Array;
    sampleRate: number;
    channels: number;
}
export interface AudioEditPrompt {
    caption: string;
    lyrics?: string;
}
/** v1 Flow-Edit. Supported on turbo DiT only (`turbo-q4`, `turbo-q8`). */
export interface FlowEditOptions {
    /** Description of the unedited source audio. */
    from: AudioEditPrompt;
    /** Description of the desired audio. */
    to: AudioEditPrompt;
    /** Start of the flow-edit diffusion window, in [0, 1]. */
    nMin?: number;
    /** End of the flow-edit diffusion window, in [0, 1]. */
    nMax?: number;
    /** Number of forward-noise samples averaged per active step. */
    nAvg?: number;
}
export interface RepaintOptions extends AudioEditPrompt {
    /**
     * Repaint region start in seconds. Must lie inside the source duration and
     * leave at least one latent frame (`1/25` s) before `end`.
     */
    start: number;
    /**
     * Repaint region end in seconds. Omit to repaint through the source end.
     * Must not exceed the source duration.
     */
    end?: number;
    mode?: RepaintMode;
    /** Balanced-mode preservation strength in [0, 1]. */
    strength?: number;
}
export interface AudioEditRunOptions {
    /** Seeds the first operation; each following operation uses seed + its index. */
    seed?: number;
    /**
     * Optional timbre reference for every operation: interleaved stereo float
     * PCM at 48 kHz, the same layout `GenerateOptions.referenceAudio` uses.
     */
    referenceAudio?: Float32Array;
    /** Vocal language hint for the edit prompts; the engine defaults to `'unknown'`. */
    vocalLanguage?: string;
    /** Beats per minute for the edit prompts; 0/undefined leaves it unset. */
    bpm?: number;
    /** Key + scale for the edit prompts, e.g. "C minor". */
    keyscale?: string;
    /** Time signature for the edit prompts, e.g. "4/4". */
    timesignature?: string;
    /** Append BPM, time signature and key to each operation's conditioning caption. */
    augmentCaptionWithMetadata?: boolean;
    /** Repaint only: apply the Haar DCW sampler correction (default: true). */
    dcwEnabled?: boolean;
    /** Repaint only: DCW low-frequency correction strength (default: 0.05). */
    dcwScaler?: number;
    /** Repaint only: DCW high-frequency correction strength (default: 0.02). */
    dcwHighScaler?: number;
    /** DiT steps for every operation, 0..1000; omit to keep `config.inferenceSteps`. */
    inferenceSteps?: number;
    /** DiT timestep shift for every operation; omit to keep `config.shift`. */
    shift?: number;
}
interface NativeFlowEditOperation {
    type: AudioEditOperationType.FlowEdit;
    sourceCaption: string;
    sourceLyrics: string;
    targetCaption: string;
    targetLyrics: string;
    nMin: number;
    nMax: number;
    nAvg: number;
}
interface NativeRepaintOperation {
    type: AudioEditOperationType.Repaint;
    caption: string;
    lyrics: string;
    start: number;
    end: number;
    mode: RepaintMode;
    strength: number;
}
export type AudioEditOperationData = NativeFlowEditOperation | NativeRepaintOperation;
/** A per-step progress tick from the selected engine. */
export interface AudiogenProgress {
    stage: string;
    step: number;
    total: number;
}
/**
 * The request an ACE-Step run actually rendered, after the LM filled in what
 * the caller left unset (Phase 1, Simple Mode, Query Rewriting). An edit run
 * reports its base seed and the prompt metadata it was given; its caption is
 * empty (each operation carries its own) and `codeFrames` is 0. MiniMax runs
 * report none.
 */
export interface AudiogenGenerationMetadata {
    /**
     * The caption the run used: the LM-composed one under Simple Mode or Query
     * Rewriting. With `augmentCaptionWithMetadata` set it is always the caller's
     * own caption (before the metadata suffix), even under those modes.
     */
    caption: string;
    /** The lyrics the run used (LM-written under Simple Mode). */
    lyrics: string;
    /** Beats per minute; 0 when unresolved. */
    bpm: number;
    keyscale: string;
    /** Beats per bar, the time-signature numerator (4 for "4/4"); 0 when unresolved. */
    beatsPerBar: number;
    vocalLanguage: string;
    /** The seed the run used: the engine-drawn one when no `seed` was passed. */
    seed: number;
    /**
     * 5 Hz semantic code frames the DiT was conditioned on; 0 when the LM and
     * detokenizer are skipped (cover-nofsq, lego, edits).
     */
    codeFrames: number;
    /** Per-condition breakdown of `stats.qualityScore`; present only with `computeQualityScore`. */
    qualityReport?: string;
}
/** One interleaved-Int16 PCM chunk emitted by the engine. */
export interface AudiogenPcmChunk {
    outputArray: Int16Array;
    sampleRate: number;
    channels: number;
    /** LRC-formatted lyric timestamps; present only when the run set `generateLrc`. */
    lrc?: string;
    /** What an ACE-Step run rendered; absent for MiniMax. */
    metadata?: AudiogenGenerationMetadata;
}
/** A progress tick delivered through the run's output stream. */
export interface AudiogenProgressChunk {
    progress: AudiogenProgress;
}
/**
 * The LM's description of an audio clip, delivered by `understand()` — once
 * through the response stream and again in the terminal stats. `audioCodes`
 * are the recovered FSQ codes, reusable as a generation's `audioCodes` input.
 */
export interface AudiogenUnderstandResult {
    caption: string;
    bpm: number;
    /** LM estimate in seconds; the codes fix the true length. */
    duration: number;
    keyscale: string;
    timesignature: string;
    vocalLanguage: string;
    audioCodes: Int32Array;
    /** The seed the LM decode used: the engine-drawn one when no `seed` was passed. */
    seed: number;
}
/** The understand result delivered through the response's output stream. */
export interface AudiogenUnderstandChunk {
    understand: AudiogenUnderstandResult;
}
/** Items streamed by the `QvacResponse` returned from `run()`. */
export type AudiogenOutputChunk = AudiogenPcmChunk | AudiogenProgressChunk | AudiogenUnderstandChunk;
/**
 * Terminal run stats, resolved by `QvacResponse.await()`. These mirror exactly
 * what the native model emits — `totalTimeMs`,
 * `realTimeFactor`, `audioDurationMs` and the resolved backend. Sample rate and
 * channel count are NOT here: they ride on each PCM chunk instead (see
 * `AudiogenPcmChunk`).
 *
 * `backendDevice` / `backendId` describe the backend the engine actually ran
 * on, not the one requested, so a `useGPU: true` run that fell back to the CPU
 * is detectable. Codes match @qvac/tts-ggml.
 */
export interface AudiogenStats {
    audioDurationMs?: number;
    totalTimeMs?: number;
    realTimeFactor?: number;
    /** 0 = CPU, 1 = GPU. */
    backendDevice?: number;
    /** 0 = CPU, 1 = Metal, 2 = CUDA, 3 = Vulkan, 4 = OpenCL, 99 = other. */
    backendId?: number;
    /** 0 = none, 1 = not requested, 2 = no devices, 3 = init failed. */
    gpuFallbackReason?: number;
    /**
     * MiniMax only: semantic frames the AR stage emitted (25 per second). Below
     * the frame cap when the song ended at the model's end-of-sequence.
     */
    emittedFrames?: number;
    /** MiniMax only: engine time in the autoregressive semantic stage. */
    arMs?: number;
    /** MiniMax only: engine time building the flow conditioning. */
    conditionMs?: number;
    /** MiniMax only: engine time in the flow-matching DiT. */
    flowMs?: number;
    /** MiniMax only: engine time in the vocoder. */
    vocoderMs?: number;
    /**
     * Lyric-to-audio alignment confidence in [0, 1]. Present only when the run
     * set `generateLrc`; the LRC text itself rides on the PCM chunk (`lrc`) and
     * is repeated here for convenience.
     */
    lyricsScore?: number;
    /** LRC-formatted lyric timestamps; present only when the run set `generateLrc`. */
    lrc?: string;
    /**
     * Weighted quality of the generated codes against the request, in [0, 1]
     * (caption/lyrics PMI plus metadata recall). Present only when the run set
     * `computeQualityScore`; made for ranking a batch of takes.
     */
    qualityScore?: number;
    /**
     * The LM's description of the analysed clip. Present only on stats resolved
     * by an `understand()` response; also streamed as an output item.
     */
    understand?: AudiogenUnderstandResult;
    /**
     * What an ACE-Step run rendered, repeated from the PCM chunk
     * (`AudiogenPcmChunk.metadata`). Absent for `understand()` and MiniMax.
     */
    metadata?: AudiogenGenerationMetadata;
    /**
     * ACE-Step: what the run's VAE decode ran on: `ggml`, a Core ML label
     * (`coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu`), or `mixed` when
     * the decodes of an edit plan differed. Absent for `understand()` and
     * MiniMax.
     */
    vaeBackend?: AudiogenVaeBackend;
    /**
     * ACE-Step: true when a decode ran on ggml only because the Core ML
     * sidecar was not ready yet (still generating, compiling or loading).
     */
    coremlPending?: boolean;
}
/** Options accepted by `understand()`. */
export interface UnderstandOptions {
    /** RNG seed for the LM decode; omit for a random seed. */
    seed?: number;
    /** Language hint (e.g. `'es'`): forced into the result instead of the LM's guess. */
    vocalLanguage?: string;
    /** LM sampling temperature (default 0.85). */
    lmTemperature?: number;
    /** LM nucleus sampling p (default 0.9). */
    lmTopP?: number;
    /** LM top-k (default 0 = disabled). */
    lmTopK?: number;
}
/** Name of a backend `AudiogenStats.backendId` can resolve to. */
export type AudiogenBackendName = 'cpu' | 'metal' | 'cuda' | 'vulkan' | 'opencl' | 'webgpu' | 'other';
/** `AudiogenStats.backendId` codes, named. Codes match @qvac/tts-ggml. */
export declare const AUDIOGEN_BACKEND_NAMES: Readonly<Record<number, AudiogenBackendName>>;
/** `undefined` for an unset or unrecognised id, never a guessed name. */
export declare function audiogenBackendName(backendId: number | undefined): AudiogenBackendName | undefined;
/** Why a GPU-requested run resolved to the CPU. */
export type AudiogenGpuFallbackReason = 'none' | 'not-requested' | 'no-devices' | 'init-failed';
/**
 * `AudiogenStats.gpuFallbackReason` codes, named. Codes match
 * `tts_cpp::GpuFallbackReason` in the engine.
 */
export declare const AUDIOGEN_GPU_FALLBACK_REASONS: Readonly<Record<number, AudiogenGpuFallbackReason>>;
/** `undefined` for an unset or unrecognised code, never a guessed reason. */
export declare function audiogenGpuFallbackReason(code: number | undefined): AudiogenGpuFallbackReason | undefined;
export declare function detectEngineType(files?: AudioGenFiles, explicitEngine?: AudioGenEngine): AudioGenEngine;
type EditRunner = (source: AudioEditSource, operations: readonly AudioEditOperationData[], options: AudioEditRunOptions) => Promise<QvacResponse<AudiogenOutputChunk>>;
/**
 * Fluent, ordered edit pipeline. Every call appends one operation; operations
 * may be repeated in any order before the session is submitted with `run()`.
 */
export declare class AudioEditSession {
    private readonly _source;
    private readonly _runner;
    private readonly _allowFlowEdit;
    private readonly _operations;
    private _started;
    constructor(_source: AudioEditSource, _runner: EditRunner, _allowFlowEdit: boolean);
    /** Append a Flow-Edit operation. v1 supports turbo DiT only. */
    flowEdit(options: FlowEditOptions): this;
    /** Alias for `flowEdit()` so `.edit().repaint().edit()` reads naturally. */
    edit(options: FlowEditOptions): this;
    /** Append a timeline Repaint operation. */
    repaint(options: RepaintOptions): this;
    run(options?: AudioEditRunOptions): Promise<QvacResponse<AudiogenOutputChunk>>;
}
/**
 * GGML-backed music generation via the ACE-Step engine. Owns a persistent
 * native engine: the four model stages are loaded once by `load()` and reused
 * by every `run()`.
 */
export declare class AudioGen {
    static readonly inferenceManagerConfig: {
        noAdditionalDownload: boolean;
    };
    static readonly ENGINE_ACESTEP = "acestep";
    static readonly ENGINE_MINIMAX = "minimax";
    addon: AudioGenInterface | null;
    private readonly _job;
    private readonly _runExclusive;
    private readonly _configuration;
    private readonly _logger;
    private readonly _engineType;
    private readonly _defaultInferenceSteps;
    private readonly _defaultCfgScale;
    private readonly _ditVariant;
    private _lifecycleRevision;
    private _destroyed;
    private _engineReady;
    private _loadsInFlight;
    private _loadWaiters;
    private _cancelPromise;
    private _cancellingResponse;
    private _lastLrc;
    private _cancelTerminalResolve;
    private _lastUnderstand;
    private _lastMetadata;
    private _lastVaeBackend;
    private _lastCoremlPending;
    constructor(options?: AudioGenOptions);
    /** Create the native engine and load its GGUF files. Idempotent. */
    load(): Promise<void>;
    private _load;
    private _releaseLoadWaiters;
    /**
     * Generate music from a text prompt. Returns a `QvacResponse` that streams
     * progress ticks + the PCM chunk and resolves (`await()`) with the run stats.
     */
    run(caption: string, opts?: GenerateOptions): Promise<QvacResponse<AudiogenOutputChunk>>;
    /**
     * Start a source-driven edit pipeline. Flow-Edit and Repaint operations may
     * be repeated and are executed in the exact order in which they are chained.
     * Flow-Edit is turbo DiT only (`turbo-q4`, `turbo-q8`).
     */
    /**
     * Describe an audio clip through the reverse pipeline: the engine encodes
     * the PCM, recovers the FSQ semantic codes, and the LM reports metadata and
     * a caption. `audio` is interleaved stereo float PCM at 48 kHz — the same
     * layout `sourceAudio` uses. The result streams as an `understand` output
     * item and is repeated on the terminal stats (`stats.understand`).
     */
    understand(audio: Float32Array, opts?: UnderstandOptions): Promise<QvacResponse<AudiogenOutputChunk>>;
    edit(source: AudioEditSource): AudioEditSession;
    private _runEdit;
    private _admitAndWait;
    private _createJobData;
    private _createMinimaxJobData;
    private _createAcestepJobData;
    cancel(): Promise<void>;
    private _cancelActiveResponse;
    /**
     * The ACE-Step VAE decoder's Core ML status: the cache directory, whether
     * this host and build can generate, and the decoder's state, route,
     * compute units, label, warm hint, timings and error. `null` for MiniMax.
     * Called during `load()`, it resolves once the load finishes. Throws when
     * nothing is loaded.
     */
    getCoremlStatus(): Promise<AudiogenCoremlStatus | null>;
    /**
     * The result of the Core ML group `load()` issued: with
     * `coremlPrewarm: 'all'` and `coremlWait: 'construct'`, `success` means the VAE
     * decoder was generated (when needed), loaded and warmed before `load()`
     * returned. `null` for MiniMax. Called during `load()`, it resolves once the
     * load finishes. Throws when nothing is loaded.
     */
    getCoremlConstruction(): Promise<AudiogenCoremlGroupResult | null>;
    private _readCoremlJson;
    unload(): Promise<void>;
    destroy(): Promise<void>;
    private _stop;
    /**
     * Encode interleaved Int16 PCM into one or more output formats. Pass a single
     * format for one file, or an array to produce several at once (input order).
     * See {@link OUTPUT_FORMATS} for the allowed values.
     */
    static encode(pcm: Uint8Array, format?: OutputFormat, opts?: EncodeOptions): EncodedAudio;
    static encode(pcm: Uint8Array, formats: OutputFormat[], opts?: EncodeOptions): EncodedAudio[];
    static getModelKey(_params?: unknown): string;
    private _createAddon;
    private _addonOutputCallback;
    private _requireAddon;
    private _lifecycleError;
    private _failedCancelError;
}
export { REGISTRY_SOURCE, REGISTRY_PREFIX, FIXED_MODELS, DIT_VARIANTS, DEFAULT_DIT_VARIANT, ditVariants, ditFilename, registryPath, modelFilenames, modelManifest, modelSources, resolveDitModelPath, allRegistryPaths } from './models';
export type { DitVariant, ModelManifest, ModelSources, ResolveDitModelPathOptions } from './models';
export { encodePcm, pcmToWav, SUPPORTED_FORMATS as OUTPUT_FORMATS } from './lib/audio-format';
export type { OutputFormat, EncodeOptions, EncodedAudio } from './lib/audio-format';
export { assessFit } from './lib/fit';
export type { AudiogenFitCoreml, AudiogenFitRequest, AudiogenFitResult, AudiogenFitStatus, AudiogenFitDevice, AudiogenFitStats } from './lib/fit';
export { ERR_CODE_RANGE, ERR_CODES, QvacErrorAudioGen } from './error';
export type { AudiogenCoremlComputeUnits, AudiogenCoremlConfig, AudiogenCoremlGenerate, AudiogenCoremlGroupResult, AudiogenCoremlOptions, AudiogenCoremlPrewarm, AudiogenCoremlSlotStatus, AudiogenCoremlStatus, AudiogenCoremlUse, AudiogenCoremlWait, AudiogenVaeBackend } from './lib/coreml';
export { AudioEditOperationType, RepaintMode } from './audiogen';
export type { AudioGenConfigurationParams, AudioGenJobData, AudioGenBinding, AudioGenOutputCallback } from './audiogen';

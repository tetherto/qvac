import type { TTSConditioningFields } from "./conditioning";
import type { CoremlFields } from "./coreml";
import type { EngineType } from "./engineIds";
import type { FabricOptions } from "./fabricOptions";
import type { TTSGgmlRuntimeConfig } from "./engineSetup";
import type { Audio8VoiceFields } from "./engines/audio8";
import type { CosyvoiceInstruct, CosyvoiceJobFields } from "./engines/cosyvoice";
import type { MossSoundEffectFields } from "./engines/mossSoundEffect";
import type { MossSpeechFields } from "./engines/mossSpeech";
import type { ParlerCoremlFields, ParlerDescriptionFields } from "./engines/parler";
import type { TTSGgmlFiles } from "./modelFiles";
import type { SentenceDelimiterPreset } from "./textStreamAccumulator";
export type { Audio8VoiceFields, CosyvoiceInstruct, CosyvoiceJobFields, MossSoundEffectFields, MossSpeechFields, ParlerDescriptionFields, ParlerCoremlFields, TTSConditioningFields, TTSGgmlFiles, TTSGgmlRuntimeConfig, };
export type { MossSpeechJobFields, MossSpeechMessage, MossSpeechPcm, } from "./engines/mossSpeech";
export type { Audio8SamplingFields } from "./engines/audio8";
export type { CoremlComputeUnits, CoremlFields, CoremlGenerate, CoremlPrewarmResult, CoremlPrewarmScope, CoremlRuntimeOptions, CoremlStageStatus, CoremlStatus, CoremlUse, CoremlWait, } from "./coreml";
/**
 * Where a Core ML-capable stage ran in one synthesis: `ggml` (the backend
 * `backendId` reports), a Core ML sidecar on the compute units it was loaded
 * with (`coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu`), or `mixed`
 * when part of the call, or of a sentence stream, ran on each.
 */
export type CoremlBackendLabel = "ggml" | "coreml-all" | "coreml-ane" | "coreml-gpu" | "coreml-cpu" | "mixed";
export type LavaSRCoreMLComputeUnits = "CPU_ONLY" | "CPU_AND_GPU" | "CPU_AND_NE" | "ALL";
export interface LavaSRCoreMLOptions {
    coremlModelPath?: string;
    coremlComputeUnits?: LavaSRCoreMLComputeUnits;
}
/**
 * LavaSR enhancer config. The discriminated `type` leaves room for future
 * enhancer kinds; v1 ships `lavasr`. Enhancement is enabled by providing a
 * GGUF path here or via `files.lavasrEnhancer`.
 */
export interface LavaSREnhancerOptions extends LavaSRCoreMLOptions {
    type: "lavasr";
    /** Enhancer GGUF path (alternative to `files.lavasrEnhancer`). */
    enhancerPath?: string;
}
/**
 * LavaSR denoiser config. V1 ships the `lavasr` UL-UNAS denoiser. Denoising
 * is enabled by providing a GGUF path here or via `files.lavasrDenoiser`.
 * It runs before the enhancer and preserves the sample rate.
 */
export interface LavaSRDenoiserOptions extends LavaSRCoreMLOptions {
    type: "lavasr";
    /** Denoiser GGUF path (alternative to `files.lavasrDenoiser`). */
    denoiserPath?: string;
}
export interface TTSGgmlOptions extends FabricOptions, ParlerDescriptionFields, ParlerCoremlFields, CoremlFields, Audio8VoiceFields, TTSConditioningFields {
    /** Pocket: generation/context controls; native sampling uses a portable RNG. */
    maxTokens?: number;
    noiseClamp?: number;
    eosThreshold?: number;
    framesAfterEos?: number;
    files?: TTSGgmlFiles;
    config?: TTSGgmlRuntimeConfig;
    logger?: object;
    lazySessionLoading?: boolean;
    /** Explicit engine selection. Auto-detected from `files` when omitted. */
    engine?: EngineType;
    /** Chatterbox: directory of baked voice-conditioning tensors. */
    voiceDir?: string;
    /**
     * RNG seed for Chatterbox CFM/SineGen, Supertonic latent generation,
     * the MOSS-SoundEffect diffusion noise (0 when unset, so an unseeded prompt
     * repeats its clip), or Pocket's portable sampling RNG. Pocket accepts
     * integers from 0 to 4294967295 (inclusive).
     */
    seed?: number;
    /**
     * Move N layers to the GPU backend. Chatterbox: pass 99 to move everything.
     * Supertonic: pass 99 to offload on GPU-capable hosts, including Android.
     * Audio8: pass 99 to use Vulkan on Linux and Windows.
     * MOSS: any non-zero value selects the GPU backend.
     * CosyVoice3: pass 99 to offload on Metal (macOS / iOS), Vulkan (desktop
     * Linux / Windows), or OpenCL/Adreno (Android); other hosts fall back to
     * CPU by policy.
     */
    nGpuLayers?: number;
    /**
     * Chatterbox: cap on the T3 context length (prompt + generated speech
     * tokens, 25 tokens ~= 1 second of audio). The KV cache is allocated up
     * front at this length, so the cap directly bounds memory. Pass 0 to use
     * the GGUF's full context; negative values are rejected.
     * Pocket: FlowLM context capacity; accepts integers from 1 to 8192.
     * MOSS / TTSD: context capacity; omission retains the native value.
     */
    nCtx?: number;
    /**
     * Chatterbox-only T3 KV-cache storage dtype: `f32` | `f16` | `q8_0`.
     * `f16` is the safe cross-backend default. `q8_0` is smaller and faster on
     * supported backends, but is opt-in because not every backend implements
     * its required operations.
     */
    kvCacheType?: "f32" | "f16" | "q8_0";
    /** Override `std::thread::hardware_concurrency()`. */
    threads?: number;
    /**
     * Native streaming chunk size; 0 disables. Chatterbox / CosyVoice3: speech
     * tokens per chunk. MOSS: codec frames per chunk (12.5 per second).
     * Supertonic: text tokens (Unicode code points) per chunk, about 50 for
     * English (CJK is denser, 25-30). Supertonic native streaming cannot be
     * combined with the LavaSR enhancer or denoiser.
     */
    streamChunkTokens?: number;
    /**
     * Chatterbox / CosyVoice3 / Supertonic smaller first chunk for low
     * first-audio-out latency.
     */
    streamFirstChunkTokens?: number;
    /**
     * Supertonic-only: boundary-snap window for clause and whitespace chunk
     * boundaries, as a percentage of the chunk target (engine default 20).
     */
    streamChunkTolerancePct?: number;
    /**
     * Supertonic-only: floor on every streamed chunk's size in text tokens
     * (engine default 30); shorter trailing chunks merge into the previous one.
     */
    streamMinChunkTokens?: number;
    /**
     * Chatterbox: sliding-window S3Gen for native streaming — keep only this many
     * already-emitted speech tokens of left context per chunk, which bounds the
     * per-chunk cost on long utterances (typical 25-50; 0 = cumulative prefix).
     * CosyVoice3: reserved / not yet effective — the pinned tts-cpp engine
     * accepts the value but does not read it.
     */
    streamLeftContextTokens?: number;
    /**
     * Chatterbox CFM Euler step count for native streaming chunks. CosyVoice3:
     * reserved / not yet effective — the engine runs a fixed 10-step schedule
     * and ignores this.
     */
    cfmSteps?: number;
    /**
     * Chatterbox-only CFM Euler step count for batch synthesis; 0 = library
     * default (2-step meanflow on Turbo, the model's full schedule on
     * multilingual). The multilingual engine does not floor this, so values well
     * below its schedule under-integrate.
     */
    batchCfmSteps?: number;
    /**
     * Chatterbox-only cap on speech tokens T3 decodes per synthesis (25 tokens ~=
     * 1 second); engine default 1000 (~40 s). Longer single-call audio also needs
     * `nCtx` to cover prompt plus generated tokens, or use `maxSentenceChars`.
     */
    nPredict?: number;
    /**
     * Chatterbox-only sentence auto-split: run T3 + S3Gen per segment of at most
     * this many bytes (the reference CLI uses 180; 0 = off). Bounds each T3
     * sequence, so `nPredict` applies per segment.
     */
    maxSentenceChars?: number;
    /**
     * Chatterbox-only raised-cosine crossfade between auto-split batch segments,
     * in milliseconds (engine default 30). Native streaming stays gapless.
     */
    crossfadeMs?: number;
    /**
     * Repetition penalty on the autoregressive decoder; 1 = off. Chatterbox T3
     * (engine default 1.2) and the Qwen3-TTS talker (>= 1, engine default 1.05).
     */
    repeatPenalty?: number;
    /**
     * Chatterbox multilingual only: prosody intensity, above 0 more expressive,
     * below 0 flatter (engine default 0.5). The Turbo variant ignores it.
     */
    exaggeration?: number;
    /**
     * Chatterbox multilingual only: T3 classifier-free guidance scale (engine
     * default 0.5; 0 disables). Separate from `cfgRate`, which steers S3Gen.
     */
    cfgWeight?: number;
    /** Chatterbox multilingual only: min-p sampling threshold (0 = off). */
    minP?: number;
    /**
     * Chatterbox-only S3Gen classifier-free-guidance rate. The diffusion loop
     * normally runs a batched conditioned + unconditioned pass combined by this
     * rate. `0` skips the unconditioned pass; a positive value overrides the
     * model's baked rate. Omit it to retain the baked rate.
     */
    cfgRate?: number;
    /**
     * CosyVoice3: verbatim transcript of `referenceAudio`, selecting the
     * cloning mode per the upstream frontends — set it for zero-shot (the LM
     * is prompted with transcript + reference speech tokens; best fidelity in
     * the reference's own language), omit it for cross-lingual (timbre-only
     * conditioning; best when synthesizing a different language than the
     * reference). Without `referenceAudio` it still overrides the baked
     * voice's transcript metadata for the LM prompt.
     */
    promptText?: string;
    /**
     * CosyVoice3: natural-language control (instruct2) — Chinese dialect, emotion,
     * speed, volume, or style. Pass a structured object (e.g. `{ dialect:
     * 'cantonese' }`, `{ emotion: 'happy' }`) which renders to the trained
     * instruction, or a raw string for an arbitrary instruction. Applied on top of
     * the selected voice's timbre; one control takes effect per synthesis.
     *
     * Qwen3-TTS: a string only. A style instruction for a CustomVoice
     * checkpoint, or the voice description a VoiceDesign checkpoint requires.
     * Reloadable and overridable per call.
     */
    instruct?: string | CosyvoiceInstruct;
    /**
     * Supertonic voice id baked into the GGUF, such as `F1` or `M1`. CosyVoice3:
     * reserved / not yet effective — named-voice selection is not yet wired.
     * Qwen3-TTS: a CustomVoice checkpoint's preset speaker; excludes
     * `referenceAudio`. Reloadable and overridable per call.
     */
    voice?: string;
    /** Alias for `voice` for compatibility with `@qvac/tts-onnx`. */
    voiceName?: string;
    /**
     * Supertonic-only: external voice JSON (`{ style_ttl, style_dp }`, e.g. a
     * cloned voice) that overrides the baked `voice` preset. The engine checks
     * the tensor sizes against the loaded model.
     */
    voiceJsonPath?: string;
    /**
     * Supertonic-only: text synthesized once at load so GPU pipelines (and a
     * Core ML vocoder sidecar) are ready before the first `run()`; skipped on a
     * plain CPU run. Use a sentence of representative length. Wins over the
     * `vulkanCacheDir` default pre-warm.
     */
    prewarmText?: string;
    /**
     * Supertonic / CosyVoice3 Vulkan adapter index, also used by their LavaSR
     * enhancer: 0 (default) = first adapter, N = the Nth, -1 = auto-pick by free
     * VRAM preferring a discrete adapter. Only consulted on Vulkan.
     */
    vulkanDevice?: number;
    /**
     * CosyVoice3-only: treat the baked-voice prompt frames as attention-only
     * conditioning in the flow, for a faster flow whose output deviates slightly
     * from the reference (engine default off).
     */
    flowCutPrompt?: boolean;
    /** Supertonic CFM steps (0 uses GGUF default); Pocket sampling steps (1–64, default 1). */
    steps?: number;
    /** Alias for `steps` for compatibility with `@qvac/tts-onnx`. */
    numInferenceSteps?: number;
    /**
     * Speech-rate / duration multiplier (1.0 = unchanged, less than 1 slower,
     * greater than 1 faster). Supertonic scales its native duration predictor.
     * Chatterbox applies pitch-preserving WSOLA time-stretch, bounded to
     * [0.25, 4.0].
     */
    speed?: number;
    /** Supertonic optional `.npy` initial-noise tensor path. */
    noiseNpyPath?: string;
    /**
     * LavaSR neural speech enhancement. Opt-in CPU/GGML bandwidth extension to
     * 48 kHz, enabled by a GGUF path here or through `files.lavasrEnhancer`.
     * Works for every engine, including the native chunk streaming of
     * Chatterbox, Parler and CosyVoice3.
     */
    enhancer?: LavaSREnhancerOptions;
    /**
     * LavaSR neural speech denoiser (UL-UNAS). Opt-in preprocessing that runs
     * before the enhancer and preserves the sample rate. Enabled by a GGUF path
     * here or through `files.lavasrDenoiser`; rejected with native chunk
     * streaming (batch synthesis only).
     */
    denoiser?: LavaSRDenoiserOptions;
    /** @deprecated Ignored. Native backend discovery is automatic. */
    backendsDir?: string;
    /** Directory where ggml-opencl persists its compiled program binary. */
    openclCacheDir?: string;
    /**
     * Supertonic + `useGPU: true` only: directory where the Vulkan backend
     * persists its compiled pipeline cache (`GGML_VK_PIPELINE_CACHE_DIR`).
     * Unset means no cross-process cache or load-time pre-warm.
     */
    vulkanCacheDir?: string;
    /** Chatterbox MTL MeCab/IPAdic dictionary directory for Japanese. */
    mecabDictPath?: string;
    mecabDictDir?: string;
    /** Chatterbox MTL Cangjie TSV path for Chinese. */
    cangjieTsvPath?: string;
    /**
     * Parler, Audio8, Qwen3-TTS and Chatterbox sampling knobs; each unset
     * defers to the engine's own defaults (Parler: temperature 1.0, top-k 50;
     * Audio8: temperature 0.7, top-k 50, top-p 0.9; Qwen3-TTS: temperature
     * 0.9, top-k 50, top-p 1.0, where temperature 0 decodes greedily;
     * Chatterbox: temperature 0.8, top-k 1000, top-p 0.95, where temperature 0
     * decodes greedily and top-k 0 disables the cutoff). Audio8 filters by
     * top-k/top-p on the raw logits and only then applies the temperature,
     * following its reference.
     * Pocket: sampling temperature; accepts finite values from 0 to 10.
     */
    temperature?: number;
    topK?: number;
    topP?: number;
    /**
     * Generation-length cap in decoder frames; 0 = engine default. Parler runs
     * ~86 frames/s, Audio8 ~21.5, Qwen3-TTS ~12.5 (engine default 512).
     */
    maxFrames?: number;
    /**
     * Qwen3-TTS-only: feed the text to the talker alongside the codes it
     * generates instead of prefilling all of it (engine default off).
     * Reloadable.
     */
    interleaveText?: boolean;
    /**
     * Qwen3-TTS-only: seconds of `referenceAudio` the speaker encoder reads,
     * an integer >= 1 (engine default 30). Transcript-conditioned cloning is
     * also bounded by the codec's own limit. Reloadable.
     */
    maxReferenceSeconds?: number;
    /** Audio8 / CosyVoice3: take the argmax instead of sampling. */
    greedy?: boolean;
    /**
     * MOSS: target length in codec frames (12.5 per second), up to
     * maxNewTokens minus 33 native delay/EOS rows. The native token budget is
     * 2048 when omitted. Zero keeps the length free. Set at construction or
     * with reload(), not per call.
     */
    durationTokens?: number;
    /**
     * MOSS-TTSD dialogue: one 24 kHz reference recording per speaker, in the
     * order the text tags them (`[S1]`, `[S2]`, ...). The model continues the
     * references, so the input text must open with each reference's transcript
     * under its tag, followed by the lines to generate; sentence streaming is
     * therefore rejected (use `run()` or `streamChunkTokens`). Needs
     * `files.mossCodecEncoder`, excludes `referenceAudio`, and is fixed for the
     * instance. With a `modelDir`, requires a `moss-ttsd-*.gguf` backbone.
     */
    dialogueReferences?: string[];
    minNewTokens?: number;
    /** Parler prompt digit expansion (engine default: enabled). */
    normalizeNumbers?: boolean;
    opts?: object;
    exclusiveRun?: boolean;
}
export interface InferenceState {
    configLoaded: boolean;
    weightsLoaded: boolean;
    destroyed: boolean;
}
export interface TTSOutputChunk {
    speechTokenIds?: number[];
    chunkIndex?: number;
    isLast?: boolean;
    /** Signed 16-bit mono PCM audio payload. */
    outputArray: Int16Array;
    /** MOSS-Speech: the reply's text channel (the whole answer with `textReply`). */
    text?: string;
    /**
     * Output sample rate. The native engine rate (24000 for Chatterbox,
     * CosyVoice3 and MOSS; 44100 for Supertonic, Parler, and Audio8), or 48000
     * when the LavaSR enhancer is active.
     */
    sampleRate?: number;
}
export interface NativeOutputChunk {
    speechTokenIds?: number[];
    outputArray: Int16Array;
    text?: string;
    isLast?: boolean;
    sampleRate?: number;
}
export interface RuntimeStats {
    firstAudioMs?: number;
    totalTime: number;
    tokensPerSecond: number;
    realTimeFactor: number;
    audioDurationMs: number;
    totalSamples: number;
    /** Active compute device: 0 = CPU, 1 = GPU, 3 = NPU, 99 = other. */
    backendDevice?: number;
    /** Backend: 0=CPU, 1=Metal, 2=CUDA, 3=Vulkan, 4=OpenCL, 5=WebGPU, 99=other. */
    backendId?: number;
    /** LavaSR enhancer device. -1 = off, 0 = CPU, 1 = GPU, 2 = Core ML-managed. */
    enhancerBackendDevice?: number;
    /** LavaSR enhancer backend code, using the same values as `backendId`. */
    enhancerBackendId?: number;
    /** LavaSR denoiser device. -1 = off, 0 = CPU, 1 = GPU, 2 = Core ML-managed. */
    denoiserBackendDevice?: number;
    /** LavaSR denoiser backend code, using the same values as `backendId`. */
    denoiserBackendId?: number;
    /** 1 when a present GPU is unsupported by engine policy; 0 otherwise. */
    gpuUnsupported?: number;
    /**
     * Audio8 and MOSS only: codec frames generated (Audio8 on a fixed 46 ms
     * grid, MOSS at 12.5 per second). This is the unit their `tokensPerSecond`
     * counts, in batch and in streaming alike.
     */
    generatedFrames?: number;
    /**
     * Audio8 only, macOS / iOS: 1 while an Apple Core ML sidecar for the codec's
     * synthesis stack is attached (a compiled `audio8-codec-decoder.mlmodelc`
     * next to the decoder GGUF); 0 without one, or once a failing sidecar has
     * been retired. Streams report the last chunk that supplied this field.
     */
    codecSidecarLoaded?: number;
    /**
     * Audio8 only: 1 when this synthesis ran the codec's synthesis stack on the
     * Apple Core ML sidecar -- a compiled `audio8-codec-decoder.mlmodelc` next
     * to the decoder GGUF on macOS / iOS -- 0 when it ran on the ggml backend
     * `backendId` reports (which the language model always uses). A loaded
     * sidecar that cannot serve a call falls back to ggml and reports 0 for it.
     * Streams report the last chunk that supplied this field, not a sum.
     */
    codecOnCoreml?: number;
    /**
     * Qwen3-TTS only: the Core ML code predictor's state after the last
     * synthesis. 0 = off (no `files.qwen3TtsCoreml`), 1 = loaded but not yet
     * used, 2 = running on Core ML, 3 = running on GGML instead, which includes
     * a `@qvac/fabric` built without the predictor. Streams report the last
     * chunk that supplied this field.
     */
    coremlStatus?: number;
    /** Parler only: 1 while the decoder sidecar is attached; 0 after fallback retires it. */
    decoderSidecarLoaded?: number;
    /** Parler only: 1 while the DAC sidecar is attached; 0 after fallback retires it. */
    dacSidecarLoaded?: number;
    /** Parler only: 1 when this synthesis used the Core ML decoder; 0 for ggml or mixed fallback. */
    decoderOnCoreml?: number;
    /** Parler only: 1 when this synthesis used the Core ML DAC; 0 for ggml or mixed fallback.
     * Sentence streams retain the latest availability flags and require all reported sentences to use Core ML for a use flag of 1.
     * These flags do not identify the hardware Core ML scheduled work on.
     */
    dacOnCoreml?: number;
    /** Parler only: where the decoder ran in this synthesis; `mixed` when it fell back part-way. */
    decoderBackend?: CoremlBackendLabel;
    /** Parler only: where the DAC ran in this synthesis. */
    dacBackend?: CoremlBackendLabel;
    /** Chatterbox only: where S3Gen ran in this synthesis. */
    s3genBackend?: CoremlBackendLabel;
    /** Supertonic only: where the vocoder's synthesis stack ran in this synthesis. */
    vocoderBackend?: CoremlBackendLabel;
    /** Audio8 only: where the codec's synthesis stack ran in this synthesis. */
    codecBackend?: CoremlBackendLabel;
    /** Pocket only: where the flow LM ran in this synthesis. */
    flowLmBackend?: CoremlBackendLabel;
    /** Pocket only: where the Mimi decoder ran in this synthesis. */
    mimiBackend?: CoremlBackendLabel;
    /** CosyVoice3 only: where the flow front-end ran in this synthesis. */
    frontendBackend?: CoremlBackendLabel;
    /** CosyVoice3 only: where the HiFT F0 predictor ran in this synthesis. */
    f0Backend?: CoremlBackendLabel;
    /** CosyVoice3 only: where the HiFT decoder ran in this synthesis. */
    hiftBackend?: CoremlBackendLabel;
    /** MOSS speech only: where the speech tokenizer ran; absent when it did not run. */
    tokenizerBackend?: CoremlBackendLabel;
    /** MOSS SoundEffect only: where the DiT ran in this generation. */
    ditBackend?: CoremlBackendLabel;
    /** MOSS SoundEffect only: where the VAE decoder ran in this generation. */
    vaeBackend?: CoremlBackendLabel;
    /**
     * 1 when a stage of this synthesis ran on ggml only because its Core ML
     * sidecar was still being prepared (generated, compiled or loaded); 0
     * otherwise. Reported by the engines on the shared Core ML runtime. A
     * stream reports 1 when any sentence did.
     */
    coremlPending?: number;
    /** Chatterbox only: T3 decode wall time of the last synthesis, in ms. */
    t3Ms?: number;
    /** Chatterbox only: S3Gen + HiFT wall time of the last synthesis, in ms. */
    s3genMs?: number;
    /** Chatterbox only: speech tokens T3 emitted in the last synthesis. */
    t3Tokens?: number;
    /**
     * CosyVoice3 / Audio8: the engine's own wall time for the last synthesis, in
     * ms (the sum of its stages), excluding the addon's post-processing.
     */
    stageTotalMs?: number;
    /** CosyVoice3 stage wall times of the last synthesis, in ms. */
    lmPrefillMs?: number;
    lmDecodeMs?: number;
    flowFrontendMs?: number;
    ditEulerMs?: number;
    hiftF0Ms?: number;
    hiftSourceMs?: number;
    hiftStftMs?: number;
    hiftDecodeMs?: number;
    /**
     * CosyVoice3 work counters of the last synthesis: LM decode steps, speech
     * tokens generated, flow frames in (prompt + generated), mel frames out,
     * text ids in the LM prefill, and prompt speech tokens the LM continued from.
     */
    decodeSteps?: number;
    speechTokens?: number;
    flowFrames?: number;
    melFrames?: number;
    textIds?: number;
    promptSpeechTokens?: number;
    /** Audio8 stage wall times of the last synthesis, in ms. */
    voiceEncodeMs?: number;
    promptMs?: number;
    prefillMs?: number;
    sampleMs?: number;
    fastDecodeMs?: number;
    slowDecodeMs?: number;
    codecLatentMs?: number;
    codecSynthMs?: number;
    resampleMs?: number;
}
/**
 * tts-cpp's canonical conditioning vocabulary and each engine's supported
 * subset, keyed by engine type (`TTSGgml.getVoiceControls()`).
 */
export interface VoiceControlsCatalog {
    emotions: string[];
    paces: string[];
    engines: Record<string, {
        emotions: string[];
        paces: string[];
    }>;
}
export interface NativeStats {
    firstAudioMs?: number;
    totalTime?: number;
    audioDurationMs?: number;
    totalSamples?: number;
    [key: string]: unknown;
}
export interface SentenceStreamChunkMeta {
    chunkIndex?: number;
    sentenceChunk?: string;
    /**
     * True on the final pre-chunked synthesis output. Undefined for async
     * iterator streaming where the final chunk is not known up front.
     */
    isLast?: boolean;
}
export interface SentenceStreamOptions extends ParlerDescriptionFields, Audio8VoiceFields, TTSConditioningFields, CosyvoiceJobFields {
    /** BCP-47 locale for `Intl.Segmenter` when available. */
    locale?: string;
    /** Maximum graphemes per chunk; defaults to 300, or 120 for Korean. */
    maxChunkScalars?: number;
    /** Cancels the stream; see `TTSRunInput.signal`. */
    signal?: AbortSignal;
}
export interface RunStreamingOptions extends ParlerDescriptionFields, Audio8VoiceFields, TTSConditioningFields, CosyvoiceJobFields {
    accumulateSentences?: boolean;
    sentenceDelimiter?: RegExp;
    sentenceDelimiterPreset?: SentenceDelimiterPreset;
    maxBufferScalars?: number;
    flushAfterMs?: number;
    /** Cancels the stream; see `TTSRunInput.signal`. */
    signal?: AbortSignal;
}
/** Input accepted by `runStreaming`. */
export type TextStreamInput = string | string[] | Iterable<string> | AsyncIterable<string>;
export interface TTSRunInput extends ParlerDescriptionFields, Audio8VoiceFields, TTSConditioningFields, CosyvoiceJobFields, MossSoundEffectFields, MossSpeechFields {
    type?: string;
    input: string;
    streamOutput?: boolean;
    locale?: string;
    maxChunkScalars?: number;
    /**
     * Cancels the request. An already-aborted signal rejects without native
     * dispatch. An abort during synthesis fails the response with the signal's
     * reason, cancels the native job and, when streaming, dispatches no further
     * chunks.
     */
    signal?: AbortSignal;
}

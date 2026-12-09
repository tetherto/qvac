export interface ParakeetSpeakerAttributionConfig {
    /** Path to the separate diarization GGUF used with the ASR model. */
    modelPath: string;
    mergeSameSpeaker?: boolean;
    minSegmentMs?: number;
    padSegmentMs?: number;
}
export declare function validateParakeetBackend(backend: unknown): void;
export declare function validateSpeakerAttribution(config: unknown): void;
/**
 * Apple Core ML options, flat keys named like the LLM addon's. Every advanced
 * key is optional: an omitted key takes the engine's environment fallback
 * (`PARAKEET_COREML_STRICT`, `PARAKEET_COREML_COMPUTE_UNITS`) and then its
 * default.
 */
export interface ParakeetCoremlOptions {
    /**
     * `true`: use Core ML. Sidecars next to the GGUF or in the cache are used,
     * and missing ones are generated from the GGUF in the background into
     * `coremlCache`; until one is ready, calls run on ggml and report
     * `coremlPending`. `false`: ggml only (`coremlUse: "off"`); sidecars are
     * ignored and nothing is generated or written to the cache. Unset:
     * sidecars next to the GGUF or already in the cache are used, and nothing
     * is generated. Ignored on builds without Core ML.
     */
    coreml?: boolean;
    /**
     * Directory for generated sidecars and load hints. Omitted falls back to
     * the `QVAC_COREML_CACHE_DIR` environment variable; with neither, nothing
     * is generated.
     */
    coremlCache?: string;
    /**
     * `"auto"` (default): Core ML sidecars run once they are ready, ggml until
     * then. `"off"`: ggml only, even with a sidecar next to the model.
     * `"require"`: like `coremlWait: "call"`, but a call a sidecar cannot serve
     * throws instead of falling back to ggml.
     */
    coremlUse?: "auto" | "off" | "require";
    /**
     * `"never"` keeps generation off while `coreml` is on, so only prebuilt
     * and cached sidecars run. `"background"` (the default with `coreml: true`)
     * requires `coreml: true`.
     */
    coremlGenerate?: "never" | "background";
    /**
     * `"none"` (default on macOS): never block. `"construct"`: `load()` waits
     * until the sidecars requested at construction are ready or have failed.
     * `"call"` (default on iOS): each call waits for its sidecar.
     */
    coremlWait?: "none" | "construct" | "call";
    /** Compute units for every sidecar; default: each sidecar's own. */
    coremlComputeUnits?: "all" | "cpu_and_ane" | "cpu_and_gpu" | "cpu_only";
    /**
     * Sidecars requested at construction: `"none"`, `"minimal"` (the encoder;
     * the smallest diarizer capacity), `"predicted"` (default; the minimal set,
     * then whatever each call needs) or `"all"` (every diarizer capacity).
     */
    coremlPrewarm?: "none" | "minimal" | "predicted" | "all";
    /** Longest wait in ms for `coremlUse: "require"`; default: unbounded. */
    coremlStrictWaitMs?: number;
    /**
     * The memory budget, in bytes, a fit was assessed against. With it, a load
     * whose Core ML route would not fit but whose ggml route does runs on ggml.
     */
    coremlMemoryBudgetBytes?: number;
}
/** The `parakeetConfig` keys of `ParakeetCoremlOptions`. */
export declare const COREML_CONFIG_KEYS: readonly string[];
/** Checks the `{ scope, wait }` options of `coremlPrewarm()`. */
export declare function validateCoremlPrewarmOptions(options: unknown): void;
/**
 * Checks the `coreml` switch, `coremlCache` and the `coreml*` keys.
 * Generation needs `coreml: true`, so `coremlGenerate: "background"` without
 * it is rejected rather than silently ignored, and `coreml: false` (ggml
 * only) rejects a `coremlUse` other than `"off"`.
 */
export declare function validateCoremlConfig(config: ParakeetCoremlOptions): void;
/** The Core ML keys of `config` that are set, for the native configuration. */
export declare function pickCoremlConfig(config: ParakeetCoremlOptions): ParakeetCoremlOptions;

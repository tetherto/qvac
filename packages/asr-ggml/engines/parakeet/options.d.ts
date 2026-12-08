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
 * Advanced Apple Core ML options. Every field is optional: an omitted field
 * takes the engine's environment fallback (`PARAKEET_COREML_STRICT`,
 * `PARAKEET_COREML_COMPUTE_UNITS`) and then its default.
 */
export interface ParakeetCoremlOptions {
    /**
     * `"auto"` (default): Core ML sidecars run once they are ready, ggml until
     * then. `"off"`: ggml only, even with a sidecar next to the model.
     * `"require"`: like `wait: "call"`, but a call a sidecar cannot serve
     * throws instead of falling back to ggml.
     */
    use?: "auto" | "off" | "require";
    /**
     * `"never"` keeps generation off while `useCoreML` is on, so only prebuilt
     * and cached sidecars run. `"background"` (the default with `useCoreML`)
     * requires `useCoreML: true`.
     */
    generate?: "never" | "background";
    /**
     * `"none"` (default on macOS): never block. `"construct"`: `load()` waits
     * until the sidecars requested at construction are ready or have failed.
     * `"call"` (default on iOS): each call waits for its sidecar.
     */
    wait?: "none" | "construct" | "call";
    /** Compute units for every sidecar; default: each sidecar's own. */
    computeUnits?: "all" | "cpu_and_ane" | "cpu_and_gpu" | "cpu_only";
    /**
     * Sidecars requested at construction: `"none"`, `"minimal"` (the encoder;
     * the smallest diarizer capacity), `"predicted"` (default; the minimal set,
     * then whatever each call needs) or `"all"` (every diarizer capacity).
     */
    prewarm?: "none" | "minimal" | "predicted" | "all";
    /** Longest wait in ms for `use: "require"`; default: unbounded. */
    strictWaitMs?: number;
    /**
     * The memory budget, in bytes, a fit was assessed against. With it, a load
     * whose Core ML route would not fit but whose ggml route does runs on ggml.
     */
    memoryBudgetBytes?: number;
}
/** Checks the `{ scope, wait }` options of `coremlPrewarm()`. */
export declare function validateCoremlPrewarmOptions(options: unknown): void;
/**
 * Checks `useCoreML`, `coremlCacheDir` and `coreml`. Generation needs
 * `useCoreML: true`, so `coreml.generate: "background"` without it is
 * rejected rather than silently ignored.
 */
export declare function validateCoremlConfig(useCoreML: unknown, coremlCacheDir: unknown, coreml: unknown): void;

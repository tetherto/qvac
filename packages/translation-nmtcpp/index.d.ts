import { QvacResponse } from "@qvac/infer-base";
type TranslationNmtcppArgs = TranslationNmtcpp.TranslationNmtcppArgs;
type TranslationNmtcppModelTypes = TranslationNmtcpp.TranslationNmtcppModelTypes;
type InferenceClientState = TranslationNmtcpp.InferenceClientState;
type TranslationResponse = TranslationNmtcpp.TranslationResponse;
/**
 * Public instance surface of a translation model. Kept as an interface (public
 * members only) so the published type stays structural — emitting the class
 * type would leak private fields and reject consumer mocks.
 */
interface TranslationNmtcpp {
    /**
     * Returns the current state of the inference client.
     */
    getState(): InferenceClientState;
    /**
     * Loads the model. If already loaded, unloads first. Rejects after
     * `destroy()` — destruction is permanent; create a new instance instead.
     */
    load(): Promise<void>;
    /**
     * Runs inference on the given input. Serialized through completion — the
     * next `run()`/`runBatch()` job starts only after the returned response
     * has settled (finished, failed, or been cancelled).
     */
    run(input: string): Promise<TranslationResponse>;
    /**
     * Translates multiple texts in a single batch for better performance.
     * Serialized with `run()` through the same queue.
     */
    runBatch(texts: string[]): Promise<string[]>;
    /**
     * Unloads the model and frees resources.
     */
    unload(): Promise<void>;
    /**
     * Destroys the model permanently.
     */
    destroy(): Promise<void>;
    /**
     * Returns the name of the compute backend that load() actually selected,
     * or one of the sentinels "Unloaded", "Bergamot-CPU", "CPU". Open-ended
     * device names like "Vulkan0", "OpenCL", "Metal" are also possible.
     *
     * Return-type note: `(string & {})` keeps the literal sentinels
     * IDE-completable. Plain `'Unloaded' | ... | string` collapses to `string`
     * via TypeScript's union absorption rule.
     */
    getActiveBackendName(): "Unloaded" | "Bergamot-CPU" | "CPU" | (string & {});
    /**
     * Returns the human-readable device description for the active GPU backend
     * (e.g. 'NVIDIA GeForce RTX 5070', 'Intel(R) UHD Graphics').
     * Returns '' when no GPU backend is loaded or model is unloaded.
     */
    getActiveBackendDescription(): string;
}
/**
 * Static/constructor surface — what `module.exports` itself provides.
 */
interface TranslationNmtcppConstructor {
    new (args: TranslationNmtcppArgs): TranslationNmtcpp;
    /**
     * Assess a model before loading it, using current device memory. Concurrent
     * calls run one at a time. A model or vocabulary that cannot be read, no
     * usable device, or a malformed request rejects.
     */
    assessFit(request: TranslationNmtcpp.FitRequest): Promise<TranslationNmtcpp.FitResult>;
    /**
     * Available model types for translation
     */
    readonly ModelTypes: TranslationNmtcppModelTypes;
}
/**
 * TranslationNmtcpp implementation for Marian/IndicTrans/Bergamot translation models
 */
declare const TranslationNmtcpp: TranslationNmtcppConstructor;
/**
 * Public types, merged with the `TranslationNmtcpp` value for the `export =`
 * consumers. Must stay types-only so tsc emits no runtime code for it and
 * `module.exports` remains the bare class.
 */
declare namespace TranslationNmtcpp {
    interface FitRequest {
        files: TranslationNmtcppFiles;
        config: TranslationNmtcppConfig;
        /** Additional free memory to reserve, in bytes. */
        marginBytes?: number;
    }
    /**
     * `unknown` is a load with no reliable verdict: a `main-gpu` selection,
     * memory that cannot be read, no CPU device for the host row, or a load
     * between the allowance and the source bytes.
     */
    type FitStatus = "fits" | "does-not-fit" | "unknown";
    interface FitDevice {
        /** The PCI bus ID when the backend reports one, the device name otherwise. */
        id: string;
        name: string;
        /** Memory the host owns: the host CPU, and a GPU that shares the host's memory. */
        unified: boolean;
        /** The weight-load allowance on the selected device; the staged source bytes on the host. */
        usedBytes: number;
        freeBytes: number;
        totalBytes: number;
    }
    type FitStats = Record<string, never>;
    interface FitResult {
        status: FitStatus;
        /**
         * The selected GPU, then the host CPU, which stages a discrete GPU's source
         * bytes. One CPU row for a load on the CPU, and none for `unknown`.
         */
        devices: FitDevice[];
        stats: FitStats;
    }
    interface TranslationNmtcppFiles {
        model: string;
        srcVocab?: string;
        dstVocab?: string;
        pivotModel?: string;
        pivotSrcVocab?: string;
        pivotDstVocab?: string;
    }
    interface TranslationNmtcppParams {
        dstLang: string;
        srcLang: string;
        [key: string]: unknown;
    }
    interface TranslationNmtcppArgs {
        files: TranslationNmtcppFiles;
        params: TranslationNmtcppParams;
        config?: TranslationNmtcppConfig;
        logger?: unknown;
        opts?: {
            stats?: boolean;
        };
        [key: string]: unknown;
    }
    interface TranslationNmtcppModelTypes {
        readonly IndicTrans: "IndicTrans";
        readonly Bergamot: "Bergamot";
    }
    interface TranslationNmtcppConfig {
        modelType: TranslationNmtcppModelTypes[keyof TranslationNmtcppModelTypes];
        pivotConfig?: Record<string, unknown>;
        /**
         * Enable an eligible Vulkan, Metal, OpenCL, or CUDA compute backend.
         * Bergamot is CPU-only by design — this flag is a no-op for that backend.
         *
         * `use_gpu` mirrors the C-struct field (`nmt_context_params::use_gpu`)
         * and is the primary key. `useGPU` is the camelCase alias matching the
         * sibling-addon convention (caps acronym). Both forms are accepted; if
         * both are set, `use_gpu` takes precedence.
         * @default false
         */
        use_gpu?: boolean;
        useGPU?: boolean;
        /**
         * Case-insensitive substring filter over eligible ggml device names when selecting
         * a compute backend (e.g. "vulkan", "vulkan0", "opencl", "metal"). When set,
         * replaces the default gated selector with a single explicit pass.
         * Any explicit selector resolving to OpenCL bypasses the build-time USE_OPENCL guard.
         *
         * `gpu_backend` mirrors the C-struct field and is the primary key.
         * `gpuBackend` is the camelCase alias matching the sibling-addon convention.
         * Both forms are accepted; if both are set, `gpu_backend` takes precedence.
         */
        gpu_backend?: string;
        gpuBackend?: string;
        /** Raw ggml registry index or GPU class. Requires use_gpu/useGPU.
         * Unsupported devices fall back to CPU; out-of-range indices warn and auto-select.
         * Cannot be combined with gpu_backend/gpu_device or their camelCase aliases.
         */
        "main-gpu"?: number | string;
        /** Alias for main-gpu; specifying both keys is rejected. */
        main_gpu?: number | string;
        /**
         * Ordinal within the matching compute devices. Defaults to 0.
         * Example: { gpu_backend: "vulkan", gpu_device: 1 } → second Vulkan adapter.
         *
         * `gpu_device` mirrors the C struct and is the primary key.
         * `gpuDevice` is the camelCase alias.
         * If both are set, `gpu_device` takes precedence.
         */
        gpu_device?: number;
        gpuDevice?: number;
        /**
         * Path to the directory containing backend shared libraries
         * (libqvac-ggml-vulkan.so, etc.). Defaults to the ones @qvac/fabric ships,
         * which it locates itself next to its runtime.
         */
        backendsDir?: string;
        /**
         * Android-only. Writable directory for the OpenCL JIT kernel cache.
         * Forwarded to the backend via GGML_OPENCL_CACHE_DIR. Always provide an
         * app-writable path when exercising OpenCL on Android.
         */
        openclCacheDir?: string;
        /**
         * Bergamot only. Target-language tag the model picks its output language
         * from, such as `"##PT"` for a TranslatePsy Nano en-xx pack. Bergamot
         * decodes each sentence, and each 127-token segment of a long sentence,
         * on its own, so the addon splits and wraps every input the same way and
         * puts the tag on each piece; a tag written once at the start of an input
         * would only reach its first sentence. An input that starts with its own
         * tag of the same form (`##XX`, or `>>xxx<<`) keeps that tag on all of
         * its pieces instead. A tag the model echoes is stripped from the output.
         * Set automatically to `">>por<<"` for en→pt. Read once at `load()`.
         *
         * `targetPrefix` is the camelCase alias; `target_prefix` wins when both
         * are set.
         */
        target_prefix?: string;
        targetPrefix?: string;
        [key: string]: unknown;
    }
    interface InferenceClientState {
        configLoaded: boolean;
        weightsLoaded: boolean;
        destroyed: boolean;
    }
    /**
     * Stats returned via `response.stats` when the addon is constructed with
     * `opts.stats = true`. Field set differs by backend:
     *
     * - Bergamot emits: `totalTokens`, `totalTime`, `decodeTime`, `TPS`.
     * - GGML/IndicTrans emits the above plus `encodeTime` and `TTFT`.
     *
     * Units:
     * - `totalTime`, `encodeTime`, `decodeTime` — seconds (double).
     * - `TTFT` (Time-To-First-Token) — milliseconds (double).
     * - `TPS` (Tokens-Per-Second) — tokens / second (double).
     * - `totalTokens` — integer count.
     *
     * Note: pivot translations may emit keys prefixed with the model name
     * (e.g. `"BERGAMOT : ->TPS"`). This interface models the non-pivot shape.
     */
    interface RuntimeStats {
        totalTokens: number;
        totalTime: number;
        decodeTime: number;
        TPS: number;
        encodeTime?: number;
        TTFT?: number;
    }
    /**
     * Response returned by `run()`: the public `QvacResponse<string>` surface
     * plus typed access to `stats`. `stats` is `{}` until the run finishes and
     * is only populated when the model was constructed with `opts.stats = true`
     * (narrow with e.g. `'TPS' in response.stats`).
     */
    type TranslationResponse = Omit<QvacResponse<string>, never> & {
        readonly stats: RuntimeStats | Record<string, never>;
    };
}
export = TranslationNmtcpp;

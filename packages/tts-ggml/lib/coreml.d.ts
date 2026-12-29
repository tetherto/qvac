/**
 * Apple Core ML options of the engines on tts-cpp's shared Core ML runtime
 * (every engine but Pocket, MOSS and Qwen3-TTS): validation, the mapping of
 * the `coreml` switch and the flat `coreml*` keys (plus Parler's
 * `coremlStrict` alias) onto the resolved keys the native addon reads, and the
 * status and prewarm payloads.
 */
import { type EngineType } from "./engineIds";
export declare const COREML_USE: readonly ["auto", "off", "require"];
export declare const COREML_GENERATE: readonly ["never", "background"];
export declare const COREML_WAIT: readonly ["none", "construct", "call"];
export declare const COREML_PREWARM: readonly ["none", "minimal", "predicted", "all"];
export declare const COREML_COMPUTE_UNITS: readonly ["all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"];
export type CoremlUse = (typeof COREML_USE)[number];
export type CoremlGenerate = (typeof COREML_GENERATE)[number];
export type CoremlWait = (typeof COREML_WAIT)[number];
export type CoremlPrewarmScope = (typeof COREML_PREWARM)[number];
export type CoremlComputeUnits = (typeof COREML_COMPUTE_UNITS)[number];
/**
 * Advanced per-instance Core ML options. Every key is optional; an unset key
 * takes the engine's environment variable, then its default.
 */
export interface CoremlRuntimeOptions {
    /**
     * `auto` (default): a stage runs on its Core ML sidecar once the sidecar is
     * loaded, on ggml until then. `off`: ggml only. `require`: a stage whose
     * sidecar cannot serve a call fails the call instead of falling back.
     */
    coremlUse?: CoremlUse;
    /**
     * `background`: with a cache directory and no prebuilt sidecar next to the
     * GGUF, build the sidecar from the GGUF in the background (macOS 15+) and
     * run the stage on ggml until it is ready. `never`: no generation; prebuilt
     * sidecars still load. Defaults from `coreml`.
     */
    coremlGenerate?: CoremlGenerate;
    /**
     * `none` (macOS default): never block, apart from a short bounded wait for
     * a load this host finished quickly before. `construct`: `load()` waits
     * until the sidecars requested at construction are ready or failed. `call`
     * (iOS default): each synthesis waits for the sidecars it needs.
     */
    coremlWait?: CoremlWait;
    /**
     * Compute units for the Core ML stages; unset keeps each stage's own.
     * Parler's decoder sidecar reads it too.
     */
    coremlComputeUnits?: CoremlComputeUnits;
    /**
     * Sidecars requested at construction: `none`, `minimal` (the engine's
     * minimal set), `predicted` (default: minimal, then each call requests what
     * it needs) or `all`.
     */
    coremlPrewarm?: CoremlPrewarmScope;
    /** Longest wait of a `coremlUse: 'require'` acquisition, in ms; unset waits without limit. */
    coremlStrictWaitMs?: number;
    /**
     * The budget `assessFit` was given, in bytes. With it the engine drops
     * Core ML for this instance when only the ggml projection fits the budget.
     */
    coremlMemoryBudgetBytes?: number;
}
/** The per-instance Core ML surface of `TTSGgmlOptions` and fit requests. */
export interface CoremlFields extends CoremlRuntimeOptions {
    /**
     * `true`: use Core ML. A prebuilt sidecar next to the GGUF is used, then
     * one generated earlier into `coremlCache`, and a missing one is generated
     * there in the background (defaults `coremlGenerate` to `background`).
     * `false`: ggml only (`coremlUse: 'off'`); prebuilt sidecars are ignored
     * and nothing is generated or written to the cache. Unset: only a prebuilt
     * sidecar is used; nothing is generated and the cache is not read.
     */
    coreml?: boolean;
    /**
     * Where generated sidecars and warm-load hints are kept. Unset falls back
     * to the `QVAC_COREML_CACHE_DIR` environment variable inside the engine;
     * with neither, nothing is generated.
     */
    coremlCache?: string;
}
/** Parler's older keys that stay beside the shared ones. */
interface ParlerCoremlAliases {
    coremlDecoder?: boolean;
    coremlStrict?: boolean;
}
/** What the native addon reads: the resolved runtime options plus the cache directory. */
export type NativeCoremlOptions = Omit<CoremlFields, "coreml">;
export declare const COREML_KEYS: readonly ["coreml", "coremlCache", "coremlUse", "coremlGenerate", "coremlWait", "coremlComputeUnits", "coremlPrewarm", "coremlStrictWaitMs", "coremlMemoryBudgetBytes"];
/** Rejects a misspelled flat `coreml*` key, which would otherwise be ignored silently. */
export declare function rejectUnknownCoremlKeys(source: object, where: string): void;
/** Whether `engine` takes the `coreml` switch and the shared `coreml*` keys. */
export declare function takesCoremlOptions(engine: EngineType): boolean;
/**
 * The resolved native Core ML keys for `engine`, or undefined for an engine
 * that takes none (Pocket, MOSS, Qwen3-TTS). Throws on an invalid value, on a
 * combination that contradicts itself, and on any of these keys for an
 * engine that takes none.
 */
export declare function resolveNativeCoreml(engine: EngineType, source: CoremlFields & ParlerCoremlAliases, where: string): NativeCoremlOptions | undefined;
/** The Core ML options are per instance: set them in the constructor or reload(). */
export declare function assertNoPerCallCoreml(source: object | null | undefined, where: string): void;
/** Copies a settings object's Core ML fields, so they live apart from the caller's object. */
export declare function pickCoremlFields(source: CoremlFields): CoremlFields;
/** One Core ML stage function as `getCoremlStatus()` reports it (tts-cpp's JSON, unchanged). */
export interface CoremlStageStatus {
    stage?: string;
    function?: string;
    /**
     * `idle` (nothing requested yet); on no route `unsupported(<reason>)`,
     * `disabled`, `absent` or `no_template`; on the way `queued`,
     * `deferred(memory)`, `digesting`, `generating`, `compiling`, `loading` or
     * `warming`; then `ready`, `failed` or `retired`.
     */
    state: string;
    /** `prebuilt` | `cached` | `generated` | `none`. */
    route?: string;
    /** Why the stage has no route (`use=off`, `generate=never`, `no_cache_dir`, `memory`, ...) or no template. */
    reason?: string;
    compute_units?: string;
    /** `coreml-all` | `coreml-ane` | `coreml-gpu` | `coreml-cpu` once ready, else `ggml`. */
    label?: string;
    artifact_key?: string | null;
    path?: string | null;
    /** The warm-load hint this host kept for the sidecar. */
    hint?: {
        warm_load_ms: number | null;
        stale: boolean;
    } | null;
    timings_ms?: {
        queued: number;
        digest: number;
        write: number;
        compile: number;
        load: number;
        warm: number;
    };
    bytes_on_disk?: number;
    error?: string | null;
    error_class?: "deterministic" | "transient" | null;
    /** `queued_behind` after a bounded wait expired while the stage was queued. */
    wait?: string;
    /** Set while `deferred(memory)`. */
    deferred_ms?: number;
    [key: string]: unknown;
}
/** `getCoremlStatus()`: the engine's Core ML status, schema 1. */
export interface CoremlStatus {
    schema?: number;
    engine?: string;
    cache_dir?: string;
    generation?: {
        supported: boolean;
        reason: string | null;
    };
    stages?: CoremlStageStatus[];
    /** Chatterbox: the construction group's result. */
    construction?: CoremlPrewarmResult;
    [key: string]: unknown;
}
/** `coremlPrewarm()`: the result of one request group. */
export interface CoremlPrewarmResult {
    group: "construction" | "prewarm";
    /** Every slot in the group reached `ready`, or the group was empty. */
    success: boolean;
    /** The group was empty: Core ML off, no sidecar in use, or nothing to build here. */
    nothing_to_prepare: boolean;
    slots?: CoremlStageStatus[];
    /** Stages the scope covers that have no Core ML route, with the reason. */
    skipped_route_none?: CoremlStageStatus[];
    [key: string]: unknown;
}
/**
 * Parses the native JSON. An empty object (a build without Core ML) is
 * reported as null, like an engine with no Core ML entry point.
 */
export declare function parseCoremlJson<T>(json: string | null): T | null;
export declare function assertCoremlPrewarmArgs(scope: unknown, wait: unknown): void;
export {};

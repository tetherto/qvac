/**
 * Apple Core ML options of the engines on tts-cpp's shared Core ML runtime
 * (every engine but Pocket, MOSS and Qwen3-TTS): validation, the mapping of
 * the `coreml` switch and the flat `coreml*` keys (plus Parler's
 * `coremlStrict` alias) onto the resolved keys the native addon reads, and the
 * status and prewarm payloads.
 */
import {
  ENGINE_MOSS,
  ENGINE_PARLER,
  ENGINE_POCKET,
  ENGINE_QWEN3_TTS,
  type EngineType,
} from "./engineIds";

export const COREML_USE = ["auto", "off", "require"] as const;
export const COREML_GENERATE = ["never", "background"] as const;
export const COREML_WAIT = ["none", "construct", "call"] as const;
export const COREML_PREWARM = ["none", "minimal", "predicted", "all"] as const;
export const COREML_COMPUTE_UNITS = [
  "all",
  "cpu_and_ane",
  "cpu_and_gpu",
  "cpu_only",
] as const;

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

export const COREML_KEYS = [
  "coreml",
  "coremlCache",
  "coremlUse",
  "coremlGenerate",
  "coremlWait",
  "coremlComputeUnits",
  "coremlPrewarm",
  "coremlStrictWaitMs",
  "coremlMemoryBudgetBytes",
] as const;

const RUNTIME_ENUMS: Record<string, readonly string[]> = {
  coremlUse: COREML_USE,
  coremlGenerate: COREML_GENERATE,
  coremlWait: COREML_WAIT,
  coremlComputeUnits: COREML_COMPUTE_UNITS,
  coremlPrewarm: COREML_PREWARM,
};
const RUNTIME_COUNTS: Record<string, number> = {
  coremlStrictWaitMs: 0,
  coremlMemoryBudgetBytes: 1,
};

function setKeys(source: Record<string, unknown>): string[] {
  return COREML_KEYS.filter((key) => source[key] !== undefined);
}

// Parler's own Core ML keys, validated with the Parler options.
const PARLER_ONLY_KEYS: readonly string[] = ["coremlDecoder", "coremlStrict"];

/** Rejects a misspelled flat `coreml*` key, which would otherwise be ignored silently. */
export function rejectUnknownCoremlKeys(source: object, where: string): void {
  const values = source as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (
      key.startsWith("coreml") &&
      values[key] !== undefined &&
      !(COREML_KEYS as readonly string[]).includes(key) &&
      !PARLER_ONLY_KEYS.includes(key)
    ) {
      throw new Error(
        `tts-ggml: ${where}: ${key} is not a Core ML option (${COREML_KEYS.join(", ")})`,
      );
    }
  }
}

function validateRuntimeOptions(
  source: Record<string, unknown>,
  where: string,
): NativeCoremlOptions {
  const options: Record<string, unknown> = {};
  for (const [key, values] of Object.entries(RUNTIME_ENUMS)) {
    const entry = source[key];
    if (entry === undefined) continue;
    if (!values.includes(entry as string)) {
      throw new Error(
        `tts-ggml: ${where}: ${key} must be one of ${values.join(", ")}`,
      );
    }
    options[key] = entry;
  }
  for (const [key, minimum] of Object.entries(RUNTIME_COUNTS)) {
    const entry = source[key];
    if (entry === undefined) continue;
    if (
      typeof entry !== "number" ||
      !Number.isSafeInteger(entry) ||
      entry < minimum
    ) {
      throw new Error(
        `tts-ggml: ${where}: ${key} must be an integer of at least ${minimum}`,
      );
    }
    options[key] = entry;
  }
  return options;
}

function conflict(where: string, left: string, right: string): Error {
  return new Error(`tts-ggml: ${where}: ${left} conflicts with ${right}`);
}

/**
 * `coreml` (true / false / unset) onto `coremlUse` / `coremlGenerate`. An
 * explicit key that contradicts the switch is an error.
 */
function applyCoremlSwitch(
  options: NativeCoremlOptions,
  fields: CoremlFields & ParlerCoremlAliases,
  where: string,
): void {
  if (fields.coreml === true) {
    if (options.coremlGenerate === "never") {
      throw conflict(where, "coreml: true", "coremlGenerate 'never'");
    }
    if (options.coremlUse === "off") {
      throw conflict(where, "coreml: true", "coremlUse 'off'");
    }
    options.coremlGenerate = "background";
    return;
  }
  if (fields.coreml === false) {
    if (options.coremlUse !== undefined && options.coremlUse !== "off") {
      throw conflict(where, "coreml: false", `coremlUse '${options.coremlUse}'`);
    }
    if (options.coremlGenerate === "background") {
      throw conflict(where, "coreml: false", "coremlGenerate 'background'");
    }
    // Parler's decoder sidecar does not follow coremlUse, so its switches
    // must agree with ggml-only too.
    for (const key of ["coremlStrict", "coremlDecoder"] as const) {
      if (fields[key] === true) throw conflict(where, "coreml: false", `${key}: true`);
    }
    options.coremlUse = "off";
    options.coremlGenerate = "never";
    return;
  }
  // Unset: an explicit coremlGenerate still wins.
  options.coremlGenerate ??= "never";
}

/** Parler's coremlStrict is an alias of coremlUse: 'require'. */
function foldParlerStrict(
  options: NativeCoremlOptions,
  aliases: ParlerCoremlAliases,
  where: string,
): void {
  const strict = aliases.coremlStrict;
  if (strict === true) {
    if (options.coremlUse !== undefined && options.coremlUse !== "require") {
      throw conflict(where, "coremlStrict: true", `coremlUse '${options.coremlUse}'`);
    }
    options.coremlUse = "require";
  } else if (strict === false) {
    if (options.coremlUse === "require") {
      throw conflict(where, "coremlStrict: false", "coremlUse 'require'");
    }
    // false explicitly permits fallback; `off` (or coreml: false) keeps ggml.
    options.coremlUse ??= "auto";
  }
}

/**
 * Engines that do not run on the shared Core ML runtime: Pocket, MOSS (its
 * codec sidecar follows only its environment variables) and Qwen3-TTS (its
 * own code predictor, `files.qwen3TtsCoreml` and `coremlStrict`).
 */
const ENGINES_WITHOUT_COREML_OPTIONS: readonly EngineType[] = [
  ENGINE_POCKET,
  ENGINE_MOSS,
  ENGINE_QWEN3_TTS,
];

/** Whether `engine` takes the `coreml` switch and the shared `coreml*` keys. */
export function takesCoremlOptions(engine: EngineType): boolean {
  return !ENGINES_WITHOUT_COREML_OPTIONS.includes(engine);
}

/**
 * The resolved native Core ML keys for `engine`, or undefined for an engine
 * that takes none (Pocket, MOSS, Qwen3-TTS). Throws on an invalid value, on a
 * combination that contradicts itself, and on any of these keys for an
 * engine that takes none.
 */
export function resolveNativeCoreml(
  engine: EngineType,
  source: CoremlFields & ParlerCoremlAliases,
  where: string,
): NativeCoremlOptions | undefined {
  const values = source as Record<string, unknown>;
  // A misspelled key is an error on every engine, before any shortcut.
  rejectUnknownCoremlKeys(values, where);
  if (!takesCoremlOptions(engine)) {
    const keys = setKeys(values);
    if (keys.length > 0) {
      const verb = keys.length === 1 ? "is" : "are";
      throw new Error(
        `tts-ggml: ${where}: ${keys.join(", ")} ${verb} not supported by ` +
          `the ${engine} engine`,
      );
    }
    return undefined;
  }
  if (source.coreml !== undefined && typeof source.coreml !== "boolean") {
    const hint =
      source.coreml !== null && typeof source.coreml === "object"
        ? "; the advanced options are flat keys (coremlUse, coremlWait, ...)"
        : "";
    throw new Error(`tts-ggml: ${where}: coreml must be a boolean${hint}`);
  }
  if (
    source.coremlCache !== undefined &&
    (typeof source.coremlCache !== "string" || source.coremlCache.length === 0)
  ) {
    throw new Error(`tts-ggml: ${where}: coremlCache must be a non-empty string`);
  }
  const options = validateRuntimeOptions(values, where);
  applyCoremlSwitch(options, source, where);
  if (engine === ENGINE_PARLER) foldParlerStrict(options, source, where);
  // ggml only: the other keys are validated but not sent. Nothing is written
  // to the cache, and a memory budget would still make an engine run a fit.
  if (source.coreml === false) {
    return { coremlUse: "off", coremlGenerate: "never" };
  }
  if (source.coremlCache !== undefined) options.coremlCache = source.coremlCache;
  return options;
}

/** The Core ML options are per instance: set them in the constructor or reload(). */
export function assertNoPerCallCoreml(
  source: object | null | undefined,
  where: string,
): void {
  if (!source) return;
  const keys = setKeys(source as Record<string, unknown>);
  if (keys.length > 0) {
    throw new Error(
      `tts-ggml: ${where}: ${keys.join(", ")} must be set in the ` +
        "constructor or reload(), not per call",
    );
  }
}

/** Copies a settings object's Core ML fields, so they live apart from the caller's object. */
export function pickCoremlFields(source: CoremlFields): CoremlFields {
  const fields: Record<string, unknown> = {};
  for (const key of COREML_KEYS) fields[key] = source[key];
  return fields;
}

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
  hint?: { warm_load_ms: number | null; stale: boolean } | null;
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
  generation?: { supported: boolean; reason: string | null };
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
export function parseCoremlJson<T>(json: string | null): T | null {
  if (json === null) return null;
  const value: unknown = JSON.parse(json);
  if (value === null || typeof value !== "object") return null;
  return Object.keys(value).length === 0 ? null : (value as T);
}

export function assertCoremlPrewarmArgs(scope: unknown, wait: unknown): void {
  if (!COREML_PREWARM.includes(scope as CoremlPrewarmScope)) {
    throw new Error(
      `tts-ggml: coremlPrewarm: scope must be one of ${COREML_PREWARM.join(", ")}`,
    );
  }
  if (typeof wait !== "boolean") {
    throw new Error("tts-ggml: coremlPrewarm: wait must be a boolean");
  }
}

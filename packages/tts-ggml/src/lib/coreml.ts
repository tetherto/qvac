/**
 * Apple Core ML options shared by every engine except Pocket: validation, the
 * mapping of `useCoreML` / `coremlCacheDir` / `coreml` (plus Parler's legacy
 * keys) onto the one `coreml` object the native addon reads, and the status
 * and prewarm payloads.
 */
import { ENGINE_PARLER, ENGINE_POCKET, type EngineType } from "./engineIds";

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
 * Advanced per-instance Core ML options. Every field is optional; an unset
 * field takes the engine's environment variable, then its default.
 */
export interface CoremlRuntimeOptions {
  /**
   * `auto` (default): a stage runs on its Core ML sidecar once the sidecar is
   * loaded, on ggml until then. `off`: ggml only. `require`: a stage whose
   * sidecar cannot serve a call fails the call instead of falling back.
   */
  use?: CoremlUse;
  /**
   * `background`: with a cache directory and no prebuilt sidecar next to the
   * GGUF, build the sidecar from the GGUF in the background (macOS 15+) and
   * run the stage on ggml until it is ready. `never`: no generation; prebuilt
   * sidecars still load. Defaults from `useCoreML`.
   */
  generate?: CoremlGenerate;
  /**
   * `none` (macOS default): never block, apart from a short bounded wait for
   * a load this host finished quickly before. `construct`: `load()` waits
   * until the sidecars requested at construction are ready or failed. `call`
   * (iOS default): each synthesis waits for the sidecars it needs.
   */
  wait?: CoremlWait;
  /** Compute units for the Core ML stages; unset keeps each stage's own. */
  computeUnits?: CoremlComputeUnits;
  /**
   * Sidecars requested at construction: `none`, `minimal` (the engine's
   * minimal set), `predicted` (default: minimal, then each call requests what
   * it needs) or `all`.
   */
  prewarm?: CoremlPrewarmScope;
  /** Longest wait of a `use: 'require'` acquisition, in ms; unset waits without limit. */
  strictWaitMs?: number;
  /**
   * The budget `assessFit` was given, in bytes. With it the engine drops
   * Core ML for this instance when only the ggml projection fits the budget.
   */
  memoryBudgetBytes?: number;
}

/** The per-instance Core ML surface of `TTSGgmlOptions` and fit requests. */
export interface CoremlFields {
  /**
   * `true` turns on-device sidecar generation on: requires `coremlCacheDir`
   * and defaults `coreml.generate` to `background`. Unset or `false`
   * defaults `coreml.generate` to `never`. Either way a prebuilt sidecar next
   * to the GGUF is still used.
   */
  useCoreML?: boolean;
  /**
   * Where generated sidecars and warm-load hints are kept. Unset falls back
   * to the `QVAC_COREML_CACHE_DIR` environment variable inside the engine.
   */
  coremlCacheDir?: string;
  coreml?: CoremlRuntimeOptions;
}

/** Parler's older keys, folded into the `coreml` object they alias. */
interface ParlerCoremlAliases {
  coremlComputeUnits?: string;
  coremlStrict?: boolean;
}

/** What the native addon reads: the runtime options plus the cache directory. */
export interface NativeCoremlOptions extends CoremlRuntimeOptions {
  cacheDir?: string;
}

export const COREML_KEYS = ["useCoreML", "coremlCacheDir", "coreml"] as const;

const RUNTIME_ENUMS: Record<string, readonly string[]> = {
  use: COREML_USE,
  generate: COREML_GENERATE,
  wait: COREML_WAIT,
  prewarm: COREML_PREWARM,
  computeUnits: COREML_COMPUTE_UNITS,
};
const RUNTIME_COUNTS: Record<string, number> = {
  strictWaitMs: 0,
  memoryBudgetBytes: 1,
};

function setKeys(source: Record<string, unknown>): string[] {
  return COREML_KEYS.filter((key) => source[key] !== undefined);
}

function validateRuntimeOptions(value: unknown, where: string): CoremlRuntimeOptions {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`tts-ggml: ${where}: coreml must be an object`);
  }
  const options: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined) continue;
    if (key in RUNTIME_ENUMS) {
      if (!RUNTIME_ENUMS[key].includes(entry as string)) {
        throw new Error(
          `tts-ggml: ${where}: coreml.${key} must be one of ` +
            RUNTIME_ENUMS[key].join(", "),
        );
      }
    } else if (key in RUNTIME_COUNTS) {
      if (
        typeof entry !== "number" ||
        !Number.isSafeInteger(entry) ||
        entry < RUNTIME_COUNTS[key]
      ) {
        throw new Error(
          `tts-ggml: ${where}: coreml.${key} must be an integer of at ` +
            `least ${RUNTIME_COUNTS[key]}`,
        );
      }
    } else {
      const hint = key === "cacheDir" ? "; use coremlCacheDir" : "";
      throw new Error(`tts-ggml: ${where}: coreml.${key} is not an option${hint}`);
    }
    options[key] = entry;
  }
  return options;
}

function conflict(where: string, left: string, right: string): Error {
  return new Error(`tts-ggml: ${where}: ${left} conflicts with ${right}`);
}

/** Parler's coremlComputeUnits / coremlStrict fill the fields they alias. */
function foldParlerAliases(
  options: NativeCoremlOptions,
  aliases: ParlerCoremlAliases,
  where: string,
): void {
  const units = aliases.coremlComputeUnits;
  if (units !== undefined) {
    if (options.computeUnits !== undefined && options.computeUnits !== units) {
      throw conflict(where, "coremlComputeUnits", "coreml.computeUnits");
    }
    options.computeUnits = units as CoremlComputeUnits;
  }
  if (aliases.coremlStrict !== undefined) {
    const use: CoremlUse = aliases.coremlStrict ? "require" : "auto";
    if (options.use !== undefined && options.use !== use) {
      throw conflict(where, "coremlStrict", "coreml.use");
    }
    options.use = use;
  }
}

function applyUseCoreML(
  options: NativeCoremlOptions,
  fields: CoremlFields,
  where: string,
): void {
  if (fields.useCoreML === true) {
    if (fields.coremlCacheDir === undefined) {
      throw new Error(`tts-ggml: ${where}: useCoreML requires coremlCacheDir`);
    }
    if (options.generate === "never") {
      throw conflict(where, "useCoreML: true", "coreml.generate 'never'");
    }
    if (options.use === "off") {
      throw conflict(where, "useCoreML: true", "coreml.use 'off'");
    }
    options.generate = "background";
    return;
  }
  if (fields.useCoreML === false && options.generate === "background") {
    throw conflict(where, "useCoreML: false", "coreml.generate 'background'");
  }
  // Unset: an explicit coreml.generate still wins.
  options.generate ??= "never";
}

/**
 * The native `coreml` object for `engine`, or undefined for Pocket. Throws
 * on an invalid value, on a combination that contradicts itself, and on any
 * of these keys for Pocket.
 */
export function resolveNativeCoreml(
  engine: EngineType,
  source: CoremlFields & ParlerCoremlAliases,
  where: string,
): NativeCoremlOptions | undefined {
  const values = source as Record<string, unknown>;
  if (engine === ENGINE_POCKET) {
    const keys = setKeys(values);
    if (keys.length > 0) {
      throw new Error(
        `tts-ggml: ${where}: ${keys.join(", ")} are not supported by pocket`,
      );
    }
    return undefined;
  }
  if (source.useCoreML !== undefined && typeof source.useCoreML !== "boolean") {
    throw new Error(`tts-ggml: ${where}: useCoreML must be a boolean`);
  }
  if (
    source.coremlCacheDir !== undefined &&
    (typeof source.coremlCacheDir !== "string" || source.coremlCacheDir.length === 0)
  ) {
    throw new Error(`tts-ggml: ${where}: coremlCacheDir must be a non-empty string`);
  }
  const options: NativeCoremlOptions =
    source.coreml === undefined ? {} : { ...validateRuntimeOptions(source.coreml, where) };
  if (engine === ENGINE_PARLER) foldParlerAliases(options, source, where);
  applyUseCoreML(options, source, where);
  if (source.coremlCacheDir !== undefined) options.cacheDir = source.coremlCacheDir;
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

/** Copies a settings object's Core ML fields, so later edits to the caller's object do not leak in. */
export function pickCoremlFields(source: CoremlFields): CoremlFields {
  return {
    useCoreML: source.useCoreML,
    coremlCacheDir: source.coremlCacheDir,
    // Only a plain object is copied; anything else stays as given, so
    // validation still sees (and rejects) it.
    coreml:
      source.coreml !== null &&
      typeof source.coreml === "object" &&
      !Array.isArray(source.coreml)
        ? { ...source.coreml }
        : source.coreml,
  };
}

/** One Core ML stage function as `getCoremlStatus()` reports it (tts-cpp's JSON, unchanged). */
export interface CoremlStageStatus {
  stage?: string;
  function?: string;
  /** e.g. `queued`, `generating`, `loading`, `ready`, `failed`, `retired`, `unsupported`. */
  state: string;
  /** `prebuilt` | `cached` | `generated` | `none`. */
  route?: string;
  compute_units?: string;
  /** `coreml-all` | `coreml-ane` | `coreml-gpu` | `coreml-cpu`. */
  label?: string;
  error?: string | null;
  error_class?: "deterministic" | "transient" | null;
  [key: string]: unknown;
}

/** `getCoremlStatus()`: the engine's Core ML status, schema 1. */
export interface CoremlStatus {
  schema?: number;
  engine?: string;
  cache_dir?: string;
  generation?: { supported: boolean; reason: string | null };
  stages?: CoremlStageStatus[];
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

import { ERR_CODES_PARAKEET, QvacErrorAddonASRGgml } from "../../lib/error";

export interface ParakeetSpeakerAttributionConfig {
  /** Path to the separate diarization GGUF used with the ASR model. */
  modelPath: string;
  mergeSameSpeaker?: boolean;
  minSegmentMs?: number;
  padSegmentMs?: number;
}

const ATTRIBUTION_KEYS = [
  "modelPath",
  "mergeSameSpeaker",
  "minSegmentMs",
  "padSegmentMs",
];
const NATIVE_INT_MAX = 2147483647;

function invalidConfig(message: string): never {
  throw new QvacErrorAddonASRGgml({
    code: ERR_CODES_PARAKEET.INVALID_CONFIG,
    adds: message,
  });
}

export function validateParakeetBackend(backend: unknown): void {
  if (backend !== undefined && typeof backend !== "string") {
    invalidConfig("parakeetConfig.backend must be a string");
  }
}

function validateAttributionKeys(config: Record<string, unknown>): void {
  for (const key of Object.keys(config)) {
    if (!ATTRIBUTION_KEYS.includes(key)) {
      invalidConfig(`${key} is not a valid speakerAttribution parameter`);
    }
  }
}

function validateNativeInteger(value: unknown, key: string): void {
  if (value === undefined) return;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > NATIVE_INT_MAX
  ) {
    invalidConfig(`speakerAttribution.${key} must be a non-negative native integer`);
  }
}

export function validateSpeakerAttribution(config: unknown): void {
  if (config === undefined) return;
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    invalidConfig("speakerAttribution must be a configuration object");
  }
  const options = config as Record<string, unknown>;
  validateAttributionKeys(options);
  if (typeof options.modelPath !== "string" || !options.modelPath.trim()) {
    invalidConfig("speakerAttribution.modelPath must be a non-empty string");
  }
  if (
    options.mergeSameSpeaker !== undefined &&
    typeof options.mergeSameSpeaker !== "boolean"
  ) {
    invalidConfig("speakerAttribution.mergeSameSpeaker must be a boolean");
  }
  validateNativeInteger(options.minSegmentMs, "minSegmentMs");
  validateNativeInteger(options.padSegmentMs, "padSegmentMs");
}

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
export const COREML_CONFIG_KEYS: readonly string[] = [
  "coreml",
  "coremlCache",
  "coremlUse",
  "coremlGenerate",
  "coremlWait",
  "coremlComputeUnits",
  "coremlPrewarm",
  "coremlStrictWaitMs",
  "coremlMemoryBudgetBytes",
];
const COREML_ENUMS: Readonly<Record<string, readonly string[]>> = {
  coremlUse: ["auto", "off", "require"],
  coremlGenerate: ["never", "background"],
  coremlWait: ["none", "construct", "call"],
  coremlComputeUnits: ["all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"],
  coremlPrewarm: ["none", "minimal", "predicted", "all"],
};
const PREWARM_KEYS = ["scope", "wait"];

/** Checks the `{ scope, wait }` options of `coremlPrewarm()`. */
export function validateCoremlPrewarmOptions(options: unknown): void {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    invalidConfig("coremlPrewarm options must be an object");
  }
  const { scope, wait } = options as Record<string, unknown>;
  for (const key of Object.keys(options)) {
    if (!PREWARM_KEYS.includes(key)) {
      invalidConfig(`${key} is not a valid coremlPrewarm option`);
    }
  }
  if (
    scope !== undefined &&
    (typeof scope !== "string" || !COREML_ENUMS.coremlPrewarm.includes(scope))
  ) {
    invalidConfig(
      `coremlPrewarm scope must be one of ${COREML_ENUMS.coremlPrewarm.map((v) => `"${v}"`).join(", ")}`,
    );
  }
  if (wait !== undefined && typeof wait !== "boolean") {
    invalidConfig("coremlPrewarm wait must be a boolean");
  }
}

function validateCoremlInteger(value: unknown, key: string): void {
  if (value === undefined) return;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    invalidConfig(`${key} must be a non-negative integer`);
  }
}

/**
 * Checks the `coreml` switch, `coremlCache` and the `coreml*` keys.
 * Generation needs `coreml: true`, so `coremlGenerate: "background"` without
 * it is rejected rather than silently ignored, and `coreml: false` (ggml
 * only) rejects a `coremlUse` other than `"off"`.
 */
export function validateCoremlConfig(config: ParakeetCoremlOptions): void {
  const { coreml, coremlCache } = config;
  if (coreml !== undefined && typeof coreml !== "boolean") {
    const hint =
      coreml !== null && typeof coreml === "object"
        ? "; the advanced options are flat keys (coremlUse, coremlWait, ...)"
        : "";
    invalidConfig(`coreml must be a boolean${hint}`);
  }
  if (coremlCache !== undefined && typeof coremlCache !== "string") {
    invalidConfig("coremlCache must be a string");
  }
  const options = config as Record<string, unknown>;
  for (const [key, allowed] of Object.entries(COREML_ENUMS)) {
    const value = options[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !allowed.includes(value)) {
      invalidConfig(
        `${key} must be one of ${allowed.map((v) => `"${v}"`).join(", ")}`,
      );
    }
  }
  validateCoremlInteger(config.coremlStrictWaitMs, "coremlStrictWaitMs");
  validateCoremlInteger(
    config.coremlMemoryBudgetBytes,
    "coremlMemoryBudgetBytes",
  );
  if (config.coremlGenerate === "background" && coreml !== true) {
    invalidConfig('coremlGenerate "background" requires coreml: true');
  }
  if (
    coreml === false &&
    config.coremlUse !== undefined &&
    config.coremlUse !== "off"
  ) {
    invalidConfig(`coreml: false conflicts with coremlUse "${config.coremlUse}"`);
  }
}

/** The Core ML keys of `config` that are set, for the native configuration. */
export function pickCoremlConfig(
  config: ParakeetCoremlOptions,
): ParakeetCoremlOptions {
  const picked: Record<string, unknown> = {};
  const values = config as Record<string, unknown>;
  for (const key of COREML_CONFIG_KEYS) {
    if (values[key] !== undefined) picked[key] = values[key];
  }
  return picked;
}

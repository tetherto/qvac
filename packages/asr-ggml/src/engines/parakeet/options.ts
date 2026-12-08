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

const COREML_KEYS = [
  "use",
  "generate",
  "wait",
  "computeUnits",
  "prewarm",
  "strictWaitMs",
  "memoryBudgetBytes",
];
const COREML_ENUMS: Readonly<Record<string, readonly string[]>> = {
  use: ["auto", "off", "require"],
  generate: ["never", "background"],
  wait: ["none", "construct", "call"],
  computeUnits: ["all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"],
  prewarm: ["none", "minimal", "predicted", "all"],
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
    (typeof scope !== "string" || !COREML_ENUMS.prewarm.includes(scope))
  ) {
    invalidConfig(
      `coremlPrewarm scope must be one of ${COREML_ENUMS.prewarm.map((v) => `"${v}"`).join(", ")}`,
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
    invalidConfig(`coreml.${key} must be a non-negative integer`);
  }
}

/**
 * Checks `useCoreML`, `coremlCacheDir` and `coreml`. Generation needs
 * `useCoreML: true`, so `coreml.generate: "background"` without it is
 * rejected rather than silently ignored.
 */
export function validateCoremlConfig(
  useCoreML: unknown,
  coremlCacheDir: unknown,
  coreml: unknown,
): void {
  if (useCoreML !== undefined && typeof useCoreML !== "boolean") {
    invalidConfig("useCoreML must be a boolean");
  }
  if (coremlCacheDir !== undefined && typeof coremlCacheDir !== "string") {
    invalidConfig("coremlCacheDir must be a string");
  }
  if (coreml === undefined) return;
  if (coreml === null || typeof coreml !== "object" || Array.isArray(coreml)) {
    invalidConfig("coreml must be an options object");
  }
  const options = coreml as Record<string, unknown>;
  for (const key of Object.keys(options)) {
    if (!COREML_KEYS.includes(key)) {
      invalidConfig(`${key} is not a valid coreml option`);
    }
  }
  for (const [key, allowed] of Object.entries(COREML_ENUMS)) {
    const value = options[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !allowed.includes(value)) {
      invalidConfig(
        `coreml.${key} must be one of ${allowed.map((v) => `"${v}"`).join(", ")}`,
      );
    }
  }
  validateCoremlInteger(options.strictWaitMs, "strictWaitMs");
  validateCoremlInteger(options.memoryBudgetBytes, "memoryBudgetBytes");
  if (options.generate === "background" && useCoreML !== true) {
    invalidConfig('coreml.generate "background" requires useCoreML: true');
  }
}

// Hand-written declarations for ./coreml.js: the Core ML options of the
// ACE-Step VAE decoder, their resolution into the native options, and the
// status the engine reports.

/** `auto` uses a ready sidecar, `off` keeps ggml, `require` fails a decode the sidecar cannot serve. */
export type AudiogenCoremlUse = 'auto' | 'off' | 'require'
/** `background` builds the sidecar from the VAE GGUF into the cache; `never` does not. */
export type AudiogenCoremlGenerate = 'never' | 'background'
/** When a load or decode waits for the sidecar. */
export type AudiogenCoremlWait = 'none' | 'construct' | 'call'
/** What `load()` asks the runtime to prepare. */
export type AudiogenCoremlPrewarm = 'none' | 'minimal' | 'predicted' | 'all'
/** Core ML compute units. */
export type AudiogenCoremlComputeUnits = 'all' | 'cpu_and_ane' | 'cpu_and_gpu' | 'cpu_only'

/**
 * Advanced Core ML options of the ACE-Step VAE decoder. Every field is
 * optional; an unset one keeps the engine's default (or its `ACESTEP_COREML_*`
 * environment override).
 */
export interface AudiogenCoremlOptions {
  /** Default `auto`. */
  use?: AudiogenCoremlUse
  /**
   * Defaults to `background` with `useCoreML: true` and to `never` otherwise;
   * `background` requires `useCoreML: true`.
   */
  generate?: AudiogenCoremlGenerate
  /**
   * `none` never blocks, apart from a short wait bounded by the ggml decode a
   * warm sidecar replaces. `construct` makes `load()` wait for the
   * preparation `prewarm: 'all'` requests. `call` makes each decode wait for
   * the sidecar. Defaults to `call` without `useCoreML: true`, so a prebuilt
   * sidecar next to the VAE GGUF is used as before; otherwise to the engine's
   * default (`none` on macOS, `call` on iOS).
   */
  wait?: AudiogenCoremlWait
  /**
   * `all` generates (when needed), loads and warms the decoder during
   * `load()`; the other scopes request nothing until the first decode.
   */
  prewarm?: AudiogenCoremlPrewarm
  /** Defaults to the template's units (`all`). */
  computeUnits?: AudiogenCoremlComputeUnits
  /** Longest wait of a `use: 'require'` decode, in milliseconds; unset waits without limit. */
  strictWaitMs?: number
  /**
   * The memory budget, in bytes, that `assessFit` was given. With it, a budget
   * only the ggml projection fits resolves `use: 'off'` (memory-degrade).
   */
  memoryBudgetBytes?: number
  /**
   * The memory-degrade decision of that fit (`coreml.disabledReason ===
   * 'memory'`), applied as is. Unset with a budget, the engine assesses fit
   * itself with a default workload. Requires `memoryBudgetBytes`.
   */
  memoryDegrade?: boolean
}

/** The Core ML keys of an ACE-Step `config` or `assessFit` request. */
export interface AudiogenCoremlConfig {
  /**
   * `true` generates the VAE decoder's Core ML sidecar from the VAE GGUF into
   * `coremlCacheDir` (macOS 15 or later) and decodes on it once it is ready,
   * on ggml until then. Unset or `false` generates nothing; a prebuilt
   * `vae-decoder.mlmodelc` next to the VAE GGUF is still used.
   */
  useCoreML?: boolean
  /**
   * Where generated sidecars and warm-load hints are kept. Required with
   * `useCoreML: true`. Without `useCoreML` it only keeps the hints of a
   * prebuilt sidecar.
   */
  coremlCacheDir?: string
  /** Advanced options; see `AudiogenCoremlOptions`. */
  coreml?: AudiogenCoremlOptions
}

/** The resolved object the native side reads. */
export interface NativeCoremlOptions {
  use?: AudiogenCoremlUse
  generate: AudiogenCoremlGenerate
  wait?: AudiogenCoremlWait
  prewarm?: AudiogenCoremlPrewarm
  cacheDir?: string
  computeUnits?: AudiogenCoremlComputeUnits
  strictWaitMs?: number
  memoryBudgetBytes?: number
  memoryDegrade?: boolean
}

/** What a decode ran on: `ggml`, a Core ML label, or `mixed` across an edit plan's decodes. */
export type AudiogenVaeBackend =
  | 'ggml'
  | 'coreml-all'
  | 'coreml-ane'
  | 'coreml-gpu'
  | 'coreml-cpu'
  | 'mixed'

/** The keys of `AudiogenCoremlConfig`. */
export declare const COREML_CONFIG_KEYS: readonly (keyof AudiogenCoremlConfig)[]

/** True when any key of `AudiogenCoremlConfig` is set. */
export declare function hasCoremlConfig(config: AudiogenCoremlConfig): boolean

/**
 * Resolves the Core ML keys of an ACE-Step `config` (or `assessFit` request)
 * into the native options. Throws a `TypeError` naming the first invalid key.
 *
 * - `useCoreML: true` requires `coremlCacheDir` and defaults `generate` to
 *   `background`; `coreml.use: 'off'` contradicts it.
 * - Unset or `false` resolves `generate: 'never'` and defaults `wait` to
 *   `call`, so a prebuilt sidecar next to the VAE GGUF is still used.
 * - `coremlCacheDir` is passed through either way.
 */
export declare function resolveCoremlOptions(config: AudiogenCoremlConfig): NativeCoremlOptions

/**
 * One Core ML stage in a status or group result. Keys are the engine's own
 * (status schema 1), so they read the same as `--coreml-status` output.
 */
export interface AudiogenCoremlSlotStatus {
  stage: string
  function: string
  /** e.g. `absent`, `queued`, `generating`, `loading`, `ready`, `failed`, `unsupported(build)`. */
  state: string
  route: 'none' | 'prebuilt' | 'cached' | 'generated'
  compute_units: string
  /** `coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu` or `ggml`. */
  label: string
  artifact_key: string | null
  path: string | null
  hint: { warm_load_ms: number | null; stale: boolean } | null
  timings_ms: {
    queued: number
    digest: number
    write: number
    compile: number
    load: number
    warm: number
  }
  bytes_on_disk: number
  error: string | null
  error_class: 'deterministic' | 'transient' | null
  wait?: string
  deferred_ms?: number
}

/** The VAE decoder's Core ML status (`getCoremlStatus()`). */
export interface AudiogenCoremlStatus {
  schema: number
  engine: string
  cache_dir: string
  generation: { supported: boolean; reason: string | null }
  stages: AudiogenCoremlSlotStatus[]
}

/**
 * A request group's result (`getCoremlConstruction()`). `success` means every
 * slot reached `ready`; an empty group (`nothing_to_prepare`, e.g. no Core ML
 * route on this host) also succeeds.
 */
export interface AudiogenCoremlGroupResult {
  group: 'construction' | 'prewarm'
  success: boolean
  nothing_to_prepare: boolean
  slots: AudiogenCoremlSlotStatus[]
  skipped_route_none: AudiogenCoremlSlotStatus[]
}

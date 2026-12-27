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
 * Advanced Core ML options of the ACE-Step VAE decoder, as flat `coreml*`
 * keys. Every key is optional; an unset one keeps the engine's default (or
 * its `ACESTEP_COREML_*` environment override).
 */
export interface AudiogenCoremlOptions {
  /** Default `auto`. With `coreml: false` only `off` is accepted. */
  coremlUse?: AudiogenCoremlUse
  /**
   * Defaults to `background` with `coreml: true` and to `never` otherwise;
   * `background` requires `coreml: true`.
   */
  coremlGenerate?: AudiogenCoremlGenerate
  /**
   * `none` never blocks, apart from a short wait bounded by the ggml decode a
   * warm sidecar replaces. `construct` makes `load()` wait for the
   * preparation `coremlPrewarm: 'all'` requests. `call` makes each decode
   * wait for the sidecar. Defaults to `call` when `coreml` is unset, so a
   * prebuilt sidecar next to the VAE GGUF is used as before; with
   * `coreml: true` to the engine's default (`none` on macOS, `call` on iOS).
   */
  coremlWait?: AudiogenCoremlWait
  /**
   * `all` generates (when needed), loads and warms the decoder during
   * `load()`; the other scopes request nothing until the first decode.
   */
  coremlPrewarm?: AudiogenCoremlPrewarm
  /**
   * Defaults to the template's units (`all`). MiniMax takes this key too,
   * with its own values (`AudiogenMinimaxCoreMLComputeUnits`).
   */
  coremlComputeUnits?: AudiogenCoremlComputeUnits
  /** Longest wait of a `coremlUse: 'require'` decode, in milliseconds; unset waits without limit. */
  coremlStrictWaitMs?: number
  /**
   * The memory budget, in bytes, that `assessFit` was given. With it, a budget
   * only the ggml projection fits resolves `coremlUse: 'off'`
   * (memory-degrade).
   */
  coremlMemoryBudgetBytes?: number
  /**
   * The memory-degrade decision of that fit (`coreml.disabledReason ===
   * 'memory'`), applied as is. Unset with a budget, the engine assesses fit
   * itself with a default workload. Requires `coremlMemoryBudgetBytes`.
   */
  coremlMemoryDegrade?: boolean
}

/** The Core ML keys of an ACE-Step `config` or `assessFit` request. */
export interface AudiogenCoremlConfig extends AudiogenCoremlOptions {
  /**
   * Switches the VAE decoder's Core ML sidecar.
   *
   * - `true`: decode on the sidecar once it is ready, on ggml until then. A
   *   prebuilt `vae-decoder.mlmodelc` next to the VAE GGUF is used; otherwise
   *   the sidecar is generated from the VAE GGUF into `coremlCache` (macOS 15
   *   or later) in the background.
   * - unset: nothing is generated; a prebuilt or already cached sidecar is
   *   still used.
   * - `false`: ggml only. A prebuilt sidecar is ignored, and nothing is
   *   generated or written to the cache.
   */
  coreml?: boolean
  /**
   * Where generated sidecars and warm-load hints are kept. Unset, the engine
   * reads `QVAC_COREML_CACHE_DIR`; with neither, nothing is generated and no
   * hints are kept. Ignored with `coreml: false`.
   */
  coremlCache?: string
}

/** The resolved keys the native side reads. */
export interface NativeCoremlOptions extends Omit<AudiogenCoremlOptions, 'coremlGenerate'> {
  coremlGenerate: AudiogenCoremlGenerate
  coremlCache?: string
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

/**
 * The keys of `AudiogenCoremlConfig` MiniMax rejects: all but
 * `coremlComputeUnits`, which MiniMax takes with its own values.
 */
export declare const ACESTEP_ONLY_COREML_KEYS: readonly (keyof AudiogenCoremlConfig)[]

/** The first ACE-Step-only Core ML key set in `config`, if any. */
export declare function firstAcestepOnlyCoremlKey(
  config: Partial<Record<keyof AudiogenCoremlConfig, unknown>>
): keyof AudiogenCoremlConfig | undefined

/**
 * Resolves the Core ML keys of an ACE-Step `config` (or `assessFit` request)
 * into the native options. Throws a `TypeError` naming the first invalid key,
 * including an unknown `coreml*` key.
 *
 * - `coreml: true` defaults `coremlGenerate` to `background`;
 *   `coremlUse: 'off'` contradicts it.
 * - Unset resolves `coremlGenerate: 'never'` and defaults `coremlWait` to
 *   `call`, so a prebuilt sidecar next to the VAE GGUF is still used.
 *   `coremlGenerate: 'background'` requires `coreml: true`.
 * - `false` resolves `coremlUse: 'off'` and `coremlGenerate: 'never'` only;
 *   `coremlUse` other than `off` and `coremlGenerate: 'background'`
 *   contradict it.
 *
 * `coremlComputeUnits` is typed as a string because a config may carry
 * MiniMax's values; anything but the ACE-Step values throws.
 */
export declare function resolveCoremlOptions(
  config: Omit<AudiogenCoremlConfig, 'coremlComputeUnits'> & { coremlComputeUnits?: string }
): NativeCoremlOptions

/**
 * One Core ML stage in a status or group result. Keys are the engine's own
 * (status schema 1), so they read the same as `--coreml-status` output.
 */
export interface AudiogenCoremlSlotStatus {
  stage: string
  function: string
  /**
   * e.g. `idle`, `absent`, `disabled`, `no_template`, `queued`,
   * `deferred(memory)`, `generating`, `compiling`, `loading`, `warming`,
   * `ready`, `failed`, `retired`, `unsupported(build)`.
   */
  state: string
  route: 'none' | 'prebuilt' | 'cached' | 'generated'
  /**
   * Why the stage runs on no Core ML route (`route: 'none'`), e.g.
   * `generate=never`, `use=off`, `memory` or `no_cache_dir`, or why its
   * template refused the GGUF (`no_template`). Absent otherwise.
   */
  reason?: string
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

import type { AudiogenCoremlComputeUnits, AudiogenCoremlConfig } from './coreml'

export type AudiogenFitEngine = 'acestep' | 'minimax'

/**
 * The `coreml*` keys of `AudiogenCoremlConfig` resolve as the load's config
 * does, so the projection charges the VAE decoder's Core ML route the load
 * would take. They are ACE-Step only: MiniMax rejects them, except
 * `coremlComputeUnits`, which it reads with its own values.
 */
export interface AudiogenFitRequest extends Omit<AudiogenCoremlConfig, 'coremlComputeUnits'> {
  /**
   * Engine that would run the load. Defaults to `acestep`. `minimax` is
   * projected on desktop builds; on Android and iOS it rejects.
   */
  engine?: AudiogenFitEngine
  /**
   * Directory holding the model GGUFs (the four ACE-Step stages, or the MiniMax
   * LM and synth pair); explicit paths win over it.
   */
  modelsDir?: string
  textEncoderPath?: string
  /** The ACE-Step or MiniMax LM GGUF. */
  lmPath?: string
  ditPath?: string
  vaePath?: string
  /** MiniMax synthesis GGUF; pairs with `lmPath`. */
  synthPath?: string

  /** ACE-Step primary backend name/device; empty/auto preserves native selection. */
  backend?: string
  /** ACE-Step LM backend, independent of the primary backend. */
  lmBackend?: string
  /** > 0 requests the GPU stack, with the fallbacks a real load applies. */
  gpuLayers?: number
  /**
   * MiniMax compute device, as `config.device` takes it. Without it, `gpuLayers`
   * > 0 projects `auto` (a GPU when one is usable) and anything else `cpu`.
   */
  device?: 'cpu' | 'gpu' | 'auto'
  /** MiniMax compiled conditioner. Core ML projection returns status unknown with no device rows. */
  coremlConditionerPath?: string
  /** MiniMax full Core ML profile. Projection returns status unknown with no device rows. */
  coremlProfileDir?: string
  /**
   * ACE-Step: the VAE decoder's compute units (`all`, `cpu_and_ane`,
   * `cpu_and_gpu`, `cpu_only`). MiniMax: the profile's (`CPU_ONLY`,
   * `CPU_AND_GPU`, `CPU_AND_NE`, `ALL`).
   */
  coremlComputeUnits?: AudiogenCoremlComputeUnits | 'CPU_ONLY' | 'CPU_AND_GPU' | 'CPU_AND_NE' | 'ALL'
  threads?: number
  backendsDir?: string

  /**
   * Longest single generation the projection must accommodate. MiniMax converts
   * it to 25 semantic frames per second, as `run()` does.
   */
  durationSeconds?: number
  /** MiniMax semantic-frame cap. Cannot be combined with `durationSeconds`. Defaults to 300. */
  maxFrames?: number
  /** MiniMax tokenized prompt length: caption, lyrics and template. Defaults to 1024. */
  promptTokens?: number
  textTokens?: number
  lyricTokens?: number
  /** 0 derives it from the text and lyric budgets. */
  lmPromptTokens?: number
  /** 0 derives it from the duration, as the pipeline does. */
  lmMaxNewTokens?: number
  lmCfgScale?: number
  /** 0 picks CFG or no CFG from the checkpoint. */
  guidanceScale?: number
  /** Projects the extra VAE-encoder phase a cover or reference request loads. */
  withSourceAudio?: boolean
  /** -1 mirrors the engine, 0 forces the staged projection, 1 all-resident. */
  keepStages?: number
  /** Free memory that must remain for the projection to count as fitting. Defaults to 256 MiB. */
  marginBytes?: number
}

/**
 * `unknown` is a load the fitter cannot size: MiniMax with Core ML stages, an
 * ACE-Step VAE with a prebuilt Core ML sidecar next to it, or a failed
 * measurement.
 */
export type AudiogenFitStatus = 'fits' | 'does-not-fit' | 'unknown'

export interface AudiogenFitDevice {
  /** The PCI bus ID when the backend reports one, the device name otherwise. */
  id: string
  name: string
  /** Memory the host owns: the host CPU, and a GPU that shares the host's memory. */
  unified: boolean
  /**
   * The load's peak on this device across the pipeline phases. MiniMax keeps
   * its stages resident, so its peak is the steady state of repeated runs.
   */
  usedBytes: number
  freeBytes: number
  totalBytes: number
}

export type AudiogenFitStats = Record<string, never>

/**
 * The ACE-Step VAE decoder's Core ML route. `status` and `devices` already
 * follow the route the load takes: they include the decoder's envelope when
 * it is generated, and are the ggml projection under memory-degrade.
 */
export interface AudiogenFitCoreml {
  /** `generate` when the load would build the decoder's sidecar; `none` otherwise. */
  route: 'generate' | 'none'
  /** The Core ML-inclusive verdict: the ggml projection plus the decoder's envelope. */
  fits: boolean
  /** The decoder's envelope (resident plus one transient, with its margin); 0 for `none`. */
  bytes: number
  /** The envelope was measured for the resolved compute units. */
  validated: boolean
  /**
   * `memory` when `coremlMemoryBudgetBytes` fits only the ggml projection,
   * so the load resolves `coremlUse: 'off'` (memory-degrade). Pass it back
   * as `coremlMemoryDegrade: true` to apply this fit's decision as is.
   */
  disabledReason?: 'memory'
  /** The ggml-only verdict. */
  ggmlOnlyFits: boolean
}

export interface AudiogenFitResult {
  status: AudiogenFitStatus
  /**
   * Each device the pipeline uses, then the host CPU, which holds the
   * CPU-placed stages, the mapped weights and the host-side buffers. One CPU
   * row for a load on the CPU. Empty when `unknown`.
   */
  devices: AudiogenFitDevice[]
  stats: AudiogenFitStats
  /** ACE-Step only, and absent when `unknown`. */
  coreml?: AudiogenFitCoreml
}

export function assessFit(request: AudiogenFitRequest): Promise<AudiogenFitResult>

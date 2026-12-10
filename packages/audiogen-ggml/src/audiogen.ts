import type { NativeCoremlOptions } from './lib/coreml'

/**
 * ACE-Step adds the VAE decoder's resolved Core ML keys (see lib/coreml.js);
 * `coremlComputeUnits` is either engine's.
 */
export interface AudioGenConfigurationParams
  extends Partial<Omit<NativeCoremlOptions, 'coremlComputeUnits'>> {
  engineType?: string
  modelDir?: string
  textEncModelPath?: string
  lmModelPath?: string
  synthModelPath?: string
  ditModelPath?: string
  vaeModelPath?: string
  inferenceSteps?: number
  shift?: number
  useGPU?: boolean
  /** MiniMax compute device ('cpu' | 'gpu' | 'auto'); overrides useGPU. */
  device?: string
  backend?: string
  lmBackend?: string
  dumpStagesDir?: string
  coremlConditionerPath?: string
  coremlProfileDir?: string
  coremlComputeUnits?: string
  nGpuLayers?: number
  threads?: number
  /**
   * Directory the native side scans, as given, for dlopen'd ggml backend
   * modules. Unset scans the addon's own, next to its native module.
   */
  backendsDir?: string
}

/** Stable string values serialized across the JS -> native addon boundary. */
export enum AudioEditOperationType {
  FlowEdit = 'flow-edit',
  Repaint = 'repaint'
}

export enum RepaintMode {
  Conservative = 'conservative',
  Balanced = 'balanced',
  Aggressive = 'aggressive'
}

export interface AudioEditOperationJobData {
  type: AudioEditOperationType
  sourceCaption?: string
  sourceLyrics?: string
  targetCaption?: string
  targetLyrics?: string
  caption?: string
  lyrics?: string
  nMin?: number
  nMax?: number
  nAvg?: number
  start?: number
  end?: number
  mode?: RepaintMode
  strength?: number
}

/** One generation job handed to the native `runJob`. */
export interface AudioGenJobData {
  type: string
  input: string
  lyrics?: string
  seed?: number
  vocalLanguage?: string
  bpm?: number
  keyscale?: string
  timesignature?: string
  augmentCaptionWithMetadata?: boolean
  duration?: number
  lmTemperature?: number
  lmTopP?: number
  lmTopK?: number
  lmCfgScale?: number
  lmPhase1?: boolean
  simpleMode?: boolean
  rewriteQuery?: boolean
  normalizeLoudness?: boolean
  generateLrc?: boolean
  computeQualityScore?: boolean
  dcwEnabled?: boolean
  dcwScaler?: number
  dcwHighScaler?: number
  audioCodes?: Int32Array
  referenceAudio?: Float32Array
  sourceAudio?: Float32Array
  taskType?: string
  track?: string
  guidanceScale?: number
  audioCoverStrength?: number
  coverNoiseStrength?: number
  maxFrames?: number
  inferenceSteps?: number
  shift?: number
  cfgScale?: number
  editOperations?: AudioEditOperationJobData[]
}

/** Native output event: (handle, event, data, error). */
export type AudioGenOutputCallback = (
  handle: unknown,
  event: unknown,
  data: unknown,
  error: unknown,
) => void

/** The C++ addon surface exposed through binding.js (require.addon()). */
export interface AudioGenBinding {
  createInstance(
    owner: AudioGenInterface,
    configuration: AudioGenConfigurationParams,
    outputCallback: AudioGenOutputCallback | null,
  ): object
  activate(handle: object | null): Promise<void>
  runJob(handle: object | null, data: AudioGenJobData): boolean | Promise<boolean>
  cancel(handle: object | null): Promise<void>
  destroyInstance(handle: object): Promise<void> | void
  /** ACE-Step VAE decoder Core ML status JSON; empty for MiniMax or before a load. */
  coremlStatus(handle: object | null): Promise<string>
  /** ACE-Step construction-group result JSON; empty for MiniMax or before a load. */
  coremlConstruction(handle: object | null): Promise<string>
}

/** An interface between the Bare addon in C++ and the JS runtime. */
export class AudioGenInterface {
  private readonly _binding: AudioGenBinding
  private _handle: object | null

  constructor (
    binding: AudioGenBinding,
    configuration: AudioGenConfigurationParams = {},
    outputCallback: AudioGenOutputCallback | null = null,
  ) {
    this._binding = binding
    this._handle = this._binding.createInstance(this, configuration, outputCallback)
  }

  async activate (): Promise<void> {
    return this._binding.activate(this._handle)
  }

  async runJob (data: AudioGenJobData): Promise<boolean> {
    return this._binding.runJob(this._handle, data)
  }

  async cancel (): Promise<void> {
    return this._binding.cancel(this._handle)
  }

  async coremlStatus (): Promise<string> {
    return this._binding.coremlStatus(this._handle)
  }

  async coremlConstruction (): Promise<string> {
    return this._binding.coremlConstruction(this._handle)
  }

  async destroyInstance (): Promise<void> {
    if (this._handle === null) return
    const handle = this._handle
    this._handle = null
    await this._binding.destroyInstance(handle)
  }
}

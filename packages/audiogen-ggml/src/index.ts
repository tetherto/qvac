// @qvac/audiogen-ggml
//
// Audio generation (music) addon for qvac, ggml backend. Text prompt in ->
// stereo audio out, powered by the ACE-Step engine in audiogen-cpp
// (text-encoder + LM + DiT + VAE), compiled natively per-platform and linked
// via vcpkg — same shape as @qvac/tts-ggml.
//
// The high-level `AudioGen` class implements the shared qvac addon contract:
// `load()` once, then `run()` returns a `@qvac/infer-base` `QvacResponse` that
// streams the engine's output (progress ticks + one interleaved-Int16 PCM
// chunk) and resolves with the run stats.

import {
  createJobHandler,
  exclusiveRunQueue,
  type JobHandler,
  type QvacResponse
} from '@qvac/infer-base'
// eslint-disable-next-line @typescript-eslint/no-require-imports -- @qvac/logging exposes a CommonJS export-assignment shape.
import QvacLogger = require('@qvac/logging')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- bare-os is a CommonJS module.
import os = require('bare-os')

import {
  AudioEditOperationType,
  AudioGenInterface,
  RepaintMode,
  type AudioGenBinding,
  type AudioGenConfigurationParams,
  type AudioGenJobData,
  type AudioGenOutputCallback
} from './audiogen'
import { resolveDitModelPath, type DitVariant } from './models'
import {
  encodePcm,
  type EncodeOptions,
  type EncodedAudio,
  type OutputFormat
} from './lib/audio-format'
import { ERR_CODES, QvacErrorAudioGen } from './error'
import {
  firstAcestepOnlyCoremlKey,
  resolveCoremlOptions,
  type AudiogenCoremlComputeUnits,
  type AudiogenCoremlConfig,
  type AudiogenCoremlGroupResult,
  type AudiogenCoremlStatus,
  type AudiogenVaeBackend,
  type NativeCoremlOptions
} from './lib/coreml'

export const ENGINE_ACESTEP = 'acestep'
export const ENGINE_MINIMAX = 'minimax'
const SUPPORTED_ENGINES: readonly string[] = [ENGINE_ACESTEP, ENGINE_MINIMAX]
export const MINIMAX_FRAMES_PER_SECOND = 25
export const MINIMAX_DEFAULT_MAX_FRAMES = 300
const MINIMAX_MIN_FRAMES = 1
const MAX_INFERENCE_STEPS = 1000
const INT32_MAX = 2147483647
const FLOAT32_MAX = 3.4028234663852886e38
const FLOAT32_MIN_POSITIVE = 1.401298464324817e-45

export type AudioGenEngine = typeof ENGINE_ACESTEP | typeof ENGINE_MINIMAX

/** MiniMax compute device, see `AudioGenRuntimeConfig.device`. */
export type AudiogenMinimaxDevice = 'cpu' | 'gpu' | 'auto'
const MINIMAX_DEVICES: readonly string[] = ['cpu', 'gpu', 'auto']

/** Allowed devices for Apple's full MiniMax Core ML runtime. */
export type AudiogenMinimaxCoreMLComputeUnits = 'CPU_ONLY' | 'CPU_AND_GPU' | 'CPU_AND_NE' | 'ALL'
const MINIMAX_COREML_COMPUTE_UNITS: readonly string[] = [
  'CPU_ONLY',
  'CPU_AND_GPU',
  'CPU_AND_NE',
  'ALL'
]

type RunExclusive = <T>(callback: () => Promise<T>) => Promise<T>

/** Model file paths for ACE-Step or MiniMax-Music3. */
export interface AudioGenFiles {
  /** Directory holding the four ACE-Step GGUFs (engine auto-classifies them). */
  modelDir?: string
  /** Explicit text-encoder GGUF path. */
  textEncModel?: string
  /** Explicit LM GGUF path. */
  lmModel?: string
  /** Explicit MiniMax synthesis GGUF path. */
  synthModel?: string
  /** Explicit DiT GGUF path (wins over `ditVariant`). */
  ditModel?: string
  /** Selects the DiT GGUF from `modelDir` when `ditModel` is not given. */
  ditVariant?: DitVariant
  /** Explicit VAE GGUF path. */
  vaeModel?: string
}

/**
 * Runtime knobs handed to the native engine. The `coreml*` keys of
 * `AudiogenCoremlConfig` are the ACE-Step VAE decoder's Core ML sidecar;
 * MiniMax rejects them, except `coremlComputeUnits`.
 */
export interface AudioGenRuntimeConfig extends Omit<AudiogenCoremlConfig, 'coremlComputeUnits'> {
  /** 0 = engine auto-picks per DiT architecture (turbo 8 / sft 50). */
  inferenceSteps?: number
  /** MiniMax flow classifier-free guidance scale; 0 uses the model default. */
  cfgScale?: number
  /** 0 = engine auto-picks per DiT architecture (turbo 3.0 / sft 1.0). */
  shift?: number
  /**
   * Run on a GPU backend (CUDA, Vulkan, Metal, ...) when one is usable; falls
   * back to CPU otherwise — `stats.backendDevice` reports the backend actually
   * in use. MiniMax puts the whole model pair on the device (~22 GB for f16).
   */
  useGPU?: boolean
  /**
   * MiniMax only, instead of `useGPU`: `'gpu'` requires a usable GPU and fails
   * `load()` otherwise, `'auto'` (what `useGPU: true` means) falls back to the
   * CPU, `'cpu'` never touches a GPU.
   */
  device?: AudiogenMinimaxDevice
  /** MiniMax only: compiled full Core ML profile directory on the inference host (macOS 15+). */
  coremlProfileDir?: string
  /**
   * ACE-Step: the VAE decoder's compute units (`all`, `cpu_and_ane`,
   * `cpu_and_gpu`, `cpu_only`; default the template's `all`). MiniMax: the
   * explicit Core ML device policy (`CPU_ONLY`, `CPU_AND_GPU`, `CPU_AND_NE`,
   * `ALL`); requires coremlProfileDir.
   */
  coremlComputeUnits?: AudiogenCoremlComputeUnits | AudiogenMinimaxCoreMLComputeUnits
  /** MiniMax only: compiled conditioner .mlmodelc; the remaining stages use device/useGPU. */
  coremlConditionerPath?: string
  /** ACE-Step primary backend name or device name; empty/auto preserves native selection. */
  backend?: string
  /** ACE-Step LM backend, selected independently from the primary backend. */
  lmBackend?: string
  /** ACE-Step diagnostics: existing directory receiving native intermediate tensor dumps. */
  dumpStagesDir?: string
  /** ACE-Step only: GPU layers to offload when `useGPU` is set (99 = all). */
  nGpuLayers?: number
  /** 0 = engine auto-picks. */
  threads?: number
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string
}

export interface AudioGenOptions {
  /** Music engine. Inferred as MiniMax when `synthModel` is present. */
  engine?: AudioGenEngine
  /** Local GGUF paths for the selected engine. */
  files?: AudioGenFiles
  /** Runtime knobs (steps, shift, GPU, threads). */
  config?: AudioGenRuntimeConfig
  /** Underlying logger; wrapped by a level-gated QvacLogger (defaults to off). */
  logger?: QvacLogger.LoggerInterface
}

export interface GenerateOptions {
  lyrics?: string
  seed?: number
  vocalLanguage?: string
  /** Beats per minute; 0/undefined lets the LM infer it. */
  bpm?: number
  /** Key + scale, e.g. "C minor". */
  keyscale?: string
  /** Time signature, e.g. "4/4". */
  timesignature?: string
  /** Append BPM/tempo, time signature and key to the internal conditioning caption. */
  augmentCaptionWithMetadata?: boolean
  /**
   * Target length in seconds. ACE-Step takes 0 to 600, where 0 lets the LM
   * decide; MiniMax converts it to 25 semantic frames per second.
   */
  duration?: number
  /** MiniMax semantic-frame cap. Cannot be combined with `duration`. */
  maxFrames?: number
  /**
   * Diffusion steps for this generation, 0..1000; omit to keep
   * `config.inferenceSteps`. 0 is the engine default: MiniMax 20 flow steps,
   * ACE-Step 8 on turbo DiTs and 50 on base/sft.
   */
  inferenceSteps?: number
  /** MiniMax flow classifier-free guidance scale for this generation. */
  cfgScale?: number
  /**
   * ACE-Step DiT timestep shift for this generation; omit to keep
   * `config.shift`. 0 is the engine default: 3.0 on turbo DiTs, 1.0 on
   * base/sft.
   */
  shift?: number
  /** LM sampling temperature (ACE-Step default: 0.85). */
  lmTemperature?: number
  /** LM nucleus-sampling probability (ACE-Step default: 0.9). */
  lmTopP?: number
  /** LM top-k cutoff; 0 disables top-k filtering. */
  lmTopK?: number
  /** Classifier-free guidance scale used by the LM. */
  lmCfgScale?: number
  /** Allow the LM to infer missing metadata before semantic-code generation. */
  lmPhase1?: boolean
  /**
   * Simple Mode: treat the caption as a short natural-language query and let
   * the LM compose the full request before synthesis — a detailed caption,
   * lyrics, and any metadata left unset (bpm, keyscale, timesignature,
   * vocalLanguage, and duration when 0). Options you set are kept. Requires
   * `text2music` with no `audioCodes`; leave `lyrics` unset for LM-written
   * vocals or pass `'[Instrumental]'` for an instrumental song.
   */
  simpleMode?: boolean
  /**
   * Query Rewriting: the LM FORMAT pass rewrites the caption into a detailed
   * musical description before synthesis, preserving the lyric content and
   * filling any metadata left unset. Unlike Simple Mode — which expands a bare
   * query and writes lyrics from scratch — this takes caption AND lyrics as
   * input, so real `lyrics` are required (`'[Instrumental]'` belongs to Simple
   * Mode) and the two options are mutually exclusive. Requires
   * `taskType: 'text2music'`; faithful rewriting needs the 1.7B LM.
   */
  rewriteQuery?: boolean
  /**
   * Percentile loudness normalization on the generated audio (default true):
   * the 99.999th-percentile sample scales to full scale and the tiny tail
   * above it clips, matching the reference loudness; the result is then
   * scaled to a 0.9 peak for int16 headroom. Set false for the raw engine
   * output at its own gain: samples the VAE leaves outside [-1, 1] saturate
   * at int16 full scale. Audio edits and lego stems are never normalized, so
   * a stem keeps its mix gain relative to the source.
   */
  normalizeLoudness?: boolean
  /**
   * Synchronized lyric timestamps: after synthesis, the engine aligns the
   * lyrics with the generated audio and delivers karaoke-style LRC text in
   * `stats.lrc` with an alignment confidence in `stats.lyricsScore`. Requires
   * lyrics to align: pass `lyrics` (or let Simple Mode write them) —
   * instrumental requests are rejected. Requires `taskType: 'text2music'`.
   */
  generateLrc?: boolean
  /**
   * Teacher-forced LM quality scoring of the generated audio codes against
   * the request: `stats.qualityScore` reports a weighted [0, 1] score
   * (caption/lyrics PMI plus metadata recall) at the cost of extra LM
   * forwards after code generation — made for ranking a batch of takes.
   * Requires the LM code path, so `taskType` must be `'text2music'`.
   */
  computeQualityScore?: boolean
  /** Apply official ACE-Step Haar DCW correction during DiT sampling (default: true). */
  dcwEnabled?: boolean
  /** DCW low-frequency correction strength (official default: 0.05). */
  dcwScaler?: number
  /** DCW high-frequency correction strength (official default: 0.02). */
  dcwHighScaler?: number
  /** Frozen ACE-Step semantic codes; when present, skips the LM stage. */
  audioCodes?: Int32Array
  /**
   * Optional timbre reference: interleaved stereo float PCM at 48 kHz.
   * Empty / omitted keeps the engine's canonical silence reference.
   */
  referenceAudio?: Float32Array
  /**
   * Source / cover audio (same layout as `referenceAudio`). Required when
   * `taskType` is `"cover"`, `"cover-nofsq"`, or `"lego"`.
   */
  sourceAudio?: Float32Array
  /**
   * Task discriminator. Supported today: `"text2music"` (default) |
   * `"cover-nofsq"` | `"lego"`. `"cover"` (FSQ roundtrip) is accepted but not
   * implemented in the engine yet. `"lego"` generates a new instrument layer
   * that follows `sourceAudio` and returns only that layer; it requires the
   * base DiT variant (turbo and sft are rejected by the engine).
   */
  taskType?: 'text2music' | 'cover' | 'cover-nofsq' | 'lego'
  /**
   * Lego target layer. Required when `taskType` is `"lego"`; one of
   * vocals|backing_vocals|drums|bass|guitar|keyboard|percussion|strings|
   * synth|fx|brass|woodwinds.
   */
  track?: string
  /**
   * DiT classifier-free guidance scale. 0 (default) resolves automatically:
   * 1.0 on turbo variants (CFG disabled), 7.0 on base/sft. Values > 1 run
   * CFG via APG and double the DiT cost per step.
   */
  guidanceScale?: number
  /**
   * Fraction of DiT steps that keep the source context (0..1). Default 1.0.
   * Below 1 the engine follows the source for that fraction of the run, then
   * finishes freely on a silence context.
   */
  audioCoverStrength?: number
  /**
   * Blend initial DiT noise toward clean source latents (0..1). 0 = pure noise;
   * 1 ≈ source latent. Default 0.
   */
  coverNoiseStrength?: number
}

/** PCM accepted by the source-driven editing API. */
export interface AudioEditSource {
  /**
   * Interleaved stereo PCM. Float32 samples must be finite and in `[-1, 1]`.
   * Int16 output chunks can be reused directly.
   */
  pcm: Float32Array | Int16Array
  sampleRate: number
  channels: number
}

export interface AudioEditPrompt {
  caption: string
  lyrics?: string
}

/** v1 Flow-Edit. Supported on turbo DiT only (`turbo-q4`, `turbo-q8`). */
export interface FlowEditOptions {
  /** Description of the unedited source audio. */
  from: AudioEditPrompt
  /** Description of the desired audio. */
  to: AudioEditPrompt
  /** Start of the flow-edit diffusion window, in [0, 1]. */
  nMin?: number
  /** End of the flow-edit diffusion window, in [0, 1]. */
  nMax?: number
  /** Number of forward-noise samples averaged per active step. */
  nAvg?: number
}

export interface RepaintOptions extends AudioEditPrompt {
  /**
   * Repaint region start in seconds. Must lie inside the source duration and
   * leave at least one latent frame (`1/25` s) before `end`.
   */
  start: number
  /**
   * Repaint region end in seconds. Omit to repaint through the source end.
   * Must not exceed the source duration.
   */
  end?: number
  mode?: RepaintMode
  /** Balanced-mode preservation strength in [0, 1]. */
  strength?: number
}

export interface AudioEditRunOptions {
  /** Seeds the first operation; each following operation uses seed + its index. */
  seed?: number
  /**
   * Optional timbre reference for every operation: interleaved stereo float
   * PCM at 48 kHz, the same layout `GenerateOptions.referenceAudio` uses.
   */
  referenceAudio?: Float32Array
  /** Vocal language hint for the edit prompts; the engine defaults to `'unknown'`. */
  vocalLanguage?: string
  /** Beats per minute for the edit prompts; 0/undefined leaves it unset. */
  bpm?: number
  /** Key + scale for the edit prompts, e.g. "C minor". */
  keyscale?: string
  /** Time signature for the edit prompts, e.g. "4/4". */
  timesignature?: string
  /** Append BPM, time signature and key to each operation's conditioning caption. */
  augmentCaptionWithMetadata?: boolean
  /** Repaint only: apply the Haar DCW sampler correction (default: true). */
  dcwEnabled?: boolean
  /** Repaint only: DCW low-frequency correction strength (default: 0.05). */
  dcwScaler?: number
  /** Repaint only: DCW high-frequency correction strength (default: 0.02). */
  dcwHighScaler?: number
  /** DiT steps for every operation, 0..1000; omit to keep `config.inferenceSteps`. */
  inferenceSteps?: number
  /** DiT timestep shift for every operation; omit to keep `config.shift`. */
  shift?: number
}

interface NativeFlowEditOperation {
  type: AudioEditOperationType.FlowEdit
  sourceCaption: string
  sourceLyrics: string
  targetCaption: string
  targetLyrics: string
  nMin: number
  nMax: number
  nAvg: number
}

interface NativeRepaintOperation {
  type: AudioEditOperationType.Repaint
  caption: string
  lyrics: string
  start: number
  end: number
  mode: RepaintMode
  strength: number
}

export type AudioEditOperationData = NativeFlowEditOperation | NativeRepaintOperation

/** A per-step progress tick from the selected engine. */
export interface AudiogenProgress {
  stage: string
  step: number
  total: number
}

/**
 * The request an ACE-Step run actually rendered, after the LM filled in what
 * the caller left unset (Phase 1, Simple Mode, Query Rewriting). An edit run
 * reports its base seed and the prompt metadata it was given; its caption is
 * empty (each operation carries its own) and `codeFrames` is 0. MiniMax runs
 * report none.
 */
export interface AudiogenGenerationMetadata {
  /**
   * The caption the run used: the LM-composed one under Simple Mode or Query
   * Rewriting. With `augmentCaptionWithMetadata` set it is always the caller's
   * own caption (before the metadata suffix), even under those modes.
   */
  caption: string
  /** The lyrics the run used (LM-written under Simple Mode). */
  lyrics: string
  /** Beats per minute; 0 when unresolved. */
  bpm: number
  keyscale: string
  /** Beats per bar, the time-signature numerator (4 for "4/4"); 0 when unresolved. */
  beatsPerBar: number
  vocalLanguage: string
  /** The seed the run used: the engine-drawn one when no `seed` was passed. */
  seed: number
  /**
   * 5 Hz semantic code frames the DiT was conditioned on; 0 when the LM and
   * detokenizer are skipped (cover-nofsq, lego, edits).
   */
  codeFrames: number
  /** Per-condition breakdown of `stats.qualityScore`; present only with `computeQualityScore`. */
  qualityReport?: string
}

/** One interleaved-Int16 PCM chunk emitted by the engine. */
export interface AudiogenPcmChunk {
  outputArray: Int16Array
  sampleRate: number
  channels: number
  /** LRC-formatted lyric timestamps; present only when the run set `generateLrc`. */
  lrc?: string
  /** What an ACE-Step run rendered; absent for MiniMax. */
  metadata?: AudiogenGenerationMetadata
}

/** A progress tick delivered through the run's output stream. */
export interface AudiogenProgressChunk {
  progress: AudiogenProgress
}

/**
 * The LM's description of an audio clip, delivered by `understand()` — once
 * through the response stream and again in the terminal stats. `audioCodes`
 * are the recovered FSQ codes, reusable as a generation's `audioCodes` input.
 */
export interface AudiogenUnderstandResult {
  caption: string
  bpm: number
  /** LM estimate in seconds; the codes fix the true length. */
  duration: number
  keyscale: string
  timesignature: string
  vocalLanguage: string
  audioCodes: Int32Array
  /** The seed the LM decode used: the engine-drawn one when no `seed` was passed. */
  seed: number
}

/** The understand result delivered through the response's output stream. */
export interface AudiogenUnderstandChunk {
  understand: AudiogenUnderstandResult
}

/** Items streamed by the `QvacResponse` returned from `run()`. */
export type AudiogenOutputChunk = AudiogenPcmChunk | AudiogenProgressChunk | AudiogenUnderstandChunk

/**
 * Terminal run stats, resolved by `QvacResponse.await()`. These mirror exactly
 * what the native model emits — `totalTimeMs`,
 * `realTimeFactor`, `audioDurationMs` and the resolved backend. Sample rate and
 * channel count are NOT here: they ride on each PCM chunk instead (see
 * `AudiogenPcmChunk`).
 *
 * `backendDevice` / `backendId` describe the backend the engine actually ran
 * on, not the one requested, so a `useGPU: true` run that fell back to the CPU
 * is detectable. Codes match @qvac/tts-ggml.
 */
export interface AudiogenStats {
  audioDurationMs?: number
  totalTimeMs?: number
  realTimeFactor?: number
  /** 0 = CPU, 1 = GPU. */
  backendDevice?: number
  /** 0 = CPU, 1 = Metal, 2 = CUDA, 3 = Vulkan, 4 = OpenCL, 99 = other. */
  backendId?: number
  /** 0 = none, 1 = not requested, 2 = no devices, 3 = init failed. */
  gpuFallbackReason?: number
  /**
   * MiniMax only: semantic frames the AR stage emitted (25 per second). Below
   * the frame cap when the song ended at the model's end-of-sequence.
   */
  emittedFrames?: number
  /** MiniMax only: engine time in the autoregressive semantic stage. */
  arMs?: number
  /** MiniMax only: engine time building the flow conditioning. */
  conditionMs?: number
  /** MiniMax only: engine time in the flow-matching DiT. */
  flowMs?: number
  /** MiniMax only: engine time in the vocoder. */
  vocoderMs?: number
  /**
   * Lyric-to-audio alignment confidence in [0, 1]. Present only when the run
   * set `generateLrc`; the LRC text itself rides on the PCM chunk (`lrc`) and
   * is repeated here for convenience.
   */
  lyricsScore?: number
  /** LRC-formatted lyric timestamps; present only when the run set `generateLrc`. */
  lrc?: string
  /**
   * Weighted quality of the generated codes against the request, in [0, 1]
   * (caption/lyrics PMI plus metadata recall). Present only when the run set
   * `computeQualityScore`; made for ranking a batch of takes.
   */
  qualityScore?: number
  /**
   * The LM's description of the analysed clip. Present only on stats resolved
   * by an `understand()` response; also streamed as an output item.
   */
  understand?: AudiogenUnderstandResult
  /**
   * What an ACE-Step run rendered, repeated from the PCM chunk
   * (`AudiogenPcmChunk.metadata`). Absent for `understand()` and MiniMax.
   */
  metadata?: AudiogenGenerationMetadata
  /**
   * ACE-Step: what the run's VAE decode ran on: `ggml`, a Core ML label
   * (`coreml-all`, `coreml-ane`, `coreml-gpu`, `coreml-cpu`), or `mixed` when
   * the decodes of an edit plan differed. Absent for `understand()` and
   * MiniMax.
   */
  vaeBackend?: AudiogenVaeBackend
  /**
   * ACE-Step: true when a decode ran on ggml only because the Core ML
   * sidecar was not ready yet (still generating, compiling or loading).
   */
  coremlPending?: boolean
}

/** Options accepted by `understand()`. */
export interface UnderstandOptions {
  /** RNG seed for the LM decode; omit for a random seed. */
  seed?: number
  /** Language hint (e.g. `'es'`): forced into the result instead of the LM's guess. */
  vocalLanguage?: string
  /** LM sampling temperature (default 0.85). */
  lmTemperature?: number
  /** LM nucleus sampling p (default 0.9). */
  lmTopP?: number
  /** LM top-k (default 0 = disabled). */
  lmTopK?: number
}

/** Name of a backend `AudiogenStats.backendId` can resolve to. */
export type AudiogenBackendName =
  'cpu' | 'metal' | 'cuda' | 'vulkan' | 'opencl' | 'webgpu' | 'other'

/** `AudiogenStats.backendId` codes, named. Codes match @qvac/tts-ggml. */
export const AUDIOGEN_BACKEND_NAMES: Readonly<Record<number, AudiogenBackendName>> = {
  0: 'cpu',
  1: 'metal',
  2: 'cuda',
  3: 'vulkan',
  4: 'opencl',
  5: 'webgpu',
  99: 'other'
}

/** `undefined` for an unset or unrecognised id, never a guessed name. */
export function audiogenBackendName(
  backendId: number | undefined
): AudiogenBackendName | undefined {
  if (backendId === undefined) return undefined
  return AUDIOGEN_BACKEND_NAMES[backendId]
}

/** Why a GPU-requested run resolved to the CPU. */
export type AudiogenGpuFallbackReason = 'none' | 'not-requested' | 'no-devices' | 'init-failed'

/**
 * `AudiogenStats.gpuFallbackReason` codes, named. Codes match
 * `tts_cpp::GpuFallbackReason` in the engine.
 */
export const AUDIOGEN_GPU_FALLBACK_REASONS: Readonly<Record<number, AudiogenGpuFallbackReason>> = {
  0: 'none',
  1: 'not-requested',
  2: 'no-devices',
  3: 'init-failed'
}

/** `undefined` for an unset or unrecognised code, never a guessed reason. */
export function audiogenGpuFallbackReason(
  code: number | undefined
): AudiogenGpuFallbackReason | undefined {
  if (code === undefined) return undefined
  return AUDIOGEN_GPU_FALLBACK_REASONS[code]
}

/** Raw shape of the native output-callback payload. */
interface NativeAudiogenData {
  outputArray?: Int16Array
  // sampleRate/channels are attached to the PCM chunk, not the stats frame.
  sampleRate?: number
  channels?: number
  audioDurationMs?: number
  totalTimeMs?: number
  realTimeFactor?: number
  backendDevice?: number
  backendId?: number
  gpuFallbackReason?: number
  emittedFrames?: number
  arMs?: number
  conditionMs?: number
  flowMs?: number
  vocoderMs?: number
  lyricsScore?: number
  lrc?: string
  metadata?: AudiogenGenerationMetadata
  vaeBackend?: string
  coremlPending?: boolean
  qualityScore?: number
  progressStage?: string
  progressStep?: number
  progressTotal?: number
  // Understand payload: audioCodes marks the frame; the rest describe the clip.
  audioCodes?: Int32Array
  caption?: string
  bpm?: number
  duration?: number
  keyscale?: string
  timesignature?: string
  vocalLanguage?: string
  seed?: number
}

function asNativeData(data: unknown): NativeAudiogenData | null {
  if (typeof data !== 'object' || data === null) return null
  // `object` is assignable to NativeAudiogenData (every field is optional); the
  // per-field `typeof` guards below do the real runtime narrowing.
  return data
}

// The native config parser `static_cast<int>`s these numbers, and casting
// NaN/Infinity to an integer is undefined behavior. Reject non-finite (and
// non-integer, where required) values on the JS side with a clear error before
// they ever reach C++.
function requireFiniteNumber(value: number, name: string, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidInput(`${name} must be a finite number, got ${value}`)
  }
  if (integer && !Number.isInteger(value)) {
    throw invalidInput(`${name} must be an integer, got ${value}`)
  }
  return value
}

function optionalFiniteNumber(
  value: number | undefined,
  name: string,
  integer = false
): number | undefined {
  return value === undefined ? undefined : requireFiniteNumber(value, name, integer)
}

function requireSafeInteger(value: number, name: string): number {
  requireFiniteNumber(value, name, true)
  if (!Number.isSafeInteger(value)) {
    throw invalidInput(`${name} must be a safe integer, got ${value}`)
  }
  return value
}

function optionalFloat32(value: number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined
  requireFiniteNumber(value, name)
  if (Math.abs(value) > FLOAT32_MAX) {
    throw invalidInput(`${name} must be within the float32 range, got ${value}`)
  }
  return value
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') {
    throw invalidInput(`${name} must be a boolean`)
  }
  return value
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value !== undefined && typeof value !== 'string') {
    throw invalidInput(`${name} must be a string`)
  }
  return value
}

function requireInferenceSteps(value: number, name = 'inferenceSteps'): number {
  const steps = requireSafeInteger(value, name)
  if (steps < 0 || steps > MAX_INFERENCE_STEPS) {
    throw invalidInput(`${name} must be between 0 and ${MAX_INFERENCE_STEPS}`)
  }
  return steps
}

// ACE-Step DiT timestep shift; 0 = auto (turbo 3.0, base/sft 1.0). A positive
// value that rounds to a float32 zero would silently select auto instead.
function requireAcestepShift(value: number, name = 'shift'): number {
  const shift = requireFiniteNumber(value, name)
  if (shift < 0 || shift > FLOAT32_MAX || (shift > 0 && shift < FLOAT32_MIN_POSITIVE)) {
    throw invalidInput(`${name} must be 0 or a positive float32 value`)
  }
  return shift
}

function requireNonNegativeInt32(value: number, name: string): number {
  const integer = requireSafeInteger(value, name)
  if (integer < 0 || integer > INT32_MAX) {
    throw invalidInput(`${name} must be between 0 and ${INT32_MAX}`)
  }
  return integer
}

function requireMinimaxCfgScale(value: number): number {
  const scale = requireFiniteNumber(value, 'cfgScale')
  if (scale < 0 || scale > FLOAT32_MAX || (scale > 0 && scale < FLOAT32_MIN_POSITIVE)) {
    throw invalidInput('cfgScale must be 0 or a positive float32 value')
  }
  return scale
}

const GENERATE_TASK_TYPES = new Set(['text2music', 'cover', 'cover-nofsq', 'lego'])
const LEGO_TRACKS = new Set([
  'vocals',
  'backing_vocals',
  'drums',
  'bass',
  'guitar',
  'keyboard',
  'percussion',
  'strings',
  'synth',
  'fx',
  'brass',
  'woodwinds'
])
const AUDIO_LATENT_RATE = 25
const LATENT_FRAME_SECONDS = 1 / AUDIO_LATENT_RATE
const REPAINT_RANGE_EPSILON_SECONDS = 1e-5
const FLOW_EDIT_TURBO_VARIANTS = 'turbo-q4, turbo-q8'

function optionalTaskType(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !GENERATE_TASK_TYPES.has(value)) {
    throw invalidInput('taskType must be one of text2music|cover|cover-nofsq|lego')
  }
  return value
}

function requireFinitePcm(value: Float32Array, name: string): void {
  for (const sample of value) {
    if (!Number.isFinite(sample)) {
      throw invalidInput(`${name} must contain only finite samples`)
    }
  }
}

function requireNormalizedPcm(value: Float32Array, name: string): void {
  for (const sample of value) {
    if (!Number.isFinite(sample) || sample < -1 || sample > 1) {
      throw invalidInput(`${name} must contain finite samples in [-1, 1]`)
    }
  }
}

function int16ToNormalizedFloat32(pcm: Int16Array): Float32Array {
  const converted = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; ++i) {
    const sample = pcm[i]
    converted[i] = sample < 0 ? sample / 32768 : sample / 32767
  }
  return converted
}

function isSftDit(ditVariant: DitVariant | undefined, ditModelPath: string | undefined): boolean {
  if (ditVariant === 'sft') return true
  if (ditModelPath === undefined) return false
  const file = ditModelPath.split(/[/\\]/).pop() ?? ''
  return /(?:^|[^a-z])sft(?:[^a-z]|$)/i.test(file.replace(/\.gguf$/i, ''))
}

function sourceDurationSeconds(source: AudioEditSource): number {
  return source.pcm.length / source.channels / source.sampleRate
}

function requireRepaintRange(source: AudioEditSource, start: number, end: number): void {
  const duration = sourceDurationSeconds(source)
  const resolvedEnd = end === -1 ? duration : end
  if (start > duration + REPAINT_RANGE_EPSILON_SECONDS) {
    throw invalidInput('repaint.start must be within the source duration')
  }
  if (end !== -1 && end > duration + REPAINT_RANGE_EPSILON_SECONDS) {
    throw invalidInput('repaint.end must be within the source duration')
  }
  if (resolvedEnd - start < LATENT_FRAME_SECONDS - REPAINT_RANGE_EPSILON_SECONDS) {
    throw invalidInput('repaint range must span at least one latent frame')
  }
}

function optionalStereoPcm(
  value: Float32Array | undefined,
  name: string
): Float32Array | undefined {
  if (value === undefined) return undefined
  if (!(value instanceof Float32Array)) {
    throw invalidInput(`${name} must be a Float32Array`)
  }
  if ((value.length & 1) !== 0) {
    throw invalidInput(`${name} must be interleaved stereo`)
  }
  requireFinitePcm(value, name)
  return value
}

function requireEditSource(source: AudioEditSource): Float32Array {
  if (typeof source !== 'object' || source === null) {
    throw invalidInput('edit source must be an audio source object')
  }
  if (source.sampleRate !== 48000) {
    throw invalidInput(`edit source sampleRate must be 48000, got ${source.sampleRate}`)
  }
  if (source.channels !== 2) {
    throw invalidInput(`edit source channels must be 2, got ${source.channels}`)
  }
  if (!(source.pcm instanceof Float32Array) && !(source.pcm instanceof Int16Array)) {
    throw invalidInput('edit source pcm must be a Float32Array or Int16Array')
  }
  if (source.pcm.length === 0) {
    throw invalidInput('edit source pcm must not be empty')
  }
  if ((source.pcm.length & 1) !== 0) {
    throw invalidInput('edit source pcm must be interleaved stereo')
  }
  if (source.pcm instanceof Float32Array) {
    requireNormalizedPcm(source.pcm, 'edit source pcm')
    return source.pcm
  }
  return int16ToNormalizedFloat32(source.pcm)
}

function requirePrompt(prompt: AudioEditPrompt, name: string): AudioEditPrompt {
  if (typeof prompt !== 'object' || prompt === null) {
    throw invalidInput(`${name} must be an object`)
  }
  if (typeof prompt.caption !== 'string' || prompt.caption.trim().length === 0) {
    throw invalidInput(`${name}.caption must be a non-empty string`)
  }
  if (prompt.lyrics !== undefined && typeof prompt.lyrics !== 'string') {
    throw invalidInput(`${name}.lyrics must be a string`)
  }
  return prompt
}

function isCoverTask(taskType: string | undefined): boolean {
  return taskType === 'cover' || taskType === 'cover-nofsq'
}

function taskRequiresSourceAudio(taskType: string | undefined): boolean {
  return isCoverTask(taskType) || taskType === 'lego'
}

function invalidInput(message: string): QvacErrorAudioGen {
  return new QvacErrorAudioGen({ code: ERR_CODES.INVALID_INPUT, adds: message })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const ACESTEP_FILE_KEYS: Array<keyof AudioGenFiles> = [
  'textEncModel',
  'ditModel',
  'ditVariant',
  'vaeModel'
]

const ACESTEP_GENERATE_KEYS: Array<keyof GenerateOptions> = [
  'vocalLanguage',
  'bpm',
  'keyscale',
  'timesignature',
  'augmentCaptionWithMetadata',
  'lmTemperature',
  'lmTopP',
  'lmTopK',
  'lmCfgScale',
  'lmPhase1',
  'dcwEnabled',
  'dcwScaler',
  'dcwHighScaler',
  'audioCodes',
  'referenceAudio',
  'sourceAudio',
  'taskType',
  'track',
  'guidanceScale',
  'audioCoverStrength',
  'coverNoiseStrength',
  'generateLrc',
  'computeQualityScore',
  'rewriteQuery',
  'shift'
]

function hasAnyFile(files: AudioGenFiles, keys: Array<keyof AudioGenFiles>): boolean {
  return keys.some((key) => files[key] !== undefined)
}

function quoteEngine(engine: string): string {
  return `'${engine}'`
}

function supportedEnginesMessage(): string {
  return SUPPORTED_ENGINES.map(quoteEngine).join(' or ')
}

function validateEngineType(engine: string | undefined): void {
  if (engine !== undefined && !SUPPORTED_ENGINES.includes(engine)) {
    throw invalidInput(`engine must be ${supportedEnginesMessage()}`)
  }
}

export function detectEngineType(
  files: AudioGenFiles = {},
  explicitEngine?: AudioGenEngine
): AudioGenEngine {
  validateEngineType(explicitEngine)
  if (explicitEngine !== undefined) return explicitEngine
  if (files.synthModel !== undefined) return ENGINE_MINIMAX
  return ENGINE_ACESTEP
}

function validateMinimaxFiles(files: AudioGenFiles): void {
  if (hasAnyFile(files, ACESTEP_FILE_KEYS)) {
    throw invalidInput('MiniMax does not accept ACE-Step text encoder, DiT, or VAE files')
  }
  const hasDirectory = typeof files.modelDir === 'string' && files.modelDir.length > 0
  const hasPair =
    typeof files.lmModel === 'string' &&
    files.lmModel.length > 0 &&
    typeof files.synthModel === 'string' &&
    files.synthModel.length > 0
  if (!hasDirectory && !hasPair) {
    throw invalidInput('MiniMax requires modelDir or both lmModel and synthModel')
  }
}

function validateAcestepOptions(files: AudioGenFiles, config: AudioGenRuntimeConfig): void {
  if (files.synthModel !== undefined) {
    throw invalidInput('ACE-Step does not accept synthModel')
  }
  if (config.cfgScale !== undefined) {
    throw invalidInput('ACE-Step does not accept cfgScale')
  }
  if (config.device !== undefined) {
    throw invalidInput('ACE-Step does not accept device (use useGPU and nGpuLayers)')
  }
  validateRuntimeStrings(config)
  if (config.coremlConditionerPath !== undefined || config.coremlProfileDir !== undefined) {
    throw invalidInput('coremlConditionerPath and coremlProfileDir are MiniMax-only options')
  }
}

/** The VAE decoder's native Core ML options; see `resolveCoremlOptions`. */
function resolveAcestepCoreml(config: AudioGenRuntimeConfig): NativeCoremlOptions {
  try {
    return resolveCoremlOptions(config)
  } catch (error) {
    throw invalidInput(errorMessage(error))
  }
}

function validateRuntimeStrings(config: AudioGenRuntimeConfig): void {
  for (const key of ['backend', 'lmBackend', 'dumpStagesDir', 'coremlConditionerPath'] as const) {
    const value = config[key]
    if (value !== undefined && (typeof value !== 'string' || value.includes('\0'))) {
      throw invalidInput(`${key} must be a string without NUL characters`)
    }
  }
}

function validateMinimaxCoreMLConfig(config: AudioGenRuntimeConfig): void {
  if (config.coremlProfileDir === undefined && config.coremlComputeUnits === undefined) return
  if (
    typeof config.coremlProfileDir !== 'string' ||
    config.coremlProfileDir.length === 0 ||
    config.coremlProfileDir.includes('\0') ||
    typeof config.coremlComputeUnits !== 'string' ||
    !MINIMAX_COREML_COMPUTE_UNITS.includes(config.coremlComputeUnits)
  ) {
    throw invalidInput(
      'MiniMax Core ML requires coremlProfileDir and coremlComputeUnits (CPU_ONLY, CPU_AND_GPU, CPU_AND_NE or ALL)'
    )
  }
  if (os.platform() !== 'darwin') {
    throw invalidInput('MiniMax Core ML requires macOS 15 or later')
  }
}

function validateMinimaxConfig(config: AudioGenRuntimeConfig): void {
  validateRuntimeStrings(config)
  const acestepKey = firstAcestepOnlyCoremlKey(config)
  if (acestepKey !== undefined) {
    throw invalidInput(
      `${acestepKey} is an ACE-Step option (MiniMax takes coremlProfileDir, coremlComputeUnits and coremlConditionerPath)`
    )
  }
  if (
    config.backend !== undefined ||
    config.lmBackend !== undefined ||
    config.dumpStagesDir !== undefined
  ) {
    throw invalidInput('MiniMax does not accept backend, lmBackend or dumpStagesDir')
  }
  validateMinimaxCoreMLConfig(config)
  if (config.useGPU !== undefined && typeof config.useGPU !== 'boolean') {
    throw invalidInput('useGPU must be a boolean')
  }
  if (config.shift !== undefined || config.nGpuLayers !== undefined) {
    throw invalidInput('MiniMax does not accept shift or nGpuLayers')
  }
  if (config.device !== undefined) {
    if (typeof config.device !== 'string' || !MINIMAX_DEVICES.includes(config.device)) {
      throw invalidInput("device must be 'cpu', 'gpu' or 'auto'")
    }
    if (config.useGPU !== undefined) {
      throw invalidInput('MiniMax accepts either useGPU or device, not both')
    }
  }
}

function assertNoAcestepGenerateOptions(options: GenerateOptions): void {
  for (const key of ACESTEP_GENERATE_KEYS) {
    if (options[key] !== undefined) {
      throw invalidInput(`MiniMax does not accept ${key}`)
    }
  }
}

function assertNoMinimaxGenerateOptions(options: GenerateOptions): void {
  if (options.maxFrames !== undefined || options.cfgScale !== undefined) {
    throw invalidInput('ACE-Step does not accept maxFrames or cfgScale per run')
  }
}

function resolveMinimaxMaxFrames(options: GenerateOptions): number {
  if (options.maxFrames !== undefined && options.duration !== undefined) {
    throw invalidInput('MiniMax accepts either maxFrames or duration, not both')
  }
  if (options.maxFrames !== undefined) {
    const frames = requireSafeInteger(options.maxFrames, 'maxFrames')
    if (frames < MINIMAX_MIN_FRAMES) throw invalidInput('maxFrames must be at least 1')
    return frames
  }
  if (options.duration !== undefined) {
    const duration = requireFiniteNumber(options.duration, 'duration')
    if (duration <= 0) throw invalidInput('duration must be greater than 0')
    const frames = Math.max(MINIMAX_MIN_FRAMES, Math.round(duration * MINIMAX_FRAMES_PER_SECOND))
    return requireSafeInteger(frames, 'duration-derived maxFrames')
  }
  return MINIMAX_DEFAULT_MAX_FRAMES
}

function isMobilePlatform(): boolean {
  const platform = os.platform()
  return platform === 'android' || platform === 'ios'
}

/** The ACE-Step options `run()` and `edit().run()` share. */
type AcestepSharedOptions = Pick<
  GenerateOptions,
  | 'seed'
  | 'vocalLanguage'
  | 'bpm'
  | 'keyscale'
  | 'timesignature'
  | 'augmentCaptionWithMetadata'
  | 'dcwEnabled'
  | 'dcwScaler'
  | 'dcwHighScaler'
  | 'inferenceSteps'
  | 'shift'
>

/** One validation for the options both paths hand the engine; `prefix` names the path. */
function requireAcestepSharedOptions(
  options: AcestepSharedOptions,
  prefix = ''
): AcestepSharedOptions {
  const key = (name: string): string => `${prefix}${name}`
  return {
    seed: options.seed === undefined ? undefined : requireSafeInteger(options.seed, key('seed')),
    vocalLanguage: optionalString(options.vocalLanguage, key('vocalLanguage')),
    bpm: options.bpm === undefined ? undefined : requireNonNegativeInt32(options.bpm, key('bpm')),
    keyscale: optionalString(options.keyscale, key('keyscale')),
    timesignature: optionalString(options.timesignature, key('timesignature')),
    augmentCaptionWithMetadata: optionalBoolean(
      options.augmentCaptionWithMetadata,
      key('augmentCaptionWithMetadata')
    ),
    dcwEnabled: optionalBoolean(options.dcwEnabled, key('dcwEnabled')),
    dcwScaler: optionalFloat32(options.dcwScaler, key('dcwScaler')),
    dcwHighScaler: optionalFloat32(options.dcwHighScaler, key('dcwHighScaler')),
    inferenceSteps:
      options.inferenceSteps === undefined
        ? undefined
        : requireInferenceSteps(options.inferenceSteps, key('inferenceSteps')),
    shift:
      options.shift === undefined ? undefined : requireAcestepShift(options.shift, key('shift'))
  }
}

function requireEditRunOptions(options: AudioEditRunOptions): AudioEditRunOptions {
  return {
    ...requireAcestepSharedOptions(options, 'edit.'),
    referenceAudio: optionalStereoPcm(options.referenceAudio, 'edit.referenceAudio')
  }
}

type EditRunner = (
  source: AudioEditSource,
  operations: readonly AudioEditOperationData[],
  options: AudioEditRunOptions
) => Promise<QvacResponse<AudiogenOutputChunk>>

/**
 * Fluent, ordered edit pipeline. Every call appends one operation; operations
 * may be repeated in any order before the session is submitted with `run()`.
 */
export class AudioEditSession {
  private readonly _operations: AudioEditOperationData[] = []
  private _started = false

  constructor(
    private readonly _source: AudioEditSource,
    private readonly _runner: EditRunner,
    private readonly _allowFlowEdit: boolean
  ) {}

  /** Append a Flow-Edit operation. v1 supports turbo DiT only. */
  flowEdit(options: FlowEditOptions): this {
    if (this._started) throw invalidInput('cannot modify an edit session after run()')
    if (!this._allowFlowEdit) {
      throw invalidInput(
        `flowEdit is supported on turbo DiT variants only (${FLOW_EDIT_TURBO_VARIANTS})`
      )
    }
    if (typeof options !== 'object' || options === null) {
      throw invalidInput('flowEdit options must be an object')
    }
    const from = requirePrompt(options.from, 'flowEdit.from')
    const to = requirePrompt(options.to, 'flowEdit.to')
    const nMin = requireFiniteNumber(options.nMin ?? 0, 'flowEdit.nMin')
    const nMax = requireFiniteNumber(options.nMax ?? 1, 'flowEdit.nMax')
    const nAvg = requireFiniteNumber(options.nAvg ?? 1, 'flowEdit.nAvg', true)
    if (nMin < 0 || nMax > 1 || nMin > nMax) {
      throw invalidInput('flowEdit requires 0 <= nMin <= nMax <= 1')
    }
    if (nAvg < 1) throw invalidInput('flowEdit.nAvg must be at least 1')
    this._operations.push({
      type: AudioEditOperationType.FlowEdit,
      sourceCaption: from.caption,
      sourceLyrics: from.lyrics ?? '[Instrumental]',
      targetCaption: to.caption,
      targetLyrics: to.lyrics ?? '[Instrumental]',
      nMin,
      nMax,
      nAvg
    })
    return this
  }

  /** Alias for `flowEdit()` so `.edit().repaint().edit()` reads naturally. */
  edit(options: FlowEditOptions): this {
    return this.flowEdit(options)
  }

  /** Append a timeline Repaint operation. */
  repaint(options: RepaintOptions): this {
    if (this._started) throw invalidInput('cannot modify an edit session after run()')
    const prompt = requirePrompt(options, 'repaint')
    const start = requireFiniteNumber(options.start, 'repaint.start')
    const end = optionalFiniteNumber(options.end, 'repaint.end') ?? -1
    const mode = options.mode ?? RepaintMode.Balanced
    const strength = requireFiniteNumber(options.strength ?? 0.5, 'repaint.strength')
    if (start < 0) throw invalidInput('repaint.start must be non-negative')
    if (end !== -1 && end <= start) {
      throw invalidInput('repaint.end must be greater than repaint.start')
    }
    requireRepaintRange(this._source, start, end)
    if (!Object.values(RepaintMode).includes(mode)) {
      throw invalidInput('repaint.mode must be conservative|balanced|aggressive')
    }
    if (strength < 0 || strength > 1) {
      throw invalidInput('repaint.strength must be between 0 and 1')
    }
    this._operations.push({
      type: AudioEditOperationType.Repaint,
      caption: prompt.caption,
      lyrics: prompt.lyrics ?? '[Instrumental]',
      start,
      end,
      mode,
      strength
    })
    return this
  }

  async run(options: AudioEditRunOptions = {}): Promise<QvacResponse<AudiogenOutputChunk>> {
    if (this._started) throw invalidInput('edit session run() may only be called once')
    if (this._operations.length === 0) {
      throw invalidInput('edit session requires at least one edit or repaint operation')
    }
    if (typeof options !== 'object' || options === null) {
      throw invalidInput('edit session run options must be an object')
    }
    const runOptions = requireEditRunOptions(options)
    this._started = true
    return this._runner(this._source, this._operations, runOptions)
  }
}

/**
 * GGML-backed music generation via the ACE-Step engine. Owns a persistent
 * native engine: the four model stages are loaded once by `load()` and reused
 * by every `run()`.
 */
export class AudioGen {
  static readonly inferenceManagerConfig = {
    noAdditionalDownload: true
  }

  static readonly ENGINE_ACESTEP = ENGINE_ACESTEP
  static readonly ENGINE_MINIMAX = ENGINE_MINIMAX

  addon: AudioGenInterface | null
  private readonly _job: JobHandler
  private readonly _runExclusive: RunExclusive
  private readonly _configuration: AudioGenConfigurationParams
  private readonly _logger: QvacLogger
  private readonly _engineType: AudioGenEngine
  private readonly _defaultInferenceSteps: number
  private readonly _defaultCfgScale: number
  private readonly _ditVariant: DitVariant | undefined
  private _lifecycleRevision: number
  private _destroyed: boolean
  private _pendingLoad: Promise<void> | null
  private _cancelPromise: Promise<void> | null
  private _cancellingResponse: QvacResponse<AudiogenOutputChunk> | null
  private _lastLrc: string | undefined
  private _cancelTerminalResolve: (() => void) | null
  private _lastUnderstand: AudiogenUnderstandResult | undefined
  private _lastMetadata: AudiogenGenerationMetadata | undefined
  private _lastVaeBackend: AudiogenVaeBackend | undefined
  private _lastCoremlPending: boolean | undefined

  constructor(options: AudioGenOptions = {}) {
    this._logger = new QvacLogger(options.logger)
    const files = options.files ?? {}
    const config = options.config ?? {}
    this._engineType = detectEngineType(files, options.engine)
    const backendsDir = config.backendsDir
    const threads = requireNonNegativeInt32(config.threads ?? 0, 'threads')
    this._ditVariant = files.ditVariant

    if (this._engineType === ENGINE_MINIMAX) {
      if (isMobilePlatform()) {
        throw invalidInput('MiniMax-Music3 is available on desktop only')
      }
      validateMinimaxFiles(files)
      validateMinimaxConfig(config)
      this._defaultInferenceSteps = requireInferenceSteps(config.inferenceSteps ?? 0)
      this._defaultCfgScale = requireMinimaxCfgScale(config.cfgScale ?? 0)
      this._configuration = {
        engineType: ENGINE_MINIMAX,
        modelDir: files.modelDir,
        lmModelPath: files.lmModel,
        synthModelPath: files.synthModel,
        threads,
        useGPU: config.useGPU ?? false,
        device: config.device,
        coremlConditionerPath: config.coremlConditionerPath,
        coremlProfileDir: config.coremlProfileDir,
        coremlComputeUnits: config.coremlComputeUnits,
        backendsDir
      }
    } else {
      validateAcestepOptions(files, config)
      this._defaultInferenceSteps = requireInferenceSteps(config.inferenceSteps ?? 0)
      this._defaultCfgScale = 0
      const ditModelPath = resolveDitModelPath({
        modelDir: files.modelDir,
        ditModel: files.ditModel,
        ditVariant: files.ditVariant
      })
      this._configuration = {
        engineType: ENGINE_ACESTEP,
        modelDir: files.modelDir,
        textEncModelPath: files.textEncModel,
        lmModelPath: files.lmModel,
        ditModelPath,
        vaeModelPath: files.vaeModel,
        inferenceSteps: this._defaultInferenceSteps,
        shift: requireAcestepShift(config.shift ?? 0),
        useGPU: config.useGPU ?? false,
        backend: config.backend,
        lmBackend: config.lmBackend,
        dumpStagesDir: config.dumpStagesDir,
        nGpuLayers: requireFiniteNumber(config.nGpuLayers ?? 99, 'nGpuLayers', true),
        threads,
        backendsDir,
        ...resolveAcestepCoreml(config)
      }
    }

    this.addon = null
    this._job = createJobHandler({
      cancel: () => this.addon?.cancel() ?? Promise.resolve()
    })
    this._runExclusive = exclusiveRunQueue() as RunExclusive
    this._lifecycleRevision = 0
    this._destroyed = false
    this._pendingLoad = null
    this._cancelPromise = null
    this._cancellingResponse = null
    this._cancelTerminalResolve = null
    this._lastLrc = undefined
  }

  /** Create the native engine and load its GGUF files. Idempotent. */
  async load(): Promise<void> {
    const revision = this._lifecycleRevision
    const loading = this._runExclusive(() => this._load(revision))
    const earlier = this._pendingLoad
    // Already loaded: this call is a no-op, so the Core ML getters need not
    // wait behind whatever run holds the queue.
    if (this.addon && !earlier) return loading
    // The getters wait for the load that creates the engine: an earlier
    // pending one when it does, otherwise this one, which may sit behind a run.
    const settled = (): Promise<void> =>
      loading.then(
        () => undefined,
        () => undefined
      )
    const pending = earlier ? earlier.then(() => (this.addon ? undefined : settled())) : settled()
    this._pendingLoad = pending
    try {
      await loading
    } finally {
      if (this._pendingLoad === pending) this._pendingLoad = null
    }
  }

  private async _load(revision: number): Promise<void> {
    if (revision !== this._lifecycleRevision || this._destroyed) {
      throw this._lifecycleError()
    }
    if (this.addon) return
    this._logger.info(`audiogen-ggml: loading ${this._engineType} engine`)
    const addon = this._createAddon(this._configuration, this._addonOutputCallback.bind(this))
    this.addon = addon
    // If activation fails, tear down the half-initialized native handle and
    // clear `this.addon` so a later load() can retry instead of no-op'ing on a
    // dead instance. Mirrors the cleanup pattern in tts-ggml._load().
    try {
      await addon.activate()
      if (revision !== this._lifecycleRevision || this._destroyed) {
        throw this._lifecycleError()
      }
    } catch (error) {
      if (this.addon === addon) {
        this.addon = null
        try {
          await addon.destroyInstance()
        } catch {}
      }
      if (error instanceof QvacErrorAudioGen) throw error
      throw new QvacErrorAudioGen({
        code: ERR_CODES.FAILED_TO_LOAD,
        adds: errorMessage(error),
        cause: error instanceof Error ? error : undefined
      })
    }
    this._logger.info('audiogen-ggml: engine ready')
  }

  /**
   * Generate music from a text prompt. Returns a `QvacResponse` that streams
   * progress ticks + the PCM chunk and resolves (`await()`) with the run stats.
   */
  async run(
    caption: string,
    opts: GenerateOptions = {}
  ): Promise<QvacResponse<AudiogenOutputChunk>> {
    const jobData = this._createJobData(caption, opts)
    const revision = this._lifecycleRevision
    return new Promise((resolve, reject) => {
      const queued = this._runExclusive(() =>
        this._admitAndWait(jobData, revision, resolve, reject)
      )
      void queued.catch(reject)
    })
  }

  /**
   * Start a source-driven edit pipeline. Flow-Edit and Repaint operations may
   * be repeated and are executed in the exact order in which they are chained.
   * Flow-Edit is turbo DiT only (`turbo-q4`, `turbo-q8`).
   */
  /**
   * Describe an audio clip through the reverse pipeline: the engine encodes
   * the PCM, recovers the FSQ semantic codes, and the LM reports metadata and
   * a caption. `audio` is interleaved stereo float PCM at 48 kHz — the same
   * layout `sourceAudio` uses. The result streams as an `understand` output
   * item and is repeated on the terminal stats (`stats.understand`).
   */
  async understand(
    audio: Float32Array,
    opts: UnderstandOptions = {}
  ): Promise<QvacResponse<AudiogenOutputChunk>> {
    if (this._engineType === ENGINE_MINIMAX) {
      throw invalidInput('MiniMax-Music3 does not support audio understanding')
    }
    if (!(audio instanceof Float32Array)) {
      throw invalidInput('understand audio must be a Float32Array')
    }
    if (audio.length === 0) {
      throw invalidInput('understand audio must not be empty')
    }
    if (audio.length % 2 !== 0) {
      throw invalidInput('understand audio must be interleaved stereo (even sample count)')
    }
    requireFinitePcm(audio, 'understand audio')
    const jobData: AudioGenJobData = {
      type: 'understand',
      input: '',
      sourceAudio: audio,
      seed: optionalFiniteNumber(opts.seed, 'seed', true),
      vocalLanguage: opts.vocalLanguage,
      lmTemperature: optionalFiniteNumber(opts.lmTemperature, 'lmTemperature'),
      lmTopP: optionalFiniteNumber(opts.lmTopP, 'lmTopP'),
      lmTopK: optionalFiniteNumber(opts.lmTopK, 'lmTopK', true)
    }
    const revision = this._lifecycleRevision
    return new Promise((resolve, reject) => {
      const queued = this._runExclusive(() =>
        this._admitAndWait(jobData, revision, resolve, reject)
      )
      void queued.catch(reject)
    })
  }

  edit(source: AudioEditSource): AudioEditSession {
    if (this._engineType === ENGINE_MINIMAX) {
      throw invalidInput('MiniMax-Music3 does not support audio editing')
    }
    return new AudioEditSession(
      source,
      async (audio, operations, options) => this._runEdit(audio, operations, options),
      !isSftDit(this._ditVariant, this._configuration.ditModelPath)
    )
  }

  private async _runEdit(
    source: AudioEditSource,
    operations: readonly AudioEditOperationData[],
    options: AudioEditRunOptions
  ): Promise<QvacResponse<AudiogenOutputChunk>> {
    const sourceAudio = requireEditSource(source)
    const jobData: AudioGenJobData = {
      type: 'edit',
      input: '',
      sourceAudio,
      editOperations: [...operations],
      seed: options.seed,
      referenceAudio: options.referenceAudio,
      vocalLanguage: options.vocalLanguage,
      bpm: options.bpm,
      keyscale: options.keyscale,
      timesignature: options.timesignature,
      augmentCaptionWithMetadata: options.augmentCaptionWithMetadata,
      dcwEnabled: options.dcwEnabled,
      dcwScaler: options.dcwScaler,
      dcwHighScaler: options.dcwHighScaler,
      inferenceSteps: options.inferenceSteps,
      shift: options.shift
    }
    const revision = this._lifecycleRevision
    return new Promise((resolve, reject) => {
      const queued = this._runExclusive(() =>
        this._admitAndWait(jobData, revision, resolve, reject)
      )
      void queued.catch(reject)
    })
  }

  private async _admitAndWait(
    jobData: AudioGenJobData,
    revision: number,
    resolve: (response: QvacResponse<AudiogenOutputChunk>) => void,
    reject: (error: unknown) => void
  ): Promise<void> {
    if (revision !== this._lifecycleRevision) {
      throw this._lifecycleError()
    }
    const addon = this._requireAddon()
    this._lastLrc = undefined
    this._lastUnderstand = undefined
    this._lastMetadata = undefined
    this._lastVaeBackend = undefined
    this._lastCoremlPending = undefined
    const response = this._job.start() as QvacResponse<AudiogenOutputChunk>
    let accepted: boolean
    try {
      accepted = await addon.runJob(jobData)
    } catch (error) {
      const runError = new QvacErrorAudioGen({
        code: ERR_CODES.FAILED_TO_START_JOB,
        adds: errorMessage(error),
        cause: error instanceof Error ? error : undefined
      })
      response.failed(runError)
      reject(runError)
      return
    }
    if (accepted !== true) {
      const admissionError = new QvacErrorAudioGen({ code: ERR_CODES.JOB_ALREADY_RUNNING })
      response.failed(admissionError)
      reject(admissionError)
      return
    }
    resolve(response)
    try {
      await response.await()
    } catch {}
  }

  private _createJobData(caption: string, opts: GenerateOptions): AudioGenJobData {
    if (typeof caption !== 'string' || caption.trim().length === 0) {
      throw invalidInput('caption must be a non-empty string')
    }
    this._logger.debug(
      `audiogen-ggml: run (caption ${caption.length} chars, lyrics=${opts.lyrics ? 'yes' : 'no'})`
    )
    if (this._engineType === ENGINE_MINIMAX) {
      return this._createMinimaxJobData(caption, opts)
    }
    return this._createAcestepJobData(caption, opts)
  }

  private _createMinimaxJobData(caption: string, opts: GenerateOptions): AudioGenJobData {
    assertNoAcestepGenerateOptions(opts)
    return {
      type: 'text',
      input: caption,
      lyrics: opts.lyrics ?? '[Instrumental]',
      seed: opts.seed === undefined ? undefined : requireSafeInteger(opts.seed, 'seed'),
      maxFrames: resolveMinimaxMaxFrames(opts),
      inferenceSteps:
        opts.inferenceSteps === undefined
          ? this._defaultInferenceSteps
          : requireInferenceSteps(opts.inferenceSteps),
      cfgScale:
        opts.cfgScale === undefined ? this._defaultCfgScale : requireMinimaxCfgScale(opts.cfgScale)
    }
  }

  private _createAcestepJobData(caption: string, opts: GenerateOptions): AudioGenJobData {
    assertNoMinimaxGenerateOptions(opts)
    if (opts.lmPhase1 !== undefined && typeof opts.lmPhase1 !== 'boolean') {
      throw invalidInput('lmPhase1 must be a boolean')
    }
    const shared = requireAcestepSharedOptions(opts)
    if (opts.audioCodes !== undefined && !(opts.audioCodes instanceof Int32Array)) {
      throw invalidInput('audioCodes must be an Int32Array')
    }
    const taskType = optionalTaskType(opts.taskType)
    const referenceAudio = optionalStereoPcm(opts.referenceAudio, 'referenceAudio')
    const sourceAudio = optionalStereoPcm(opts.sourceAudio, 'sourceAudio')
    if (
      taskRequiresSourceAudio(taskType) &&
      (sourceAudio === undefined || sourceAudio.length === 0)
    ) {
      throw invalidInput(`taskType '${taskType}' requires sourceAudio`)
    }
    if (opts.simpleMode !== undefined && typeof opts.simpleMode !== 'boolean') {
      throw invalidInput('simpleMode must be a boolean')
    }
    if (opts.normalizeLoudness !== undefined && typeof opts.normalizeLoudness !== 'boolean') {
      throw invalidInput('normalizeLoudness must be a boolean')
    }
    if (opts.generateLrc !== undefined && typeof opts.generateLrc !== 'boolean') {
      throw invalidInput('generateLrc must be a boolean')
    }
    if (opts.generateLrc === true) {
      if (taskType !== undefined && taskType !== 'text2music') {
        throw invalidInput("generateLrc requires taskType 'text2music'")
      }
      if (opts.lyrics === '[Instrumental]') {
        throw invalidInput('generateLrc requires lyrics to align')
      }
      if (opts.simpleMode !== true && (opts.lyrics === undefined || opts.lyrics === '')) {
        throw invalidInput('generateLrc requires lyrics to align')
      }
    }
    if (opts.computeQualityScore !== undefined && typeof opts.computeQualityScore !== 'boolean') {
      throw invalidInput('computeQualityScore must be a boolean')
    }
    if (opts.computeQualityScore === true && taskType !== undefined && taskType !== 'text2music') {
      throw invalidInput("computeQualityScore requires taskType 'text2music' (the LM code path)")
    }
    if (opts.simpleMode === true) {
      if (taskType !== undefined && taskType !== 'text2music') {
        throw invalidInput("simpleMode supports only taskType 'text2music'")
      }
      if (opts.audioCodes !== undefined) {
        throw invalidInput('simpleMode cannot take pre-supplied audioCodes')
      }
      if (opts.lyrics !== undefined && opts.lyrics !== '' && opts.lyrics !== '[Instrumental]') {
        throw invalidInput(
          "simpleMode lyrics must be omitted (the LM writes them) or '[Instrumental]'"
        )
      }
      if (opts.lmPhase1 === false) {
        throw invalidInput('simpleMode requires lmPhase1')
      }
    }
    if (opts.rewriteQuery !== undefined && typeof opts.rewriteQuery !== 'boolean') {
      throw invalidInput('rewriteQuery must be a boolean')
    }
    if (opts.rewriteQuery === true) {
      if (opts.simpleMode === true) {
        throw invalidInput('rewriteQuery cannot be combined with simpleMode')
      }
      if (taskType !== undefined && taskType !== 'text2music') {
        throw invalidInput("rewriteQuery supports only taskType 'text2music'")
      }
      if (opts.audioCodes !== undefined) {
        throw invalidInput('rewriteQuery cannot take pre-supplied audioCodes')
      }
      if (opts.lyrics === undefined || opts.lyrics === '' || opts.lyrics === '[Instrumental]') {
        throw invalidInput(
          "rewriteQuery requires lyric text to preserve (use simpleMode with '[Instrumental]' for an instrumental request)"
        )
      }
      if (opts.lmPhase1 === false) {
        throw invalidInput('rewriteQuery requires lmPhase1')
      }
    }
    if (taskType === 'lego' && (opts.track === undefined || !LEGO_TRACKS.has(opts.track))) {
      throw invalidInput(`taskType 'lego' requires track: one of ${[...LEGO_TRACKS].join('|')}`)
    }
    if (opts.track !== undefined && taskType !== 'lego') {
      throw invalidInput("track is only valid with taskType 'lego'")
    }
    const guidanceScale = optionalFiniteNumber(opts.guidanceScale, 'guidanceScale')
    if (guidanceScale !== undefined && guidanceScale < 0) {
      throw invalidInput('guidanceScale must be >= 0 (0 = engine default)')
    }
    return {
      type: 'text',
      input: caption,
      lyrics: opts.lyrics ?? (opts.simpleMode === true ? '' : '[Instrumental]'),
      simpleMode: opts.simpleMode,
      rewriteQuery: opts.rewriteQuery,
      normalizeLoudness: opts.normalizeLoudness,
      generateLrc: opts.generateLrc,
      computeQualityScore: opts.computeQualityScore,
      seed: shared.seed,
      vocalLanguage: shared.vocalLanguage,
      bpm: shared.bpm,
      keyscale: shared.keyscale,
      timesignature: shared.timesignature,
      augmentCaptionWithMetadata: shared.augmentCaptionWithMetadata,
      duration: optionalFiniteNumber(opts.duration, 'duration'),
      lmTemperature: optionalFiniteNumber(opts.lmTemperature, 'lmTemperature'),
      lmTopP: optionalFiniteNumber(opts.lmTopP, 'lmTopP'),
      lmTopK: optionalFiniteNumber(opts.lmTopK, 'lmTopK', true),
      lmCfgScale: optionalFiniteNumber(opts.lmCfgScale, 'lmCfgScale'),
      lmPhase1: opts.lmPhase1,
      dcwEnabled: shared.dcwEnabled,
      dcwScaler: shared.dcwScaler,
      dcwHighScaler: shared.dcwHighScaler,
      audioCodes: opts.audioCodes,
      referenceAudio,
      sourceAudio,
      taskType,
      track: opts.track,
      guidanceScale,
      audioCoverStrength: optionalFiniteNumber(opts.audioCoverStrength, 'audioCoverStrength'),
      coverNoiseStrength: optionalFiniteNumber(opts.coverNoiseStrength, 'coverNoiseStrength'),
      inferenceSteps: shared.inferenceSteps,
      shift: shared.shift
    }
  }

  async cancel(): Promise<void> {
    const response = this._job.active
    if (!response) return
    if (this._cancelPromise) return this._cancelPromise
    const cancellation = this._cancelActiveResponse(response as QvacResponse<AudiogenOutputChunk>)
    this._cancelPromise = cancellation
    const cancellationError = new QvacErrorAudioGen({ code: ERR_CODES.CANCELLED })
    try {
      await cancellation
      response.failed(cancellationError)
    } finally {
      if (this._cancelPromise === cancellation) this._cancelPromise = null
      if (this._cancellingResponse === response) this._cancellingResponse = null
      this._cancelTerminalResolve = null
    }
  }

  private async _cancelActiveResponse(response: QvacResponse<AudiogenOutputChunk>): Promise<void> {
    this._cancellingResponse = response
    const terminal = new Promise<void>((resolve) => {
      this._cancelTerminalResolve = resolve
    })
    // A job that never reached the native engine emits no terminal event —
    // runJob can reject or be refused, and unload/destroy settles the active
    // response directly. Racing the response's own settlement keeps cancel()
    // from waiting forever on a terminal event that cannot arrive.
    const settled = response.await().then(
      () => undefined,
      () => undefined
    )
    try {
      await (this.addon?.cancel() ?? Promise.resolve())
      await Promise.race([terminal, settled])
    } catch (error) {
      const failedError = this._failedCancelError(error)
      response.failed(failedError)
      throw failedError
    }
  }

  /**
   * The ACE-Step VAE decoder's Core ML status: the cache directory, whether
   * this host and build can generate, and the decoder's state, route,
   * compute units, label, warm hint, timings and error. `null` for MiniMax.
   * Called during `load()`, it resolves once the load finishes. Throws when
   * nothing is loaded.
   */
  async getCoremlStatus(): Promise<AudiogenCoremlStatus | null> {
    return this._readCoremlJson<AudiogenCoremlStatus>((addon) => addon.coremlStatus())
  }

  /**
   * The result of the Core ML group `load()` issued: with
   * `coremlPrewarm: 'all'` and `coremlWait: 'construct'`, `success` means the VAE
   * decoder was generated (when needed), loaded and warmed before `load()`
   * returned. `null` for MiniMax. Called during `load()`, it resolves once the
   * load finishes. Throws when nothing is loaded.
   */
  async getCoremlConstruction(): Promise<AudiogenCoremlGroupResult | null> {
    return this._readCoremlJson<AudiogenCoremlGroupResult>((addon) =>
      addon.coremlConstruction()
    )
  }

  private async _readCoremlJson<T>(
    read: (addon: AudioGenInterface) => Promise<string>
  ): Promise<T | null> {
    if (this._engineType === ENGINE_MINIMAX) return null
    // load() creates the engine only when its turn in the queue comes, so a
    // getter called in the same turn as load() would find no engine yet. A
    // failed load is reported by load() itself; here it leaves nothing loaded.
    if (this._pendingLoad) await this._pendingLoad
    const json = await read(this._requireAddon())
    return json.length === 0 ? null : (JSON.parse(json) as T)
  }

  async unload(): Promise<void> {
    await this._stop(new QvacErrorAudioGen({ code: ERR_CODES.MODEL_UNLOADED }))
  }

  async destroy(): Promise<void> {
    if (this._destroyed) return
    this._destroyed = true
    await this._stop(new QvacErrorAudioGen({ code: ERR_CODES.INSTANCE_DESTROYED }))
  }

  private async _stop(settlementError: QvacErrorAudioGen): Promise<void> {
    this._lifecycleRevision++
    const addon = this.addon
    this.addon = null
    let cancellation = Promise.resolve()
    let cancellationFailure: QvacErrorAudioGen | null = null
    if (addon && this._job.active) {
      try {
        cancellation = addon.cancel()
      } catch (error) {
        cancellationFailure = this._failedCancelError(error)
      }
    }
    this._job.active?.failed(settlementError)
    await this._runExclusive(async () => {
      try {
        await cancellation
      } catch (error) {
        cancellationFailure = this._failedCancelError(error)
      }
      if (!addon) {
        if (cancellationFailure) throw cancellationFailure
        return
      }
      let destructionFailure: QvacErrorAudioGen | null = null
      try {
        await addon.destroyInstance()
      } catch (error) {
        destructionFailure = new QvacErrorAudioGen({
          code: ERR_CODES.FAILED_TO_DESTROY,
          adds: errorMessage(error),
          cause: error instanceof Error ? error : undefined
        })
      }
      if (cancellationFailure) throw cancellationFailure
      if (destructionFailure) throw destructionFailure
      this._logger.debug('audiogen-ggml: engine unloaded')
    })
  }

  /**
   * Encode interleaved Int16 PCM into one or more output formats. Pass a single
   * format for one file, or an array to produce several at once (input order).
   * See {@link OUTPUT_FORMATS} for the allowed values.
   */
  static encode(pcm: Uint8Array, format?: OutputFormat, opts?: EncodeOptions): EncodedAudio
  static encode(pcm: Uint8Array, formats: OutputFormat[], opts?: EncodeOptions): EncodedAudio[]
  static encode(
    pcm: Uint8Array,
    formats?: OutputFormat | OutputFormat[],
    opts?: EncodeOptions
  ): EncodedAudio | EncodedAudio[] {
    return encodePcm(pcm, formats, opts)
  }

  static getModelKey(_params?: unknown): string {
    void _params
    return 'audiogen-ggml'
  }

  private _createAddon(
    configuration: AudioGenConfigurationParams,
    outputCallback: AudioGenOutputCallback
  ): AudioGenInterface {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved from package prebuilds.
    const binding = require('./binding') as AudioGenBinding
    return new AudioGenInterface(binding, configuration, outputCallback)
  }

  private _addonOutputCallback(
    _handle: unknown,
    _event: unknown,
    data: unknown,
    error: unknown
  ): void {
    if (this._cancellingResponse) {
      const cancelledData = asNativeData(data)
      const terminalError = typeof error === 'string' && error.length > 0
      const terminalStats =
        cancelledData !== null &&
        (typeof cancelledData.audioDurationMs === 'number' ||
          typeof cancelledData.totalTimeMs === 'number')
      if (terminalError || terminalStats) {
        this._cancelTerminalResolve?.()
      }
      return
    }
    if (typeof error === 'string' && error.length > 0) {
      this._logger.error(`audiogen-ggml: engine error: ${error}`)
      this._job.fail(
        new QvacErrorAudioGen({
          code: ERR_CODES.INFERENCE_FAILED,
          adds: error
        })
      )
      return
    }
    const d = asNativeData(data)
    if (!d) return

    if (typeof d.progressTotal === 'number') {
      this._job.output({
        progress: {
          stage: d.progressStage ?? '',
          step: d.progressStep ?? 0,
          total: d.progressTotal
        }
      })
      return
    }

    if (d.outputArray) {
      this._lastLrc = typeof d.lrc === 'string' ? d.lrc : undefined
      this._lastMetadata =
        typeof d.metadata === 'object' && d.metadata !== null ? d.metadata : undefined
      this._lastVaeBackend =
        typeof d.vaeBackend === 'string' ? (d.vaeBackend as AudiogenVaeBackend) : undefined
      this._lastCoremlPending = typeof d.coremlPending === 'boolean' ? d.coremlPending : undefined
      this._job.output({
        outputArray: d.outputArray,
        sampleRate: d.sampleRate ?? 0,
        channels: d.channels ?? 0,
        ...(this._lastLrc !== undefined ? { lrc: this._lastLrc } : {}),
        ...(this._lastMetadata !== undefined ? { metadata: this._lastMetadata } : {})
      })
      return
    }

    if (d.audioCodes) {
      const understood: AudiogenUnderstandResult = {
        caption: d.caption ?? '',
        bpm: d.bpm ?? 0,
        duration: d.duration ?? 0,
        keyscale: d.keyscale ?? '',
        timesignature: d.timesignature ?? '',
        vocalLanguage: d.vocalLanguage ?? '',
        audioCodes: d.audioCodes,
        seed: d.seed ?? 0
      }
      this._lastUnderstand = understood
      this._job.output({ understand: understood })
      return
    }

    if (typeof d.audioDurationMs === 'number' || typeof d.totalTimeMs === 'number') {
      const stats: AudiogenStats = {
        ...(typeof d.audioDurationMs === 'number' ? { audioDurationMs: d.audioDurationMs } : {}),
        ...(typeof d.totalTimeMs === 'number' ? { totalTimeMs: d.totalTimeMs } : {}),
        ...(typeof d.realTimeFactor === 'number' ? { realTimeFactor: d.realTimeFactor } : {}),
        ...(typeof d.backendDevice === 'number' ? { backendDevice: d.backendDevice } : {}),
        ...(typeof d.backendId === 'number' ? { backendId: d.backendId } : {}),
        ...(typeof d.gpuFallbackReason === 'number'
          ? { gpuFallbackReason: d.gpuFallbackReason }
          : {}),
        ...(typeof d.emittedFrames === 'number' ? { emittedFrames: d.emittedFrames } : {}),
        ...(typeof d.arMs === 'number' ? { arMs: d.arMs } : {}),
        ...(typeof d.conditionMs === 'number' ? { conditionMs: d.conditionMs } : {}),
        ...(typeof d.flowMs === 'number' ? { flowMs: d.flowMs } : {}),
        ...(typeof d.vocoderMs === 'number' ? { vocoderMs: d.vocoderMs } : {}),
        ...(typeof d.lyricsScore === 'number' ? { lyricsScore: d.lyricsScore } : {}),
        ...(this._lastLrc !== undefined ? { lrc: this._lastLrc } : {}),
        ...(typeof d.qualityScore === 'number' ? { qualityScore: d.qualityScore } : {}),
        ...(this._lastUnderstand !== undefined ? { understand: this._lastUnderstand } : {}),
        ...(this._lastMetadata !== undefined ? { metadata: this._lastMetadata } : {}),
        ...(this._lastVaeBackend !== undefined ? { vaeBackend: this._lastVaeBackend } : {}),
        ...(this._lastCoremlPending !== undefined
          ? { coremlPending: this._lastCoremlPending }
          : {})
      }
      this._job.end(stats, stats)
    }
  }

  private _requireAddon(): AudioGenInterface {
    if (!this.addon) throw this._lifecycleError()
    return this.addon
  }

  private _lifecycleError(): QvacErrorAudioGen {
    return new QvacErrorAudioGen({
      code: this._destroyed ? ERR_CODES.INSTANCE_DESTROYED : ERR_CODES.NOT_LOADED
    })
  }

  private _failedCancelError(error: unknown): QvacErrorAudioGen {
    return new QvacErrorAudioGen({
      code: ERR_CODES.FAILED_TO_CANCEL,
      adds: errorMessage(error),
      cause: error instanceof Error ? error : undefined
    })
  }
}

export {
  REGISTRY_SOURCE,
  REGISTRY_PREFIX,
  FIXED_MODELS,
  DIT_VARIANTS,
  DEFAULT_DIT_VARIANT,
  ditVariants,
  ditFilename,
  registryPath,
  modelFilenames,
  modelManifest,
  modelSources,
  resolveDitModelPath,
  allRegistryPaths
} from './models'
export type { DitVariant, ModelManifest, ModelSources, ResolveDitModelPathOptions } from './models'

export { encodePcm, pcmToWav, SUPPORTED_FORMATS as OUTPUT_FORMATS } from './lib/audio-format'
export type { OutputFormat, EncodeOptions, EncodedAudio } from './lib/audio-format'
export { assessFit } from './lib/fit'
export type {
  AudiogenFitCoreml,
  AudiogenFitRequest,
  AudiogenFitResult,
  AudiogenFitStatus,
  AudiogenFitDevice,
  AudiogenFitStats
} from './lib/fit'
export { ERR_CODE_RANGE, ERR_CODES, QvacErrorAudioGen } from './error'
export type {
  AudiogenCoremlComputeUnits,
  AudiogenCoremlConfig,
  AudiogenCoremlGenerate,
  AudiogenCoremlGroupResult,
  AudiogenCoremlOptions,
  AudiogenCoremlPrewarm,
  AudiogenCoremlSlotStatus,
  AudiogenCoremlStatus,
  AudiogenCoremlUse,
  AudiogenCoremlWait,
  AudiogenVaeBackend
} from './lib/coreml'
export { AudioEditOperationType, RepaintMode } from './audiogen'

export type {
  AudioGenConfigurationParams,
  AudioGenJobData,
  AudioGenBinding,
  AudioGenOutputCallback
} from './audiogen'

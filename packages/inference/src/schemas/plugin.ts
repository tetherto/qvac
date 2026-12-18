import { z } from 'zod'
import type Buffer from 'bare-buffer'
import type { TurboVecIndexProvider } from '@/plugins/turbovec-index'
import type {
  ModelFitModelResult,
  TranscriptionFitWorkload,
  TtsFitWorkload
} from '@/schemas/assess-model-fit'
import type { ModelSrcInput } from '@/schemas/model-src-utils'
import type { RuntimeContext } from '@/schemas/runtime-context'
import type { AbortSignalLike } from '@/schemas/abort-signal'
import { trackedRequestSchema } from '@/schemas/request-base'
import { capabilityContractRuntimeSchema, type CapabilityDeclaration } from '@/schemas/capabilities'

// Plugin authors import from the `plugin-utils` entry point, which is this
// module, so the contracts a plugin declares in `provides` are available there.
export {
  CAPABILITY_CONTRACTS,
  type CapabilityContract,
  type CapabilityDeclaration
} from '@/schemas/capabilities'

/**
 * Granularity at which the addon can cancel.
 *  - `"request"` — addon cancels a specific in-flight `requestId`.
 *  - `"model"` — addon cancels whatever is running on the model.
 *  - `"none"` — no addon cancel surface; we fall back to soft-cancel
 *    (stop yielding, drop result; the C++ work runs to completion).
 */
export type PluginHandlerCancelScope = 'request' | 'model' | 'none'

export interface PluginHandlerCancel {
  scope: PluginHandlerCancelScope
  /**
   * `true` — `addon.cancel()` interrupts compute; otherwise it's
   * best-effort. Only meaningful for `scope: "model" | "request"`.
   */
  hard?: boolean
}

/**
 * The request a handler runs under when it is reached through `pluginInvoke`.
 * The engine registers that request under the caller's session and id, so a
 * handler that does not register anything only has to forward the abort to
 * its native job. A handler that registers its own request begins it with
 * `requestParent(context)`: the inner request then runs as the caller's
 * session and aborts with the invoke, so a cancel of the invoke by id or a
 * close of the session reaches the native job at once.
 */
export interface PluginHandlerContext {
  signal: AbortSignalLike
  requestId: string
  /** The caller's session; undefined for the runtime owner. */
  sessionId: string | undefined
  /**
   * The model the invoke names and is tracked on: an unload of this model
   * cancels the call. A handler whose params also name a model can refuse
   * any other one.
   */
  modelId?: string | undefined
}

/**
 * The `begin` options that make a request a child of the invoke it runs under.
 * Spread last, so the context's session replaces the one the request names.
 * Without a context the request is its own root, as under direct dispatch.
 */
export function requestParent(context: PluginHandlerContext | undefined): {
  sessionId?: string | undefined
  parentSignal?: AbortSignalLike
} {
  if (!context) return {}
  return { sessionId: context.sessionId, parentSignal: context.signal }
}

/**
 * Definition for a plugin handler with explicit Zod schemas.
 * Each handler must define its request/response schemas for validation.
 */
export interface PluginHandlerDefinition<
  TRequest extends z.ZodType = z.ZodType,
  TResponse extends z.ZodType = z.ZodType
> {
  requestSchema: TRequest
  responseSchema: TResponse
  streaming: boolean
  duplex?: boolean
  handler: TRequest extends z.ZodType<infer I>
    ? TResponse extends z.ZodType<infer O>
      ? (
          request: I,
          inputStream?: AsyncIterable<Buffer>,
          context?: PluginHandlerContext
        ) => Promise<O> | AsyncGenerator<O>
      : never
    : never
  /**
   * Cancel surface this handler advertises. Omitting is equivalent
   * to `{ scope: "none" }` (soft-cancel fallback).
   */
  cancel?: PluginHandlerCancel
  /**
   * For a reply handler that acts on a request already running, such as an
   * answer to a stream or a stop of it: returns the `requestId` of that
   * request from the parsed params. When that request is running on the same
   * model in the caller's session, the call runs as its child, so it takes no
   * place of the session and never waits behind the request it acts on.
   * Otherwise the call is admitted like any other.
   */
  actsOn?: TRequest extends z.ZodType<infer I> ? (request: I) => string | undefined : never
}

/**
 * Variant of `PluginHandlerDefinition` for duplex handlers where
 * `inputStream` is guaranteed to be present. Use with `defineDuplexHandler`.
 */
export interface DuplexPluginHandlerDefinition<
  TRequest extends z.ZodType = z.ZodType,
  TResponse extends z.ZodType = z.ZodType
> {
  requestSchema: TRequest
  responseSchema: TResponse
  streaming: true
  duplex: true
  handler: TRequest extends z.ZodType<infer I>
    ? TResponse extends z.ZodType<infer O>
      ? (
          request: I,
          inputStream: AsyncIterable<Buffer>,
          context?: PluginHandlerContext
        ) => AsyncGenerator<O>
      : never
    : never
  /** See `PluginHandlerDefinition.cancel`. */
  cancel?: PluginHandlerCancel
}

/**
 * Parameters passed to createModel when loading a plugin model.
 *
 * Base fields are always present. The `artifacts` map contains
 * additional file paths required by specific plugins (e.g., projection
 * models, VAD models, config files).
 *
 * Built-in artifact keys:
 * - `projectionModelPath` - LLM multimodal projection model
 * - `draftModelPath` - LLM speculative-decoding draft model (DFlash model or external MTP head)
 * - `vadModelPath` - Whisper voice activity detection model
 * - `s3genPath` - TTS (Chatterbox GGML) S3Gen + HiFT GGUF
 * - `referenceAudioPath` - TTS (Chatterbox GGML) path to reference WAV file for voice cloning
 * - `lavasrEnhancerPath` - TTS (GGML) optional LavaSR enhancer GGUF (48 kHz bandwidth extension; both engines)
 * - `lavasrDenoiserPath` - TTS (GGML) optional LavaSR denoiser GGUF (runs before the enhancer; both engines)
 * - `detectorModelPath` - OCR detector model
 * - `embedderPath` - BCI whisper.cpp embedder weights
 *
 * Custom plugins can define their own artifact keys.
 */
export interface CreateModelParams {
  modelId: string
  modelPath: string
  modelConfig?: Record<string, unknown> | undefined
  modelName?: string | undefined
  artifacts?: Record<string, string> | undefined
}

/**
 * Minimal contract for plugin models.
 * All models must implement `load()`. `unload()` is optional.
 */
export interface PluginModel {
  load(force?: boolean): Promise<void>
  unload?(): void | Promise<void>
}

export interface PluginModelResult {
  model: PluginModel
}

export interface PluginLogging {
  /**
   * The addon's logging module — an object with `setLogger(callback)` and an
   * optional `releaseLogger()` — or a function returning one (a promise is
   * awaited, and a CommonJS `default` export is unwrapped).
   *
   * Pass the function form when reaching the module means loading the addon's
   * native binding: it is called the first time a model of this type loads,
   * so a host without that addon's platform package fails the load it asked
   * for rather than every plugin registration at startup.
   */
  module: unknown
  namespace: string
}

export interface QvacPluginCapabilities {
  turbovecIndexProvider?: TurboVecIndexProvider
}

/**
 * Function to resolve a model source (URL or path) to a local file path.
 * Passed to resolveConfig hook to allow plugins to resolve their artifacts.
 */
export type ResolveModelPath = (src: ModelSrcInput) => Promise<string>

/**
 * Context passed to plugin resolveConfig hook.
 * Provides resolution utilities and request metadata.
 */
export interface ResolveContext {
  resolveModelPath: ResolveModelPath
  modelSrc: string
  modelType: string
  modelName?: string
  platform?: RuntimeContext['platform']
}

/**
 * Result from plugin resolveConfig hook.
 * Contains transformed config and optional resolved artifacts.
 */
export interface ResolveResult<TConfig = Record<string, unknown>, K extends string = string> {
  config: TConfig
  artifacts?: Partial<Record<K, string>>
}

/** A load as `loadModel` would run it, resolved for its engine's fitter. */
export interface FitLoad {
  modelPath: string
  modelConfig: unknown
  artifacts?: Record<string, string> | undefined
  isShardedModel: boolean
  transcriptionWorkload?: TranscriptionFitWorkload | undefined
  ttsWorkload?: TtsFitWorkload | undefined
}

export type FitRequestPlan = { request: unknown } | { unknown: string }

export interface QvacPlugin<
  TConfig = Record<string, unknown>,
  TArtifactKeys extends string = string
> {
  modelType: string
  displayName: string
  addonPackage: string
  loadConfigSchema: z.ZodType
  createModel: (params: CreateModelParams) => PluginModelResult
  /**
   * Builds the addon's fit request from a resolved load, or names why the load
   * cannot be projected. A plugin without both it and `assessFit` answers every
   * fit with `unknown`.
   */
  fitRequest?: (load: FitLoad) => FitRequestPlan
  /**
   * The engine's own fitter. Carrying it here keeps every addon specifier
   * inside the module graph of the plugin that owns it, so a bundler walking a
   * host that ships one engine never resolves the others. It takes what
   * `fitRequest` built and resolves to the addon's fit result.
   */
  assessFit?: (request: never) => Promise<ModelFitModelResult>
  handlers: Record<string, PluginHandlerDefinition>
  /**
   * The capability contracts this plugin provides. Reference an entry of
   * `CAPABILITY_CONTRACTS` to provide a QVAC contract; a contract QVAC does
   * not define needs a dotted ID, such as `acme.diarization`, and its
   * operation lists. Every required operation needs a handler of the same
   * name, a handler belongs to at most one contract ID, and each handler's
   * reply/stream/duplex shape must match the operation's. A plugin without
   * `provides` adds nothing to `getRuntimeCapabilities`; its handlers are
   * called as before.
   */
  provides?: readonly CapabilityDeclaration[] | undefined
  logging?: PluginLogging | undefined
  capabilities?: QvacPluginCapabilities | undefined
  /** When true, skips file-existence validation for modelPath. Use for plugins that derive paths from config. */
  skipPrimaryModelPathValidation?: boolean
  /**
   * Optional hook to resolve model sources in modelConfig to local paths.
   * Called before createModel if the plugin needs to download/resolve artifacts.
   * Returns transformed config and optional artifact paths.
   */
  resolveConfig?: (
    modelConfig: TConfig,
    ctx: ResolveContext
  ) => Promise<ResolveResult<TConfig, TArtifactKeys>>
}

// Non-streaming plugin invoke
export const pluginInvokeRequestSchema = z
  .strictObject({
    type: z.literal('pluginInvoke'),
    modelId: z.string(),
    handler: z.string(),
    params: z.unknown()
  })
  .extend(trackedRequestSchema.shape)

export const pluginInvokeResponseSchema = z.object({
  type: z.literal('pluginInvoke'),
  requestId: z.string().optional().describe('Identity of the request.'),
  result: z.unknown()
})

// Streaming plugin invoke
export const pluginInvokeStreamRequestSchema = z
  .strictObject({
    type: z.literal('pluginInvokeStream'),
    modelId: z.string(),
    handler: z.string(),
    params: z.unknown()
  })
  .extend(trackedRequestSchema.shape)

export const pluginInvokeStreamResponseSchema = z.object({
  type: z.literal('pluginInvokeStream'),
  requestId: z.string().optional().describe('Identity of the request, on the terminal frame.'),
  result: z.unknown(),
  done: z.boolean().optional()
})

export type PluginInvokeRequest = z.infer<typeof pluginInvokeRequestSchema>
export type PluginInvokeResponse = z.infer<typeof pluginInvokeResponseSchema>
export type PluginInvokeStreamRequest = z.infer<typeof pluginInvokeStreamRequestSchema>
export type PluginInvokeStreamResponse = z.infer<typeof pluginInvokeStreamResponseSchema>

// ============================================
// Type Helpers
// ============================================

/**
 * Helper function to define a plugin with full type inference.
 *
 * Identity function whose only role is to constrain `plugin` to the
 * `QvacPlugin` shape so consumers get accurate autocompletion and type
 * errors for plugin manifests without having to write an explicit type
 * annotation.
 *
 * @param plugin - The plugin manifest to register.
 * @returns The same `plugin` value, typed as the caller's `T`.
 */
export function definePlugin<T extends QvacPlugin>(plugin: T): T {
  return plugin
}

/**
 * Helper function to define a handler with full type inference.
 *
 * Identity function whose only role is to constrain `definition` to a
 * `PluginHandlerDefinition<TRequest, TResponse>` so the Zod request /
 * response schemas flow through to the handler body without an explicit
 * type annotation on the caller side.
 *
 * @param definition - The plugin handler definition (request/response schemas and handler function).
 * @returns The same `definition` value, typed as `PluginHandlerDefinition<TRequest, TResponse>`.
 */
export function defineHandler<TRequest extends z.ZodType, TResponse extends z.ZodType>(
  definition: PluginHandlerDefinition<TRequest, TResponse>
): PluginHandlerDefinition<TRequest, TResponse> {
  return definition
}

/**
 * Helper function to define a duplex (bidirectional streaming) handler with full type inference.
 *
 * Identity function whose only role is to constrain `definition` to a
 * `DuplexPluginHandlerDefinition` and cast it to the unified
 * `PluginHandlerDefinition` shape. This bridges TS function-parameter
 * contravariance so duplex handlers can be registered alongside unary ones.
 *
 * @param definition - The duplex plugin handler definition (request/response schemas and streaming handler function).
 * @returns The same `definition` value, typed as `PluginHandlerDefinition<TRequest, TResponse>`.
 */
export function defineDuplexHandler<TRequest extends z.ZodType, TResponse extends z.ZodType>(
  definition: DuplexPluginHandlerDefinition<TRequest, TResponse>
): PluginHandlerDefinition<TRequest, TResponse> {
  // The duplex flag guarantees inputStream is always
  // provided at call time; the cast bridges TS function-param contravariance.
  return definition as unknown as PluginHandlerDefinition<TRequest, TResponse>
}

// ============================================
// Runtime validation
// ============================================

const functionRuntimeSchema = z.instanceof(Function, {
  error: 'must be a function'
})

const zodSchemaLikeRuntimeSchema = z
  .object({
    safeParse: functionRuntimeSchema
  })
  .catchall(z.unknown())

const pluginHandlerCancelRuntimeSchema = z
  .object({
    scope: z.enum(['request', 'model', 'none'], {
      error: "cancel.scope must be 'request', 'model', or 'none'"
    }),
    hard: z.boolean().optional()
  })
  .catchall(z.unknown())

export const pluginHandlerDefinitionRuntimeSchema = z
  .object({
    requestSchema: zodSchemaLikeRuntimeSchema,
    responseSchema: zodSchemaLikeRuntimeSchema,
    streaming: z.boolean({ error: 'streaming must be a boolean' }),
    duplex: z.boolean().optional(),
    handler: functionRuntimeSchema,
    cancel: pluginHandlerCancelRuntimeSchema.optional(),
    actsOn: functionRuntimeSchema.optional()
  })
  .catchall(z.unknown())

export const pluginDefinitionRuntimeSchema = z
  .object({
    modelType: z
      .string({ error: 'modelType must be a string' })
      .min(1, 'modelType must be a non-empty string'),
    displayName: z
      .string({ error: 'displayName must be a string' })
      .min(1, 'displayName must be a non-empty string'),
    addonPackage: z
      .string({ error: 'addonPackage must be a string' })
      .min(1, 'addonPackage must be a non-empty string'),
    loadConfigSchema: zodSchemaLikeRuntimeSchema,
    createModel: functionRuntimeSchema,
    fitRequest: functionRuntimeSchema.optional(),
    assessFit: functionRuntimeSchema.optional(),
    handlers: z.record(z.string(), pluginHandlerDefinitionRuntimeSchema),
    provides: z.array(capabilityContractRuntimeSchema).optional(),
    logging: z
      .object({
        module: z.unknown().optional(),
        namespace: z.string().optional()
      })
      .catchall(z.unknown())
      .optional(),
    capabilities: z
      .object({
        turbovecIndexProvider: z
          .object({
            create: functionRuntimeSchema,
            load: functionRuntimeSchema
          })
          .optional()
      })
      .catchall(z.unknown())
      .optional(),
    resolveConfig: functionRuntimeSchema.optional(),
    skipPrimaryModelPathValidation: z.boolean().optional()
  })
  .catchall(z.unknown())

// ============================================
// Built-in Plugins
// ============================================

/**
 * LLM text completion plugin (llama.cpp).
 * Provides: completion, streaming chat, tool calling.
 */
export const PLUGIN_LLM = '@qvac/inference/llamacpp-completion/plugin' as const

/**
 * Decision plugin (llama.cpp).
 * Provides: typed choice, score, and noul answers about a state.
 */
export const PLUGIN_DECISION = '@qvac/inference/llamacpp-decision/plugin' as const

/**
 * Rerank plugin (llama.cpp).
 * Provides: relevance scores for documents against a query.
 */
export const PLUGIN_RERANK = '@qvac/inference/llamacpp-rerank/plugin' as const

/**
 * Text embedding plugin (llama.cpp).
 * Provides: vector embeddings for RAG and semantic search.
 */
export const PLUGIN_EMBEDDING = '@qvac/inference/llamacpp-embedding/plugin' as const

/** Image descriptors for visual place recognition and retrieval with MegaLoc. */
export const PLUGIN_IMAGE_EMBEDDING = '@qvac/inference/ggml-image-embedding/plugin' as const

/** Stereo disparity from a rectified left/right image pair with BridgeDepth. */
export const PLUGIN_STEREO_DEPTH = '@qvac/inference/ggml-stereo-depth/plugin' as const
export const PLUGIN_INSTANCE_SEGMENTATION =
  '@qvac/inference/ggml-instance-segmentation/plugin' as const

/** 3D object pose and size from prepared RGB-D input with CleanPose. */
export const PLUGIN_OBJECT_POSE = '@qvac/inference/ggml-object-pose/plugin' as const

/**
 * Speech-to-text transcription plugin (whisper.cpp).
 * Provides: audio transcription, language detection.
 */
export const PLUGIN_WHISPER = '@qvac/inference/whispercpp-transcription/plugin' as const

/**
 * Brain-Computer Interface neural-signal transcription plugin
 * (whisper.cpp). Provides: transcription of neural signals to text.
 */
export const PLUGIN_BCI = '@qvac/inference/bci-whispercpp-transcription/plugin' as const

/**
 * Speech-to-text transcription plugin (Parakeet ONNX).
 * Provides: audio transcription using NVIDIA Parakeet models.
 */
export const PLUGIN_PARAKEET = '@qvac/inference/parakeet-transcription/plugin' as const

/**
 * Neural machine translation plugin (nmt.cpp).
 * Provides: text translation between languages.
 */
export const PLUGIN_NMT = '@qvac/inference/nmtcpp-translation/plugin' as const

/**
 * Text-to-speech synthesis plugin (GGML).
 * Provides: speech synthesis from text.
 */
export const PLUGIN_TTS = '@qvac/inference/tts-ggml/plugin' as const

/**
 * Optical character recognition plugin (GGML).
 * Provides: text extraction from images.
 */
export const PLUGIN_OCR = '@qvac/inference/ggml-ocr/plugin' as const

/**
 * Image generation plugin (stable-diffusion.cpp).
 * Provides: text-to-image generation and standalone ESRGAN image upscaling.
 */
export const PLUGIN_DIFFUSION = '@qvac/inference/sdcpp-generation/plugin' as const

/**
 * Music and audio generation plugin (GGML / ACE-Step).
 * Provides: text-conditioned PCM audio generation.
 */
export const PLUGIN_AUDIOGEN = '@qvac/inference/audiogen-ggml/plugin' as const

/**
 * Vision-Language-Action plugin (ggml). Supports SmolVLA, π₀.₅ (pi05), and
 * GR00T, dispatched on the GGUF `general.architecture` key.
 * Provides: robot-action inference from one or more camera frames (2 for
 * SmolVLA and GR00T, 3 for π₀.₅) and a natural-language instruction.
 */
export const PLUGIN_VLA = '@qvac/inference/ggml-vla/plugin' as const

/**
 * Image classification plugin (GGML / MobileNetV3-Small).
 * Provides: image classification with bundled 3-class model (food / report / other).
 */
export const PLUGIN_CLASSIFICATION = '@qvac/inference/ggml-classification/plugin' as const

/**
 * Every built-in plugin specifier.
 *
 * @example
 * const config = {
 *   plugins: [...BUILTIN_PLUGINS, myCustomPlugin],
 * };
 */
export const BUILTIN_PLUGINS = [
  PLUGIN_LLM,
  PLUGIN_EMBEDDING,
  PLUGIN_IMAGE_EMBEDDING,
  PLUGIN_STEREO_DEPTH,
  PLUGIN_OBJECT_POSE,
  PLUGIN_INSTANCE_SEGMENTATION,
  PLUGIN_DECISION,
  PLUGIN_RERANK,
  PLUGIN_WHISPER,
  PLUGIN_BCI,
  PLUGIN_PARAKEET,
  PLUGIN_NMT,
  PLUGIN_TTS,
  PLUGIN_OCR,
  PLUGIN_DIFFUSION,
  PLUGIN_AUDIOGEN,
  PLUGIN_VLA,
  PLUGIN_CLASSIFICATION
] as const

export type BuiltinPlugin = (typeof BUILTIN_PLUGINS)[number]

// ============================================
// Addon Packages
// ============================================

/** Native addon package for LLM completion (llama.cpp) */
export const ADDON_LLM = '@qvac/llm-llamacpp' as const

/** Native addon package for text embeddings (llama.cpp) */
export const ADDON_EMBEDDING = '@qvac/embed-llamacpp' as const

/** Native addon package for upstream llama.cpp decision models */
export const ADDON_DECISION = '@qvac/decision-ggml' as const

/** Unified native addon package for Whisper and Parakeet transcription */
export const ADDON_ASR = '@qvac/asr-ggml' as const

/** Legacy native addon package for Whisper transcription (whisper.cpp) */
export const ADDON_WHISPER = '@qvac/transcription-whispercpp' as const

/** Native addon package for BCI neural-signal transcription (whisper.cpp) */
export const ADDON_BCI = '@qvac/bci-whispercpp' as const

/** Legacy native addon package for Parakeet transcription */
export const ADDON_PARAKEET = '@qvac/transcription-parakeet' as const

/** Native addon package for NMT translation (nmt.cpp) */
export const ADDON_NMT = '@qvac/translation-nmtcpp' as const

/** Native addon package for TTS (GGML) */
export const ADDON_TTS = '@qvac/tts-ggml' as const

/** Native addon package for OCR (GGML) */
export const ADDON_OCR = '@qvac/ocr-ggml' as const

/** Native addon package for image generation (stable-diffusion.cpp) */
export const ADDON_DIFFUSION = '@qvac/diffusion-cpp' as const

/** Native addon package for music and audio generation (GGML / ACE-Step) */
export const ADDON_AUDIOGEN = '@qvac/audiogen-ggml' as const

/** Native addon package for vision-language-action inference (SmolVLA / π₀.₅ / GR00T / Diffusion Policy on ggml) */
export const ADDON_VLA = '@qvac/vla-ggml' as const

/** Native addon package for image classification (GGML / MobileNetV3) */
export const ADDON_CLASSIFICATION = '@qvac/classification-ggml' as const

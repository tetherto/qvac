import { getModelByPath, type ModelConstant } from '@qvac/sdk'
import { modelFitPolicySchema, type ModelFitPolicy } from '@qvac/sdk/schemas'
import type { ResolvedModelEntry, ServeConfig } from '@/serve/core/config/types'
import { SDCPP_VIDEO_TYPE, resolveSdcppVideoAlias } from '@/serve/core/config/aliases/sdcpp-video'
import { endpointCategoryFor } from '@/serve/core/config/endpoint-category'
import { loadModelConstants } from '@/serve/core/config/constants'
import { resolveNestedModelSrcConstants } from '@/serve/core/config/nested-model-src'

/** A model of the SDK, by the name of its constant. */
export interface ConstantModelEntry {
  /** The name of the model constant, such as `QWEN3_600M_INST_Q4`. */
  model: string
  /** The type of model, when it is not the one of the constant. */
  type?: string
  /**
   * Whether it is the default model of its endpoint category. A vector store that
   * names no model uses the default embedding model.
   * @default false
   */
  default?: boolean
  /**
   * Whether the model loads when the server starts. Otherwise, it loads with the
   * first request that names it.
   * @default true
   */
  preload?: boolean
  /**
   * What the check of memory does to a load that is not projected to fit: `log`,
   * `refuse` or `off`. Without it, the `modelFitPolicy` of the configuration.
   */
  modelFitPolicy?: string
  /**
   * An HTTP URL or a local file to load from when the registry cannot be
   * reached. Only for a model of the catalog in one file.
   */
  fallbackSrc?: string
  /** The options of the model, as `modelConfig` of `loadModel()`. */
  config?: Record<string, unknown>
}

/** A model from any source. */
export interface ExplicitModelEntry {
  /** The URL or the path of the model. The server does not start without it. */
  src?: string
  /**
   * The type of model, as `modelType` of `loadModel()`. Two more exist only
   * here: `whispercpp-audio-translation`, which translates audio to English, and
   * `sdcpp-video`, which generates video.
   */
  type: string
  /**
   * Whether it is the default model of its endpoint category. A vector store that
   * names no model uses the default embedding model.
   * @default false
   */
  default?: boolean
  /**
   * Whether the model loads when the server starts. Otherwise, it loads with the
   * first request that names it.
   * @default false
   */
  preload?: boolean
  /**
   * What the check of memory does to a load that is not projected to fit: `log`,
   * `refuse` or `off`. Without it, the `modelFitPolicy` of the configuration.
   */
  modelFitPolicy?: string
  /**
   * An HTTP URL or a local file to load from when the registry cannot be
   * reached. Only for a model of the catalog in one file.
   */
  fallbackSrc?: string
  /** The options of the model, as `modelConfig` of `loadModel()`. */
  config?: Record<string, unknown>
}

export type RawModelEntry = string | ConstantModelEntry | ExplicitModelEntry

function resolveModelConfig(
  alias: string,
  config: Record<string, unknown>
): Record<string, unknown> {
  return resolveNestedModelSrcConstants(config, `serve.models.${alias}.config`)
}

export function resolveServeModels(
  rawModels: Record<string, RawModelEntry>
): Map<string, ResolvedModelEntry> {
  const models = new Map<string, ResolvedModelEntry>()

  for (const [alias, entry] of Object.entries(rawModels)) {
    if (typeof entry === 'string') {
      models.set(alias, resolveModelConstant(alias, { model: entry }))
    } else if (isConstantModelEntry(entry)) {
      models.set(alias, resolveModelConstant(alias, entry))
    } else {
      models.set(alias, parseExplicitEntry(alias, entry))
    }
  }

  return models
}

const VIRTUAL_SDK_WHISPER_AUDIO_TRANSLATION = 'whispercpp-audio-translation'

/**
 * Resolves explicit serve.models entries: maps the virtual whisper translation
 * alias to whispercpp-transcription + forces translate=true for SDK loadModel
 * (whisper modelConfig is flat whisper fields, not a nested whisperConfig object).
 * Exported for unit tests.
 */
export function resolveExplicitServeModel(
  type: string,
  config: Record<string, unknown>
): {
  sdkType: string
  endpointCategory: string
  config: Record<string, unknown>
} {
  if (type === SDCPP_VIDEO_TYPE) {
    return resolveSdcppVideoAlias(config)
  }

  if (type !== VIRTUAL_SDK_WHISPER_AUDIO_TRANSLATION) {
    return {
      sdkType: type,
      endpointCategory: endpointCategoryFor(type, config),
      config: { ...config }
    }
  }

  const out: Record<string, unknown> = { ...config }
  const nested = out['whisperConfig']
  if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
      out[k] = v
    }
    delete out['whisperConfig']
  }

  if (out['translate'] === false) {
    console.warn(
      'serve.models: whispercpp-audio-translation forces translate=true (ignoring translate=false)'
    )
  }
  out['translate'] = true

  return {
    sdkType: 'whispercpp-transcription',
    endpointCategory: 'audio-translation',
    config: out
  }
}

function resolveForAlias(
  alias: string,
  type: string,
  config: Record<string, unknown>
): ReturnType<typeof resolveExplicitServeModel> {
  try {
    return resolveExplicitServeModel(type, config)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`serve.models.${alias}.${message}`)
  }
}

function isConstantModelEntry(entry: unknown): entry is ConstantModelEntry {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    'model' in entry &&
    typeof (entry as Record<string, unknown>)['model'] === 'string'
  )
}

export function resolveModelConstant(alias: string, entry: ConstantModelEntry): ResolvedModelEntry {
  const model = loadModelConstants().get(entry.model)
  if (!model) {
    throw new Error(
      `serve.models.${alias}: unknown model constant "${entry.model}". ` +
        'Use a valid SDK model name (e.g. QWEN3_600M_INST_Q4).'
    )
  }

  const rawConfig = entry.config ?? {}
  rejectFallbackSrcInConfig(alias, rawConfig)
  const resolved = resolveForAlias(alias, entry.type || model.engine || model.addon, rawConfig)

  return {
    alias,
    modelSrc: model,
    sdkType: resolved.sdkType,
    endpointCategory: resolved.endpointCategory,
    isDefault: entry.default === true,
    preload: entry.preload !== false,
    ...modelFitPolicyOf(alias, entry.modelFitPolicy),
    ...fallbackSrcOf(alias, entry.fallbackSrc, model),
    config: resolveModelConfig(alias, resolved.config)
  }
}

function parseExplicitEntry(alias: string, entry: ExplicitModelEntry): ResolvedModelEntry {
  if (!entry.type) {
    throw new Error(`serve.models.${alias}: "type" is required`)
  }

  const rawConfig = entry.config ?? {}
  rejectFallbackSrcInConfig(alias, rawConfig)
  const resolved = resolveForAlias(alias, entry.type, rawConfig)

  if (!entry.src) {
    throw new Error(`serve.models.${alias}: "src" is required`)
  }
  const src = entry.src

  // Allow `entry.src` to be either a path or a known SDK model-constant name.
  // Constant names look like `WAN2_1_T2V_1_3B_FP16`; paths contain `/` or
  // start with `.`. If the string is a registered constant, swap in the
  // ModelConstant object so the P2P registry resolves it.
  const modelSrc: string | ModelConstant = loadModelConstants().get(src) ?? src

  return {
    alias,
    modelSrc,
    sdkType: resolved.sdkType,
    endpointCategory: resolved.endpointCategory,
    isDefault: entry.default === true,
    preload: entry.preload === true,
    ...modelFitPolicyOf(alias, entry.modelFitPolicy),
    ...fallbackSrcOf(alias, entry.fallbackSrc, modelSrc),
    config: resolveModelConfig(alias, resolved.config)
  }
}

function modelFitPolicyOf(
  alias: string,
  value: string | undefined
): { modelFitPolicy?: ModelFitPolicy } {
  if (value === undefined) return {}
  const parsed = modelFitPolicySchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(
      `serve.models.${alias}.modelFitPolicy: expected one of ${modelFitPolicySchema.options
        .map((option) => `"${option}"`)
        .join(', ')}, got "${value}"`
    )
  }
  return { modelFitPolicy: parsed.data }
}

function fallbackSrcOf(
  alias: string,
  value: unknown,
  modelSrc: string | ModelConstant
): { fallbackSrc?: string } {
  if (value === undefined) return {}
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`serve.models.${alias}.fallbackSrc: expected an HTTP URL or a local file path`)
  }
  const catalogModel = catalogModelOf(typeof modelSrc === 'string' ? modelSrc : modelSrc.src)
  if (!catalogModel) {
    throw new Error(
      `serve.models.${alias}.fallbackSrc: only applies to a catalog model. ` +
        '"src" must be an SDK model constant name or a catalogued registry:// URL to use it.'
    )
  }
  if (catalogModel.shardMetadata || catalogModel.companionSet) {
    throw new Error(
      `serve.models.${alias}.fallbackSrc: not supported for sharded or multi-file models`
    )
  }
  return { fallbackSrc: value }
}

// Same lookup as the SDK's loadModel, which validates a fallback against the catalog entry.
function catalogModelOf(src: string): ReturnType<typeof getModelByPath> {
  const registryPath = /^registry:\/\/[^/]+\/(.+)$/.exec(src)?.[1]
  return registryPath === undefined ? undefined : getModelByPath(registryPath)
}

// `config` is forwarded to the SDK as modelConfig, which rejects fallbackSrc as
// an unknown key.
function rejectFallbackSrcInConfig(alias: string, config: Record<string, unknown>): void {
  if ('fallbackSrc' in config) {
    throw new Error(
      `serve.models.${alias}.config.fallbackSrc: fallbackSrc is a load option, not a model ` +
        `config field. Set serve.models.${alias}.fallbackSrc instead.`
    )
  }
}

export function resolveDefaults(models: Map<string, ResolvedModelEntry>): Map<string, string> {
  const defaults = new Map<string, string>()

  for (const [alias, entry] of models) {
    if (entry.isDefault) {
      defaults.set(entry.sdkType, alias)
    }
  }

  return defaults
}

export function resolveModelAlias(
  serveConfig: ServeConfig,
  modelName: string | null | undefined
): ResolvedModelEntry | null {
  if (!modelName) return null

  const entry = serveConfig.models.get(modelName)
  if (entry) return entry

  for (const [, e] of serveConfig.models) {
    if (srcOf(e.modelSrc) === modelName) return e
  }

  return null
}

function srcOf(modelSrc: string | ModelConstant): string {
  return typeof modelSrc === 'string' ? modelSrc : modelSrc.src
}

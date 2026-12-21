import { imageEmbeddingConfigSchema } from '@/schemas/image-embedding'
import { stereoDepthConfigSchema } from '@/schemas/stereo-depth'
import { resolvedObjectPoseConfigSchema } from '@/schemas/object-pose'
import { instanceSegmentationConfigSchema } from '@/schemas/instance-segmentation'
import type { ZodSchema } from 'zod'
import {
  ModelType,
  type CanonicalModelType,
  type DevicePattern,
  type DeviceMatch,
  type RuntimeContext
} from '@/schemas/index'
import { llmConfigSchema, embedConfigSchema } from '@/schemas/llamacpp-config'
import {
  whisperConfigSchema,
  parakeetRuntimeConfigSchema,
  mossTranscribeConfigSchema
} from '@/schemas/transcription-config'
import { bciConfigSchema } from '@/schemas/bci-config'
import { ocrConfigSchema } from '@/schemas/ocr'
import { sdcppLoadConfigSchema } from '@/schemas/sdcpp-config'
import { vlaConfigSchema } from '@/schemas/vla'
import { decisionConfigSchema } from '@/schemas/decision'
import { rerankConfigSchema } from '@/schemas/rerank'
import { classificationConfigSchema } from '@/schemas/classification'
import { audioGenConfigSchema } from '@/schemas/audio-gen'

export const CANONICAL_TO_ALIAS: Record<CanonicalModelType, string> = {
  [ModelType.llamacppCompletion]: 'llm',
  [ModelType.llamacppEmbedding]: 'embeddings',
  [ModelType.llamacppDecision]: 'llamacpp-decision',
  [ModelType.llamacppRerank]: 'llamacpp-rerank',
  [ModelType.ggmlImageEmbedding]: 'ggml-image-embedding',
  [ModelType.ggmlStereoDepth]: 'ggml-stereo-depth',
  [ModelType.ggmlObjectPose]: 'ggml-object-pose',
  [ModelType.ggmlInstanceSegmentation]: 'ggml-instance-segmentation',
  [ModelType.whispercppTranscription]: 'whisper',
  [ModelType.bciWhispercppTranscription]: 'bci',
  [ModelType.parakeetTranscription]: 'parakeet',
  [ModelType.mossTranscribe]: 'moss-transcribe',
  [ModelType.nmtcppTranslation]: 'nmt',
  [ModelType.onnxTts]: 'tts',
  [ModelType.ttsGgml]: 'tts',
  [ModelType.ggmlOcr]: 'ocr',
  [ModelType.sdcppGeneration]: 'diffusion',
  [ModelType.audiogenGgml]: 'audiogen',
  [ModelType.ggmlVla]: 'vla',
  [ModelType.ggmlClassification]: 'classification'
}

export const MODEL_CONFIG_SCHEMAS: Partial<Record<CanonicalModelType, ZodSchema>> = {
  [ModelType.llamacppCompletion]: llmConfigSchema,
  [ModelType.llamacppEmbedding]: embedConfigSchema,
  [ModelType.llamacppDecision]: decisionConfigSchema,
  [ModelType.llamacppRerank]: rerankConfigSchema,
  [ModelType.ggmlImageEmbedding]: imageEmbeddingConfigSchema,
  [ModelType.ggmlStereoDepth]: stereoDepthConfigSchema,
  [ModelType.ggmlObjectPose]: resolvedObjectPoseConfigSchema,
  [ModelType.ggmlInstanceSegmentation]: instanceSegmentationConfigSchema,
  [ModelType.whispercppTranscription]: whisperConfigSchema,
  [ModelType.bciWhispercppTranscription]: bciConfigSchema,
  [ModelType.parakeetTranscription]: parakeetRuntimeConfigSchema.passthrough(),
  [ModelType.mossTranscribe]: mossTranscribeConfigSchema,
  [ModelType.ggmlOcr]: ocrConfigSchema,
  [ModelType.sdcppGeneration]: sdcppLoadConfigSchema,
  [ModelType.audiogenGgml]: audioGenConfigSchema,
  [ModelType.ggmlVla]: vlaConfigSchema,
  [ModelType.ggmlClassification]: classificationConfigSchema
}

// Ordered general → specific (later patterns override earlier)
export const BUILTIN_DEVICE_PATTERNS: DevicePattern[] = [
  {
    name: 'Android devices (default)',
    match: {
      platform: 'android'
    },
    defaults: {
      [ModelType.llamacppEmbedding]: { flashAttention: 'off' }
    }
  },
  {
    name: 'Pixel devices (default)',
    match: {
      platform: 'android',
      deviceBrand: 'google',
      deviceModelPrefix: 'Pixel'
    },
    defaults: {
      [ModelType.llamacppCompletion]: { device: 'cpu' },
      [ModelType.llamacppEmbedding]: { device: 'cpu' },
      [ModelType.llamacppDecision]: { device: 'cpu' },
      [ModelType.llamacppRerank]: { device: 'cpu' }
    }
  }
]

export function matchesPattern(ctx: RuntimeContext, match: DeviceMatch): boolean {
  if (match.platform !== undefined && ctx.platform !== match.platform) {
    return false
  }
  if (
    match.deviceBrand !== undefined &&
    ctx.deviceBrand?.toLowerCase() !== match.deviceBrand.toLowerCase()
  ) {
    return false
  }
  if (
    match.deviceModelPrefix !== undefined &&
    !(ctx.deviceModel?.startsWith(match.deviceModelPrefix) ?? false)
  ) {
    return false
  }
  if (
    match.deviceModelContains !== undefined &&
    !(ctx.deviceModel?.includes(match.deviceModelContains) ?? false)
  ) {
    return false
  }
  return true
}

export function findAllMatchingPatterns(
  ctx: RuntimeContext,
  patterns: DevicePattern[]
): DevicePattern[] {
  return patterns.filter((pattern) => matchesPattern(ctx, pattern.match))
}

export function getDefaultsFromPattern(
  modelType: CanonicalModelType,
  pattern: DevicePattern
): Record<string, unknown> | undefined {
  let defaults = pattern.defaults[modelType as keyof typeof pattern.defaults] as
    Record<string, unknown> | undefined

  if (!defaults) {
    const aliasKey = CANONICAL_TO_ALIAS[modelType]
    if (aliasKey && aliasKey in pattern.defaults) {
      defaults = pattern.defaults[aliasKey as keyof typeof pattern.defaults]
    }
  }

  return defaults
}

export type ConfigResolutionLog = {
  appliedPatterns: string[]
  mergedDefaults: Record<string, unknown>
  finalConfig: Record<string, unknown>
}

export function resolveModelConfigWithContext<T>(
  modelType: CanonicalModelType,
  userInput: Record<string, unknown>,
  ctx: RuntimeContext,
  userPatterns: DevicePattern[],
  builtinPatterns: DevicePattern[] = BUILTIN_DEVICE_PATTERNS,
  onLog?: (log: ConfigResolutionLog) => void
): T {
  // Find ALL matching patterns (general → specific order preserved)
  const matchingBuiltin = findAllMatchingPatterns(ctx, builtinPatterns)
  const matchingUser = findAllMatchingPatterns(ctx, userPatterns)

  // Merge in order: builtin patterns → user patterns → user input
  // Later values override earlier (more specific wins)
  const appliedPatterns: string[] = []
  let mergedDefaults: Record<string, unknown> = {}

  for (const pattern of matchingBuiltin) {
    const defaults = getDefaultsFromPattern(modelType, pattern)
    if (defaults) {
      appliedPatterns.push(pattern.name)
      mergedDefaults = { ...mergedDefaults, ...defaults }
    }
  }

  for (const pattern of matchingUser) {
    const defaults = getDefaultsFromPattern(modelType, pattern)
    if (defaults) {
      appliedPatterns.push(pattern.name)
      mergedDefaults = { ...mergedDefaults, ...defaults }
    }
  }

  // A pose override drops inherited grounding paths. Validate the caller's own paths below.
  if (modelType === ModelType.ggmlObjectPose && userInput['mode'] === 'pose') {
    delete mergedDefaults['textModelPath']
    delete mergedDefaults['mmprojPath']
  }

  const merged = {
    ...mergedDefaults,
    ...userInput
  }

  const schema = MODEL_CONFIG_SCHEMAS[modelType]
  const finalConfig = schema ? schema.parse(merged) : merged

  if (onLog) {
    onLog({
      appliedPatterns,
      mergedDefaults,
      finalConfig: finalConfig as Record<string, unknown>
    })
  }

  return finalConfig as T
}

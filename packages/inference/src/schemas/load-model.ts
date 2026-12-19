import { imageEmbeddingConfigSchema } from '@/schemas/image-embedding'
import { stereoDepthConfigSchema } from '@/schemas/stereo-depth'
import { objectPoseConfigSchema } from '@/schemas/object-pose'
import { grounding3DConfigSchema } from '@/schemas/grounding-3d'
import { instanceSegmentationConfigSchema } from '@/schemas/instance-segmentation'
import { z } from 'zod'
import type { Logger } from '@/logging'
import { trackedRequestSchema } from './request-base'
import {
  llmConfigBaseSchema,
  embedConfigBaseSchema,
  type LlmConfig,
  type EmbedConfig
} from './llamacpp-config'
import {
  whisperConfigSchema,
  parakeetLoadConfigSchema,
  mossTranscribeConfigSchema
} from './transcription-config'
import type { parakeetConfigSchema } from './transcription-config'
import { bciConfigSchema } from './bci-config'
import { nmtConfigBaseSchema, nmtConfigSchema } from './translation-config'
import {
  LEGACY_TTS_ONNX_MODEL_CONFIG_FIELDS,
  ttsAudio8LoadConfigSchema,
  ttsQwen3TtsLoadConfigSchema,
  ttsChatterboxLoadConfigSchema,
  ttsConfigSchema,
  ttsCosyvoice3LoadConfigSchema,
  ttsMossLoadConfigSchema,
  ttsMossSoundEffectLoadConfigSchema,
  ttsMossSpeechLoadConfigSchema,
  ttsParlerLoadConfigSchema,
  ttsSupertonicLoadConfigSchema
} from './text-to-speech'
import { ocrConfigSchema, refineOcrMainGpuSelector } from './ocr'
import {
  modelSrcInputSchema,
  modelInputToSrcSchema,
  modelInputToNameSchema,
  modelInputChecksum,
  MODEL_SOURCE_URI_HINT,
  type ModelDescriptor,
  type ModelSrcInput
} from './model-src-utils'
import {
  llmModelTypeSchema,
  whisperModelTypeSchema,
  bciModelTypeSchema,
  parakeetModelTypeSchema,
  mossTranscribeModelTypeSchema,
  embeddingsModelTypeSchema,
  nmtModelTypeSchema,
  ttsModelTypeSchema,
  ocrModelTypeSchema,
  diffusionModelTypeSchema,
  audioGenModelTypeSchema,
  vlaModelTypeSchema,
  classificationModelTypeSchema,
  ModelType,
  ModelTypeAliases,
  normalizeModelType,
  type CanonicalModelType,
  type ModelTypeInput
} from './model-types'
import { refineSdcppPerformanceLimits, sdcppConfigSchema, type SdcppConfig } from './sdcpp-config'
import { vlaConfigSchema } from './vla'
import { decisionConfigBaseSchema } from './decision'
import { rerankConfigBaseSchema } from './rerank'
import { classificationConfigSchema } from './classification'
import { audioGenConfigSchema } from '@/schemas/audio-gen'

// Set of all built-in model types (canonical + aliases) for catch-all exclusion
const builtInModelTypes = new Set([...Object.values(ModelType), ...Object.keys(ModelTypeAliases)])

export function isBuiltInModelType(modelType: unknown): boolean {
  return typeof modelType === 'string' && builtInModelTypes.has(modelType)
}
import { reloadConfigRequestSchema } from './reload-config'
import { modelFitPolicySchema, type ModelFitPolicy } from './model-fit-policy'

const MODEL_SRC_DESCRIPTION = `The model to load: a registry model constant for a built-in model, or a model source — ${MODEL_SOURCE_URI_HINT} — for HTTP, local, or P2P models.`

const loadModelCommonFields = {
  modelSrc: modelSrcInputSchema.describe(MODEL_SRC_DESCRIPTION),
  seed: z.boolean().optional(),
  fallbackSrc: z
    .string()
    .optional()
    .describe(
      'Alternate source — an HTTP URL or local file path — used to load a built-in registry model when it cannot be downloaded from the registry. The bytes are validated against the model checksum before use.'
    ),
  requireHttpChecksum: z.boolean().optional(),
  requireSecureTransport: z.boolean().optional(),
  modelFitPolicy: modelFitPolicySchema.optional()
}

const loadModelRequestCommonFields = {
  ...loadModelCommonFields,
  onProgress: z.unknown().optional(),
  logger: z.unknown().optional(),
  withProgress: z.boolean().optional(),
  requestId: z.string().min(1).optional()
}

const topLevelLoadModelOptionKeys = new Set([
  ...Object.keys(loadModelRequestCommonFields),
  'modelType',
  'modelConfig'
])

type ShapeSchema = { shape: Record<string, unknown> }

const modelConfigKeysByModelType = new Map<string, Set<string>>([
  [ModelType.llamacppCompletion, configKeys(llmConfigBaseSchema)],
  [ModelType.whispercppTranscription, configKeys(whisperConfigSchema)],
  [ModelType.bciWhispercppTranscription, configKeys(bciConfigSchema)],
  [ModelType.parakeetTranscription, configKeys(parakeetLoadConfigSchema)],
  [ModelType.mossTranscribe, configKeys(mossTranscribeConfigSchema)],
  [ModelType.llamacppEmbedding, configKeys(embedConfigBaseSchema)],
  [ModelType.llamacppDecision, configKeys(decisionConfigBaseSchema)],
  [ModelType.llamacppRerank, configKeys(rerankConfigBaseSchema)],
  [ModelType.ggmlImageEmbedding, configKeys(imageEmbeddingConfigSchema)],
  [ModelType.ggmlStereoDepth, configKeys(stereoDepthConfigSchema)],
  [ModelType.ggmlObjectPose, configKeys(objectPoseConfigSchema)],
  [ModelType.ggmlGrounding3D, configKeys(grounding3DConfigSchema)],
  [ModelType.ggmlInstanceSegmentation, configKeys(instanceSegmentationConfigSchema)],
  [ModelType.nmtcppTranslation, configKeys(...nmtConfigBaseSchema.options)],
  [
    ModelType.ttsGgml,
    configKeys(
      ttsChatterboxLoadConfigSchema,
      ttsSupertonicLoadConfigSchema,
      ttsParlerLoadConfigSchema,
      ttsCosyvoice3LoadConfigSchema,
      ttsAudio8LoadConfigSchema,
      ttsMossLoadConfigSchema,
      ttsMossSoundEffectLoadConfigSchema,
      ttsMossSpeechLoadConfigSchema,
      ttsQwen3TtsLoadConfigSchema,
      LEGACY_TTS_ONNX_MODEL_CONFIG_FIELDS
    )
  ],
  [ModelType.ggmlOcr, configKeys(ocrConfigSchema)],
  [ModelType.sdcppGeneration, configKeys(sdcppConfigSchema)],
  [ModelType.audiogenGgml, configKeys(...audioGenConfigSchema.options)],
  [ModelType.ggmlVla, configKeys(vlaConfigSchema)],
  [ModelType.ggmlClassification, configKeys(classificationConfigSchema)]
])

const misplacedLoadModelConfigGuard = z.unknown().superRefine((value, ctx) => {
  const keys = getMisplacedModelConfigKeys(value)
  if (keys.length === 0) return

  ctx.addIssue({
    code: 'custom',
    message:
      `Model config field "${keys[0]}" must be passed inside modelConfig. ` +
      `Did you mean ${keys.map((key) => `modelConfig.${key}`).join(', ')}?`
  })
})

function configKeys(...sources: (ShapeSchema | readonly string[])[]): Set<string> {
  const keys = sources.flatMap((source) =>
    isStringArray(source) ? source : Object.keys(source.shape)
  )
  return new Set(keys.filter((key) => !topLevelLoadModelOptionKeys.has(key)))
}

function isStringArray(source: ShapeSchema | readonly string[]): source is readonly string[] {
  return Array.isArray(source)
}

function getMisplacedModelConfigKeys(value: unknown): string[] {
  if (!isRecord(value) || typeof value['modelType'] !== 'string') return []
  const configKeys = modelConfigKeysByModelType.get(normalizeModelType(value['modelType']))
  if (!configKeys) return []
  return Object.keys(value).filter((key) => configKeys.has(key))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const loadBuiltinModelOptionsBaseSchema = z.union([
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.llamacppDecision),
      modelConfig: decisionConfigBaseSchema.optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.llamacppRerank),
      modelConfig: rerankConfigBaseSchema.optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: llmModelTypeSchema,
      modelConfig: llmConfigBaseSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: whisperModelTypeSchema,
      modelConfig: whisperConfigSchema.partial().strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: bciModelTypeSchema,
      modelConfig: bciConfigSchema.partial().strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: parakeetModelTypeSchema,
      modelConfig: parakeetLoadConfigSchema.optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: mossTranscribeModelTypeSchema,
      modelConfig: mossTranscribeConfigSchema.optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: embeddingsModelTypeSchema,
      modelConfig: embedConfigBaseSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: nmtModelTypeSchema,
      modelConfig: nmtConfigSchema
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: ttsModelTypeSchema,
      modelConfig: ttsConfigSchema
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: ocrModelTypeSchema,
      modelConfig: ocrConfigSchema
        .partial()
        .strict()
        .superRefine(refineOcrMainGpuSelector)
        .optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: diffusionModelTypeSchema,
      modelConfig: sdcppConfigSchema.strict().superRefine(refineSdcppPerformanceLimits).optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelSrc: modelSrcInputSchema.optional().describe(MODEL_SRC_DESCRIPTION),
      modelType: audioGenModelTypeSchema,
      modelConfig: audioGenConfigSchema
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: vlaModelTypeSchema,
      modelConfig: vlaConfigSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelSrc: modelSrcInputSchema.optional().describe(MODEL_SRC_DESCRIPTION),
      modelType: classificationModelTypeSchema,
      modelConfig: classificationConfigSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.ggmlImageEmbedding),
      modelConfig: imageEmbeddingConfigSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.ggmlStereoDepth),
      modelConfig: stereoDepthConfigSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.ggmlObjectPose),
      modelConfig: objectPoseConfigSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.ggmlGrounding3D),
      modelConfig: grounding3DConfigSchema.strict().optional()
    })
    .strict(),
  z
    .object({
      ...loadModelCommonFields,
      modelType: z.literal(ModelType.ggmlInstanceSegmentation),
      modelConfig: instanceSegmentationConfigSchema.strict().optional()
    })
    .strict()
])

// Custom plugin catch-all: any modelType string EXCEPT built-ins.
export const loadCustomPluginModelOptionsBaseSchema = z.object({
  ...loadModelCommonFields,
  modelType: z.string().refine((val) => !builtInModelTypes.has(val), {
    message: 'Built-in model types must use their specific schema'
  }),
  modelConfig: z.record(z.string(), z.unknown()).optional()
})

export const loadModelOptionsBaseSchema = z.union([
  loadBuiltinModelOptionsBaseSchema,
  loadCustomPluginModelOptionsBaseSchema
])

export const loadModelOptionsSchema = loadModelOptionsBaseSchema.transform((data) => ({
  ...data,
  seed: data.seed ?? false
}))

// Optional passthrough fields common to every load-model request branch. Spread
// this into each transform so a new one is added in a single place, not copied
// across every model type.
function optionalRequestFields(data: {
  modelSrc?: ModelSrcInput | undefined
  fallbackSrc?: string | undefined
  requireHttpChecksum?: boolean | undefined
  requireSecureTransport?: boolean | undefined
  modelFitPolicy?: ModelFitPolicy | undefined
  requestId?: string | undefined
}) {
  const sha256Checksum = modelInputChecksum(data.modelSrc)
  return {
    ...(sha256Checksum !== undefined && { sha256Checksum }),
    ...(data.fallbackSrc !== undefined && { fallbackSrc: data.fallbackSrc }),
    ...(data.requireHttpChecksum !== undefined && {
      requireHttpChecksum: data.requireHttpChecksum
    }),
    ...(data.requireSecureTransport !== undefined && {
      requireSecureTransport: data.requireSecureTransport
    }),
    ...(data.modelFitPolicy !== undefined && { modelFitPolicy: data.modelFitPolicy }),
    ...(data.requestId !== undefined && { requestId: data.requestId })
  }
}

export const loadBuiltinToRequestSchema = z.discriminatedUnion('modelType', [
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: llmModelTypeSchema,
      modelConfig: llmConfigBaseSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.llamacppCompletion,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: (data.modelConfig ?? {}) as LlmConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: whisperModelTypeSchema,
      modelConfig: whisperConfigSchema.partial().strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.whispercppTranscription,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: bciModelTypeSchema,
      modelConfig: bciConfigSchema.partial().strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.bciWhispercppTranscription,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: parakeetModelTypeSchema,
      modelConfig: parakeetLoadConfigSchema.optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.parakeetTranscription,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: mossTranscribeModelTypeSchema,
      modelConfig: mossTranscribeConfigSchema.optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.mossTranscribe,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: embeddingsModelTypeSchema,
      modelConfig: embedConfigBaseSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.llamacppEmbedding,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: (data.modelConfig ?? {}) as EmbedConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: nmtModelTypeSchema,
      modelConfig: nmtConfigSchema
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.nmtcppTranslation,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig:
        data.modelConfig.engine === 'Bergamot' && data.modelConfig.pivotModel
          ? {
              ...data.modelConfig,
              pivotModel: {
                ...data.modelConfig.pivotModel,
                modelSrc: modelInputToSrcSchema.parse(data.modelConfig.pivotModel.modelSrc)
              }
            }
          : data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: ttsModelTypeSchema,
      modelConfig: ttsConfigSchema
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ttsGgml,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: ocrModelTypeSchema,
      modelConfig: ocrConfigSchema
        .partial()
        .strict()
        .superRefine(refineOcrMainGpuSelector)
        .optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlOcr,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: diffusionModelTypeSchema,
      modelConfig: sdcppConfigSchema.strict().superRefine(refineSdcppPerformanceLimits).optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.sdcppGeneration,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelSrc: modelSrcInputSchema.optional().describe(MODEL_SRC_DESCRIPTION),
      modelType: audioGenModelTypeSchema,
      modelConfig: audioGenConfigSchema
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.audiogenGgml,
      modelSrc: data.modelSrc ? modelInputToSrcSchema.parse(data.modelSrc) : '',
      modelName: data.modelSrc ? modelInputToNameSchema.parse(data.modelSrc) : undefined,
      modelConfig: data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.llamacppDecision),
      modelConfig: decisionConfigBaseSchema.optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.llamacppDecision,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.llamacppRerank),
      modelConfig: rerankConfigBaseSchema.optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.llamacppRerank,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig,
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: vlaModelTypeSchema,
      modelConfig: vlaConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlVla,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelSrc: modelSrcInputSchema.optional().describe(MODEL_SRC_DESCRIPTION),
      modelType: classificationModelTypeSchema,
      modelConfig: classificationConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlClassification,
      modelSrc: data.modelSrc ? modelInputToSrcSchema.parse(data.modelSrc) : '',
      modelName: data.modelSrc ? modelInputToNameSchema.parse(data.modelSrc) : undefined,
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.ggmlImageEmbedding),
      modelConfig: imageEmbeddingConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlImageEmbedding,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.ggmlStereoDepth),
      modelConfig: stereoDepthConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlStereoDepth,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.ggmlObjectPose),
      modelConfig: objectPoseConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlObjectPose,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.ggmlGrounding3D),
      modelConfig: grounding3DConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlGrounding3D,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    })),
  z
    .object({
      ...loadModelRequestCommonFields,
      modelType: z.literal(ModelType.ggmlInstanceSegmentation),
      modelConfig: instanceSegmentationConfigSchema.strict().optional()
    })
    .strict()
    .transform((data) => ({
      type: 'loadModel' as const,
      modelType: ModelType.ggmlInstanceSegmentation,
      modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
      modelName: modelInputToNameSchema.parse(data.modelSrc),
      modelConfig: data.modelConfig ?? {},
      seed: data.seed ?? false,
      withProgress: data.withProgress ?? !!data.onProgress,
      ...optionalRequestFields(data)
    }))
])

export const loadCustomPluginToRequestSchema = z
  .object({
    ...loadModelRequestCommonFields,
    modelType: z.string().refine((val) => !builtInModelTypes.has(val), {
      message: 'Built-in model types must use their specific schema'
    }),
    modelConfig: z.record(z.string(), z.unknown()).optional()
  })
  .transform((data) => ({
    type: 'loadModel' as const,
    modelType: data.modelType,
    modelSrc: modelInputToSrcSchema.parse(data.modelSrc),
    modelName: modelInputToNameSchema.parse(data.modelSrc),
    modelConfig: data.modelConfig ?? {},
    seed: data.seed ?? false,
    withProgress: data.withProgress ?? !!data.onProgress,
    ...optionalRequestFields(data)
  }))

const loadModelOptionsToRequestBaseSchema = z.union([
  loadBuiltinToRequestSchema,
  loadCustomPluginToRequestSchema
])

export const loadModelOptionsToRequestSchema = misplacedLoadModelConfigGuard.pipe(
  loadModelOptionsToRequestBaseSchema
)

const commonModelConfigSchema = z
  .strictObject({
    type: z.literal('loadModel'),
    modelSrc: z.string().describe(MODEL_SRC_DESCRIPTION),
    modelName: z.string().optional(),
    withProgress: z.boolean().optional(),
    seed: z.boolean().optional(),
    sha256Checksum: z
      .string()
      .optional()
      .describe("The model descriptor's sha256Checksum, checked against the resolved file."),
    fallbackSrc: z
      .string()
      .optional()
      .describe(
        'Alternate source — an HTTP URL or local file path — used to load a built-in registry model when it cannot be downloaded from the registry. The bytes are validated against the model checksum before use.'
      ),
    requireHttpChecksum: z
      .boolean()
      .optional()
      .describe(
        'Reject a Hugging Face HTTP download that exposes no usable SHA-256 and has no sha256Checksum instead of downloading it unverified. Overrides the engine config for this call; defaults to the config value (false).'
      ),
    requireSecureTransport: z
      .boolean()
      .optional()
      .describe(
        'Reject plaintext http:// and HTTPS→HTTP downgrades for every HTTP source on this call (loopback exempt); when unset, only Hugging Face transport is hardened. Overrides the engine config for this call; defaults to the config value (false).'
      ),
    modelFitPolicy: modelFitPolicySchema
      .optional()
      .describe(
        "What the engine fitter's verdict does to this load: `log` reports it and loads anyway, `refuse` rejects a load the fitter projects will not fit, `off` skips the check. Overrides the engine config for this call; defaults to the config value (`log`)."
      )
  })
  .extend(trackedRequestSchema.shape)

// Request schemas for each model type (use canonical types since transforms normalize)
// Use base schemas (no defaults) for client-side validation.
// Server applies device defaults, then full schema defaults.
export const loadLlmModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.llamacppCompletion),
    modelConfig: llmConfigBaseSchema
  })
  .strict()

export const loadWhisperModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.whispercppTranscription),
    modelConfig: whisperConfigSchema
  })
  .strict()

export const loadBciModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.bciWhispercppTranscription),
    modelConfig: bciConfigSchema
  })
  .strict()

export const loadParakeetModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.parakeetTranscription),
    modelConfig: parakeetLoadConfigSchema.optional()
  })
  .strict()

export const loadMossTranscribeModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.mossTranscribe),
    modelConfig: mossTranscribeConfigSchema.optional()
  })
  .strict()

export const loadDecisionModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.llamacppDecision),
    modelConfig: decisionConfigBaseSchema.optional()
  })
  .strict()

export const loadRerankModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.llamacppRerank),
    modelConfig: rerankConfigBaseSchema.optional()
  })
  .strict()

export const loadEmbeddingsModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.llamacppEmbedding),
    modelConfig: embedConfigBaseSchema
  })
  .strict()

export const loadNmtModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.nmtcppTranslation),
    modelConfig: nmtConfigSchema
  })
  .strict()

export const loadTtsModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ttsGgml),
    modelConfig: ttsConfigSchema
  })
  .strict()

export const loadOcrModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlOcr),
    modelConfig: ocrConfigSchema.superRefine(refineOcrMainGpuSelector)
  })
  .strict()

export const loadDiffusionModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.sdcppGeneration),
    modelConfig: sdcppConfigSchema.superRefine(refineSdcppPerformanceLimits).optional()
  })
  .strict()

export const loadAudioGenModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.audiogenGgml),
    modelConfig: audioGenConfigSchema
  })
  .strict()

export const loadVlaModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlVla),
    modelConfig: vlaConfigSchema.optional()
  })
  .strict()

export const loadImageEmbeddingModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlImageEmbedding),
    modelConfig: imageEmbeddingConfigSchema.strict().optional()
  })
  .strict()

export const loadStereoDepthModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlStereoDepth),
    modelConfig: stereoDepthConfigSchema.strict().optional()
  })
  .strict()

export const loadObjectPoseModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlObjectPose),
    modelConfig: objectPoseConfigSchema.strict().optional()
  })
  .strict()

export const loadClassificationModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlClassification),
    modelConfig: classificationConfigSchema.optional()
  })
  .strict()

export const loadGrounding3DModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlGrounding3D),
    modelConfig: grounding3DConfigSchema.strict().optional()
  })
  .strict()

export const loadInstanceSegmentationModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.literal(ModelType.ggmlInstanceSegmentation),
    modelConfig: instanceSegmentationConfigSchema.strict().optional()
  })
  .strict()

// Custom plugin catch-all: accepts any modelType string EXCEPT built-ins
export const loadCustomPluginModelRequestSchema = commonModelConfigSchema
  .extend({
    modelType: z.string().refine((val) => !builtInModelTypes.has(val), {
      message: 'Built-in model types must use their specific schema'
    }),
    modelConfig: z.record(z.string(), z.unknown()).optional()
  })
  .meta({ title: 'LoadModelCustomPluginRequest' })

// Union of all load model request types (using z.union since each modelType accepts multiple values)
export const loadModelSrcRequestSchema = z
  .union([
    loadLlmModelRequestSchema,
    loadWhisperModelRequestSchema,
    loadBciModelRequestSchema,
    loadParakeetModelRequestSchema,
    loadMossTranscribeModelRequestSchema,
    loadEmbeddingsModelRequestSchema,
    loadDecisionModelRequestSchema,
    loadRerankModelRequestSchema,
    loadImageEmbeddingModelRequestSchema,
    loadStereoDepthModelRequestSchema,
    loadObjectPoseModelRequestSchema,
    loadGrounding3DModelRequestSchema,
    loadInstanceSegmentationModelRequestSchema,
    loadNmtModelRequestSchema,
    loadTtsModelRequestSchema,
    loadOcrModelRequestSchema,
    loadDiffusionModelRequestSchema,
    loadAudioGenModelRequestSchema,
    loadVlaModelRequestSchema,
    loadClassificationModelRequestSchema,
    loadCustomPluginModelRequestSchema
  ])
  .transform((data) => ({
    ...data,
    seed: data.seed ?? false
  }))
  .meta({ title: 'LoadModelSrcRequest' })

// Combined request schema: load new model OR reload config
export const loadModelRequestSchema = z.union([
  loadModelSrcRequestSchema,
  reloadConfigRequestSchema
])

export const loadModelResponseSchema = z.object({
  type: z.literal('loadModel'),
  success: z.boolean(),
  modelId: z.string().optional(),
  error: z.string().optional()
})

export const modelProgressUpdateSchema = z.object({
  type: z.literal('modelProgress'),
  downloaded: z.number(),
  total: z.number(),
  percentage: z.number(),
  downloadKey: z.string(),
  shardInfo: z
    .object({
      currentShard: z.number(),
      totalShards: z.number(),
      shardName: z.string(),
      overallDownloaded: z.number(),
      overallTotal: z.number(),
      overallPercentage: z.number()
    })
    .optional(),
  fileSetInfo: z
    .object({
      setKey: z.string(),
      currentFile: z.string(),
      fileIndex: z.number(),
      totalFiles: z.number(),
      overallDownloaded: z.number(),
      overallTotal: z.number(),
      overallPercentage: z.number()
    })
    .optional()
})

export const hyperdriveUrlSchema = z
  .string()
  .regex(
    /^pear:\/\/[0-9a-fA-F]{64}\/(.+)$/,
    'Invalid hyperdrive URL. Expected format: pear://64-char-hex-key/path/to/model.gguf'
  )
  .transform((url) => {
    const match = url.match(/^pear:\/\/([0-9a-fA-F]{64})\/(.+)$/)!
    return { key: match[1]!, path: match[2]! }
  })

/**
 * Schema for registry:// URLs (internal use only).
 * Users should use model constants from @qvac/sdk instead of raw URLs.
 * Format: registry://source/path/to/model.gguf
 */
export const registryUrlSchema = z
  .string()
  .regex(
    /^registry:\/\/([^/]+)\/(.+)$/,
    'Invalid registry URL. Expected format: registry://source/path/to/model.gguf'
  )
  .transform((url) => {
    const match = url.match(/^registry:\/\/([^/]+)\/(.+)$/)!
    return {
      registrySource: match[1]!,
      registryPath: match[2]! // Path without source prefix
    }
  })

const loadModelServerOptionsSchema = commonModelConfigSchema.extend({
  modelType: z.string(),
  modelConfig: z.record(z.string(), z.unknown()).optional()
})

export const loadModelServerParamsSchema = z.object({
  modelId: z.string(),
  modelPath: z.string(),
  options: loadModelServerOptionsSchema,
  artifacts: z.record(z.string(), z.string()).optional(),
  modelName: z.string().optional()
})

export type LoadModelServerParams = z.input<typeof loadModelServerParamsSchema>
export type LoadModelSrcRequest = z.infer<typeof loadModelSrcRequestSchema>
export type LoadModelRequest = z.infer<typeof loadModelRequestSchema>
export type LoadModelResponse = z.infer<typeof loadModelResponseSchema>
export type ModelProgressUpdate = z.infer<typeof modelProgressUpdateSchema>
/**
 * `loadModel` options for built-in model types.
 * Custom plugin types use {@link LoadCustomPluginModelOptions}.
 */
export type LoadModelOptions = z.input<typeof loadBuiltinModelOptionsBaseSchema> & {
  onProgress?: (progress: ModelProgressUpdate) => void
  logger?: Logger
}

/**
 * `loadModel` options for custom plugin model types (any non-built-in string).
 * Built-in model types use {@link LoadModelOptions}.
 */
export type LoadCustomPluginModelOptions<T extends string> = Omit<
  z.input<typeof loadCustomPluginModelOptionsBaseSchema>,
  'modelType'
> & {
  modelType: T extends ModelTypeInput ? never : T
  onProgress?: (progress: ModelProgressUpdate) => void
  logger?: Logger
}

/**
 * `loadModel` options when `modelType` is inferred from `modelSrc`.
 * `modelConfig` is broad; pass a descriptor with a literal `engine` for
 * per-engine narrowing.
 */
export type LoadModelDescriptorOnlyOptions = {
  modelSrc: ModelDescriptor
  modelType?: never
  modelConfig?: Record<string, unknown>
  seed?: boolean
  fallbackSrc?: string
  modelFitPolicy?: ModelFitPolicy
  onProgress?: (progress: ModelProgressUpdate) => void
  logger?: Logger
}

/**
 * Maps `S["engine"]` (canonical literal) to the matching `modelConfig` input
 * shape. Engines without a known literal fall through to
 * `Record<string, unknown>` (handled by {@link LoadModelDescriptorParam}).
 */
export type InferredConfig<S> = S extends {
  engine: typeof ModelType.llamacppCompletion
}
  ? z.input<typeof llmConfigBaseSchema>
  : S extends { engine: typeof ModelType.whispercppTranscription }
    ? Partial<z.input<typeof whisperConfigSchema>>
    : S extends { engine: typeof ModelType.bciWhispercppTranscription }
      ? Partial<z.input<typeof bciConfigSchema>>
      : S extends { engine: typeof ModelType.llamacppEmbedding }
        ? z.input<typeof embedConfigBaseSchema>
        : S extends { engine: typeof ModelType.nmtcppTranslation }
          ? z.input<typeof nmtConfigSchema>
          : S extends { engine: typeof ModelType.ttsGgml }
            ? z.input<typeof ttsConfigSchema>
            : S extends { engine: typeof ModelType.ggmlOcr }
              ? Partial<z.input<typeof ocrConfigSchema>>
              : S extends { engine: typeof ModelType.parakeetTranscription }
                ? z.input<typeof parakeetConfigSchema>
                : S extends { engine: typeof ModelType.mossTranscribe }
                  ? z.input<typeof mossTranscribeConfigSchema>
                  : S extends { engine: typeof ModelType.sdcppGeneration }
                    ? SdcppConfig
                    : S extends { engine: typeof ModelType.audiogenGgml }
                      ? z.input<typeof audioGenConfigSchema>
                      : S extends { engine: typeof ModelType.ggmlVla }
                        ? z.input<typeof vlaConfigSchema>
                        : S extends { engine: typeof ModelType.ggmlImageEmbedding }
                          ? z.input<typeof imageEmbeddingConfigSchema>
                          : S extends { engine: typeof ModelType.ggmlStereoDepth }
                            ? z.input<typeof stereoDepthConfigSchema>
                            : S extends { engine: typeof ModelType.ggmlObjectPose }
                              ? z.input<typeof objectPoseConfigSchema>
                              : S extends { engine: typeof ModelType.ggmlGrounding3D }
                                ? z.input<typeof grounding3DConfigSchema>
                                : S extends { engine: typeof ModelType.ggmlInstanceSegmentation }
                                  ? z.input<typeof instanceSegmentationConfigSchema>
                                  : Record<string, unknown>

/**
 * `loadModel` options for descriptors that preserve a literal `engine`.
 * `modelConfig` narrows via {@link InferredConfig}.
 */
export type LoadModelDescriptorInferredOptions<S extends ModelDescriptor> = {
  modelSrc: S
  modelType?: never
  modelConfig?: InferredConfig<S>
  seed?: boolean
  fallbackSrc?: string
  modelFitPolicy?: ModelFitPolicy
  onProgress?: (progress: ModelProgressUpdate) => void
  logger?: Logger
}

/**
 * Resolves to {@link LoadModelDescriptorInferredOptions} when `S["engine"]` is
 * a known canonical literal, otherwise widens to {@link LoadModelDescriptorOnlyOptions}.
 */
export type LoadModelDescriptorParam<S extends ModelDescriptor> = S extends {
  engine: CanonicalModelType
}
  ? LoadModelDescriptorInferredOptions<S>
  : Omit<LoadModelDescriptorOnlyOptions, 'modelSrc'> & { modelSrc: S }

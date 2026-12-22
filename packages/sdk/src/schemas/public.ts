// Public schema surface for `@qvac/sdk/schemas`. Stable, end-user-facing names
// (aliased from @qvac/inference's schemas) so consumers such as the CLI can import
// a model's `modelConfig` schema and read its field descriptions without depending
// on internal identifiers.

export {
  llmConfigBaseSchema as llamacppCompletionConfigSchema,
  embedConfigBaseSchema as llamacppEmbeddingConfigSchema,
  decisionConfigBaseSchema as llamacppDecisionConfigSchema,
  rerankConfigBaseSchema as llamacppRerankConfigSchema,
  imageEmbeddingConfigSchema as ggmlImageEmbeddingConfigSchema,
  type ImageEmbeddingConfig as GgmlImageEmbeddingConfig,
  stereoDepthConfigSchema as ggmlStereoDepthConfigSchema,
  type StereoDepthConfig as GgmlStereoDepthConfig,
  instanceSegmentationConfigSchema as ggmlInstanceSegmentationConfigSchema,
  type InstanceSegmentationConfig as GgmlInstanceSegmentationConfig,
  objectPoseConfigSchema as ggmlObjectPoseConfigSchema,
  type ObjectPoseConfig as GgmlObjectPoseConfig,
  modelSrcInputSchema as modelSourceSchema,
  type LlmConfigInput as LlamacppCompletionConfig,
  type EmbedConfigInput as LlamacppEmbeddingConfig,
  type DecisionConfigInput as LlamacppDecisionConfig,
  type RerankConfigInput as LlamacppRerankConfig,
  type ModelSrcInput as ModelSource
} from '@qvac/inference/surface'

// Resolve any model's `modelConfig` schema by model type (canonical, alias, or
// engine string) and read its field descriptions — the map is the single source
// of truth, so a newly added model type is available here automatically. Lets
// tools such as the CLI's `qvac sdk configure` document every addon's config
// without a hand-maintained per-addon list.
export { configSchemaForModelType, MODEL_CONFIG_SCHEMA_BY_TYPE } from '@qvac/inference/surface'

export {
  modelFitPolicySchema,
  modelFitStrategySchema,
  modelFitReserveBytesSchema,
  modelFitCheckInputSchema,
  loadModelFitSchema,
  modelFitConfigSchema,
  modelFitSettingsSchema,
  type ModelFitPolicy,
  type ModelFitStrategy,
  type ModelFitCheckInput,
  type LoadModelFit,
  type ModelFitConfig,
  type ModelFitSettings
} from '@qvac/inference/surface'

export { reasoningEffortSchema, type ReasoningEffort } from '@qvac/inference/surface'

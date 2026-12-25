import { Reranker, assessFit as embedAssessFit } from '@qvac/embed-llamacpp'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  definePlugin,
  defineHandler,
  ModelType,
  ADDON_EMBEDDING,
  rerankConfigSchema,
  rerankRequestSchema,
  rerankResponseSchema,
  type CreateModelParams
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger, getEngineLogger } from '@/logging/index'
import { isMobile } from '@/runtime/state'
import { stripMultiGpuKeys } from '@/utils/multi-gpu-mobile'
import { getFirstShardPath } from '@/utils/shard-utils'
import { rerank } from './ops/rerank'
import { rerankFitRequest } from './fit'
import { transformRerankConfig } from './helpers'

function createRerankModel(params: CreateModelParams): Reranker {
  const config = {
    ...transformRerankConfig(rerankConfigSchema.parse(params.modelConfig), params.reserveBytes)
  }
  if (isMobile()) {
    const stripped = stripMultiGpuKeys(config)
    if (stripped.length > 0) {
      getEngineLogger().warn(
        `[${ModelType.llamacppRerank}:${params.modelId}] Multi-GPU parameters (${stripped.join(', ')}) are not supported on mobile. Removing them from config; model will load with single-GPU defaults.`
      )
    }
  }
  const logger = createStreamLogger(params.modelId, ModelType.llamacppRerank)
  registerAddonLogger(params.modelId, ModelType.llamacppRerank, logger)
  return new Reranker({
    files: { model: [getFirstShardPath(params.modelPath)] },
    config,
    logger
  })
}

export const rerankPlugin = definePlugin({
  modelType: ModelType.llamacppRerank,
  displayName: 'Rerank (llama.cpp)',
  addonPackage: ADDON_EMBEDDING,
  loadConfigSchema: rerankConfigSchema,
  createModel: (params) => ({ model: createRerankModel(params) }),
  fitRequest: rerankFitRequest,
  assessFit: embedAssessFit,
  provides: [CAPABILITY_CONTRACTS.reranking],
  handlers: {
    rerank: defineHandler({
      requestSchema: rerankRequestSchema,
      responseSchema: rerankResponseSchema,
      streaming: false,
      cancel: { scope: 'model', hard: true },
      handler: rerank
    })
  },
  logging: {
    module: () => import('@qvac/embed-llamacpp/addonLogging'),
    namespace: ModelType.llamacppEmbedding
  }
})

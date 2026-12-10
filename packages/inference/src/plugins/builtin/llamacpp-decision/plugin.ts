import { DecisionEngine } from '@qvac/decision-ggml'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  definePlugin,
  defineHandler,
  ModelType,
  ADDON_DECISION,
  decisionConfigSchema,
  decisionLoadConfigSchema,
  decideRequestSchema,
  decideResponseSchema,
  type CreateModelParams,
  type DecisionConfigInput,
  type ResolveContext
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { getFirstShardPath } from '@/utils/shard-utils'
import { decide } from './ops/decide'
import { transformDecisionConfig } from './helpers'

function createDecisionModel(params: CreateModelParams): DecisionEngine {
  const config = transformDecisionConfig(
    decisionConfigSchema.parse(params.modelConfig ?? {}),
    params.artifacts?.['projectionModelPath']
  )
  const logger = createStreamLogger(params.modelId, ModelType.llamacppDecision)
  registerAddonLogger(params.modelId, ModelType.llamacppDecision, logger)
  return new DecisionEngine({
    files: { model: [getFirstShardPath(params.modelPath)] },
    config,
    logger
  })
}

export const decisionPlugin = definePlugin({
  modelType: ModelType.llamacppDecision,
  displayName: 'Decisions (llama.cpp)',
  addonPackage: ADDON_DECISION,
  loadConfigSchema: decisionLoadConfigSchema,

  async resolveConfig(cfg: DecisionConfigInput, ctx: ResolveContext) {
    const { projectionModelSrc, ...config } = cfg
    if (!projectionModelSrc) return { config }
    const projectionModelPath = await ctx.resolveModelPath(projectionModelSrc)
    return { config, artifacts: { projectionModelPath } }
  },

  createModel: (params) => ({ model: createDecisionModel(params) }),
  provides: [CAPABILITY_CONTRACTS.decision],
  handlers: {
    decide: defineHandler({
      requestSchema: decideRequestSchema,
      responseSchema: decideResponseSchema,
      streaming: false,
      cancel: { scope: 'model', hard: true },
      handler: decide
    })
  },
  logging: {
    module: () => import('@qvac/decision-ggml/addonLogging'),
    namespace: ModelType.llamacppDecision
  }
})

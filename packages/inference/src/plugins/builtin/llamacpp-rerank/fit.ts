import type { EmbedFitRequest } from '@qvac/embed-llamacpp'

import type { RerankConfig } from '@/schemas/index'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'
import { transformRerankConfig } from '@/plugins/builtin/llamacpp-rerank/helpers'
import { isMobile } from '@/runtime/state'
import { stripMultiGpuKeys } from '@/utils/multi-gpu-mobile'

/** The embed-llamacpp fit request for a rerank load, built from the config the load would use. */
export function rerankFitRequest(load: FitLoad): FitRequestPlan {
  if (load.isShardedModel) {
    return { unknown: 'the fitter reads one model file, and this model is split' }
  }

  const config = { ...transformRerankConfig((load.modelConfig ?? {}) as RerankConfig) }
  if (isMobile()) stripMultiGpuKeys(config)

  const request: EmbedFitRequest = {
    modelPath: load.modelPath,
    kind: 'rerank',
    config: config as unknown as Record<string, string>
  }
  return { request }
}

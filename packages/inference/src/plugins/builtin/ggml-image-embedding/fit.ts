import type { ClassificationFitRequest } from '@qvac/classification-ggml'

import { FIT_MARGIN_BYTES } from '@/model-fit/margin'
import { fitModelPath } from '@/model-fit/model-path'
import type { ImageEmbeddingConfig } from '@/schemas/index'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

/**
 * The MegaLoc fit request for a load, with the device and threads the load
 * would run with. The fitter takes an absolute model path only, while the load
 * also takes one relative to the working directory.
 */
export function imageEmbeddingFitRequest(load: FitLoad): FitRequestPlan {
  const config = (load.modelConfig ?? {}) as ImageEmbeddingConfig
  const request: ClassificationFitRequest = {
    modelPath: load.modelPath && fitModelPath(load.modelPath),
    ...(config.backend !== undefined && { backend: config.backend }),
    ...(config.threads !== undefined && { threads: config.threads }),
    marginBytes: FIT_MARGIN_BYTES
  }
  return { request }
}

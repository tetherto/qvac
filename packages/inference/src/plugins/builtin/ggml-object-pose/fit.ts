import type { ClassificationFitRequest } from '@qvac/classification-ggml'

import { FIT_MARGIN_BYTES } from '@/model-fit/margin'
import { fitModelPath } from '@/model-fit/model-path'
import type { ObjectPoseConfig } from '@/schemas/index'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

/**
 * The CleanPose fit request for a load, with the device and threads the load
 * would run with. The input size is fixed, so the request needs no workload.
 */
export function objectPoseFitRequest(load: FitLoad): FitRequestPlan {
  const config = (load.modelConfig ?? {}) as ObjectPoseConfig
  const request: ClassificationFitRequest = {
    modelPath: load.modelPath && fitModelPath(load.modelPath),
    ...(config.backend !== undefined && { backend: config.backend }),
    ...(config.threads !== undefined && { threads: config.threads }),
    marginBytes: FIT_MARGIN_BYTES
  }
  return { request }
}

import type { ClassificationFitRequest } from '@qvac/classification-ggml'

import { FIT_MARGIN_BYTES } from '@/model-fit/margin'
import { fitModelPath } from '@/model-fit/model-path'
import { instanceSegmentationConfigSchema } from '@/schemas/instance-segmentation'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

/**
 * Use the load's device and threads. The addon's default workload sizes a
 * 1280x720 image with up to 100 masks, the most a caller can request.
 * Larger images need more host memory even though the graph stays at 640x640.
 */
export function instanceSegmentationFitRequest(load: FitLoad): FitRequestPlan {
  const { backend, threads } = instanceSegmentationConfigSchema.parse(load.modelConfig ?? {})
  const request: ClassificationFitRequest = {
    modelPath: load.modelPath && fitModelPath(load.modelPath),
    ...(backend !== undefined && { backend }),
    ...(threads !== undefined && { threads }),
    marginBytes: FIT_MARGIN_BYTES
  }
  return { request }
}

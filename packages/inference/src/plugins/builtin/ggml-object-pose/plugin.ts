import { CleanPose, assessFit as classificationAssessFit } from '@qvac/classification-ggml'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  definePlugin,
  defineHandler,
  ModelType,
  ADDON_CLASSIFICATION,
  objectPoseConfigSchema,
  estimateObjectPoseRequestSchema,
  estimateObjectPoseResponseSchema
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { estimateObjectPose } from './ops/estimate-object-pose'
import { objectPoseFitRequest } from './fit'

export const objectPosePlugin = definePlugin({
  modelType: ModelType.ggmlObjectPose,
  displayName: 'Object pose (CleanPose)',
  addonPackage: ADDON_CLASSIFICATION,
  loadConfigSchema: objectPoseConfigSchema,
  fitRequest: objectPoseFitRequest,
  assessFit: classificationAssessFit,
  createModel(params) {
    const config = objectPoseConfigSchema.parse(params.modelConfig ?? {})
    const logger = createStreamLogger(params.modelId, ModelType.ggmlObjectPose)
    registerAddonLogger(params.modelId, ModelType.ggmlObjectPose, logger)
    const model = new CleanPose({
      modelPath: params.modelPath,
      ...(config.backend !== undefined && { backend: config.backend }),
      ...(config.threads !== undefined && { threads: config.threads }),
      logger
    })
    return { model }
  },
  provides: [CAPABILITY_CONTRACTS.objectPoseEstimation],
  handlers: {
    estimateObjectPose: defineHandler({
      requestSchema: estimateObjectPoseRequestSchema,
      responseSchema: estimateObjectPoseResponseSchema,
      streaming: false,
      // One native forward pass with no cancel point inside it. Cancelling
      // drops a queued request and discards the result of a running one.
      cancel: { scope: 'none' },
      handler: (request, _inputStream, context) => estimateObjectPose(request, context)
    })
  }
})

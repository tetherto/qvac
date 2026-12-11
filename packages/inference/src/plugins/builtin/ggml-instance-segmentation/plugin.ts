import { RtmDetIns, assessFit as classificationAssessFit } from '@qvac/classification-ggml'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { fitModelPath } from '@/model-fit/model-path'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  ADDON_CLASSIFICATION,
  ModelType,
  defineHandler,
  definePlugin,
  instanceSegmentationConfigSchema,
  segmentImageRequestSchema,
  segmentImageResponseSchema
} from '@/schemas/index'
import { segmentImage } from './ops/segment-image'

export const instanceSegmentationPlugin = definePlugin({
  modelType: ModelType.ggmlInstanceSegmentation,
  displayName: 'Instance segmentation (RTMDet-Ins-m)',
  addonPackage: ADDON_CLASSIFICATION,
  loadConfigSchema: instanceSegmentationConfigSchema,
  fitRequest(load) {
    const { backend, threads } = instanceSegmentationConfigSchema.parse(load.modelConfig ?? {})
    return {
      request: {
        modelPath: load.modelPath && fitModelPath(load.modelPath),
        ...(backend !== undefined && { backend }),
        ...(threads !== undefined && { threads })
      }
    }
  },
  assessFit: classificationAssessFit,
  createModel(params) {
    const { backend, threads } = instanceSegmentationConfigSchema.parse(params.modelConfig ?? {})
    const logger = createStreamLogger(params.modelId, ModelType.ggmlInstanceSegmentation)
    registerAddonLogger(params.modelId, ModelType.ggmlInstanceSegmentation, logger)
    return {
      model: new RtmDetIns({
        modelPath: params.modelPath,
        ...(backend !== undefined && { backend }),
        ...(threads !== undefined && { threads }),
        logger
      })
    }
  },
  provides: [CAPABILITY_CONTRACTS.instanceSegmentation],
  handlers: {
    segmentImage: defineHandler({
      requestSchema: segmentImageRequestSchema,
      responseSchema: segmentImageResponseSchema,
      streaming: false,
      cancel: { scope: 'none' },
      handler: (request, _inputStream, context) => segmentImage(request, context)
    })
  }
})

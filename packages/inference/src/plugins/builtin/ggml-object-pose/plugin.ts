import { CleanPose, assessFit as classificationAssessFit } from '@qvac/classification-ggml'
import Buffer from 'bare-buffer'
import { InferenceCancelledError } from '@/errors/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { fitModelPath } from '@/model-fit/model-path'
import { getModel } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/request-context'
import { generateRandomRequestId } from '@/runtime/request-id'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import { ADDON_CLASSIFICATION, ModelType } from '@/schemas/index'
import {
  estimateObjectPoseRequestSchema,
  estimateObjectPoseResponseSchema,
  objectPoseConfigSchema,
  type EstimateObjectPoseRequest,
  type EstimateObjectPoseResponse
} from '@/schemas/object-pose'
import {
  defineHandler,
  definePlugin,
  requestParent,
  type PluginHandlerContext
} from '@/schemas/plugin'
import { base64ToOwnedBytes, typedArrayToBase64 } from '@/utils/encoding'

export const objectPosePlugin = definePlugin({
  modelType: ModelType.ggmlObjectPose,
  displayName: 'Object pose (CleanPose)',
  addonPackage: ADDON_CLASSIFICATION,
  loadConfigSchema: objectPoseConfigSchema,
  fitRequest(load) {
    const { backend, threads } = objectPoseConfigSchema.parse(load.modelConfig ?? {})
    return {
      request: {
        modelPath: fitModelPath(load.modelPath),
        ...(backend !== undefined && { backend }),
        ...(threads !== undefined && { threads })
      }
    }
  },
  assessFit: classificationAssessFit,
  createModel(params) {
    const { backend, threads } = objectPoseConfigSchema.parse(params.modelConfig ?? {})
    const logger = createStreamLogger(params.modelId, ModelType.ggmlObjectPose)
    registerAddonLogger(params.modelId, ModelType.ggmlObjectPose, logger)
    return {
      model: new CleanPose({
        modelPath: params.modelPath,
        ...(backend !== undefined && { backend }),
        ...(threads !== undefined && { threads }),
        logger
      })
    }
  },
  provides: [CAPABILITY_CONTRACTS.objectPoseEstimation],
  handlers: {
    estimateObjectPose: defineHandler({
      requestSchema: estimateObjectPoseRequestSchema,
      responseSchema: estimateObjectPoseResponseSchema,
      streaming: false,
      cancel: { scope: 'none' },
      handler: (request, _inputStream, context) => estimateObjectPose(request, context)
    })
  }
})

async function estimateObjectPose(
  request: EstimateObjectPoseRequest,
  context?: PluginHandlerContext
): Promise<EstimateObjectPoseResponse> {
  const { modelId, requestId, sessionId, rgb, points, pixels, category, bankIndices } = request
  await using ctx = await getRequestRegistry().begin({
    requestId: requestId ?? generateRandomRequestId(),
    sessionId,
    ...requestParent(context),
    kind: 'objectPose',
    modelId
  })
  if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
  const model = getModel(modelId) as unknown as CleanPose
  const decode = (value: string) => base64ToOwnedBytes(value, 4, Buffer).buffer
  try {
    const pose = await model.infer({
      rgb: new Float32Array(decode(rgb)),
      points: new Float32Array(decode(points)),
      pixels: new Int32Array(decode(pixels)),
      category,
      ...(bankIndices === undefined ? {} : { bankIndices: new Int32Array(decode(bankIndices)) })
    })
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId)
    return {
      type: 'estimateObjectPose',
      rotation: typedArrayToBase64(pose.rotation, Buffer),
      translation: typedArrayToBase64(pose.translation, Buffer),
      size: typedArrayToBase64(pose.size, Buffer),
      keypoints: typedArrayToBase64(pose.keypoints, Buffer),
      nocs: typedArrayToBase64(pose.nocs, Buffer)
    }
  } catch (error) {
    if (ctx.signal.aborted) throw new InferenceCancelledError(ctx.requestId, {}, error)
    ctx.state = 'failed'
    throw error
  }
}

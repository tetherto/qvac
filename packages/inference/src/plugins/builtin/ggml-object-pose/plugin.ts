import os from 'bare-os'
import path from 'bare-path'
import { ModelLoadFailedError } from '@/errors/index'
import {
  CleanPose,
  WorldGround3D,
  assessFit as classificationAssessFit
} from '@qvac/classification-ggml'
import { worldGround3DFiles } from '@/models/worldground3d'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  definePlugin,
  defineHandler,
  ModelType,
  ADDON_CLASSIFICATION,
  resolvedObjectPoseConfigSchema,
  type ObjectPoseConfig,
  ground3DRequestSchema,
  ground3DResponseSchema,
  estimateObjectPoseRequestSchema,
  estimateObjectPoseResponseSchema
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { estimateObjectPose } from './ops/estimate-object-pose'
import { ground3D } from './ops/ground-3d'
import { checkObjectPoseBackend, objectPoseFitRequest, objectPoseOptions } from './fit'

const mobile = os.platform() === 'ios' || os.platform() === 'android'

export const objectPosePlugin = definePlugin({
  modelType: ModelType.ggmlObjectPose,
  displayName: 'Object pose and 3D grounding',
  addonPackage: ADDON_CLASSIFICATION,
  loadConfigSchema: resolvedObjectPoseConfigSchema,
  fitRequest: objectPoseFitRequest,
  assessFit: classificationAssessFit,
  async resolveConfig(config: ObjectPoseConfig, ctx) {
    const filename = path.basename(ctx.modelSrc.replace(/[?#].*$/, ''))
    const isGroundingHead = filename === worldGround3DFiles.modelPath
    if (
      (config.mode === 'grounding' || isGroundingHead) &&
      (mobile || ctx.platform === 'ios' || ctx.platform === 'android')
    ) {
      throw new ModelLoadFailedError('WorldGround3D is available on desktop only')
    }
    // Refuse here, before the 3 GB bundle downloads. CleanPose cannot load this head.
    if (isGroundingHead && config.mode !== 'grounding') {
      throw new ModelLoadFailedError("WorldGround3D requires modelConfig.mode: 'grounding'")
    }
    checkObjectPoseBackend(config)
    const { textModelSrc, projectionModelSrc, ...objectPoseConfig } = config
    const [textModelPath, projectionModelPath] = await Promise.all([
      textModelSrc ? ctx.resolveModelPath(textModelSrc) : Promise.resolve(undefined),
      projectionModelSrc ? ctx.resolveModelPath(projectionModelSrc) : Promise.resolve(undefined)
    ])
    return {
      config: objectPoseConfig,
      artifacts: {
        ...(textModelPath ? { textModelPath } : {}),
        ...(projectionModelPath ? { projectionModelPath } : {})
      }
    }
  },
  createModel(params) {
    const { mode, options } = objectPoseOptions(params)
    const logger = createStreamLogger(params.modelId, ModelType.ggmlObjectPose)
    registerAddonLogger(params.modelId, ModelType.ggmlObjectPose, logger)
    const model =
      mode === 'grounding'
        ? new WorldGround3D({ ...options, logger })
        : new CleanPose({ ...options, logger })
    return { model }
  },
  provides: [
    CAPABILITY_CONTRACTS.objectPoseEstimation,
    ...(!mobile ? [CAPABILITY_CONTRACTS.grounding3D] : [])
  ],
  handlers: {
    ground3D: defineHandler({
      requestSchema: ground3DRequestSchema,
      responseSchema: ground3DResponseSchema,
      streaming: false,
      cancel: { scope: 'model', hard: true },
      handler: (request, _inputStream, context) => ground3D(request, context)
    }),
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

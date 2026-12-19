import { WorldGround3D, assessFit } from '@qvac/classification-ggml'
import os from 'bare-os'
import { ModelLoadFailedError } from '@/errors/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  ADDON_CLASSIFICATION,
  ModelType,
  defineHandler,
  definePlugin,
  grounding3DConfigSchema,
  ground3DRequestSchema,
  ground3DResponseSchema
} from '@/schemas/index'
import { grounding3DFitRequest, grounding3DOptions } from './fit'
import { ground3D } from './ops/ground-3d'

const mobile = os.platform() === 'ios' || os.platform() === 'android'

export const grounding3DPlugin = definePlugin({
  modelType: ModelType.ggmlGrounding3D,
  displayName: '3D grounding (WorldGround3D-2B)',
  addonPackage: ADDON_CLASSIFICATION,
  loadConfigSchema: grounding3DConfigSchema.refine(
    () => !mobile,
    'WorldGround3D is available on desktop only'
  ),
  fitRequest: grounding3DFitRequest,
  assessFit,
  async resolveConfig(config, ctx) {
    if (ctx.platform === 'ios' || ctx.platform === 'android') {
      throw new ModelLoadFailedError('WorldGround3D is available on desktop only')
    }
    return { config }
  },
  createModel({ modelId, modelPath, modelConfig }) {
    const logger = createStreamLogger(modelId, ModelType.ggmlGrounding3D)
    registerAddonLogger(modelId, ModelType.ggmlGrounding3D, logger)
    return {
      model: new WorldGround3D({ ...grounding3DOptions({ modelPath, modelConfig }), logger })
    }
  },
  provides: mobile ? [] : [CAPABILITY_CONTRACTS.grounding3D],
  handlers: {
    ground3D: defineHandler({
      requestSchema: ground3DRequestSchema,
      responseSchema: ground3DResponseSchema,
      streaming: false,
      cancel: { scope: 'model', hard: true },
      handler: (request, _inputStream, context) => ground3D(request, context)
    })
  }
})

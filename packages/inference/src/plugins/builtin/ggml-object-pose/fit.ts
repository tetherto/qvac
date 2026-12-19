import path from 'bare-path'
import { ModelLoadFailedError } from '@/errors/index'
import { fitModelPath } from '@/model-fit/model-path'
import { worldGround3DFiles } from '@/models/worldground3d'
import { objectPoseConfigSchema, type ObjectPoseConfig } from '@/schemas/object-pose'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

export function isGroundingModel(modelPath: string, config: ObjectPoseConfig) {
  return (
    path.basename(modelPath) === worldGround3DFiles.modelPath ||
    config.textModelPath !== undefined ||
    config.mmprojPath !== undefined
  )
}

// The fitter and the loader must select the same model and companion files.
export function objectPoseOptions({
  modelPath,
  modelConfig
}: {
  modelPath: string
  modelConfig?: unknown
}) {
  const config = objectPoseConfigSchema.parse(modelConfig ?? {})
  const { backend, threads, textModelPath, mmprojPath } = config
  const options = {
    modelPath,
    ...(backend !== undefined && { backend }),
    ...(threads !== undefined && { threads })
  }
  if (!isGroundingModel(modelPath, config)) return options
  if (backend && /^opencl/i.test(backend.trim())) {
    throw new ModelLoadFailedError('WorldGround3D does not support OpenCL')
  }
  const dir = path.dirname(modelPath)
  return {
    ...options,
    textModelPath: textModelPath ?? path.join(dir, worldGround3DFiles.textModelPath),
    mmprojPath: mmprojPath ?? path.join(dir, worldGround3DFiles.mmprojPath)
  }
}

export function objectPoseFitRequest(load: FitLoad): FitRequestPlan {
  const options = objectPoseOptions(load)
  return {
    request: {
      ...options,
      modelPath: options.modelPath && fitModelPath(options.modelPath),
      ...('textModelPath' in options && {
        textModelPath: fitModelPath(options.textModelPath),
        mmprojPath: fitModelPath(options.mmprojPath)
      })
    }
  }
}

import path from 'bare-path'
import { ModelLoadFailedError } from '@/errors/index'
import { fitModelPath } from '@/model-fit/model-path'
import { worldGround3DFiles } from '@/models/worldground3d'
import { resolvedObjectPoseConfigSchema, type ObjectPoseConfig } from '@/schemas/object-pose'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

export function checkObjectPoseBackend({ mode, backend }: ObjectPoseConfig) {
  if (mode === 'grounding' && backend && /^opencl/i.test(backend.trim())) {
    throw new ModelLoadFailedError('WorldGround3D does not support OpenCL')
  }
}

// The fitter and the loader must select the same model and companion files.
export function objectPoseOptions({
  modelPath,
  modelConfig,
  artifacts
}: {
  modelPath: string
  modelConfig?: unknown
  artifacts?: Record<string, string> | undefined
}) {
  const config = resolvedObjectPoseConfigSchema.parse(modelConfig ?? {})
  checkObjectPoseBackend(config)
  const { mode, backend, threads } = config
  const options = {
    modelPath,
    ...(backend !== undefined && { backend }),
    ...(threads !== undefined && { threads })
  }
  if (mode === 'pose') return { mode, options } as const
  const dir = path.dirname(modelPath)
  return {
    mode,
    options: {
      ...options,
      textModelPath:
        artifacts?.['textModelPath'] ?? path.join(dir, worldGround3DFiles.textModelPath),
      mmprojPath:
        artifacts?.['projectionModelPath'] ?? path.join(dir, worldGround3DFiles.mmprojPath)
    }
  } as const
}

export function objectPoseFitRequest(load: FitLoad): FitRequestPlan {
  const { mode, options } = objectPoseOptions(load)
  return {
    request: {
      ...options,
      modelPath: options.modelPath && fitModelPath(options.modelPath),
      ...(mode === 'grounding' && {
        textModelPath: fitModelPath(options.textModelPath),
        mmprojPath: fitModelPath(options.mmprojPath)
      })
    }
  }
}

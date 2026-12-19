import path from 'bare-path'
import type { WorldGround3DOptions } from '@qvac/classification-ggml'
import { fitModelPath } from '@/model-fit/model-path'
import { worldGround3DFiles } from '@/models/worldground3d'
import { grounding3DConfigSchema } from '@/schemas/grounding-3d'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'

export function grounding3DOptions({
  modelPath,
  modelConfig
}: Pick<FitLoad, 'modelPath' | 'modelConfig'>): WorldGround3DOptions {
  const { backend, threads, textModelPath, mmprojPath } = grounding3DConfigSchema.parse(
    modelConfig ?? {}
  )
  const dir = path.dirname(modelPath)
  return {
    modelPath,
    textModelPath: textModelPath ?? path.join(dir, worldGround3DFiles.textModelPath),
    mmprojPath: mmprojPath ?? path.join(dir, worldGround3DFiles.mmprojPath),
    ...(backend !== undefined && { backend }),
    ...(threads !== undefined && { threads })
  }
}

export function grounding3DFitRequest(load: FitLoad): FitRequestPlan {
  const options = grounding3DOptions(load)
  return {
    request: {
      ...options,
      modelPath: fitModelPath(options.modelPath),
      textModelPath: fitModelPath(options.textModelPath),
      mmprojPath: fitModelPath(options.mmprojPath)
    }
  }
}

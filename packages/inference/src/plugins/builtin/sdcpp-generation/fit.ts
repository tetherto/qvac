import type {
  DiffusionFitRequest,
  EsrganFitRequest,
  SdConfig,
  WorldFitRequest
} from '@qvac/diffusion-cpp'

import { ModelLoadFailedError } from '@/errors/index'
import {
  assertUpscalerResolved,
  imageConfigFor,
  imageFilesFor,
  videoConfigFor,
  videoFilesFor
} from '@/plugins/builtin/sdcpp-generation/load-files'
import { toEsrganAddonConfig } from '@/plugins/builtin/sdcpp-generation/upscaler-config'
import { splitWorldConfig } from '@/plugins/builtin/sdcpp-generation/world-config'
import { getRuntimeContext, isMobile } from '@/runtime/state'
import type { SdcppConfig } from '@/schemas/index'
import type { FitLoad, FitRequestPlan } from '@/schemas/plugin'
import { getDarwinMajor } from '@/utils/darwin-version'
import { stripMultiGpuKeys } from '@/utils/multi-gpu-mobile'

/**
 * Frames to project a video load at. The fitter reads one frame when nothing
 * is passed, which projects image generation; `run` generates 33. The frame
 * count is a generation parameter, and this assessment sees load config alone.
 */
const DEFAULT_VIDEO_FRAMES = 33

/**
 * The largest workload the fitter sizes. A load accepts larger declared output
 * limits, and the fitter rejects a workload above these.
 */
const FIT_MAX_DIMENSION = 65536
const FIT_MAX_VIDEO_FRAMES = 4096

/**
 * The Darwin kernel major of macOS 15 and iOS 18. Before them, Core ML reads a
 * model's inputs only by loading it, and the fitter does not load models.
 */
const MODEL_DESCRIPTION_DARWIN_MAJOR = 24

/** A mobile load drops the multi-GPU keys before it runs. */
function forHost(config: SdConfig): SdConfig {
  if (isMobile()) stripMultiGpuKeys(config)
  return config
}

/**
 * The diffusion fit request for a load: the files and config each mode loads.
 * `darwinMajor` is the Darwin kernel major on macOS and iOS, `undefined`
 * elsewhere.
 */
export function sdcppFitRequest(
  load: FitLoad,
  darwinMajor = getDarwinMajor(getRuntimeContext().platform)
): FitRequestPlan {
  if (load.isShardedModel) {
    return { unknown: 'the fitter reads one model file, and this model is split' }
  }

  const config = (load.modelConfig ?? {}) as SdcppConfig
  const artifacts = load.artifacts

  if (config.mode === 'upscale') {
    const request: EsrganFitRequest = {
      mode: 'upscale',
      files: { esrgan: load.modelPath },
      config: toEsrganAddonConfig(config),
      workload: { upscaleRepeats: 1 }
    }
    return { request }
  }

  if (config.mode === 'world') {
    const taehv = artifacts?.['taehvModelPath']
    if (!taehv) {
      throw new ModelLoadFailedError(
        'modelConfig.taehvModelSrc is required in world mode. ' +
          'Provide the taew2_2 pixel decoder before loading the walk session.'
      )
    }
    // The fitter sizes the session from the scene's header, and a session
    // without a seed scene has none until worldCreateScene builds it.
    const scene = artifacts['seedScenePath']
    if (!scene) return { unknown: 'a world session without a seed scene has no scene to size' }
    const { fitSteps, session } = splitWorldConfig(config.world)
    const request: WorldFitRequest = {
      mode: 'world',
      files: { model: load.modelPath, taehv, scene },
      config: session,
      workload: { walkSteps: fitSteps }
    }
    return { request }
  }

  const vaeTiling = config.vaeTiling !== undefined && { vaeTiling: config.vaeTiling }

  if (config.mode === 'video') {
    // A context that declares all three output limits is sized at its largest clip.
    const boundedVideo = config.performanceMaxWidth !== undefined &&
      config.performanceMaxHeight !== undefined &&
      config.performanceMaxFrames !== undefined && {
        width: config.performanceMaxWidth,
        height: config.performanceMaxHeight,
        videoFrames: config.performanceMaxFrames
      }
    if (
      boundedVideo &&
      (boundedVideo.width > FIT_MAX_DIMENSION ||
        boundedVideo.height > FIT_MAX_DIMENSION ||
        boundedVideo.videoFrames > FIT_MAX_VIDEO_FRAMES)
    ) {
      return { unknown: 'the declared output limits exceed the largest workload the fitter sizes' }
    }
    const request: DiffusionFitRequest = {
      files: videoFilesFor(load.modelPath, artifacts),
      config: forHost(videoConfigFor(config)),
      workload: { ...vaeTiling, videoFrames: DEFAULT_VIDEO_FRAMES, ...boundedVideo }
    }
    return { request }
  }

  assertUpscalerResolved(config, artifacts)
  // The engine checks which image sizes a FLUX.2 Core ML denoiser accepts from
  // its model description, and rejects the load when it cannot read one. A
  // Core ML denoiser runs FLUX.2 when the load has an LLM text encoder, and
  // the SD UNet otherwise, which the engine sizes without its description.
  const coremlDenoiser =
    artifacts?.['coremlDiffusionModelPath'] ?? artifacts?.['coremlUnetModelPath']
  if (
    coremlDenoiser &&
    artifacts?.['llmModelPath'] &&
    darwinMajor !== undefined &&
    darwinMajor < MODEL_DESCRIPTION_DARWIN_MAJOR
  ) {
    return {
      unknown:
        'before macOS 15 and iOS 18 the fitter cannot read the image sizes a FLUX.2 Core ML ' +
        'denoiser accepts without loading it'
    }
  }
  const request: DiffusionFitRequest = {
    files: imageFilesFor(load.modelPath, artifacts),
    config: forHost(imageConfigFor(config)),
    workload: { ...vaeTiling, ...(config.upscaler !== undefined && { upscaleRepeats: 1 }) }
  }
  return { request }
}

import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import ImgStableDiffusion, {
  EsrganUpscaler,
  VideoStableDiffusion,
  assessFit as diffusionAssessFit,
  type SdConfig
} from '@qvac/diffusion-cpp'
import {
  definePlugin,
  defineHandler,
  sdcppLoadConfigSchema,
  diffusionRequestSchema,
  diffusionStreamResponseSchema,
  videoRequestSchema,
  videoStreamResponseSchema,
  upscaleRequestSchema,
  upscaleStreamResponseSchema,
  worldSceneRequestSchema,
  worldSceneStreamResponseSchema,
  worldStepRequestSchema,
  worldStepStreamResponseSchema,
  ModelType,
  ADDON_DIFFUSION,
  type CreateModelParams,
  type PluginModelResult,
  type ResolveContext,
  type ResolveResult,
  type SdcppConfig
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger, getEngineLogger } from '@/logging/index'
import { ModelLoadFailedError } from '@/errors/index'
import { isMobile } from '@/runtime/state'
import { stripMultiGpuKeys } from '@/utils/multi-gpu-mobile'
import {
  diffusion,
  markCoremlDiffusionModel
} from '@/plugins/builtin/sdcpp-generation/ops/diffusion'
import {
  markLtxVideoModel,
  markH3VideoModel,
  markMoeCapableVideoModel,
  video
} from '@/plugins/builtin/sdcpp-generation/ops/video'
import { upscale } from '@/plugins/builtin/sdcpp-generation/ops/upscale'
import {
  createWorldSession,
  worldCreateScene,
  worldScenePath,
  worldStep
} from '@/plugins/builtin/sdcpp-generation/ops/world'
import { sdcppFitRequest } from '@/plugins/builtin/sdcpp-generation/fit'
import {
  assertUpscalerResolved,
  imageConfigFor,
  imageFilesFor,
  videoConfigFor,
  videoFilesFor
} from '@/plugins/builtin/sdcpp-generation/load-files'
import { toEsrganAddonConfig } from '@/plugins/builtin/sdcpp-generation/upscaler-config'
import { splitWorldConfig } from '@/plugins/builtin/sdcpp-generation/world-config'
import {
  coremlSidecarRefusal,
  coremlSidecarSource
} from '@/plugins/builtin/sdcpp-generation/coreml'

// Wait for op cleanup before emitting completion.
async function* withCompletionFrame<TChunk, TResult>(
  stream: AsyncGenerator<TChunk, TResult>,
  complete: (result: TResult) => TChunk
): AsyncGenerator<TChunk> {
  try {
    let result = await stream.next()
    while (!result.done) {
      yield result.value
      result = await stream.next()
    }
    yield complete(result.value)
  } finally {
    await stream.return?.(undefined as never)
  }
}

type DiffusionArtifactKey =
  | 'clipLModelPath'
  | 'clipGModelPath'
  | 'clipVisionModelPath'
  | 't5XxlModelPath'
  | 'llmModelPath'
  | 'projectionModelPath'
  | 'vaeModelPath'
  | 'highNoiseDiffusionModelPath'
  | 'uncondModelPath'
  | 'tokenizerPath'
  | 'audioVaeModelPath'
  | 'embeddingsConnectorsModelPath'
  | 'esrganModelPath'
  | 'taehvModelPath'
  | 'seedScenePath'
  | 'taesdModelPath'
  | 'coremlDiffusionModelPath'
  | 'coremlUnetModelPath'
  | 'coremlTextEncoderModelPath'
  | 'coremlTaeDecoderModelPath'

/**
 * Stable-diffusion.cpp plugin for image diffusion, upscaling, and Wan video.
 *
 * Video mode is supported on React Native, but the QVAC-published Wan model
 * set is too large to load on typical mobile devices.
 */
export const diffusionPlugin = definePlugin({
  modelType: ModelType.sdcppGeneration,
  displayName: 'Image Generation & Upscaling (stable-diffusion.cpp)',
  addonPackage: ADDON_DIFFUSION,
  loadConfigSchema: sdcppLoadConfigSchema,
  fitRequest: sdcppFitRequest,
  assessFit: diffusionAssessFit,

  async resolveConfig(
    cfg: SdcppConfig,
    ctx: ResolveContext
  ): Promise<ResolveResult<SdcppConfig, DiffusionArtifactKey>> {
    if (cfg.projectionModelSrc && cfg.mode !== 'diffusion') {
      throw new ModelLoadFailedError(
        'modelConfig.projectionModelSrc requires diffusion mode. ' +
          "Use mode: 'diffusion' or remove projectionModelSrc."
      )
    }
    if (cfg.projectionModelSrc && !cfg.llmModelSrc) {
      throw new ModelLoadFailedError(
        'modelConfig.projectionModelSrc requires modelConfig.llmModelSrc for the LLM encoder.'
      )
    }
    if (cfg.uncondModelSrc && cfg.mode !== 'diffusion') {
      throw new ModelLoadFailedError(
        'modelConfig.uncondModelSrc is Ideogram 4 diffusion only. ' +
          "Use mode: 'diffusion' or remove uncondModelSrc."
      )
    }
    if (cfg.uncondModelSrc && (!cfg.llmModelSrc || !cfg.vaeModelSrc)) {
      throw new ModelLoadFailedError(
        'modelConfig.uncondModelSrc selects the Ideogram 4 layout and requires ' +
          'modelConfig.llmModelSrc (Qwen3-VL) and modelConfig.vaeModelSrc.'
      )
    }
    if (cfg.tokenizerSrc && cfg.mode !== 'diffusion') {
      throw new ModelLoadFailedError(
        'modelConfig.tokenizerSrc is MOSS-Image diffusion only. ' +
          "Use mode: 'diffusion' or remove tokenizerSrc."
      )
    }
    if (cfg.tokenizerSrc && (!cfg.llmModelSrc || !cfg.vaeModelSrc)) {
      throw new ModelLoadFailedError(
        'modelConfig.tokenizerSrc selects the MOSS-Image layout and requires ' +
          'modelConfig.llmModelSrc (Qwen3.5) and modelConfig.vaeModelSrc.'
      )
    }
    // Checked before any companion download, the sidecars being platform-bound.
    const coremlRefusal = coremlSidecarRefusal(cfg, ctx.platform)
    if (coremlRefusal) throw new ModelLoadFailedError(coremlRefusal)
    // A high-noise expert only has somewhere to go in the Wan 2.2 A14B video
    // layout: every other mode builds a model with no second-expert slot, and
    // embeddingsConnectorsModelSrc selects LTX-2 instead. Check it ahead of the
    // upscale early-return so a wrong layout fails loudly rather than
    // downloading a multi-gigabyte expert and dropping it in createModel.
    const isWan22MoeLayout = cfg.mode === 'video' && !cfg.embeddingsConnectorsModelSrc
    if (cfg.highNoiseDiffusionModelSrc && !isWan22MoeLayout) {
      throw new ModelLoadFailedError(
        'modelConfig.highNoiseDiffusionModelSrc selects the Wan 2.2 A14B ' +
          "mixture-of-experts video layout. It requires mode: 'video' and " +
          'cannot be combined with modelConfig.embeddingsConnectorsModelSrc ' +
          '(which selects the LTX-2 layout).'
      )
    }

    // ABot-World fields describe a walk session and have no meaning in any
    // other layout, so reject them up front rather than resolving files the
    // selected mode will drop.
    if (cfg.mode !== 'world') {
      const stray = (['taehvModelSrc', 'sceneSrc', 'world'] as const).find(
        (key) => cfg[key] !== undefined
      )
      if (stray) {
        throw new ModelLoadFailedError(
          `modelConfig.${stray} is ABot-World only. Use mode: 'world' or remove it.`
        )
      }
    } else {
      // The mirror of the rule above, as an ALLOW-list rather than a deny-list.
      // Only `config.world` and the four world artifact sources reach the walk
      // session; every other field the SCHEMA KNOWS is accepted by it and then
      // silently dropped.
      //
      // Scope worth being exact about: `sdcppConfigSchema` is not `.strict()`,
      // so a field it does not know — a typo'd `taehvModelSrcc`, say — is
      // stripped by Zod before this ever runs, and this list cannot see it.
      // That is whole-schema behaviour shared with every other mode, not
      // something world can change here. That splits into two kinds of harm, and a deny-list
      // would have to be extended by hand every time a diffusion or video field
      // is added:
      //   - compute keys such as `device: 'cpu'` — the escape hatch every other
      //     mode honours — hand back a GPU session with no feedback;
      //   - companion SOURCES such as `clipLModelSrc` are resolved below, which
      //     DOWNLOADS them, before createModel throws them away.
      const worldSupported = new Set([
        'mode',
        'taehvModelSrc',
        'sceneSrc',
        'world',
        't5XxlModelSrc',
        'vaeModelSrc'
      ])
      // Where world has a nested equivalent, name it — the rest just say so.
      const worldEquivalent: Record<string, string> = {
        device: 'world.backend',
        mainGpu: 'world.backend',
        backend: 'world.backend',
        threads: 'world.threads',
        offloadToCpu: 'world.offloadParamsToCpu',
        paramsBackend: 'world.paramsBackend',
        maxVram: 'world.maxVram',
        streamLayers: 'world.streamLayers',
        verbosity: 'world.verbosity'
      }
      const unsupported = Object.keys(cfg).filter(
        (key) => !worldSupported.has(key) && cfg[key as keyof typeof cfg] !== undefined
      )
      if (unsupported.length > 0) {
        const key = unsupported[0]!
        const pointer = worldEquivalent[key]
        throw new ModelLoadFailedError(
          `modelConfig.${key} does not reach the ABot-World session. ` +
            (pointer
              ? `Use modelConfig.${pointer} instead, which is forwarded to it.`
              : 'World mode accepts only taehvModelSrc, sceneSrc, t5XxlModelSrc, ' +
                'vaeModelSrc and the world block; nothing else reaches the walk ' +
                'session.') +
            (unsupported.length > 1 ? ` Also unsupported: ${unsupported.slice(1).join(', ')}.` : '')
        )
      }
      if (!cfg.taehvModelSrc) {
        throw new ModelLoadFailedError(
          'modelConfig.taehvModelSrc is required in world mode. Provide the taew2_2 ' +
            'pixel decoder before loading the walk session.'
        )
      }
      // A session that can neither walk an existing world nor build one is
      // inert; say so now rather than after downloading ~5.5 GB of DiT.
      if (!cfg.sceneSrc && (!cfg.t5XxlModelSrc || !cfg.vaeModelSrc)) {
        throw new ModelLoadFailedError(
          'World mode needs either modelConfig.sceneSrc (walk an existing world) or ' +
            'both modelConfig.t5XxlModelSrc (umT5-XXL) and modelConfig.vaeModelSrc ' +
            '(Wan2.2 VAE) so worldCreateScene can build one.'
        )
      }
    }

    // Standalone-upscaler mode never references auxiliary models: the primary
    // modelSrc IS the ESRGAN file. Skip resolution to avoid downloading
    // unused encoders/VAEs and to keep load fast.
    if (cfg.mode === 'upscale') {
      return { config: cfg }
    }

    const {
      clipLModelSrc,
      clipGModelSrc,
      clipVisionModelSrc,
      t5XxlModelSrc,
      llmModelSrc,
      projectionModelSrc,
      vaeModelSrc,
      highNoiseDiffusionModelSrc,
      uncondModelSrc,
      tokenizerSrc,
      audioVaeModelSrc,
      embeddingsConnectorsModelSrc,
      taehvModelSrc,
      sceneSrc,
      taesdModelSrc,
      coremlDiffusionModelSrc,
      coremlUnetModelSrc,
      coremlTextEncoderModelSrc,
      coremlTaeDecoderModelSrc,
      upscaler,
      ...rest
    } = cfg

    if (embeddingsConnectorsModelSrc && cfg.mode !== 'video') {
      throw new ModelLoadFailedError(
        'modelConfig.embeddingsConnectorsModelSrc selects the LTX-2 video ' +
          "layout and is only valid with mode: 'video'."
      )
    }
    if (audioVaeModelSrc && cfg.mode !== 'video') {
      throw new ModelLoadFailedError(
        "modelConfig.audioVaeModelSrc requires mode: 'video' (LTX-2 or MiniMax-H3)."
      )
    }
    // `t5XxlModelSrc` selects Wan and `llmModelSrc` is ignored for that layout.
    // Without T5, `llmModelSrc` plus the video VAE selects MiniMax-H3. Reject the
    // companions H3 cannot consume before any of them is downloaded.
    if (
      cfg.mode === 'video' &&
      !embeddingsConnectorsModelSrc &&
      (audioVaeModelSrc || (llmModelSrc && !t5XxlModelSrc))
    ) {
      if (!llmModelSrc || !vaeModelSrc) {
        throw new ModelLoadFailedError('MiniMax-H3 requires llmModelSrc and vaeModelSrc.')
      }
      if (
        t5XxlModelSrc ||
        highNoiseDiffusionModelSrc ||
        clipVisionModelSrc ||
        clipLModelSrc ||
        clipGModelSrc
      ) {
        throw new ModelLoadFailedError(
          'MiniMax-H3 cannot use Wan T5, high-noise, CLIP-vision or CLIP-L/G companions.'
        )
      }
    }

    // Video does not apply ESRGAN, so the whole `upscaler` object is dropped.
    // World does not either, but it REJECTS the field above rather than dropping
    // it silently, so it cannot reach here.
    const effectiveUpscaler = cfg.mode === 'video' ? undefined : upscaler
    const { modelSrc: esrganModelSrc, ...upscalerRuntime } = effectiveUpscaler ?? {}
    const runtimeConfig = {
      ...rest,
      ...(effectiveUpscaler && { upscaler: upscalerRuntime })
    } as SdcppConfig

    const sources = {
      clipLModelSrc,
      clipGModelSrc,
      clipVisionModelSrc,
      t5XxlModelSrc,
      llmModelSrc,
      projectionModelSrc,
      vaeModelSrc,
      highNoiseDiffusionModelSrc,
      uncondModelSrc,
      tokenizerSrc,
      audioVaeModelSrc,
      embeddingsConnectorsModelSrc,
      esrganModelSrc,
      taehvModelSrc,
      sceneSrc,
      taesdModelSrc,
      coremlDiffusionModelSrc,
      coremlUnetModelSrc,
      coremlTextEncoderModelSrc,
      coremlTaeDecoderModelSrc
    }
    const hasSources = Object.values(sources).some(Boolean)

    if (!hasSources) {
      return { config: runtimeConfig }
    }

    const resolve = ctx.resolveModelPath
    const [
      clipLModelPath,
      clipGModelPath,
      clipVisionModelPath,
      t5XxlModelPath,
      llmModelPath,
      projectionModelPath,
      vaeModelPath,
      highNoiseDiffusionModelPath,
      uncondModelPath,
      tokenizerPath,
      audioVaeModelPath,
      embeddingsConnectorsModelPath,
      esrganModelPath,
      taehvModelPath,
      seedScenePath,
      taesdModelPath,
      coremlDiffusionModelPath,
      coremlUnetModelPath,
      coremlTextEncoderModelPath,
      coremlTaeDecoderModelPath
    ] = await Promise.all([
      clipLModelSrc ? resolve(clipLModelSrc) : undefined,
      clipGModelSrc ? resolve(clipGModelSrc) : undefined,
      clipVisionModelSrc ? resolve(clipVisionModelSrc) : undefined,
      t5XxlModelSrc ? resolve(t5XxlModelSrc) : undefined,
      llmModelSrc ? resolve(llmModelSrc) : undefined,
      projectionModelSrc ? resolve(projectionModelSrc) : undefined,
      vaeModelSrc ? resolve(vaeModelSrc) : undefined,
      highNoiseDiffusionModelSrc ? resolve(highNoiseDiffusionModelSrc) : undefined,
      uncondModelSrc ? resolve(uncondModelSrc) : undefined,
      tokenizerSrc ? resolve(tokenizerSrc) : undefined,
      audioVaeModelSrc ? resolve(audioVaeModelSrc) : undefined,
      embeddingsConnectorsModelSrc ? resolve(embeddingsConnectorsModelSrc) : undefined,
      esrganModelSrc ? resolve(esrganModelSrc) : undefined,
      taehvModelSrc ? resolve(taehvModelSrc) : undefined,
      sceneSrc ? resolve(sceneSrc) : undefined,
      taesdModelSrc ? resolve(taesdModelSrc) : undefined,
      // Core ML sidecars are directories; a registry folder needs its trailing slash.
      coremlDiffusionModelSrc ? resolve(coremlSidecarSource(coremlDiffusionModelSrc)) : undefined,
      coremlUnetModelSrc ? resolve(coremlSidecarSource(coremlUnetModelSrc)) : undefined,
      coremlTextEncoderModelSrc
        ? resolve(coremlSidecarSource(coremlTextEncoderModelSrc))
        : undefined,
      coremlTaeDecoderModelSrc ? resolve(coremlSidecarSource(coremlTaeDecoderModelSrc)) : undefined
    ])

    return {
      config: runtimeConfig,
      artifacts: {
        ...(clipLModelPath && { clipLModelPath }),
        ...(clipGModelPath && { clipGModelPath }),
        ...(clipVisionModelPath && { clipVisionModelPath }),
        ...(t5XxlModelPath && { t5XxlModelPath }),
        ...(llmModelPath && { llmModelPath }),
        ...(projectionModelPath && { projectionModelPath }),
        ...(vaeModelPath && { vaeModelPath }),
        ...(highNoiseDiffusionModelPath && { highNoiseDiffusionModelPath }),
        ...(uncondModelPath && { uncondModelPath }),
        ...(tokenizerPath && { tokenizerPath }),
        ...(audioVaeModelPath && { audioVaeModelPath }),
        ...(embeddingsConnectorsModelPath && { embeddingsConnectorsModelPath }),
        ...(esrganModelPath && { esrganModelPath }),
        ...(taehvModelPath && { taehvModelPath }),
        ...(seedScenePath && { seedScenePath }),
        ...(taesdModelPath && { taesdModelPath }),
        ...(coremlDiffusionModelPath && { coremlDiffusionModelPath }),
        ...(coremlUnetModelPath && { coremlUnetModelPath }),
        ...(coremlTextEncoderModelPath && { coremlTextEncoderModelPath }),
        ...(coremlTaeDecoderModelPath && { coremlTaeDecoderModelPath })
      }
    }
  },

  createModel(params: CreateModelParams): PluginModelResult {
    const { modelId, modelPath, modelConfig, artifacts } = params
    const config = (modelConfig ?? {}) as SdcppConfig

    // no multi-gpu on mobile
    const forHost = (nativeConfig: SdConfig) => {
      if (!isMobile()) return nativeConfig
      const stripped = stripMultiGpuKeys(nativeConfig)
      if (stripped.length > 0) {
        getEngineLogger().warn(
          `[${ModelType.sdcppGeneration}:${modelId}] Multi-GPU parameters (${stripped.join(', ')}) are not supported on mobile (single-GPU device) — removing from config; model will load with single-GPU defaults`
        )
      }
      return nativeConfig
    }

    // Reject early with a clear error instead of letting the native addon fail
    // mid-load. Done before any logger / native side-effects so callers can
    // recover cleanly.
    assertUpscalerResolved(config, artifacts)

    const logger = createStreamLogger(modelId, ModelType.sdcppGeneration)
    registerAddonLogger(modelId, ModelType.sdcppGeneration, logger)

    if (config.mode === 'upscale') {
      const model = new EsrganUpscaler({
        files: { esrgan: modelPath },
        config: toEsrganAddonConfig(config),
        logger,
        opts: { stats: true }
      })
      return { model }
    }

    if (config.mode === 'world') {
      if (!artifacts?.['taehvModelPath']) {
        throw new ModelLoadFailedError(
          'modelConfig.taehvModelSrc is required in world mode. ' +
            'Provide the taew2_2 pixel decoder before loading the walk session.'
        )
      }

      // Only the `world` block reaches the native session. The flat
      // stable-diffusion.cpp keys describe a sampler pipeline the walk session
      // does not have, and unknown keys are silently ignored natively — so
      // forwarding them would look supported and do nothing.
      const model = createWorldSession({
        modelId,
        files: {
          model: modelPath,
          taehv: artifacts['taehvModelPath'],
          scene: worldScenePath(modelId)
        },
        config: splitWorldConfig(config.world).session,
        encoders: {
          t5: artifacts['t5XxlModelPath'],
          vae: artifacts['vaeModelPath']
        },
        seedScenePath: artifacts['seedScenePath'],
        logger
      })
      return { model }
    }

    if (config.mode === 'video') {
      const files = videoFilesFor(modelPath, artifacts)
      const model = new VideoStableDiffusion({
        files,
        config: forHost(videoConfigFor(config)),
        logger,
        opts: { stats: true }
      })
      if (files.embeddingsConnectors) markLtxVideoModel(model)
      else if (files.llm) markH3VideoModel(model)
      if (files.highNoiseDiffusionModel) markMoeCapableVideoModel(model)
      return { model }
    }

    const files = imageFilesFor(modelPath, artifacts)
    const model = new ImgStableDiffusion({
      files,
      config: forHost(imageConfigFor(config)),
      logger,
      opts: { stats: true }
    })
    if (files.coremlDiffusion) markCoremlDiffusionModel(model, 'coremlDiffusionModelSrc')
    else if (files.coremlUnet) markCoremlDiffusionModel(model, 'coremlUnetModelSrc')

    return { model }
  },

  provides: [
    CAPABILITY_CONTRACTS.imageGeneration,
    CAPABILITY_CONTRACTS.imageUpscaling,
    CAPABILITY_CONTRACTS.videoGeneration,
    CAPABILITY_CONTRACTS.worldSimulation
  ],
  handlers: {
    diffusionStream: defineHandler({
      requestSchema: diffusionRequestSchema,
      responseSchema: diffusionStreamResponseSchema,
      streaming: true,
      // sdcpp diffusion exposes a model-wide hard cancel — compute
      // is interrupted on the currently-running generation.
      cancel: { scope: 'model', hard: true },
      handler: (request, _inputStream, context) =>
        withCompletionFrame(diffusion(request, context), ({ requestId, stats }) => ({
          type: 'diffusionStream' as const,
          requestId,
          done: true,
          stats
        }))
    }),
    videoStream: defineHandler({
      requestSchema: videoRequestSchema,
      responseSchema: videoStreamResponseSchema,
      streaming: true,
      cancel: { scope: 'model', hard: true },
      handler: (request, _inputStream, context) =>
        withCompletionFrame(video(request, context), ({ stats }) => ({
          type: 'videoStream' as const,
          done: true,
          stats
        }))
    }),
    upscaleStream: defineHandler({
      requestSchema: upscaleRequestSchema,
      responseSchema: upscaleStreamResponseSchema,
      streaming: true,
      // sdcpp upscale path has no cancel surface today — we fall
      // back to soft-cancel.
      cancel: { scope: 'none' },
      handler: upscale
    }),
    worldStepStream: defineHandler({
      requestSchema: worldStepRequestSchema,
      responseSchema: worldStepStreamResponseSchema,
      streaming: true,
      // Block-granular, not mid-block: the engine has no abort hook, so the
      // current block finishes internally. Cancel stops frame delivery and
      // makes the step reject rather than resolve truncated, so it is a real
      // cancel from the caller's side — it just does not shorten the compute.
      cancel: { scope: 'model', hard: false },
      handler: worldStep
    }),
    worldSceneStream: defineHandler({
      requestSchema: worldSceneRequestSchema,
      responseSchema: worldSceneStreamResponseSchema,
      streaming: true,
      // Scene creation is uninterruptible — the engine accepts no abort
      // predicate for it, so the SDK falls back to soft-cancel.
      cancel: { scope: 'none' },
      handler: worldCreateScene
    })
  },

  logging: {
    module: () => import('@qvac/diffusion-cpp/addonLogging'),
    namespace: ModelType.sdcppGeneration
  }
})

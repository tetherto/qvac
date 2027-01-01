import TTSGgml from '@qvac/tts-ggml'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import {
  definePlugin,
  defineHandler,
  defineDuplexHandler,
  ttsRequestSchema,
  ttsResponseSchema,
  textToSpeechStreamRequestSchema,
  textToSpeechStreamResponseSchema,
  ModelType,
  ttsConfigSchema,
  ADDON_TTS,
  LEGACY_TTS_ONNX_MODEL_CONFIG_FIELDS,
  type CreateModelParams,
  type PluginModelResult,
  type ResolveContext,
  type ResolveResult,
  type TtsAudio8LoadConfig,
  type TtsChatterboxLoadConfig,
  type TtsCosyvoice3LoadConfig,
  type TtsMossLoadConfig,
  type TtsMossSpeechLoadConfig,
  type TtsMossSoundEffectRuntimeConfig,
  type TtsMossSpeechRuntimeConfig,
  type TtsParlerLoadConfig,
  type TtsQwen3TtsLoadConfig,
  type TtsSupertonicLoadConfig,
  type TtsRuntimeConfig,
  type TtsAudio8RuntimeConfig,
  type TtsChatterboxRuntimeConfig,
  type TtsCosyvoice3RuntimeConfig,
  type TtsMossRuntimeConfig,
  type TtsParlerRuntimeConfig,
  type TtsQwen3TtsRuntimeConfig,
  type TtsSupertonicRuntimeConfig
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger } from '@/logging/index'
import { TtsArtifactsRequiredError, LegacyTtsModelDeprecatedError } from '@/errors/index'
import { textToSpeech } from '@/plugins/builtin/tts-ggml/ops/text-to-speech'
import { textToSpeechStream } from '@/plugins/builtin/tts-ggml/ops/text-to-speech-stream'
import { toAddonInstruct } from '@/plugins/builtin/tts-ggml/ops/voice-options'
import { enableAutoLanguage } from './ops/supertonic-language'
import { ttsFitRequest } from '@/plugins/builtin/tts-ggml/fit'
import { attachModelExecutionMs } from '@/profiling/model-execution'
import type { TtsOpYield } from '@/utils/tts-stats'

// Everything a TTS frame carries beyond its `buffer`, forwarded verbatim from
// the op yield onto the wire frame: the base64 `pcm` the ops emit for int16
// engine audio (see `pcmFrame`) and the chunk metadata. Both handlers use it
// so the two response shapes cannot drift apart.
function ttsFrameMetadata(value: TtsOpYield) {
  return {
    ...(value.pcm !== undefined ? { pcm: value.pcm } : {}),
    ...(value.text !== undefined ? { text: value.text } : {}),
    ...(value.sampleRate !== undefined ? { sampleRate: value.sampleRate } : {}),
    ...(value.chunkIndex !== undefined ? { chunkIndex: value.chunkIndex } : {}),
    ...(typeof value.sentenceChunk === 'string' && value.sentenceChunk.length > 0
      ? { sentenceChunk: value.sentenceChunk }
      : {}),
    ...(value.isLast !== undefined ? { isLast: value.isLast } : {}),
    ...(value.speechTokenIds !== undefined ? { speechTokenIds: value.speechTokenIds } : {})
  }
}

function rejectLegacyOnnxFields(cfg: object) {
  const record = cfg as Record<string, unknown>
  const legacyFields = LEGACY_TTS_ONNX_MODEL_CONFIG_FIELDS.filter(
    (name) => record[name] !== undefined
  )
  if (legacyFields.length > 0) {
    throw new LegacyTtsModelDeprecatedError(legacyFields)
  }
}

function dirname(path: string) {
  const normalized = path.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return index === 0 ? '/' : '.'
  return path.slice(0, index)
}

// The load-only LavaSR fields: the two GGUF sources and, per stage, the Core
// ML model directory and compute policy. All four engines that run LavaSR
// take them, so one pick keeps the runtime configs free of them.
type TtsLavasrLoadFields = Pick<
  TtsChatterboxLoadConfig,
  | 'lavasrEnhancerModelSrc'
  | 'lavasrDenoiserModelSrc'
  | 'lavasrEnhancerCoremlModelPath'
  | 'lavasrEnhancerCoremlComputeUnits'
  | 'lavasrDenoiserCoremlModelPath'
  | 'lavasrDenoiserCoremlComputeUnits'
>

// Resolve the optional LavaSR enhancer/denoiser GGUFs shared by both engines.
// The Core ML model directories are host paths, not sources: they ride along
// as artifacts so createModel builds the addon's `enhancer` / `denoiser`
// options from one place.
async function resolveLavasrArtifacts(fields: TtsLavasrLoadFields, ctx: ResolveContext) {
  const {
    lavasrEnhancerModelSrc,
    lavasrDenoiserModelSrc,
    lavasrEnhancerCoremlModelPath,
    lavasrEnhancerCoremlComputeUnits,
    lavasrDenoiserCoremlModelPath,
    lavasrDenoiserCoremlComputeUnits
  } = fields
  const resolve = ctx.resolveModelPath
  const [lavasrEnhancerPath, lavasrDenoiserPath] = await Promise.all([
    lavasrEnhancerModelSrc ? resolve(lavasrEnhancerModelSrc) : Promise.resolve(undefined),
    lavasrDenoiserModelSrc ? resolve(lavasrDenoiserModelSrc) : Promise.resolve(undefined)
  ])

  return {
    ...(lavasrEnhancerPath ? { lavasrEnhancerPath } : {}),
    ...(lavasrDenoiserPath ? { lavasrDenoiserPath } : {}),
    ...(lavasrEnhancerCoremlModelPath !== undefined ? { lavasrEnhancerCoremlModelPath } : {}),
    ...(lavasrEnhancerCoremlComputeUnits !== undefined ? { lavasrEnhancerCoremlComputeUnits } : {}),
    ...(lavasrDenoiserCoremlModelPath !== undefined ? { lavasrDenoiserCoremlModelPath } : {}),
    ...(lavasrDenoiserCoremlComputeUnits !== undefined ? { lavasrDenoiserCoremlComputeUnits } : {})
  }
}

async function resolveChatterboxConfig(
  config: TtsChatterboxLoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  rejectLegacyOnnxFields(config)

  const {
    s3genModelSrc,
    referenceAudioSrc,
    mecabDictSrc,
    cangjieTsvSrc,
    lavasrEnhancerModelSrc,
    lavasrDenoiserModelSrc,
    lavasrEnhancerCoremlModelPath,
    lavasrEnhancerCoremlComputeUnits,
    lavasrDenoiserCoremlModelPath,
    lavasrDenoiserCoremlComputeUnits,
    ...runtime
  } = config
  if (!s3genModelSrc) {
    throw new TtsArtifactsRequiredError()
  }

  const resolve = ctx.resolveModelPath
  const [s3genPath, referenceAudioPath, mecabDictFilePath, cangjieTsvPath, lavasrArtifacts] =
    await Promise.all([
      resolve(s3genModelSrc),
      referenceAudioSrc ? resolve(referenceAudioSrc) : Promise.resolve(undefined),
      mecabDictSrc ? resolve(mecabDictSrc) : Promise.resolve(undefined),
      cangjieTsvSrc ? resolve(cangjieTsvSrc) : Promise.resolve(undefined),
      resolveLavasrArtifacts(
        {
          lavasrEnhancerModelSrc,
          lavasrDenoiserModelSrc,
          lavasrEnhancerCoremlModelPath,
          lavasrEnhancerCoremlComputeUnits,
          lavasrDenoiserCoremlModelPath,
          lavasrDenoiserCoremlComputeUnits
        },
        ctx
      )
    ])

  return {
    config: runtime,
    artifacts: {
      s3genPath,
      ...(referenceAudioPath ? { referenceAudioPath } : {}),
      ...(mecabDictFilePath ? { mecabDictPath: dirname(mecabDictFilePath) } : {}),
      ...(cangjieTsvPath ? { cangjieTsvPath } : {}),
      ...lavasrArtifacts
    }
  }
}

async function resolveSupertonicConfig(
  config: TtsSupertonicLoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  rejectLegacyOnnxFields(config)

  const {
    lavasrEnhancerModelSrc,
    lavasrDenoiserModelSrc,
    lavasrEnhancerCoremlModelPath,
    lavasrEnhancerCoremlComputeUnits,
    lavasrDenoiserCoremlModelPath,
    lavasrDenoiserCoremlComputeUnits,
    voiceJsonSrc,
    noiseNpySrc,
    ...runtime
  } = config
  const resolve = ctx.resolveModelPath
  const [lavasrArtifacts, voiceJsonPath, noiseNpyPath] = await Promise.all([
    resolveLavasrArtifacts(
      {
        lavasrEnhancerModelSrc,
        lavasrDenoiserModelSrc,
        lavasrEnhancerCoremlModelPath,
        lavasrEnhancerCoremlComputeUnits,
        lavasrDenoiserCoremlModelPath,
        lavasrDenoiserCoremlComputeUnits
      },
      ctx
    ),
    voiceJsonSrc ? resolve(voiceJsonSrc) : Promise.resolve(undefined),
    noiseNpySrc ? resolve(noiseNpySrc) : Promise.resolve(undefined)
  ])

  return {
    config: runtime,
    artifacts: {
      ...lavasrArtifacts,
      ...(voiceJsonPath ? { voiceJsonPath } : {}),
      ...(noiseNpyPath ? { noiseNpyPath } : {})
    }
  }
}

async function resolveParlerConfig(
  config: TtsParlerLoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  const {
    lavasrEnhancerModelSrc,
    lavasrDenoiserModelSrc,
    lavasrEnhancerCoremlModelPath,
    lavasrEnhancerCoremlComputeUnits,
    lavasrDenoiserCoremlModelPath,
    lavasrDenoiserCoremlComputeUnits,
    ...runtime
  } = config
  const lavasrArtifacts = await resolveLavasrArtifacts(
    {
      lavasrEnhancerModelSrc,
      lavasrDenoiserModelSrc,
      lavasrEnhancerCoremlModelPath,
      lavasrEnhancerCoremlComputeUnits,
      lavasrDenoiserCoremlModelPath,
      lavasrDenoiserCoremlComputeUnits
    },
    ctx
  )

  return { config: runtime, artifacts: lavasrArtifacts }
}

// CosyVoice3's multi-file layout (flow/HiFT GGUFs, voice.gguf, vocab.json,
// merges.txt) rides the primary model's registry companion set. The voice
// cloning add-ons are deliberately not in that set — they are a ~300 MB opt-in
// — so they are resolved here alongside the optional LavaSR sources.
async function resolveCosyvoice3Config(
  config: TtsCosyvoice3LoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  const {
    lavasrEnhancerModelSrc,
    lavasrDenoiserModelSrc,
    lavasrEnhancerCoremlModelPath,
    lavasrEnhancerCoremlComputeUnits,
    lavasrDenoiserCoremlModelPath,
    lavasrDenoiserCoremlComputeUnits,
    referenceAudioSrc,
    cosyvoice3S3tokModelSrc,
    cosyvoice3CampplusModelSrc,
    ...runtime
  } = config

  const resolve = ctx.resolveModelPath
  const [lavasrArtifacts, referenceAudioPath, cosyvoiceS3tokPath, cosyvoiceCampplusPath] =
    await Promise.all([
      resolveLavasrArtifacts(
        {
          lavasrEnhancerModelSrc,
          lavasrDenoiserModelSrc,
          lavasrEnhancerCoremlModelPath,
          lavasrEnhancerCoremlComputeUnits,
          lavasrDenoiserCoremlModelPath,
          lavasrDenoiserCoremlComputeUnits
        },
        ctx
      ),
      referenceAudioSrc ? resolve(referenceAudioSrc) : Promise.resolve(undefined),
      cosyvoice3S3tokModelSrc ? resolve(cosyvoice3S3tokModelSrc) : Promise.resolve(undefined),
      cosyvoice3CampplusModelSrc ? resolve(cosyvoice3CampplusModelSrc) : Promise.resolve(undefined)
    ])

  return {
    config: runtime,
    artifacts: {
      ...lavasrArtifacts,
      ...(referenceAudioPath ? { referenceAudioPath } : {}),
      ...(cosyvoiceS3tokPath ? { cosyvoiceS3tokPath } : {}),
      ...(cosyvoiceCampplusPath ? { cosyvoiceCampplusPath } : {})
    }
  }
}

async function resolveAudio8Config(
  config: TtsAudio8LoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  const { audio8CodecDecoderModelSrc, audio8CodecEncoderModelSrc, referenceAudioSrc, ...runtime } =
    config
  if (!audio8CodecDecoderModelSrc) {
    throw new TtsArtifactsRequiredError()
  }

  const resolve = ctx.resolveModelPath
  const [audio8CodecDecoderPath, audio8CodecEncoderPath, referenceAudioPath] = await Promise.all([
    resolve(audio8CodecDecoderModelSrc),
    audio8CodecEncoderModelSrc ? resolve(audio8CodecEncoderModelSrc) : Promise.resolve(undefined),
    referenceAudioSrc ? resolve(referenceAudioSrc) : Promise.resolve(undefined)
  ])

  return {
    config: runtime,
    artifacts: {
      audio8CodecDecoderPath,
      ...(audio8CodecEncoderPath ? { audio8CodecEncoderPath } : {}),
      ...(referenceAudioPath ? { referenceAudioPath } : {})
    }
  }
}

async function resolveQwen3TtsConfig(
  config: TtsQwen3TtsLoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  const { qwen3TtsCodecModelSrc, referenceAudioSrc, ...runtime } = config
  if (!qwen3TtsCodecModelSrc) {
    throw new TtsArtifactsRequiredError()
  }

  const resolve = ctx.resolveModelPath
  const [qwen3TtsCodecPath, referenceAudioPath] = await Promise.all([
    resolve(qwen3TtsCodecModelSrc),
    referenceAudioSrc ? resolve(referenceAudioSrc) : Promise.resolve(undefined)
  ])

  return {
    config: runtime,
    artifacts: {
      qwen3TtsCodecPath,
      ...(referenceAudioPath ? { referenceAudioPath } : {})
    }
  }
}

// Artifacts are a flat string map, so the per-speaker dialogue references ride
// under indexed keys; createModel reads them back in order.
const MOSS_DIALOGUE_REFERENCE_KEY = 'mossDialogueReferencePath'

function mossDialogueReferencePaths(artifacts: Record<string, string | undefined>) {
  const paths: string[] = []
  for (let index = 0; ; index++) {
    const path = artifacts[`${MOSS_DIALOGUE_REFERENCE_KEY}${index}`]
    if (!path) return paths
    paths.push(path)
  }
}

async function resolveMossConfig(
  config: TtsMossLoadConfig,
  ctx: ResolveContext
): Promise<ResolveResult<TtsRuntimeConfig>> {
  const {
    mossCodecDecoderModelSrc,
    mossCodecEncoderModelSrc,
    referenceAudioSrc,
    dialogueReferenceSrcs,
    ...runtime
  } = config
  if (!mossCodecDecoderModelSrc) {
    throw new TtsArtifactsRequiredError()
  }

  const resolve = ctx.resolveModelPath
  const [mossCodecDecoderPath, mossCodecEncoderPath, referenceAudioPath, dialogueReferencePaths] =
    await Promise.all([
      resolve(mossCodecDecoderModelSrc),
      mossCodecEncoderModelSrc ? resolve(mossCodecEncoderModelSrc) : Promise.resolve(undefined),
      referenceAudioSrc ? resolve(referenceAudioSrc) : Promise.resolve(undefined),
      Promise.all((dialogueReferenceSrcs ?? []).map((src) => resolve(src)))
    ])

  return {
    config: runtime,
    artifacts: {
      mossCodecDecoderPath,
      ...(mossCodecEncoderPath ? { mossCodecEncoderPath } : {}),
      ...(referenceAudioPath ? { referenceAudioPath } : {}),
      ...Object.fromEntries(
        dialogueReferencePaths.map((path, index) => [
          `${MOSS_DIALOGUE_REFERENCE_KEY}${index}`,
          path
        ])
      )
    }
  }
}

function ggmlBackendConfig(config: {
  backend?: string | undefined
  openclCacheDir?: string | undefined
}) {
  return {
    ...(config.backend !== undefined ? { backend: config.backend } : {}),
    ...(config.openclCacheDir !== undefined ? { openclCacheDir: config.openclCacheDir } : {})
  }
}

// Qwen3-TTS resolves `backend` as `cpu` or an exact device name: Fabric looks
// for a device literally named `auto` and fails the load. `auto` therefore
// becomes an omitted selector, so `useGpu` and `nGpuLayers` pick the device.
function qwen3TtsBackendConfig(config: { backend?: string | undefined }) {
  return config.backend !== undefined && config.backend.toLowerCase() !== 'auto'
    ? { backend: config.backend }
    : {}
}

// Build the optional LavaSR `files` entries from resolved artifacts. Supplying
// a path is what enables the stage in @qvac/tts-ggml — there is no on/off flag.
function lavasrFiles(artifacts: Record<string, string | undefined>) {
  const lavasrEnhancer = artifacts['lavasrEnhancerPath']
  const lavasrDenoiser = artifacts['lavasrDenoiserPath']
  return {
    ...(lavasrEnhancer ? { lavasrEnhancer } : {}),
    ...(lavasrDenoiser ? { lavasrDenoiser } : {})
  }
}

// The addon's `enhancer` / `denoiser` option objects, built only when a stage
// runs on Core ML: the GGUF itself travels in `files`, so the object carries
// just the compiled model directory and the compute policy the schema paired.
function lavasrCoremlOptions(artifacts: Record<string, string | undefined>) {
  const enhancerPath = artifacts['lavasrEnhancerCoremlModelPath']
  const denoiserPath = artifacts['lavasrDenoiserCoremlModelPath']
  return {
    ...(enhancerPath
      ? {
          enhancer: {
            type: 'lavasr' as const,
            coremlModelPath: enhancerPath,
            coremlComputeUnits: artifacts[
              'lavasrEnhancerCoremlComputeUnits'
            ] as TTSGgml.LavaSRCoreMLComputeUnits
          }
        }
      : {}),
    ...(denoiserPath
      ? {
          denoiser: {
            type: 'lavasr' as const,
            coremlModelPath: denoiserPath,
            coremlComputeUnits: artifacts[
              'lavasrDenoiserCoremlComputeUnits'
            ] as TTSGgml.LavaSRCoreMLComputeUnits
          }
        }
      : {})
  }
}

function createChatterboxModel(
  modelId: string,
  config: TtsChatterboxRuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const t3Model = params.modelPath
  const s3genModel = artifacts['s3genPath']
  const referenceAudioPath = artifacts['referenceAudioPath']
  const mecabDictPath = artifacts['mecabDictPath']
  const cangjieTsvPath = artifacts['cangjieTsvPath']

  if (!t3Model || !s3genModel) {
    throw new TtsArtifactsRequiredError()
  }

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_CHATTERBOX,
    files: {
      t3Model,
      s3genModel,
      ...(mecabDictPath ? { mecabDictPath } : {}),
      ...(cangjieTsvPath ? { cangjieTsvPath } : {}),
      ...lavasrFiles(artifacts)
    },
    ...lavasrCoremlOptions(artifacts),
    ...(referenceAudioPath ? { referenceAudio: referenceAudioPath } : {}),
    ...(config.streamChunkTokens !== undefined
      ? { streamChunkTokens: config.streamChunkTokens }
      : {}),
    ...(config.streamFirstChunkTokens !== undefined
      ? { streamFirstChunkTokens: config.streamFirstChunkTokens }
      : {}),
    ...(config.cfmSteps !== undefined ? { cfmSteps: config.cfmSteps } : {}),
    ...(config.cfgRate !== undefined ? { cfgRate: config.cfgRate } : {}),
    ...(config.streamLeftContextTokens !== undefined
      ? { streamLeftContextTokens: config.streamLeftContextTokens }
      : {}),
    ...(config.batchCfmSteps !== undefined ? { batchCfmSteps: config.batchCfmSteps } : {}),
    ...(config.nPredict !== undefined ? { nPredict: config.nPredict } : {}),
    ...(config.maxSentenceChars !== undefined ? { maxSentenceChars: config.maxSentenceChars } : {}),
    ...(config.crossfadeMs !== undefined ? { crossfadeMs: config.crossfadeMs } : {}),
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.topK !== undefined ? { topK: config.topK } : {}),
    ...(config.topP !== undefined ? { topP: config.topP } : {}),
    ...(config.repeatPenalty !== undefined ? { repeatPenalty: config.repeatPenalty } : {}),
    ...(config.exaggeration !== undefined ? { exaggeration: config.exaggeration } : {}),
    ...(config.cfgWeight !== undefined ? { cfgWeight: config.cfgWeight } : {}),
    ...(config.minP !== undefined ? { minP: config.minP } : {}),
    ...(config.voiceDir !== undefined ? { voiceDir: config.voiceDir } : {}),
    ...(config.nCtx !== undefined ? { nCtx: config.nCtx } : {}),
    ...(config.kvCacheType !== undefined ? { kvCacheType: config.kvCacheType } : {}),
    // Chatterbox has no pace channel; `speed` is its only rate control.
    ...(config.ttsSpeed !== undefined ? { speed: config.ttsSpeed } : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      language: config.language ?? 'en',
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...(config.outputSampleRate !== undefined
        ? { outputSampleRate: config.outputSampleRate }
        : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

function createSupertonicModel(
  modelId: string,
  config: TtsSupertonicRuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const supertonicModel = params.modelPath
  if (!supertonicModel) {
    throw new TtsArtifactsRequiredError()
  }

  const voiceJsonPath = artifacts['voiceJsonPath']
  const noiseNpyPath = artifacts['noiseNpyPath']

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_SUPERTONIC,
    files: { supertonicModel, ...lavasrFiles(artifacts) },
    ...lavasrCoremlOptions(artifacts),
    voice: config.voice ?? 'F1',
    // An external voice JSON overrides the baked preset above, and in-memory
    // style tensors override both.
    ...(voiceJsonPath ? { voiceJsonPath } : {}),
    ...(config.voiceStyleTtl !== undefined ? { voiceStyleTtl: config.voiceStyleTtl } : {}),
    ...(config.voiceStyleDp !== undefined ? { voiceStyleDp: config.voiceStyleDp } : {}),
    ...(noiseNpyPath ? { noiseNpyPath } : {}),
    ...(config.prewarmText !== undefined ? { prewarmText: config.prewarmText } : {}),
    ...(config.vulkanDevice !== undefined ? { vulkanDevice: config.vulkanDevice } : {}),
    // Native precision and environment controls, forwarded as given.
    ...(config.precision !== undefined ? { precision: config.precision } : {}),
    ...(config.f16Attn !== undefined ? { f16Attn: config.f16Attn } : {}),
    ...(config.f16Weights !== undefined ? { f16Weights: config.f16Weights } : {}),
    ...(config.kvAttnType !== undefined ? { kvAttnType: config.kvAttnType } : {}),
    ...(config.f16WeightsDenyList !== undefined
      ? { f16WeightsDenyList: config.f16WeightsDenyList }
      : {}),
    ...(config.vulkanEnvOverrides !== undefined
      ? { vulkanEnvOverrides: config.vulkanEnvOverrides }
      : {}),
    ...(config.streamChunkTokens !== undefined
      ? { streamChunkTokens: config.streamChunkTokens }
      : {}),
    ...(config.streamFirstChunkTokens !== undefined
      ? { streamFirstChunkTokens: config.streamFirstChunkTokens }
      : {}),
    ...(config.streamChunkTolerancePct !== undefined
      ? { streamChunkTolerancePct: config.streamChunkTolerancePct }
      : {}),
    ...(config.streamMinChunkTokens !== undefined
      ? { streamMinChunkTokens: config.streamMinChunkTokens }
      : {}),
    ...(config.ttsSpeed !== undefined ? { speed: config.ttsSpeed } : {}),
    // Supertonic conditions pace when the engine is built, so it arrives as a
    // constructor option rather than a per-request field.
    ...(config.pace !== undefined ? { pace: config.pace } : {}),
    ...(config.ttsNumInferenceSteps !== undefined
      ? { numInferenceSteps: config.ttsNumInferenceSteps }
      : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      language: config.language === 'auto' ? 'en' : (config.language ?? 'en'),
      // Supertonic defaults to CPU, but the addon rejects a stated `useGPU`
      // that contradicts `nGpuLayers`. Deriving the default from the layer
      // count keeps `nGpuLayers: 99` on its own usable instead of throwing.
      useGPU: config.useGpu ?? (config.nGpuLayers !== undefined && config.nGpuLayers !== 0),
      ...(config.outputSampleRate !== undefined
        ? { outputSampleRate: config.outputSampleRate }
        : {}),
      ...(config.vulkanCacheDir !== undefined ? { vulkanCacheDir: config.vulkanCacheDir } : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  if (config.language === 'auto') enableAutoLanguage(model)
  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

function createParlerModel(
  modelId: string,
  config: TtsParlerRuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const parlerModel = params.modelPath
  if (!parlerModel) {
    throw new TtsArtifactsRequiredError()
  }

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_PARLER,
    files: { parlerModel, ...lavasrFiles(artifacts) },
    ...lavasrCoremlOptions(artifacts),
    // Parler-only Core ML sidecar controls (load / reload, never per call).
    ...(config.coremlDecoder !== undefined ? { coremlDecoder: config.coremlDecoder } : {}),
    ...(config.coremlComputeUnits !== undefined
      ? { coremlComputeUnits: config.coremlComputeUnits }
      : {}),
    ...(config.coremlStrict !== undefined ? { coremlStrict: config.coremlStrict } : {}),
    ...(config.description !== undefined ? { description: config.description } : {}),
    ...(config.voiceDescription !== undefined ? { voiceDescription: config.voiceDescription } : {}),
    ...(config.voice !== undefined ? { voice: config.voice } : {}),
    ...(config.emotion !== undefined ? { emotion: config.emotion } : {}),
    ...(config.pitch !== undefined ? { pitch: config.pitch } : {}),
    ...(config.pace !== undefined ? { pace: config.pace } : {}),
    ...(config.expressivity !== undefined ? { expressivity: config.expressivity } : {}),
    ...(config.noise !== undefined ? { noise: config.noise } : {}),
    ...(config.reverb !== undefined ? { reverb: config.reverb } : {}),
    ...(config.quality !== undefined ? { quality: config.quality } : {}),
    ...(config.streamChunkTokens !== undefined
      ? { streamChunkTokens: config.streamChunkTokens }
      : {}),
    ...(config.streamFirstChunkTokens !== undefined
      ? { streamFirstChunkTokens: config.streamFirstChunkTokens }
      : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.topK !== undefined ? { topK: config.topK } : {}),
    ...(config.topP !== undefined ? { topP: config.topP } : {}),
    ...(config.maxFrames !== undefined ? { maxFrames: config.maxFrames } : {}),
    ...(config.minNewTokens !== undefined ? { minNewTokens: config.minNewTokens } : {}),
    ...(config.normalizeNumbers !== undefined ? { normalizeNumbers: config.normalizeNumbers } : {}),
    config: {
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...(config.outputSampleRate !== undefined
        ? { outputSampleRate: config.outputSampleRate }
        : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

function createCosyvoice3Model(
  modelId: string,
  config: TtsCosyvoice3RuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const cosyvoiceLlmModel = params.modelPath
  if (!cosyvoiceLlmModel) {
    throw new TtsArtifactsRequiredError()
  }

  const referenceAudioPath = artifacts['referenceAudioPath']
  const cosyvoiceS3tokModel = artifacts['cosyvoiceS3tokPath']
  const cosyvoiceCampplusModel = artifacts['cosyvoiceCampplusPath']

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_COSYVOICE3,
    // The LLM GGUF's registry companion set co-locates the flow/HiFT GGUFs,
    // voice.gguf, vocab.json and merges.txt next to it, so its containing
    // directory is the addon's model dir.
    files: {
      cosyvoiceModelDir: dirname(cosyvoiceLlmModel),
      cosyvoiceLlmModel,
      // Cloning add-ons live outside the companion set, so pass explicit paths
      // rather than relying on the addon's name-prefix discovery in the dir.
      ...(cosyvoiceS3tokModel ? { cosyvoiceS3tokModel } : {}),
      ...(cosyvoiceCampplusModel ? { cosyvoiceCampplusModel } : {}),
      ...lavasrFiles(artifacts)
    },
    ...lavasrCoremlOptions(artifacts),
    ...(referenceAudioPath ? { referenceAudio: referenceAudioPath } : {}),
    ...(config.promptText !== undefined ? { promptText: config.promptText } : {}),
    ...(config.emotion !== undefined ? { emotion: config.emotion } : {}),
    ...(config.pace !== undefined ? { pace: config.pace } : {}),
    ...(config.instruct !== undefined ? { instruct: toAddonInstruct(config.instruct) } : {}),
    ...(config.flowCutPrompt !== undefined ? { flowCutPrompt: config.flowCutPrompt } : {}),
    ...(config.vulkanDevice !== undefined ? { vulkanDevice: config.vulkanDevice } : {}),
    // Greedy LM decoding and a forced speech-token trajectory (replay).
    ...(config.greedy !== undefined ? { greedy: config.greedy } : {}),
    ...(config.forceSpeechTokens !== undefined
      ? { forceSpeechTokens: config.forceSpeechTokens }
      : {}),
    ...(config.streamChunkTokens !== undefined
      ? { streamChunkTokens: config.streamChunkTokens }
      : {}),
    ...(config.streamFirstChunkTokens !== undefined
      ? { streamFirstChunkTokens: config.streamFirstChunkTokens }
      : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...(config.outputSampleRate !== undefined
        ? { outputSampleRate: config.outputSampleRate }
        : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

function createAudio8Model(
  modelId: string,
  config: TtsAudio8RuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const audio8Lm = params.modelPath
  const audio8CodecDecoder = artifacts['audio8CodecDecoderPath']
  const audio8CodecEncoder = artifacts['audio8CodecEncoderPath']
  const referenceAudioPath = artifacts['referenceAudioPath']

  if (!audio8Lm || !audio8CodecDecoder) {
    throw new TtsArtifactsRequiredError()
  }

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_AUDIO8,
    files: {
      audio8Lm,
      audio8CodecDecoder,
      ...(audio8CodecEncoder ? { audio8CodecEncoder } : {})
    },
    ...(referenceAudioPath ? { referenceAudio: referenceAudioPath } : {}),
    ...(config.referenceText !== undefined ? { referenceText: config.referenceText } : {}),
    ...(config.greedy !== undefined ? { greedy: config.greedy } : {}),
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.topK !== undefined ? { topK: config.topK } : {}),
    ...(config.topP !== undefined ? { topP: config.topP } : {}),
    ...(config.maxFrames !== undefined ? { maxFrames: config.maxFrames } : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...(config.outputSampleRate !== undefined
        ? { outputSampleRate: config.outputSampleRate }
        : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

// The talker is the primary `modelPath` and the projector rides as an artifact.
// `language` goes in `config` like every engine's; the voice fields and the
// sampling knobs are constructor options, as @qvac/tts-ggml reads them.
function createQwen3TtsModel(
  modelId: string,
  config: TtsQwen3TtsRuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const qwen3TtsModel = params.modelPath
  const qwen3TtsCodec = artifacts['qwen3TtsCodecPath']
  const referenceAudioPath = artifacts['referenceAudioPath']

  if (!qwen3TtsModel || !qwen3TtsCodec) {
    throw new TtsArtifactsRequiredError()
  }

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_QWEN3_TTS,
    files: { qwen3TtsModel, qwen3TtsCodec },
    ...(referenceAudioPath ? { referenceAudio: referenceAudioPath } : {}),
    ...(config.referenceText !== undefined ? { referenceText: config.referenceText } : {}),
    ...(config.voice !== undefined ? { voice: config.voice } : {}),
    ...(config.instruct !== undefined ? { instruct: config.instruct } : {}),
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.topK !== undefined ? { topK: config.topK } : {}),
    ...(config.topP !== undefined ? { topP: config.topP } : {}),
    ...(config.repeatPenalty !== undefined ? { repeatPenalty: config.repeatPenalty } : {}),
    ...(config.maxFrames !== undefined ? { maxFrames: config.maxFrames } : {}),
    ...(config.maxReferenceSeconds !== undefined
      ? { maxReferenceSeconds: config.maxReferenceSeconds }
      : {}),
    ...(config.nCtx !== undefined ? { nCtx: config.nCtx } : {}),
    ...(config.interleaveText !== undefined ? { interleaveText: config.interleaveText } : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      ...(config.language !== undefined ? { language: config.language } : {}),
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...qwen3TtsBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

function createMossModel(
  modelId: string,
  config: TtsMossRuntimeConfig,
  params: CreateModelParams,
  artifacts: Record<string, string | undefined>
): PluginModelResult {
  const mossBackbone = params.modelPath
  const mossCodecDecoder = artifacts['mossCodecDecoderPath']
  const mossCodecEncoder = artifacts['mossCodecEncoderPath']
  const referenceAudioPath = artifacts['referenceAudioPath']
  const dialogueReferences = mossDialogueReferencePaths(artifacts)

  if (!mossBackbone || !mossCodecDecoder) {
    throw new TtsArtifactsRequiredError()
  }

  const logger = createStreamLogger(modelId, ModelType.ttsGgml)

  const model = new TTSGgml({
    engine: TTSGgml.ENGINE_MOSS,
    files: {
      mossBackbone,
      mossCodecDecoder,
      ...(mossCodecEncoder ? { mossCodecEncoder } : {})
    },
    ...(referenceAudioPath ? { referenceAudio: referenceAudioPath } : {}),
    ...(dialogueReferences.length > 0 ? { dialogueReferences } : {}),
    ...(config.durationTokens !== undefined ? { durationTokens: config.durationTokens } : {}),
    ...(config.streamChunkTokens !== undefined
      ? { streamChunkTokens: config.streamChunkTokens }
      : {}),
    // Context and generation budgets, then the text- and audio-channel samplers.
    ...(config.nCtx !== undefined ? { nCtx: config.nCtx } : {}),
    ...(config.maxNewTokens !== undefined ? { maxNewTokens: config.maxNewTokens } : {}),
    ...(config.textTemperature !== undefined ? { textTemperature: config.textTemperature } : {}),
    ...(config.textTopP !== undefined ? { textTopP: config.textTopP } : {}),
    ...(config.textTopK !== undefined ? { textTopK: config.textTopK } : {}),
    ...(config.audioTemperature !== undefined ? { audioTemperature: config.audioTemperature } : {}),
    ...(config.audioTopP !== undefined ? { audioTopP: config.audioTopP } : {}),
    ...(config.audioTopK !== undefined ? { audioTopK: config.audioTopK } : {}),
    ...(config.audioRepetitionPenalty !== undefined
      ? { audioRepetitionPenalty: config.audioRepetitionPenalty }
      : {}),
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      language: config.language ?? 'en',
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })

  registerAddonLogger(modelId, ModelType.ttsGgml, logger)
  return { model }
}

function createMossBatchModel(
  params: CreateModelParams,
  config: TtsMossSoundEffectRuntimeConfig | TtsMossSpeechRuntimeConfig
): PluginModelResult {
  if (!params.modelPath) throw new TtsArtifactsRequiredError()
  const codec = params.artifacts?.['mossSpeechCodecPath']
  if (config.ttsEngine === 'moss-speech' && !codec) throw new TtsArtifactsRequiredError()
  const logger = createStreamLogger(params.modelId, ModelType.ttsGgml)
  const model = new TTSGgml({
    engine: config.ttsEngine,
    files:
      config.ttsEngine === 'moss-sfx'
        ? { mossSoundEffect: params.modelPath }
        : { mossSpeechModel: params.modelPath, mossSpeechCodec: codec! },
    ...(config.threads !== undefined ? { threads: config.threads } : {}),
    ...(config.nGpuLayers !== undefined ? { nGpuLayers: config.nGpuLayers } : {}),
    ...(config.seed !== undefined ? { seed: config.seed } : {}),
    config: {
      ...(config.useGpu !== undefined ? { useGPU: config.useGpu } : {}),
      ...ggmlBackendConfig(config)
    },
    logger,
    opts: { stats: true },
    exclusiveRun: true
  })
  registerAddonLogger(params.modelId, ModelType.ttsGgml, logger)
  return { model }
}

export const ttsPlugin = definePlugin({
  modelType: ModelType.ttsGgml,
  displayName: 'TTS (GGML)',
  addonPackage: ADDON_TTS,
  loadConfigSchema: ttsConfigSchema,
  fitRequest: ttsFitRequest,
  assessFit: TTSGgml.assessFit,

  async resolveConfig(cfg: Record<string, unknown>, ctx: ResolveContext) {
    const { ttsEngine } = cfg as { ttsEngine?: string }

    // Same default as the former onnx-tts plugin: omitting `ttsEngine` → Chatterbox.
    if (ttsEngine === 'moss-sfx') return { config: cfg as TtsMossSoundEffectRuntimeConfig }
    if (ttsEngine === 'moss-speech') {
      const { mossSpeechCodecModelSrc, ...runtime } = cfg as TtsMossSpeechLoadConfig
      const mossSpeechCodecPath = await ctx.resolveModelPath(mossSpeechCodecModelSrc)
      return { config: runtime, artifacts: { mossSpeechCodecPath } }
    }
    if (ttsEngine === 'parler') {
      return resolveParlerConfig(cfg as TtsParlerLoadConfig, ctx)
    }
    if (ttsEngine === 'cosyvoice3') {
      return resolveCosyvoice3Config(cfg as TtsCosyvoice3LoadConfig, ctx)
    }
    if (ttsEngine === 'audio8') {
      return resolveAudio8Config(cfg as TtsAudio8LoadConfig, ctx)
    }
    if (ttsEngine === 'moss') {
      return resolveMossConfig(cfg as TtsMossLoadConfig, ctx)
    }
    if (ttsEngine === 'qwen3-tts') {
      return resolveQwen3TtsConfig(cfg as TtsQwen3TtsLoadConfig, ctx)
    }
    if (ttsEngine === 'supertonic') {
      return resolveSupertonicConfig(cfg as TtsSupertonicLoadConfig, ctx)
    }
    return resolveChatterboxConfig(cfg as TtsChatterboxLoadConfig, ctx)
  },

  createModel(params: CreateModelParams): PluginModelResult {
    const config = (params.modelConfig ?? {}) as TtsRuntimeConfig
    const artifacts = params.artifacts ?? {}

    if (config.ttsEngine === 'moss-sfx' || config.ttsEngine === 'moss-speech') {
      return createMossBatchModel(params, config)
    }
    if (config.ttsEngine === 'parler') {
      return createParlerModel(params.modelId, config, params, artifacts)
    }
    if (config.ttsEngine === 'cosyvoice3') {
      return createCosyvoice3Model(params.modelId, config, params, artifacts)
    }
    if (config.ttsEngine === 'audio8') {
      return createAudio8Model(params.modelId, config, params, artifacts)
    }
    if (config.ttsEngine === 'moss') {
      return createMossModel(params.modelId, config, params, artifacts)
    }
    if (config.ttsEngine === 'qwen3-tts') {
      return createQwen3TtsModel(params.modelId, config, params, artifacts)
    }
    if (config.ttsEngine === 'supertonic') {
      return createSupertonicModel(params.modelId, config, params, artifacts)
    }

    return createChatterboxModel(params.modelId, config, params, artifacts)
  },

  provides: [CAPABILITY_CONTRACTS.textToSpeech],
  handlers: {
    textToSpeech: defineHandler({
      requestSchema: ttsRequestSchema,
      responseSchema: ttsResponseSchema,
      streaming: true,
      cancel: { scope: 'model', hard: true },

      handler: async function* (request, _inputStream, context) {
        const stream = textToSpeech(request, context)
        try {
          let result = await stream.next()

          while (!result.done) {
            yield {
              type: 'textToSpeech' as const,
              buffer: result.value.buffer,
              done: false,
              ...ttsFrameMetadata(result.value)
            }
            result = await stream.next()
          }

          const { modelExecutionMs, stats, cancelled } = result.value
          yield attachModelExecutionMs(
            {
              type: 'textToSpeech' as const,
              buffer: [],
              done: true,
              stopReason: cancelled ? ('cancelled' as const) : ('completed' as const),
              ...(stats && { stats })
            },
            modelExecutionMs
          )
        } finally {
          await stream.return?.(undefined as never)
        }
      }
    }),

    textToSpeechStream: defineDuplexHandler({
      requestSchema: textToSpeechStreamRequestSchema,
      responseSchema: textToSpeechStreamResponseSchema,
      streaming: true,
      duplex: true,
      cancel: { scope: 'model', hard: true },

      handler: async function* (request, inputStream, context) {
        const stream = textToSpeechStream(request, inputStream, context)
        try {
          let result = await stream.next()

          while (!result.done) {
            yield {
              type: 'textToSpeechStream' as const,
              buffer: result.value.buffer,
              done: false,
              ...ttsFrameMetadata(result.value)
            }
            result = await stream.next()
          }

          const { modelExecutionMs, stats, cancelled } = result.value
          yield attachModelExecutionMs(
            {
              type: 'textToSpeechStream' as const,
              buffer: [],
              done: true,
              stopReason: cancelled ? ('cancelled' as const) : ('completed' as const),
              ...(stats && { stats })
            },
            modelExecutionMs
          )
        } finally {
          await stream.return?.(undefined as never)
        }
      }
    })
  },

  logging: {
    module: () => import('@qvac/tts-ggml/addonLogging'),
    namespace: ModelType.ttsGgml
  }
})

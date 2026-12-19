import { CAPABILITY_CONTRACTS, type CapabilityContract } from '@/schemas/capabilities'
import { ModelType, type CanonicalModelType } from '@/schemas/model-types'
import {
  ADDON_ASR,
  ADDON_AUDIOGEN,
  ADDON_BCI,
  ADDON_CLASSIFICATION,
  ADDON_DECISION,
  ADDON_DIFFUSION,
  ADDON_EMBEDDING,
  ADDON_LLM,
  ADDON_NMT,
  ADDON_OCR,
  ADDON_TTS,
  ADDON_VLA
} from '@/schemas/plugin'

/** What a build tool needs to know about a built-in plugin without loading it. */
export interface BuiltinPluginPackaging {
  readonly modelType: CanonicalModelType
  /** The native addon package the plugin loads. */
  readonly addonPackage: string
  /** The capability contracts the plugin declares in `provides`. */
  readonly provides: readonly CapabilityContract[]
}

function entry(
  modelType: CanonicalModelType,
  addonPackage: string,
  provides: readonly CapabilityContract[]
): BuiltinPluginPackaging {
  return Object.freeze({ modelType, addonPackage, provides: Object.freeze([...provides]) })
}

/**
 * The model type, addon package and capability contracts of every built-in
 * plugin, as data. A plugin module imports its native addon, so a build tool
 * that runs outside Bare reads this table instead of the plugin.
 */
export const BUILTIN_PLUGIN_PACKAGING: readonly BuiltinPluginPackaging[] = Object.freeze([
  entry(ModelType.llamacppCompletion, ADDON_LLM, [
    CAPABILITY_CONTRACTS.completion,
    CAPABILITY_CONTRACTS.fineTuning,
    CAPABILITY_CONTRACTS.translation
  ]),
  entry(ModelType.llamacppEmbedding, ADDON_EMBEDDING, [CAPABILITY_CONTRACTS.embedding]),
  entry(ModelType.ggmlImageEmbedding, ADDON_CLASSIFICATION, [CAPABILITY_CONTRACTS.embedding]),
  entry(ModelType.ggmlStereoDepth, ADDON_CLASSIFICATION, [
    CAPABILITY_CONTRACTS.stereoDepthEstimation
  ]),
  entry(ModelType.ggmlObjectPose, ADDON_CLASSIFICATION, [
    CAPABILITY_CONTRACTS.objectPoseEstimation
  ]),
  entry(ModelType.llamacppDecision, ADDON_DECISION, [CAPABILITY_CONTRACTS.decision]),
  entry(ModelType.llamacppRerank, ADDON_EMBEDDING, [CAPABILITY_CONTRACTS.reranking]),
  entry(ModelType.whispercppTranscription, ADDON_ASR, [CAPABILITY_CONTRACTS.transcription]),
  entry(ModelType.bciWhispercppTranscription, ADDON_BCI, [CAPABILITY_CONTRACTS.bciTranscription]),
  entry(ModelType.parakeetTranscription, ADDON_ASR, [CAPABILITY_CONTRACTS.transcription]),
  entry(ModelType.mossTranscribe, ADDON_ASR, [CAPABILITY_CONTRACTS.transcription]),
  entry(ModelType.nmtcppTranslation, ADDON_NMT, [CAPABILITY_CONTRACTS.translation]),
  entry(ModelType.ttsGgml, ADDON_TTS, [CAPABILITY_CONTRACTS.textToSpeech]),
  entry(ModelType.ggmlOcr, ADDON_OCR, [CAPABILITY_CONTRACTS.ocr]),
  entry(ModelType.sdcppGeneration, ADDON_DIFFUSION, [
    CAPABILITY_CONTRACTS.imageGeneration,
    CAPABILITY_CONTRACTS.imageUpscaling,
    CAPABILITY_CONTRACTS.videoGeneration,
    CAPABILITY_CONTRACTS.worldSimulation
  ]),
  entry(ModelType.audiogenGgml, ADDON_AUDIOGEN, [
    CAPABILITY_CONTRACTS.audioGeneration,
    CAPABILITY_CONTRACTS.audioUnderstanding
  ]),
  entry(ModelType.ggmlVla, ADDON_VLA, [CAPABILITY_CONTRACTS.visionLanguageAction]),
  entry(ModelType.ggmlClassification, ADDON_CLASSIFICATION, [CAPABILITY_CONTRACTS.classification]),
  entry(ModelType.ggmlGrounding3D, ADDON_CLASSIFICATION, [CAPABILITY_CONTRACTS.grounding3D]),
  entry(ModelType.ggmlInstanceSegmentation, ADDON_CLASSIFICATION, [
    CAPABILITY_CONTRACTS.instanceSegmentation
  ])
])

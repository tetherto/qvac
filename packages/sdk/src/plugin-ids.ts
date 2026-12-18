// Built-in plugin ids under the public @qvac/sdk name.

export const PLUGIN_LLM = '@qvac/sdk/llamacpp-completion/plugin' as const
export const PLUGIN_DECISION = '@qvac/sdk/llamacpp-decision/plugin' as const
export const PLUGIN_RERANK = '@qvac/sdk/llamacpp-rerank/plugin' as const
export const PLUGIN_IMAGE_EMBEDDING = '@qvac/sdk/ggml-image-embedding/plugin' as const
export const PLUGIN_STEREO_DEPTH = '@qvac/sdk/ggml-stereo-depth/plugin' as const
export const PLUGIN_OBJECT_POSE = '@qvac/sdk/ggml-object-pose/plugin' as const
export const PLUGIN_INSTANCE_SEGMENTATION = '@qvac/sdk/ggml-instance-segmentation/plugin' as const

export const PLUGIN_EMBEDDING = '@qvac/sdk/llamacpp-embedding/plugin' as const
export const PLUGIN_WHISPER = '@qvac/sdk/whispercpp-transcription/plugin' as const
export const PLUGIN_BCI = '@qvac/sdk/bci-whispercpp-transcription/plugin' as const
export const PLUGIN_MOSS_TRANSCRIBE = '@qvac/sdk/moss-transcribe/plugin' as const
const PLUGIN_PARAKEET = '@qvac/sdk/parakeet-transcription/plugin' as const
// Not in the generated contract's PluginId: conversation mode is TypeScript-only for now.
const PLUGIN_CONVERSATION = '@qvac/sdk/ggml-conversation/plugin' as const
export const PLUGIN_NMT = '@qvac/sdk/nmtcpp-translation/plugin' as const
export const PLUGIN_TTS = '@qvac/sdk/tts-ggml/plugin' as const
export const PLUGIN_OCR = '@qvac/sdk/ggml-ocr/plugin' as const
export const PLUGIN_DIFFUSION = '@qvac/sdk/sdcpp-generation/plugin' as const
export const PLUGIN_AUDIOGEN = '@qvac/sdk/audiogen-ggml/plugin' as const
export const PLUGIN_VLA = '@qvac/sdk/ggml-vla/plugin' as const
export const PLUGIN_CLASSIFICATION = '@qvac/sdk/ggml-classification/plugin' as const

export const SDK_DEFAULT_PLUGINS = [
  PLUGIN_LLM,
  PLUGIN_EMBEDDING,
  PLUGIN_IMAGE_EMBEDDING,
  PLUGIN_STEREO_DEPTH,
  PLUGIN_OBJECT_POSE,
  PLUGIN_INSTANCE_SEGMENTATION,
  PLUGIN_DECISION,
  PLUGIN_RERANK,
  PLUGIN_WHISPER,
  PLUGIN_BCI,
  PLUGIN_PARAKEET,
  PLUGIN_CONVERSATION,
  PLUGIN_MOSS_TRANSCRIBE,
  PLUGIN_NMT,
  PLUGIN_TTS,
  PLUGIN_OCR,
  PLUGIN_DIFFUSION,
  PLUGIN_AUDIOGEN,
  PLUGIN_VLA,
  PLUGIN_CLASSIFICATION
] as const

export type BuiltinPlugin = (typeof SDK_DEFAULT_PLUGINS)[number]

import { z } from 'zod'
import {
  ModelType,
  VERBOSITY,
  SUPPORTED_AUDIO_FORMATS,
  AUDIOGEN_ENGINES,
  AUDIOGEN_TASK_TYPES,
  AUDIOGEN_EDIT_OPERATIONS,
  AUDIOGEN_REPAINT_MODES,
  AUDIOGEN_TRACKS,
  AUDIOGEN_OUTPUT_FORMATS,
  AUDIOGEN_MINIMAX_COREML_COMPUTE_UNITS,
  TTS_ENGINES,
  TTS_PACES,
  TTS_PARLER_EMOTIONS,
  TTS_SENTENCE_DELIMITER_PRESETS,
  TTS_CHATTERBOX_LANGUAGES,
  TTS_SUPERTONIC_LANGUAGES,
  TTS_COSYVOICE3_EMOTIONS,
  TTS_COSYVOICE3_INSTRUCT_DIALECTS,
  TTS_COSYVOICE3_INSTRUCT_VOLUMES,
  TTS_COSYVOICE3_INSTRUCT_STYLES,
  TTS_PARLER_COREML_COMPUTE_UNITS,
  TTS_LAVASR_COREML_COMPUTE_UNITS,
  TTS_SUPERTONIC_PRECISIONS,
  TTS_QWEN3_TTS_LANGUAGES,
  VectorIndexStorage,
  CAPABILITY_CONTRACTS
} from '@qvac/inference/surface'
import {
  PLUGIN_LLM,
  PLUGIN_EMBEDDING,
  PLUGIN_DECISION,
  PLUGIN_RERANK,
  PLUGIN_IMAGE_EMBEDDING,
  PLUGIN_STEREO_DEPTH,
  PLUGIN_OBJECT_POSE,
  PLUGIN_INSTANCE_SEGMENTATION,
  PLUGIN_GROUNDING_3D,
  PLUGIN_WHISPER,
  PLUGIN_BCI,
  PLUGIN_MOSS_TRANSCRIBE,
  PLUGIN_NMT,
  PLUGIN_TTS,
  PLUGIN_OCR,
  PLUGIN_DIFFUSION,
  PLUGIN_AUDIOGEN,
  PLUGIN_VLA,
  PLUGIN_CLASSIFICATION
} from '@/plugin-ids'

// Uppercases each vocabulary value into an identifier-safe varname (e.g.
// 'slow' -> 'SLOW', 'cover-nofsq' -> 'COVER_NOFSQ'), mirroring the
// SupportedAudioFormat derivation so names can't drift from the single
// source-of-truth array.
function audioFormatVarname(ext: string): string {
  const name = ext.slice(1).toUpperCase()
  return /^[0-9]/.test(name) ? `FORMAT_${name}` : name
}

function enumFromVocabulary<const T extends readonly string[]>(values: T) {
  return z.enum(
    Object.fromEntries(values.map((value) => [value.toUpperCase().replace(/-/g, '_'), value]))
  )
}

/**
 * Every public constant `enum` from the SDK surface that downstream (non-JS)
 * client generators should get as a real, named type instead of a
 * hardcoded string/number. `build-contract.ts` merges each of these
 * directly into `schema.json`'s `$defs` (same `z.toJSONSchema` call, same
 * generator run as every request/response type), tagged with an
 * `x-enum-varnames` hint so datamodel-code-generator preserves the
 * original key names instead of slugging them from the bare value — plain
 * JSON Schema `enum:` only carries values, not names, so without that hint
 * `PluginId`/`Verbosity` (whose keys aren't derivable from their values)
 * would lose their names entirely.
 *
 * A constant only reaches other languages if it's registered here. See
 * `.cursor/rules/sdk/public-constants-contract.mdc`: any new public
 * constant meant for downstream SDKs must be a `z.enum(...)` added here,
 * not just a bare `export const` in its own schema file — otherwise it
 * silently never leaves JS.
 *
 * Scoped to name→value maps (`z.enum`) only. A standalone scalar constant
 * (e.g. `VLA_DEFAULT_IMAGE_SIZE`) has no natural JSON Schema representation
 * as a plain value — a `const`-only schema generates an awkward
 * `RootModel[Literal[...]]` wrapper class in Python, not a usable
 * constant — so scalars aren't covered by this registry.
 */
export const constantsRegistry = {
  ModelType: z.enum(ModelType),
  Verbosity: z.enum(VERBOSITY),
  PluginId: z.enum({
    LLM: PLUGIN_LLM,
    EMBEDDING: PLUGIN_EMBEDDING,
    DECISION: PLUGIN_DECISION,
    RERANK: PLUGIN_RERANK,
    IMAGE_EMBEDDING: PLUGIN_IMAGE_EMBEDDING,
    STEREO_DEPTH: PLUGIN_STEREO_DEPTH,
    OBJECT_POSE: PLUGIN_OBJECT_POSE,
    INSTANCE_SEGMENTATION: PLUGIN_INSTANCE_SEGMENTATION,
    GROUNDING_3D: PLUGIN_GROUNDING_3D,
    WHISPER: PLUGIN_WHISPER,
    BCI: PLUGIN_BCI,
    MOSS_TRANSCRIBE: PLUGIN_MOSS_TRANSCRIBE,
    NMT: PLUGIN_NMT,
    TTS: PLUGIN_TTS,
    OCR: PLUGIN_OCR,
    DIFFUSION: PLUGIN_DIFFUSION,
    AUDIOGEN: PLUGIN_AUDIOGEN,
    VLA: PLUGIN_VLA,
    CLASSIFICATION: PLUGIN_CLASSIFICATION
  }),
  // Derived from SUPPORTED_AUDIO_FORMATS itself (e.g. '.mp3' -> 'MP3') rather
  // than a hand-written record, so the varnames can't drift from the one
  // source of truth every other consumer of SUPPORTED_AUDIO_FORMATS shares.
  // A name that would start with a digit ('.3gp') is not an identifier in the
  // generated clients, so it takes a FORMAT_ prefix ('FORMAT_3GP').
  SupportedAudioFormat: z.enum(
    Object.fromEntries(SUPPORTED_AUDIO_FORMATS.map((ext) => [audioFormatVarname(ext), ext]))
  ),
  TtsEngine: enumFromVocabulary(TTS_ENGINES),
  TtsPace: enumFromVocabulary(TTS_PACES),
  // 'proper noun' carries a space; enumFromVocabulary only rewrites '-', so
  // map it explicitly to keep the varname identifier-safe.
  TtsParlerEmotion: z.enum(
    Object.fromEntries(
      TTS_PARLER_EMOTIONS.map((value) => [value.toUpperCase().replace(/[\s-]/g, '_'), value])
    )
  ),
  TtsSentenceDelimiterPreset: enumFromVocabulary(TTS_SENTENCE_DELIMITER_PRESETS),
  TtsChatterboxLanguage: enumFromVocabulary(TTS_CHATTERBOX_LANGUAGES),
  TtsSupertonicLanguage: enumFromVocabulary(TTS_SUPERTONIC_LANGUAGES),
  TtsCosyvoice3Emotion: enumFromVocabulary(TTS_COSYVOICE3_EMOTIONS),
  TtsCosyvoice3InstructDialect: enumFromVocabulary(TTS_COSYVOICE3_INSTRUCT_DIALECTS),
  TtsCosyvoice3InstructVolume: enumFromVocabulary(TTS_COSYVOICE3_INSTRUCT_VOLUMES),
  TtsCosyvoice3InstructStyle: enumFromVocabulary(TTS_COSYVOICE3_INSTRUCT_STYLES),
  TtsParlerCoremlComputeUnits: enumFromVocabulary(TTS_PARLER_COREML_COMPUTE_UNITS),
  TtsLavasrCoremlComputeUnits: enumFromVocabulary(TTS_LAVASR_COREML_COMPUTE_UNITS),
  TtsSupertonicPrecision: enumFromVocabulary(TTS_SUPERTONIC_PRECISIONS),
  TtsQwen3TtsLanguage: enumFromVocabulary(TTS_QWEN3_TTS_LANGUAGES),
  AudioGenEngine: enumFromVocabulary(AUDIOGEN_ENGINES),
  AudioGenTaskType: enumFromVocabulary(AUDIOGEN_TASK_TYPES),
  AudioGenEditOperation: enumFromVocabulary(AUDIOGEN_EDIT_OPERATIONS),
  AudioGenRepaintMode: enumFromVocabulary(AUDIOGEN_REPAINT_MODES),
  AudioGenTrack: enumFromVocabulary(AUDIOGEN_TRACKS),
  AudioGenOutputFormat: enumFromVocabulary(AUDIOGEN_OUTPUT_FORMATS),
  AudioGenMinimaxCoremlComputeUnits: enumFromVocabulary(AUDIOGEN_MINIMAX_COREML_COMPUTE_UNITS),
  VectorIndexStorage: z.enum(VectorIndexStorage),
  // The IDs of the QVAC capability contracts, taken from the table itself. The
  // `getRuntimeCapabilities` response keeps `id` a plain string, because a
  // third-party contract has a dotted ID that is not in this list.
  CapabilityId: enumFromVocabulary(
    Object.values(CAPABILITY_CONTRACTS).map((contract) => contract.id)
  )
} as const

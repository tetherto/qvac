import test from 'brittle'
import { ModelNotFoundError } from '@/errors'
import { handleGetModelInfo } from '@/handlers/get-model-info'
import * as registry from '@/models/registry'
import { createErrorResponse } from '@/schemas/error'

const { getModelByName } = registry
type ModelConstant = registry.ModelConstant

const aliases = [
  ['PARAKEET_0_6B_F16', registry.PARAKEET_0_6B_F16, registry.PARAKEET_NEMOTRON_0_6B_F16],
  ['PARAKEET_0_6B_Q4_0', registry.PARAKEET_0_6B_Q4_0, registry.PARAKEET_NEMOTRON_0_6B_Q4_0],
  ['PARAKEET_0_6B_Q8_0', registry.PARAKEET_0_6B_Q8_0, registry.PARAKEET_NEMOTRON_0_6B_Q8_0]
] as const

test('published Parakeet model names remain compatibility aliases', (t) => {
  for (const [legacyName, legacy, canonical] of aliases) {
    t.is(legacy.name, legacyName, `${legacyName}: keeps its published export name`)
    t.is(legacy.src, canonical.src, `${legacyName}: resolves to the renamed Nemotron model`)
    t.is(legacy.sha256Checksum, canonical.sha256Checksum, `${legacyName}: keeps model identity`)
    t.is(getModelByName(legacyName), legacy, `${legacyName}: remains available by name`)
  }
})

// Names that used to be told apart by a positional `_N` suffix, each with the
// file it loaded then. Pinned by filename so a revision bump stays legal but a
// name passing to a sibling file does not.
const formerlyPositional = [
  ['WAN2_1_I2V_14B_Q4_K_M', 'WAN2_1_I2V_14B_480P_Q4_K_M', 'wan2.1-i2v-14b-480p-Q4_K_M.gguf'],
  ['WAN2_1_I2V_14B_Q4_K_M_1', 'WAN2_1_I2V_14B_720P_Q4_K_M', 'wan2.1-i2v-14b-720p-Q4_K_M.gguf'],
  [
    'VISIONPSY_NANO_460M_MULTIMODAL_Q8_0',
    'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0',
    'visionpsy-nano-460m-flash-q8_0.gguf'
  ],
  [
    'VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M',
    'VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q4_K_M',
    'visionpsy-nano-460m-flash-q4_k_m-imat.gguf'
  ],
  [
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0',
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_FLASH_Q8_0',
    'mmproj-visionpsy-nano-460m-flash-q8.gguf'
  ],
  [
    'VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1',
    'VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0',
    'visionpsy-nano-460m-q8_0.gguf'
  ],
  [
    'VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M_1',
    'VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q4_K_M',
    'visionpsy-nano-460m-q4_k_m-imat.gguf'
  ],
  [
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0_1',
    'MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_BASE_Q8_0',
    'mmproj-visionpsy-nano-460m-q8.gguf'
  ],
  ['OCR_DOCTR', 'OCR_DOCTR_RECOGNIZER', 'crnn_mobilenet_v3_small.gguf'],
  ['OCR_DOCTR_1', 'OCR_DOCTR_DETECTOR', 'db_mobilenet_v3_large.gguf'],
  ['TTS_COSYVOICE3_TOKENIZER_COSYVOICE', 'TTS_COSYVOICE3_TOKENIZER_COSYVOICE_MERGES', 'merges.txt'],
  [
    'TTS_COSYVOICE3_TOKENIZER_COSYVOICE_1',
    'TTS_COSYVOICE3_TOKENIZER_COSYVOICE_VOCAB',
    'vocab.json'
  ],
  ['TTS_COSYVOICE3_VOICE_COSYVOICE', 'TTS_COSYVOICE3_VOICE_COSYVOICE_EN', 'voice-en.gguf'],
  ['TTS_COSYVOICE3_VOICE_COSYVOICE_1', 'TTS_COSYVOICE3_VOICE_COSYVOICE_ZH', 'voice-zh-2.gguf'],
  [
    'TTS_COSYVOICE3_VOICE_COSYVOICE_2',
    'TTS_COSYVOICE3_VOICE_COSYVOICE_ZH_FEMALE',
    'voice-zh-female.gguf'
  ],
  ['WHISPER_Q8_0', 'WHISPER_TINY_ACFT_Q8_0', 'tiny_acft_q8_0.bin'],
  ['WHISPER_Q8_0_1', 'WHISPER_TINY_EN_ACFT_Q8_0', 'tiny_en_acft_q8_0.bin']
] as const

test('formerly numbered model names stay aliases of the file they loaded', (t) => {
  const exports = registry as Record<string, unknown>
  for (const [legacyName, canonicalName, modelId] of formerlyPositional) {
    const legacy = exports[legacyName] as ModelConstant | undefined
    const canonical = exports[canonicalName] as ModelConstant | undefined
    t.is(canonical?.modelId, modelId, `${canonicalName}: names ${modelId}`)
    t.is(legacy?.name, legacyName, `${legacyName}: keeps its published export name`)
    t.is(legacy?.src, canonical?.src, `${legacyName}: loads the same file as ${canonicalName}`)
    t.is(getModelByName(legacyName), legacy, `${legacyName}: remains available by name`)
  }
})

test('getModelInfo keeps the missing catalog name separate from the lookup hint', async (t) => {
  const name = 'UNKNOWN_CATALOG_MODEL'
  try {
    await handleGetModelInfo({ type: 'getModelInfo', name })
    t.fail('Expected a catalog miss')
  } catch (error) {
    if (!(error instanceof ModelNotFoundError)) throw error
    t.is(error.modelId, name)
    const response = createErrorResponse(error)
    t.is(response.typedFields?.modelId, name)
    t.ok(response.message.includes('catalog'))
  }
})

test('getModelInfo accepts a compatibility alias and reports its model', async (t) => {
  for (const [legacyName, , canonical] of aliases) {
    const { modelInfo } = await handleGetModelInfo({ type: 'getModelInfo', name: legacyName })
    t.is(modelInfo.name, canonical.name, `${legacyName}: reported under its current name`)
    t.is(modelInfo.registryPath, canonical.registryPath, `${legacyName}: same file`)
  }
  const { modelInfo } = await handleGetModelInfo({ type: 'getModelInfo', name: 'OCR_DOCTR_1' })
  t.is(modelInfo.name, 'OCR_DOCTR_DETECTOR', 'a formerly numbered name resolves too')
})

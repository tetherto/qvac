// Client-side entry (Metro-safe, no Bare or Node imports).
//
// Applications use the SDK's own speech API with this plugin:
//
//   const modelId = await loadModel({ modelSrc, modelType: PIPER_MODEL_TYPE, modelConfig })
//   const { buffer } = textToSpeech({ modelId, text, inputType: INPUT_TYPES.phonemes, stream: false })
//
// The helpers below only spare callers from formatting the request text by hand.

export { PIPER_MODEL_TYPE, INPUT_TYPES, REQUEST_ID_PATTERN, phonemesToIds, floatToInt16, pcm16Wav } from './piper-core.js'

/** The worker-side plugin specifier to list in `qvac.config.json`. */
export const PIPER_PLUGIN = 'qvac-tts-piper/plugin'

/** `text` value for `inputType: "phoneme_ids"`. */
export function phonemeIdsText (ids) {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((n) => Number.isInteger(n) && n >= 0)) {
    throw new TypeError('phoneme ids must be a non-empty array of non-negative integers')
  }
  return JSON.stringify(ids)
}

/** The SDK returns 16-bit PCM as a plain number array; this gives it back as Int16Array. */
export function toInt16 (buffer) {
  return Int16Array.from(buffer)
}

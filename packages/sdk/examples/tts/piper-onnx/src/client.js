// Client-side entry (Metro-safe, no Bare or Node imports).
//
// Applications use the SDK's own speech API with this plugin:
//
//   const modelId = await loadModel({ modelSrc, modelType: PIPER_MODEL_TYPE, modelConfig })
//   const { buffer } = textToSpeech({ modelId, text, inputType: INPUT_TYPES.phonemes, stream: false })
//
// Optional Piper operations use the same SDK instance that loaded the voice.

export {
  PIPER_MODEL_TYPE,
  INPUT_TYPES,
  REQUEST_ID_PATTERN,
  phonemesToIds,
  floatToInt16,
  pcm16Wav
} from './piper-core.js'

/** The worker-side plugin specifier to list in `qvac.config.json`. */
export const PIPER_PLUGIN = 'qvac-tts-piper/plugin'

/**
 * Bind the optional Piper operations to a QVAC client or in-process engine.
 * Ordinary speech uses the SDK's loadModel, textToSpeech and unloadModel directly.
 */
export function createPiperClient(sdk) {
  const invoke = (handler, params) => sdk.invokePlugin({ modelId: params.modelId, handler, params })
  return {
    /** @param {{modelId: string}} options */
    getVoiceInfo: (options) => invoke('voiceInfo', options),
    /** Interrupt the currently running utterance. Queued speech keeps its order. */
    cancelSpeech: ({ modelId }) => invoke('cancelSpeech', { modelId }),
    /** @param {{modelId: string, requestId: string}} options */
    cancelRequest: (options) => invoke('cancelRequest', options),
    /** @param {{modelId: string, requestId: string, ids: number[], pauseMs?: number}} options */
    synthesizeToFile: (options) => invoke('synthesizeToFile', options)
  }
}

/** `text` value for `inputType: "phoneme_ids"`. */
export function phonemeIdsText(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((n) => Number.isInteger(n) && n >= 0)) {
    throw new TypeError('phoneme ids must be a non-empty array of non-negative integers')
  }
  return JSON.stringify(ids)
}

/** The SDK returns 16-bit PCM as a plain number array; this gives it back as Int16Array. */
export function toInt16(buffer) {
  return Int16Array.from(buffer)
}

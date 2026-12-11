// Pure JavaScript core for Piper-family (VITS) voices. No Bare, Node or React Native
// APIs here, so the same code runs in the QVAC worker, in Metro and in unit tests.

export const PIPER_MODEL_TYPE = 'tts-piper'

/** Values accepted in the standard textToSpeech `inputType` field. */
export const INPUT_TYPES = Object.freeze({
  /** Plain text. Only valid for voices whose config says `phoneme_type: "text"`. */
  text: 'text',
  /** A phoneme string in the voice's own symbol set (for Piper: IPA code points). */
  phonemes: 'phonemes',
  /** Final model token ids as a JSON array, e.g. "[1,0,20,0,2]". Nothing is added. */
  phonemeIds: 'phoneme_ids'
})

/** Default input budget per utterance. */
export const DEFAULT_MAX_PHONEME_IDS = 2000

/**
 * Caller-supplied request ids (file output and exact cancellation). An id becomes a file name,
 * so it is limited to characters that cannot leave a directory or hide a file.
 */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

const BOS = '^'
const EOS = '$'
const PAD = '_'

function fail(message) {
  const error = new Error(message)
  error.code = 'PIPER_INVALID_INPUT'
  return error
}

function isIdList(value) {
  return (
    Array.isArray(value) && value.length > 0 && value.every((n) => Number.isInteger(n) && n >= 0)
  )
}

/**
 * Validate a Piper voice config (`<voice>.onnx.json`) and reduce it to what inference needs.
 * Unknown metadata is ignored.
 */
export function parseVoiceConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail('Piper voice config must be a JSON object')
  }
  const sampleRate = raw.audio?.sample_rate
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw fail('Piper voice config: audio.sample_rate must be an integer between 8000 and 192000')
  }
  const map = raw.phoneme_id_map
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw fail('Piper voice config: phoneme_id_map is required')
  }
  const phonemeIdMap = new Map()
  let maxId = -1
  for (const [symbol, ids] of Object.entries(map)) {
    if (!isIdList(ids)) {
      throw fail(
        `Piper voice config: phoneme_id_map entry for ${JSON.stringify(symbol)} is not a list of ids`
      )
    }
    phonemeIdMap.set(symbol, ids)
    for (const id of ids) if (id > maxId) maxId = id
  }
  for (const required of [BOS, EOS, PAD]) {
    if (!phonemeIdMap.has(required)) {
      throw fail(`Piper voice config: phoneme_id_map lacks the ${JSON.stringify(required)} symbol`)
    }
  }
  const numSymbols = raw.num_symbols ?? maxId + 1
  if (!Number.isSafeInteger(numSymbols) || numSymbols < 1 || numSymbols > 65536) {
    throw fail('Invalid num_symbols')
  }
  if (maxId >= numSymbols) {
    throw fail('Piper voice config: phoneme_id_map refers to an id beyond num_symbols')
  }
  const inference = raw.inference ?? {}
  const scale = (value, fallback, name, allowZero) => {
    const v = value === undefined ? fallback : value
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (!allowZero && v === 0)) {
      throw fail(`Piper voice config: inference.${name} is not a valid scale`)
    }
    return v
  }
  const numSpeakers = raw.num_speakers ?? 1
  if (!Number.isSafeInteger(numSpeakers) || numSpeakers < 1) throw fail('Invalid num_speakers')
  return {
    sampleRate,
    phonemeIdMap,
    needsRemapping: Object.keys(raw.phoneme_map ?? {}).length !== 0,
    numSymbols,
    numSpeakers,
    phonemeType: typeof raw.phoneme_type === 'string' ? raw.phoneme_type : 'espeak',
    espeakVoice: typeof raw.espeak?.voice === 'string' ? raw.espeak.voice : undefined,
    languageCode: typeof raw.language?.code === 'string' ? raw.language.code : undefined,
    // Piper's own defaults when a config omits them.
    noiseScale: scale(inference.noise_scale, 0.667, 'noise_scale', true),
    lengthScale: scale(inference.length_scale, 1.0, 'length_scale', false),
    noiseW: scale(inference.noise_w, 0.8, 'noise_w', true)
  }
}

/**
 * Piper's phoneme-to-id rule: BOS, pad, then every phoneme followed by a pad, then EOS.
 * Phonemes are NFD code points, exactly as Piper emits them.
 * Unknown or reserved symbols are an error: silently dropping a phoneme changes what is said.
 */
export function phonemesToIds(phonemes, phonemeIdMap) {
  if (typeof phonemes !== 'string' || phonemes.length === 0) throw fail('Phoneme input is empty')
  const pad = phonemeIdMap.get(PAD)
  const ids = [...phonemeIdMap.get(BOS), ...pad]
  for (const symbol of phonemes.normalize('NFD')) {
    const mapped = phonemeIdMap.get(symbol)
    if (!mapped || symbol === BOS || symbol === EOS || symbol === PAD) {
      throw fail(
        `Unsupported or reserved phoneme ${JSON.stringify(symbol)} (U+${symbol.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`
      )
    }
    ids.push(...mapped, ...pad)
  }
  ids.push(...phonemeIdMap.get(EOS))
  return ids
}

/** Parse the `phoneme_ids` text form: a JSON array of non-negative integers. */
export function parsePhonemeIds(text, numSymbols) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw fail('inputType "phoneme_ids" expects a JSON array of integers')
  }
  if (!isIdList(parsed)) {
    throw fail('inputType "phoneme_ids" expects a non-empty JSON array of non-negative integers')
  }
  return assertPhonemeIds(parsed, numSymbols)
}

/** Check final model token ids against the voice's own symbol count. Returns the same list. */
export function assertPhonemeIds(ids, numSymbols) {
  if (!isIdList(ids)) throw fail('Phoneme ids must be a non-empty array of non-negative integers')
  for (const id of ids) {
    if (id >= numSymbols) {
      throw fail(`Phoneme id ${id} is outside this voice's ${numSymbols} symbols`)
    }
  }
  return ids
}

/**
 * Turn a textToSpeech request into model token ids.
 * The plugin never guesses a pronunciation: a voice that needs an external phonemizer
 * (eSpeak, or a custom frontend) must be given phonemes or ids.
 */
export function requestToIds({ inputType, text }, voice, maxIds = DEFAULT_MAX_PHONEME_IDS) {
  if (
    voice.needsRemapping &&
    (inputType === INPUT_TYPES.text || inputType === INPUT_TYPES.phonemes)
  ) {
    throw fail(
      'This sidecar defines phoneme_map. Apply the voice frontend and pass final phoneme_ids.'
    )
  }
  let ids
  if (inputType === INPUT_TYPES.phonemeIds) {
    ids = parsePhonemeIds(text, voice.numSymbols)
  } else if (inputType === INPUT_TYPES.phonemes) {
    ids = phonemesToIds(text, voice.phonemeIdMap)
  } else if (inputType === INPUT_TYPES.text) {
    if (voice.phonemeType !== 'text') {
      throw fail(
        `This voice uses phoneme_type "${voice.phonemeType}", which needs a phonemizer the plugin does not bundle. ` +
          'Phonemize in the application and call textToSpeech with inputType "phonemes" or "phoneme_ids".'
      )
    }
    // Piper "text" voices: lower-cased NFD code points are the phonemes.
    ids = phonemesToIds(text.toLowerCase(), voice.phonemeIdMap)
  } else {
    throw fail(
      `Unsupported inputType ${JSON.stringify(inputType)}; use "text", "phonemes" or "phoneme_ids"`
    )
  }
  if (ids.length > maxIds) {
    throw fail(
      `Request has ${ids.length} phoneme ids; the limit is ${maxIds}. Split the text into shorter phrases.`
    )
  }
  return ids
}

/**
 * Float waveform to 16-bit PCM, the sample format QVAC's textToSpeech returns.
 * Clamp, then scale by 0x8000 below zero and 0x7fff above, truncating toward zero.
 * Preserve the amplitude of the original waveform.
 */
export function floatToInt16(samples) {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i]
    if (!Number.isFinite(x)) {
      const error = new Error('Voice model produced a non-finite sample')
      error.code = 'PIPER_INVALID_OUTPUT'
      throw error
    }
    const s = x < -1 ? -1 : x > 1 ? 1 : x
    out[i] = Math.trunc(s < 0 ? s * 0x8000 : s * 0x7fff)
  }
  return out
}

/** The three-element `scales` tensor Piper graphs take: noise, length, noise_w. */
export function scalesFor(voice, overrides = {}) {
  return new Float32Array([
    overrides.noiseScale ?? voice.noiseScale,
    overrides.lengthScale ?? voice.lengthScale,
    overrides.noiseW ?? voice.noiseW
  ])
}

/**
 * 16-bit mono WAV bytes (RIFF, little-endian) for a PCM clip, with optional trailing silence of
 * exactly round(sampleRate * trailingSilenceMs / 1000) zero samples.
 */
export function pcm16Wav(pcm, sampleRate, trailingSilenceMs = 0) {
  const silence = Math.round((sampleRate * Math.max(0, trailingSilenceMs)) / 1000)
  const count = pcm.length + silence
  const bytes = new Uint8Array(44 + count * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset, s) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + count * 2, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, count * 2, true)
  for (let i = 0; i < pcm.length; i += 1) view.setInt16(44 + i * 2, pcm[i], true)
  return bytes
}

/**
 * Loudness estimate of a float waveform from every `step`-th sample:
 * sqrt(sum(sample^2) / ceil(length / step)).
 */
export function sampledRms(samples, step = 64) {
  if (samples.length === 0) return 0
  let energy = 0
  for (let i = 0; i < samples.length; i += step) energy += samples[i] * samples[i]
  return Math.sqrt(energy / Math.ceil(samples.length / step))
}

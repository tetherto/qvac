// Voice routing on /v1/audio/speech (no enforced catalog — clients can use
// any string; the route resolves it via, in order):
//   1) serve.openai.audio.speech.voices[voice] -> serve.models alias
//   2) serve.models["${model}-${voice}"]
//   3) serve.models[model]

import { TextToSpeechStreamFailedError } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import { ENCODED_SPEECH_FORMATS, type EncodedSpeechFormat } from '@/serve/lib/audio-transcode'

const NATIVE_FORMATS = new Set(['wav', 'pcm'])

// Content-Type per ffmpeg-encoded format. opus rides in an Ogg container, so it
// is `audio/ogg` rather than `audio/opus`.
const ENCODED_CONTENT_TYPE: Record<EncodedSpeechFormat, string> = {
  mp3: 'audio/mpeg',
  opus: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac'
}

const ALL_FORMATS_HINT = `Use "wav", "pcm", ${ENCODED_SPEECH_FORMATS.map((f) => `"${f}"`).join(', ')}.`

export type SpeechResponseFormat = 'wav' | 'pcm'

export interface SpeechFormatNative {
  kind: 'native'
  format: SpeechResponseFormat
  contentType: string
}

export interface SpeechFormatTranscoded {
  kind: 'transcoded'
  format: EncodedSpeechFormat
  contentType: string
}

export interface SpeechFormatInvalid {
  kind: 'invalid'
  format: string
  message: string
}

export type MappedSpeechFormat = SpeechFormatNative | SpeechFormatTranscoded | SpeechFormatInvalid

// Default stays wav: it needs no transcoder, so it works on every host
// regardless of whether ffmpeg is installed. OpenAI's documented default is
// mp3, but switching to it would 503 wherever ffmpeg is absent.
export const DEFAULT_SPEECH_FORMAT: SpeechResponseFormat = 'wav'

export function mapResponseFormat(input: unknown): MappedSpeechFormat {
  if (input === undefined || input === null || input === '') {
    return formatNative(DEFAULT_SPEECH_FORMAT)
  }

  if (typeof input !== 'string') {
    return {
      kind: 'invalid',
      format: String(input),
      message: 'response_format must be a string.'
    }
  }

  const normalized = input.toLowerCase()

  if (NATIVE_FORMATS.has(normalized)) {
    return formatNative(normalized as SpeechResponseFormat)
  }

  if ((ENCODED_SPEECH_FORMATS as readonly string[]).includes(normalized)) {
    const format = normalized as EncodedSpeechFormat
    return { kind: 'transcoded', format, contentType: ENCODED_CONTENT_TYPE[format] }
  }

  return {
    kind: 'invalid',
    format: normalized,
    message: `Unknown response_format "${normalized}". ${ALL_FORMATS_HINT}`
  }
}

function formatNative(format: SpeechResponseFormat): SpeechFormatNative {
  // PCM uses a placeholder here; the route rebuilds it via pcmContentType()
  // once it knows the model's sample rate (RFC 2586 audio/L16 needs `rate`).
  return {
    kind: 'native',
    format,
    contentType: format === 'wav' ? 'audio/wav' : 'audio/L16'
  }
}

// RFC 2586 audio/L16: linear PCM, 16-bit, signed, big-endian by default —
// we emit little-endian, so consumers must read the `rate`/`channels` params.
// We document the sample rate inline so HTTP clients can pick it up without
// reaching for the `X-Audio-Sample-Rate` header.
export function pcmContentType(sampleRate: number): string {
  return `audio/L16; rate=${sampleRate}; channels=1`
}

// OpenAI's `instructions` steers the voice in natural language, which is what
// the per-request `instruct` control of CosyVoice3 and Qwen3-TTS does, so it is
// forwarded there verbatim (a raw instruction string). No other engine takes a
// free-text control, so elsewhere the route keeps treating it as an ignored
// param.
//
// It is forwarded only to an alias whose config leaves that choice open;
// otherwise the operator's choice stands and a client's habitual `instructions`
// text stays an ignored param.
export function speechInstructFor(
  config: Record<string, unknown> | undefined,
  instructions: unknown
): string | undefined {
  if (config === undefined || typeof instructions !== 'string') return undefined
  if (!takesRequestInstruct(config)) return undefined
  const trimmed = instructions.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function takesRequestInstruct(config: Record<string, unknown>): boolean {
  if (config['instruct'] !== undefined) return false
  switch (config['ttsEngine']) {
    case 'cosyvoice3': {
      // One control per synthesis, and `moderate` disengages the pace channel.
      const pace = config['pace']
      return config['emotion'] === undefined && (pace === undefined || pace === 'moderate')
    }
    case 'qwen3-tts':
      // Only a Base checkpoint clones from a recording, and Base takes no
      // instruction. A preset `voice` picks the speaker, not the delivery, so
      // it combines with one.
      return config['referenceAudioSrc'] === undefined
    default:
      return false
  }
}

// Which Qwen3-TTS checkpoint an alias loads is known only to the engine, since
// the source may be any path or URL. It refuses an instruction before any audio,
// and the addon's error reaches the server without a code, so this prefix
// identifies it.
const QWEN3_TTS_INSTRUCT_REJECTED = 'this Qwen3-TTS checkpoint takes no instruct'

/**
 * Runs a synthesis that carries a client's `instructions`, answering a `400`
 * when the loaded checkpoint does not take them. Without a forwarded `instruct`
 * the same engine error is the operator's configuration, and passes through.
 */
export async function withInstructErrors<T>(
  instruct: string | undefined,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (instruct === undefined || !isInstructRejection(err)) throw err
    throw new HttpError(
      400,
      'unsupported_instructions',
      'This Qwen3-TTS checkpoint does not take "instructions"; only 1.7B CustomVoice and 1.7B VoiceDesign do. Omit "instructions" or use one of those.'
    )
  }
}

// `textToSpeech()` rejects with the worker's error, while a
// `textToSpeechStream()` session wraps it as `cause`.
function isInstructRejection(err: unknown): boolean {
  const source = err instanceof TextToSpeechStreamFailedError ? err.cause : err
  return source instanceof Error && source.message.startsWith(QWEN3_TTS_INSTRUCT_REJECTED)
}

// Voice + model → alias lookup key. The route tries this first and falls
// back to the bare model name when no <model>-<voice> alias exists, so
// existing single-alias TTS configs continue to work even when callers omit
// or randomly pick a voice.
export function speechAliasKey(model: string, voice: string): string {
  return `${model}-${voice}`
}

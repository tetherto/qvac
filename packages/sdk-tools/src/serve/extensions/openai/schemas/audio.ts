import { z } from 'zod'
import { HttpError } from '@/serve/lib/http-error'

// OpenAI's built-in speech voices. QVAC has no fixed catalog — these only
// document the names OpenAI clients send; routing still goes through aliases.
export const OPENAI_VOICES = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'onyx',
  'nova',
  'sage',
  'shimmer',
  'verse',
  'marin',
  'cedar'
] as const

export type OpenAIVoice = (typeof OPENAI_VOICES)[number]

// Mirrors OpenAI's `VoiceIdsOrCustomVoice`: a built-in name, any other
// string, or a custom voice reference `{ id }`.
export const speechVoice = z.union([
  z.enum(OPENAI_VOICES),
  z.string(),
  z.object({ id: z.string().min(1) }).strict()
])

export type SpeechVoice = z.infer<typeof speechVoice>

// Multipart clients encode hotwords as a JSON array.
const hotwords = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  },
  z
    .array(
      z
        .string()
        .min(1)
        .refine((word) => Buffer.byteLength(word, 'utf8') <= 64)
    )
    .max(64)
    .optional()
)

export const transcriptionsBody = z
  .object({
    model: z.string().min(1),
    file: z.instanceof(Buffer),
    response_format: z.string().optional(),
    prompt: z.string().optional(),
    hotwords,
    max_new_tokens: z.coerce.number().int().min(0).max(2147483647).optional(),
    language: z.string().optional(),
    temperature: z.coerce.number().optional()
  })
  .passthrough()

/** Validate model-specific options before creating temporary audio files. */
export function assertTranscriptionOptionsSupported(
  body: Pick<z.infer<typeof transcriptionsBody>, 'prompt' | 'hotwords' | 'max_new_tokens'>,
  modelType: string
): void {
  if (body.hotwords === undefined && body.max_new_tokens === undefined) return
  if (modelType !== 'moss-transcribe') {
    throw new HttpError(
      400,
      'unsupported_parameter',
      'hotwords and max_new_tokens require MOSS transcription.'
    )
  }
  if (body.hotwords?.length && body.prompt !== undefined) {
    throw new HttpError(400, 'invalid_parameter', 'Use either prompt or hotwords, not both.')
  }
}

export const translationsBody = z
  .object({
    model: z.string().min(1),
    file: z.instanceof(Buffer),
    response_format: z.string().optional(),
    prompt: z.string().optional(),
    language: z.string().optional(),
    temperature: z.coerce.number().optional()
  })
  .passthrough()

export const audioSpeechBody = z
  .object({
    model: z.string().min(1),
    input: z.string().min(1),
    voice: speechVoice.optional(),
    response_format: z.string().optional(),
    speed: z.union([z.number(), z.string()]).optional(),
    instructions: z.string().optional(),
    stream_format: z
      .string()
      .optional()
      .describe('`audio` (default) returns the audio body; `sse` streams `speech.audio.*` events.')
  })
  .passthrough()

// `instructions` is not here: the speech route forwards it to CosyVoice3
// and Qwen3-TTS as the per-request `instruct` control and only ignores it on
// other engines or when the alias configures its own.
export const SPEECH_UNSUPPORTED_PARAMS = ['speed'] as const

export const voiceObject = z.object({
  id: z.string(),
  object: z.literal('audio.voice'),
  model: z.string().nullable().describe('`serve.models` alias the voice maps to, if any.')
})

export type VoiceObject = z.infer<typeof voiceObject>

export const voicesListResponse = z.object({
  object: z.literal('list'),
  voices: z.array(z.string()),
  data: z.array(voiceObject)
})

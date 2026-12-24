import { z } from 'zod'

export const transcriptionStreamQuery = z
  .object({
    model: z.string().min(1).describe('`serve.models` alias of a whisper or parakeet model.'),
    prompt: z.string().optional().describe('Initial prompt that guides the transcription.')
  })
  .strict()

export type TranscriptionStreamQuery = z.infer<typeof transcriptionStreamQuery>

export const speechStreamQuery = z
  .object({
    model: z.string().min(1).describe('`serve.models` alias of a streaming TTS model.'),
    response_format: z
      .enum(['pcm', 'wav'])
      .optional()
      .describe(
        '`pcm` (default): s16le mono. `wav`: the same, after a streaming WAV header on the first binary frame.'
      ),
    instructions: z
      .string()
      .optional()
      .describe(
        "CosyVoice3 and Qwen3-TTS (1.7B CustomVoice and VoiceDesign): natural-language voice control, sent as the engine's `instruct`."
      )
  })
  .strict()

export type SpeechStreamQuery = z.infer<typeof speechStreamQuery>

// Text frames a client sends. Audio for transcription is a binary frame.
export const transcriptionClientEvent = z.object({ type: z.literal('input_audio.done') }).strict()

export const speechClientEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input_text.delta'), delta: z.string() }).strict(),
  z.object({ type: z.literal('input_text.done') }).strict()
])

export type SpeechClientEvent = z.infer<typeof speechClientEvent>

export const AUDIO_STREAM_FIELD_CODES: Record<string, string> = {
  response_format: 'invalid_response_format'
}

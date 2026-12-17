import { z } from 'zod'
import { modelSrcInputSchema } from '@/schemas/model-src-utils'

/**
 * Model type of the native conversation loop in `@qvac/asr-ggml`. It runs
 * as a plugin model type, outside the built-in `ModelType` union, so it
 * needs no wire or contract type of its own: the client reaches it through
 * `pluginInvoke` and `pluginInvokeStream`.
 */
export const CONVERSATION_MODEL_TYPE = 'ggml-conversation' as const

/** Fabric's tool registry limits, which the native binding enforces. */
export const CONVERSATION_MAX_TOOLS = 32
export const CONVERSATION_MAX_TOOL_RESULT_BYTES = 24 * 1024

/** UTF-8 length; a lone surrogate counts as the 3-byte replacement character. */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

const MAX_INTERRUPTION_MS = 60_000
const MAX_TOKENS = 1 << 20

/** Settings the native binding reads at session start. */
const conversationSettingsShape = {
  systemPrompt: z.string().optional().describe("Replaces Fabric's voice-assistant system prompt."),
  asrLanguage: z
    .string()
    .optional()
    .describe('Recognition language, such as `en`. Defaults to automatic detection.'),
  ttsLanguage: z.string().optional().describe('Synthesis language. Defaults to `en`.'),
  ttsVoice: z.string().optional().describe("Synthesis voice. Defaults to the model's voice."),
  ttsPace: z.enum(['slow', 'moderate', 'fast']).optional().describe('Speaking pace.'),
  useGpu: z.boolean().optional().describe('Offload the language model to the GPU.'),
  llmGpuLayers: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Language-model layers to offload. Defaults to all layers when `useGpu` is set.'),
  llmTemperature: z.number().min(0).max(2).optional(),
  llmTopP: z.number().min(0).max(1).optional(),
  llmTopK: z.number().int().min(0).max(1000).optional(),
  llmRepeatPenalty: z.number().min(0).max(10).optional(),
  llmSeed: z.number().int().nonnegative().max(2_147_483_647).optional(),
  llmMaxTokens: z
    .number()
    .int()
    .min(1)
    .max(MAX_TOKENS)
    .optional()
    .describe('Token limit of one spoken reply. Defaults to 768.'),
  llmContextTokens: z
    .number()
    .int()
    .min(1)
    .max(MAX_TOKENS)
    .optional()
    .describe('Language-model context size. Defaults to 4096.'),
  llmReasoning: z
    .boolean()
    .optional()
    .describe('Bounded private reasoning on chat templates that support it.'),
  amphionLiveBackend: z
    .string()
    .optional()
    .describe('Backend of the AmphionLive encoder and yield head. Defaults to `cpu`.'),
  amphionLiveYieldThreshold: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('AmphionLive yield probability that interrupts a reply. Defaults to 0.005.'),
  playbackBargeInMs: z
    .number()
    .int()
    .min(0)
    .max(MAX_INTERRUPTION_MS)
    .optional()
    .describe(
      'Speech duration that interrupts playback without a learned decision. 0 disables it.'
    ),
  interruptionSpeechMs: z
    .number()
    .int()
    .min(0)
    .max(MAX_INTERRUPTION_MS)
    .optional()
    .describe('Speech duration that interrupts a reply. Defaults to 200.'),
  speechVadThreshold: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('Silero speech probability that counts as speech. Defaults to 0.6.')
}

export const conversationConfigBaseSchema = z
  .object({
    asrModelSrc: modelSrcInputSchema.describe(
      'Speech recognition model: a Whisper or Parakeet GGUF, such as TranscribePsy.'
    ),
    ttsModelSrc: modelSrcInputSchema.describe('Speech synthesis GGUF, such as Supertonic 3.'),
    speechVadModelSrc: modelSrcInputSchema
      .optional()
      .describe(
        'Silero GGML speech classifier. It keeps noise from interrupting replies. Without it, microphone detection uses audio energy.'
      ),
    amphionLiveEncoderModelSrc: modelSrcInputSchema
      .optional()
      .describe('Fabric-converted Nemotron streaming encoder for AmphionLive barge-in.'),
    amphionLiveYieldModelSrc: modelSrcInputSchema
      .optional()
      .describe('Fabric-converted AmphionLive 1.7B yield head.'),
    ...conversationSettingsShape
  })
  .strict()

function requireBothAmphionLiveModels(
  config: z.infer<typeof conversationConfigBaseSchema>,
  ctx: z.RefinementCtx
) {
  const encoder = config.amphionLiveEncoderModelSrc !== undefined
  const yieldHead = config.amphionLiveYieldModelSrc !== undefined
  if (encoder === yieldHead) return
  ctx.addIssue({
    code: 'custom',
    path: [encoder ? 'amphionLiveYieldModelSrc' : 'amphionLiveEncoderModelSrc'],
    message: 'AmphionLive needs both amphionLiveEncoderModelSrc and amphionLiveYieldModelSrc.'
  })
}

export const conversationConfigSchema = conversationConfigBaseSchema.superRefine(
  requireBothAmphionLiveModels
)

export type ConversationConfig = z.input<typeof conversationConfigSchema>
export type ConversationSettings = z.infer<z.ZodObject<typeof conversationSettingsShape>>

export const conversationToolSchema = z
  .object({
    name: z.string().min(1).describe('Name the model calls the tool by.'),
    description: z.string().optional().describe('What the tool does, for the model.'),
    parameters: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'JSON Schema of the arguments: a closed object schema with at most 16 properties and 6 required. Defaults to no arguments.'
      ),
    readOnly: z
      .boolean()
      .optional()
      .describe('The tool only reads state, so Fabric may repeat it within a turn.')
  })
  .strict()

export type ConversationTool = z.infer<typeof conversationToolSchema>

export const conversationRequestSchema = z
  .object({
    modelId: z.string(),
    tools: z.array(conversationToolSchema).max(CONVERSATION_MAX_TOOLS).optional(),
    captureDevice: z.number().int().nonnegative().optional().describe('Microphone index.'),
    playbackDevice: z.number().int().nonnegative().optional().describe('Speaker index.'),
    emitInputLevel: z.boolean().optional().describe('Publish `input_level` events.'),
    captureOutputPath: z.string().optional().describe('WAV file of accepted user turns.'),
    replyOutputPath: z.string().optional().describe('WAV file of the audio sent to playback.')
  })
  .strict()

export type ConversationRequest = z.infer<typeof conversationRequestSchema>

/**
 * One event of Fabric's conversation protocol: `state`, `transcript`,
 * `transcript_partial`, `assistant_text`, `assistant_progress`,
 * `assistant_heard`, `turn_end`, `turn_timing`, `notice`, `input_level` and
 * `tool_call`. The protocol may add types and fields, so the schema keeps
 * every field.
 */
export const conversationEventSchema = z.object({ type: z.string() }).catchall(z.unknown())

export type ConversationEventPayload = z.infer<typeof conversationEventSchema>

export const conversationToolResultRequestSchema = z
  .object({
    modelId: z.string(),
    id: z.string().min(1).describe('The `id` of the `tool_call` event.'),
    result: z
      .string()
      .refine((value) => utf8ByteLength(value) <= CONVERSATION_MAX_TOOL_RESULT_BYTES, {
        message: `A tool result is limited to ${CONVERSATION_MAX_TOOL_RESULT_BYTES} bytes.`
      })
      .describe('Result text for the model, usually JSON.')
  })
  .strict()

export const conversationToolResultResponseSchema = z.object({
  accepted: z.boolean().describe('False when no call with this id was waiting.')
})

/** Request of a handler that only names the conversation model. */
export const conversationModelRequestSchema = z.object({ modelId: z.string() }).strict()

export const conversationStopResponseSchema = z.object({
  stopped: z.boolean().describe('False when no conversation was open.')
})

const conversationDeviceSchema = z.object({
  index: z.number(),
  name: z.string(),
  isDefault: z.boolean()
})

export const conversationDevicesResponseSchema = z.object({
  capture: z.array(conversationDeviceSchema),
  playback: z.array(conversationDeviceSchema)
})

export type ConversationDevices = z.infer<typeof conversationDevicesResponseSchema>

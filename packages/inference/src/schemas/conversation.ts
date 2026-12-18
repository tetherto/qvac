import { z } from 'zod'
import { modelSrcInputSchema } from '@/schemas/model-src-utils'

/**
 * Model type of the native conversation loop in `@qvac/asr-ggml`. It runs
 * as a plugin model type, outside the built-in `ModelType` union, so it
 * needs no wire or contract type of its own: the client reaches it through
 * `pluginInvoke` and `pluginInvokeStream`.
 */
export const CONVERSATION_MODEL_TYPE = 'ggml-conversation' as const

/**
 * Fabric's tool registry limits, which the native binding enforces when the
 * session opens: 16 tools, names of at most 64 letters, digits, `_` or `-`,
 * 32 KiB of names, descriptions and parameter schemas together, and 24 KiB
 * per result.
 */
export const CONVERSATION_MAX_TOOLS = 16
export const CONVERSATION_MAX_TOOL_NAME_LENGTH = 64
export const CONVERSATION_MAX_TOOL_DEFINITION_BYTES = 32 * 1024
export const CONVERSATION_MAX_TOOL_RESULT_BYTES = 24 * 1024

/** The parameter schema a tool without `parameters` sends to Fabric. */
export const CONVERSATION_NO_ARGUMENTS_SCHEMA = { type: 'object', properties: {} }

/**
 * Fabric's language-model defaults and limits (`config/defaults.json` and
 * `adapters_llm.cpp`). The binding checks the reply budget on the effective
 * values, defaults included.
 */
export const CONVERSATION_DEFAULT_MAX_TOKENS = 768
export const CONVERSATION_DEFAULT_CONTEXT_TOKENS = 4096
export const CONVERSATION_MIN_CONTEXT_TOKENS = 128
/** Private reasoning tokens (64) plus Fabric's context reserve (16). */
export const CONVERSATION_REASONING_RESERVE_TOKENS = 64 + 16
export const CONVERSATION_MAX_PLAYBACK_BARGE_IN_MS = 5000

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
const MAX_INT32 = 2_147_483_647

const noNul = (value: string) => !value.includes('\0')
/** A string the binding reads as a C string: no NUL characters. */
const nativeString = () => z.string().refine(noNul, { message: 'Must not contain NUL characters.' })

/**
 * A probability Fabric receives as a 32-bit float, strictly between 0 and 1
 * after rounding: 0.99999999 rounds to 1 and is refused, as the binding does.
 */
const strictFraction = () =>
  z
    .number()
    .min(0)
    .max(1)
    .refine((value) => Math.fround(value) > 0 && Math.fround(value) < 1, {
      message: 'Must be strictly between 0 and 1.'
    })

/** Settings the native binding reads at session start. */
const conversationSettingsShape = {
  systemPrompt: nativeString()
    .optional()
    .describe("Replaces Fabric's voice-assistant system prompt."),
  asrLanguage: nativeString()
    .optional()
    .describe('Recognition language, such as `en`. Defaults to automatic detection.'),
  ttsLanguage: nativeString().optional().describe('Synthesis language. Defaults to `en`.'),
  ttsVoice: nativeString().optional().describe("Synthesis voice. Defaults to the model's voice."),
  ttsPace: z.enum(['slow', 'moderate', 'fast']).optional().describe('Speaking pace.'),
  useGpu: z.boolean().optional().describe('Offload the language model to the GPU.'),
  llmGpuLayers: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_INT32)
    .optional()
    .describe(
      'Language-model layers to offload. Defaults to all layers when `useGpu` is set, which needs a positive value.'
    ),
  llmTemperature: z.number().min(0).max(2).optional(),
  llmTopP: z
    .number()
    .min(0)
    .max(1)
    .refine((value) => Math.fround(value) > 0, { message: 'Must be above 0.' })
    .optional()
    .describe('Nucleus sampling: above 0 and at most 1.'),
  llmTopK: z.number().int().min(1).max(1000).optional(),
  llmRepeatPenalty: z.number().min(1).max(2).optional(),
  llmSeed: z.number().int().nonnegative().max(MAX_INT32).optional(),
  llmMaxTokens: z
    .number()
    .int()
    .min(1)
    .max(MAX_TOKENS)
    .optional()
    .describe(
      `Token limit of one spoken reply. Defaults to ${CONVERSATION_DEFAULT_MAX_TOKENS}. Must be below the context size, by ${CONVERSATION_REASONING_RESERVE_TOKENS} more tokens with \`llmReasoning\`.`
    ),
  llmContextTokens: z
    .number()
    .int()
    .min(CONVERSATION_MIN_CONTEXT_TOKENS)
    .max(MAX_TOKENS)
    .optional()
    .describe(
      `Language-model context size, at least ${CONVERSATION_MIN_CONTEXT_TOKENS}. Defaults to ${CONVERSATION_DEFAULT_CONTEXT_TOKENS}.`
    ),
  llmReasoning: z
    .boolean()
    .optional()
    .describe('Bounded private reasoning on chat templates that support it.'),
  amphionLiveBackend: nativeString()
    .optional()
    .describe('Backend of the AmphionLive encoder and yield head. Defaults to `cpu`.'),
  amphionLiveYieldThreshold: strictFraction()
    .optional()
    .describe(
      'AmphionLive yield probability that interrupts a reply, strictly between 0 and 1. Defaults to 0.005.'
    ),
  playbackBargeInMs: z
    .number()
    .int()
    .min(0)
    .max(CONVERSATION_MAX_PLAYBACK_BARGE_IN_MS)
    .optional()
    .describe(
      `Speech duration that interrupts playback without a learned decision, up to ${CONVERSATION_MAX_PLAYBACK_BARGE_IN_MS}. 0 disables it.`
    ),
  interruptionSpeechMs: z
    .number()
    .int()
    .min(1)
    .max(MAX_INTERRUPTION_MS)
    .optional()
    .describe('Speech duration that interrupts a reply. Defaults to 200.'),
  speechVadThreshold: strictFraction()
    .optional()
    .describe(
      'Silero speech probability that counts as speech, strictly between 0 and 1. Defaults to 0.6.'
    )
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

/**
 * The checks the binding makes across settings when the session opens, after
 * the speech recognizer has loaded: both AmphionLive models or neither, GPU
 * offload with layers to offload, and a reply budget below the context size.
 */
function checkConversationSettings(
  config: z.infer<typeof conversationConfigBaseSchema>,
  ctx: z.RefinementCtx
) {
  const encoder = config.amphionLiveEncoderModelSrc !== undefined
  const yieldHead = config.amphionLiveYieldModelSrc !== undefined
  if (encoder !== yieldHead) {
    ctx.addIssue({
      code: 'custom',
      path: [encoder ? 'amphionLiveYieldModelSrc' : 'amphionLiveEncoderModelSrc'],
      message: 'AmphionLive needs both amphionLiveEncoderModelSrc and amphionLiveYieldModelSrc.'
    })
  }
  if (config.useGpu === true && config.llmGpuLayers === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['llmGpuLayers'],
      message: 'useGpu needs a positive llmGpuLayers value.'
    })
  }
  const maxTokens = config.llmMaxTokens ?? CONVERSATION_DEFAULT_MAX_TOKENS
  const contextTokens = config.llmContextTokens ?? CONVERSATION_DEFAULT_CONTEXT_TOKENS
  if (maxTokens >= contextTokens) {
    ctx.addIssue({
      code: 'custom',
      path: ['llmMaxTokens'],
      message: `llmMaxTokens must be less than llmContextTokens (${contextTokens}).`
    })
  } else if (
    config.llmReasoning === true &&
    maxTokens + CONVERSATION_REASONING_RESERVE_TOKENS >= contextTokens
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['llmMaxTokens'],
      message: `With llmReasoning, llmMaxTokens plus ${CONVERSATION_REASONING_RESERVE_TOKENS} reasoning tokens must be less than llmContextTokens (${contextTokens}).`
    })
  }
}

export const conversationConfigSchema =
  conversationConfigBaseSchema.superRefine(checkConversationSettings)

export type ConversationConfig = z.input<typeof conversationConfigSchema>
export type ConversationSettings = z.infer<z.ZodObject<typeof conversationSettingsShape>>

const TOOL_NAME_PATTERN = new RegExp(`^[A-Za-z0-9_-]{1,${CONVERSATION_MAX_TOOL_NAME_LENGTH}}$`)

export const conversationToolSchema = z
  .object({
    name: z
      .string()
      .regex(TOOL_NAME_PATTERN, {
        message: `A tool name uses 1 to ${CONVERSATION_MAX_TOOL_NAME_LENGTH} letters, digits, _ or -.`
      })
      .describe('Name the model calls the tool by: letters, digits, `_` or `-`, at most 64.'),
    description: nativeString().optional().describe('What the tool does, for the model.'),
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

/** The `parameters` text the binding receives for a tool. */
export function conversationToolParameters(tool: ConversationTool): string {
  return JSON.stringify(tool.parameters ?? CONVERSATION_NO_ARGUMENTS_SCHEMA)
}

/** Bytes of a tool's definition that count toward Fabric's 32 KiB limit. */
export function conversationToolDefinitionBytes(tool: ConversationTool): number {
  return (
    utf8ByteLength(tool.name) +
    utf8ByteLength(tool.description ?? '') +
    utf8ByteLength(conversationToolParameters(tool))
  )
}

function checkConversationTools(tools: ConversationTool[], ctx: z.RefinementCtx) {
  const names = new Set<string>()
  let definitionBytes = 0
  tools.forEach((tool, index) => {
    if (names.has(tool.name)) {
      ctx.addIssue({
        code: 'custom',
        path: [index, 'name'],
        message: 'Conversation tool names must be unique.'
      })
    }
    names.add(tool.name)
    definitionBytes += conversationToolDefinitionBytes(tool)
  })
  if (definitionBytes > CONVERSATION_MAX_TOOL_DEFINITION_BYTES) {
    ctx.addIssue({
      code: 'custom',
      message: `Conversation tool names, descriptions and parameters are limited to ${CONVERSATION_MAX_TOOL_DEFINITION_BYTES} bytes together.`
    })
  }
}

const recordingPath = () => nativeString()

export const conversationRequestSchema = z
  .object({
    modelId: z.string(),
    tools: z
      .array(conversationToolSchema)
      .max(CONVERSATION_MAX_TOOLS)
      .superRefine(checkConversationTools)
      .optional(),
    captureDevice: z
      .number()
      .int()
      .nonnegative()
      .max(MAX_INT32)
      .optional()
      .describe('Microphone index.'),
    playbackDevice: z
      .number()
      .int()
      .nonnegative()
      .max(MAX_INT32)
      .optional()
      .describe('Speaker index.'),
    emitInputLevel: z.boolean().optional().describe('Publish `inputLevel` events.'),
    captureOutputPath: recordingPath().optional().describe('WAV file of accepted user turns.'),
    replyOutputPath: recordingPath()
      .optional()
      .describe('WAV file of the audio sent to playback. Must differ from `captureOutputPath`.')
  })
  .strict()
  .superRefine((request, ctx) => {
    if (
      request.captureOutputPath !== undefined &&
      request.captureOutputPath !== '' &&
      request.captureOutputPath === request.replyOutputPath
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['replyOutputPath'],
        message: 'The capture and reply recordings need distinct output paths.'
      })
    }
  })

export type ConversationRequest = z.infer<typeof conversationRequestSchema>

/**
 * One event of Fabric's conversation protocol, with its type and field names
 * in camelCase: `state`, `transcript`, `transcriptPartial`, `assistantText`,
 * `assistantProgress`, `assistantHeard`, `turnEnd`, `turnTiming`, `notice`,
 * `inputLevel` and `toolCall`. The engine names them in snake_case
 * (`turn_end`, `duration_ms`); the plugin renames them. The protocol may add
 * types and fields, so the schema keeps every field.
 */
export const conversationEventSchema = z.object({ type: z.string() }).catchall(z.unknown())

export type ConversationEventPayload = z.infer<typeof conversationEventSchema>

/** The stream a tool reply or stop belongs to: the conversation's `requestId`. */
const conversationRequestIdSchema = z
  .string()
  .min(1)
  .describe('The `requestId` of the conversation stream the call belongs to.')

export const conversationToolResultRequestSchema = z
  .object({
    modelId: z.string(),
    requestId: conversationRequestIdSchema,
    id: z.string().min(1).describe('The `id` of the `toolCall` event.'),
    result: z
      .string()
      .refine((value) => utf8ByteLength(value) <= CONVERSATION_MAX_TOOL_RESULT_BYTES, {
        message: `A tool result is limited to ${CONVERSATION_MAX_TOOL_RESULT_BYTES} bytes.`
      })
      .describe('Result text for the model, usually JSON.')
  })
  .strict()

export const conversationToolResultResponseSchema = z.object({
  accepted: z
    .boolean()
    .describe(
      'False when no call with this id was waiting in that conversation, for example after it stopped.'
    )
})

/** Request of a handler that only names the conversation model. */
export const conversationModelRequestSchema = z.object({ modelId: z.string() }).strict()

export const conversationStopRequestSchema = z
  .object({ modelId: z.string(), requestId: conversationRequestIdSchema })
  .strict()

export const conversationStopResponseSchema = z.object({
  stopped: z.boolean().describe('False when that conversation is no longer running.')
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

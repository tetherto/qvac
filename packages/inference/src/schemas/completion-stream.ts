import { z } from 'zod'
import { toolSchema, toolSearchOptionsSchema } from '@/schemas/tools'
import { TOOL_SEARCH_NAME } from '@/utils/tools/defer'
import { completionEventSchema } from '@/schemas/completion-event'
import { REASONING_BUDGET_MAX } from '@/schemas/llamacpp-config'
import { trackedRequestSchema } from '@/schemas/request-base'

export { completionStatsSchema, type CompletionStats } from '@/schemas/completion-event'

/**
 * Tool-call output dialect. Detected at load from the model name, then from the
 * GGUF `general.architecture`, then `"hermes"`; pass via
 * `completion({ toolDialect })` to override.
 *
 * Expected raw model output per dialect:
 * - `"hermes"`:   `<tool_call>{"name":"get_weather","arguments":{"city":"Tokyo"}}</tool_call>`
 * - `"pythonic"`: `[get_weather(city="Tokyo")]` (optionally `<|tool_call_start|>...<|tool_call_end|>`-wrapped)
 * - `"json"`:     `{"name":"get_weather","arguments":{"city":"Tokyo"}}` or `{"tool_calls":[{"name":"...","arguments":{...}}]}`
 * - `"harmony"`:  `<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo"}<|call|>`
 * - `"qwen35"`:   `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>`
 * - `"gemma4"`:   `<|tool_call>call:NAME{key:<|"|>val<|"|>,...}<tool_call|>`
 * - `"dsml"`:     `<｜DSML｜tool_calls><｜DSML｜invoke name="NAME"><｜DSML｜parameter name="KEY" string="true">VALUE</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>`
 *                 (DeepSeek Markup Language, emitted by DeepSeek V3.2 / V4; V4.1 writes `<｜DSML｜ calls>` and `<｜DSML｜ invoke …>`)
 * - `"inkling"`:  `<|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Tokyo"}}<|end_message|>`
 * - `"glimmer"`:  ` to=get_weather<|message|><atem:function_calls><atem:invoke name="get_weather"><atem:parameter name="city">Tokyo</atem:parameter></atem:invoke></atem:function_calls>` (Muse Glimmer)
 * - `"glm"`:      `<tool_call>get_weather<arg_key>city</arg_key><arg_value>Tokyo</arg_value></tool_call>` (GLM 4.5+)
 */
export const toolDialectSchema = z.enum([
  'hermes',
  'pythonic',
  'json',
  'harmony',
  'qwen35',
  'gemma4',
  'dsml',
  'inkling',
  'glm',
  'glimmer'
])

/**
 * One ordered piece of a message's `content`. A media part keeps its place in
 * the turn, so text that refers to "this image" sits next to it.
 */
export const historyContentPartSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('text'),
      text: z.string().describe('Text rendered at this position in the turn.')
    })
    .strict(),
  z
    .object({
      type: z.literal('media'),
      path: z
        .string()
        .min(1)
        .describe(
          'Absolute or resolvable path to the media file (e.g., image for multimodal models).'
        )
    })
    .strict()
])

export type HistoryContentPart = z.infer<typeof historyContentPartSchema>
/** A message's content: plain text, or ordered text/media parts. */
export type HistoryContent = string | HistoryContentPart[]

// Mirrors the add-on's cap on `generationParams.top_logprobs`.
const TOP_LOGPROBS_MAX = 50

const kvCacheSchema = z.union([
  z.boolean(),
  z.string().min(1, 'KV cache key cannot be empty string')
])

export const reasoningEffortSchema = z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export const generationParamsSchema = z
  .object({
    temperature: z.number().optional().describe('Sampling temperature (typically 0–2).'),
    topP: z.number().optional().describe('Top-p (nucleus) sampling cutoff (0–1).'),
    topK: z.number().optional().describe('Top-k sampling — keep only the top K tokens.'),
    predict: z
      .number()
      .optional()
      .describe('Max tokens to predict. `-1` = until stop token, `-2` = until context filled.'),
    seed: z.number().optional().describe('Random seed for reproducibility.'),
    frequencyPenalty: z
      .number()
      .optional()
      .describe('Penalty applied to tokens based on frequency so far.'),
    presencePenalty: z
      .number()
      .optional()
      .describe('Penalty applied to tokens that have already appeared.'),
    repeatPenalty: z.number().optional().describe('Penalty applied to repeated tokens.'),
    reasoningBudget: z
      .number()
      .int()
      .min(-1)
      .max(REASONING_BUDGET_MAX)
      .optional()
      .describe(
        "Per-request reasoning channel budget. `-1` keeps the model's reasoning channel on; `0` disables it for this request; any positive integer caps the reasoning channel at that many tokens. Equivalent to the load-time `reasoningBudget` config but scoped to a single `run()` call; the prior value is restored afterwards."
      ),
    reasoningEffort: reasoningEffortSchema
      .optional()
      .describe(
        "Reasoning effort level for this completion. Each model supports only some levels. Omit to use the model's default."
      ),
    toolChoice: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Controls tool calling for a request that declares `tools`, in the OpenAI style. `"auto"` (default) lets the model decide and constrains output to the tool-call grammar only once it starts a call; `"required"` forces a tool call; `"none"` leaves the tool definitions in the prompt but disables the tool-call grammar; any other value names one declared tool and forces a call to it. `"required"` and a tool name are rejected when the request declares no tools, and fail the request rather than answering in prose when the model cannot honour them. Only honoured by llama.cpp-backed models; other backends ignore it.'
      ),
    parallelToolCalls: z
      .boolean()
      .optional()
      .describe(
        'Whether one response may carry more than one tool call. `true` (default) lets the chat template and tool-call grammar accept several; `false` keeps one. Only honoured by llama.cpp-backed models; other backends ignore it.'
      ),
    continueFinalMessage: z
      .boolean()
      .optional()
      .describe(
        'Continue the last history message, which must be an assistant message with `content` and without `toolCalls`, instead of starting a new reply: generation picks up right after its `content`, and the output holds only the new text. With reasoning on, the model does not reason first. Rejected with `kvCache` or `responseFormat` `json_object`/`json_schema`. Only honoured by llama.cpp-backed models.'
      ),
    topLogprobs: z
      .number()
      .int()
      .min(1)
      .max(TOP_LOGPROBS_MAX)
      .optional()
      .describe(
        `Attach to each \`contentDelta\` event, as \`logprobs\`, the log-probability of each token behind it and the \`topLogprobs\` most likely tokens (1 to ${TOP_LOGPROBS_MAX}), computed from the raw logits before temperature, grammar or any other sampler. Tool-call and end-of-turn tokens get no scores, and thinking tokens get none with \`captureThinking\`; without it, reasoning arrives as content and is scored. Not supported in \`batchCompletion()\` or with speculative decoding. Only honoured by llama.cpp-backed models.`
      )
  })
  .strict()

type ContinuableHistory = { role: string; content?: unknown; toolCalls?: unknown[] | undefined }[]

export function refineContinueFinalMessage(
  data: {
    history: ContinuableHistory
    kvCache?: boolean | string | undefined
    responseFormat?: { type: string } | undefined
    generationParams?: { continueFinalMessage?: boolean | undefined } | undefined
  },
  ctx: z.RefinementCtx
): void {
  if (data.generationParams?.continueFinalMessage !== true) return
  // A continued reply is cached as two assistant turns, so the next turn would miss it.
  if (data.kvCache) {
    ctx.addIssue({
      code: 'custom',
      message: 'generationParams.continueFinalMessage cannot be combined with kvCache.',
      path: ['kvCache']
    })
  }
  // Its grammar would constrain the reply from the start, not from after the kept text.
  if (data.responseFormat && data.responseFormat.type !== 'text') {
    ctx.addIssue({
      code: 'custom',
      message:
        'generationParams.continueFinalMessage cannot be combined with a json_object or json_schema responseFormat.',
      path: ['responseFormat']
    })
  }
  const last = data.history.at(-1)
  if (last?.role !== 'assistant' || !last.content || (last.toolCalls?.length ?? 0) > 0) {
    ctx.addIssue({
      code: 'custom',
      message:
        'generationParams.continueFinalMessage needs the last history message to be an assistant message with content and without toolCalls.',
      path: ['generationParams', 'continueFinalMessage']
    })
  }
}

const TOOL_CHOICE_MODES = new Set(['auto', 'none', 'required'])

type ToolChoiceTool = { type: 'function'; name: string; deferLoading?: boolean | undefined }

export function refineToolChoiceMatchesTools(
  data: {
    tools?: ToolChoiceTool[] | undefined
    generationParams?: { toolChoice?: string | undefined } | undefined
  },
  ctx: z.RefinementCtx
): void {
  const toolChoice = data.generationParams?.toolChoice
  if (toolChoice === undefined || TOOL_CHOICE_MODES.has(toolChoice)) {
    if (toolChoice === 'required' && !(data.tools && data.tools.length > 0)) {
      ctx.addIssue({
        code: 'custom',
        message: 'generationParams.toolChoice "required" needs at least one tool.',
        path: ['generationParams', 'toolChoice']
      })
    }
    return
  }
  // `tool_search` is synthesised rather than declared, so naming it is only
  // valid when something actually defers.
  if (toolChoice === TOOL_SEARCH_NAME && data.tools?.some((tool) => tool.deferLoading === true)) {
    return
  }
  const named = data.tools?.find((tool) => tool.name === toolChoice)
  if (!named) {
    ctx.addIssue({
      code: 'custom',
      message: `generationParams.toolChoice names "${toolChoice}", which is not one of the declared tools.`,
      path: ['generationParams', 'toolChoice']
    })
    return
  }
  // A deferred tool has no parameter schema in the prompt until a search loads
  // it, which this check cannot see, so the demand may be unbuildable.
  if (named.deferLoading === true) {
    ctx.addIssue({
      code: 'custom',
      message: `generationParams.toolChoice names "${toolChoice}", which sets deferLoading. Force "${TOOL_SEARCH_NAME}" instead, or drop deferLoading from that tool.`,
      path: ['generationParams', 'toolChoice']
    })
  }
}

/**
 * `tool_search` is synthesised only when something defers, and would then
 * shadow a caller-declared tool of that name. Requests that defer nothing
 * keep the name free.
 */
export function refineReservedToolNames(
  data: { tools?: { name: string; deferLoading?: boolean | undefined }[] | undefined },
  ctx: z.RefinementCtx
): void {
  if (!data.tools?.some((tool) => tool.deferLoading === true)) return
  const index = data.tools?.findIndex((tool) => tool.name === TOOL_SEARCH_NAME) ?? -1
  if (index >= 0) {
    ctx.addIssue({
      code: 'custom',
      message: `"${TOOL_SEARCH_NAME}" is reserved for the built-in deferred-tool search and cannot be declared.`,
      path: ['tools', index, 'name']
    })
  }
}

const jsonSchemaObjectSchema = z.record(z.string(), z.unknown())

export const responseFormatSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text') }).strict(),
  z.object({ type: z.literal('json_object') }).strict(),
  z
    .object({
      type: z.literal('json_schema'),
      jsonSchema: z
        .object({
          name: z
            .string()
            .min(1)
            .describe('Schema identifier; OpenAI-compatibility only — not used by the addon.'),
          description: z
            .string()
            .optional()
            .describe(
              'Free-form schema description. Accepted for OpenAI compatibility only — not forwarded to the addon and does not affect generation.'
            ),
          schema: jsonSchemaObjectSchema.describe(
            "JSON Schema the model output must validate against. Forwarded to the addon as-is and converted to GBNF natively by llama.cpp's `json_schema_to_grammar()`."
          ),
          strict: z
            .boolean()
            .optional()
            .describe(
              "Accepted for OpenAI compatibility but does NOT trigger OpenAI's auto-tightening semantics (implicit `additionalProperties: false`, all properties required). The schema is forwarded to the addon verbatim, so callers wanting strict validation must encode it explicitly in `schema`."
            )
        })
        .strict()
    })
    .strict()
])

const historyToolCallSchema = z.strictObject({
  id: z.string().optional().describe('Call id, echoed by the `tool` message that answers it.'),
  name: z.string().min(1).describe('Name of the tool that was called.'),
  arguments: z.record(z.string(), z.unknown()).describe('Arguments the tool was called with.')
})

const historyMessageObjectSchema = z.strictObject({
  role: z.string().describe('Message role (e.g., `"user"`, `"assistant"`, `"system"`, `"tool"`).'),
  content: z
    .union([z.string(), z.array(historyContentPartSchema)])
    .nullish()
    .describe(
      'Message content. May be `null` or omitted only on an `assistant` turn that carries `toolCalls`, as OpenAI histories send it; it then reads as an empty string. A user turn may instead pass an ordered array of text/media parts, so each image keeps its position in the turn.'
    ),
  toolCalls: z
    .array(historyToolCallSchema)
    .optional()
    .describe(
      "Tool calls an `assistant` turn made. Rendered by llama.cpp-backed models' chat templates in their own tool-call format; `content` may be empty."
    ),
  reasoning: z
    .string()
    .nullish()
    .describe(
      "On an `assistant` turn: the reasoning that preceded its answer, kept apart from `content`. Pass `final.assistantReasoning` back here. Chat templates that keep past reasoning (such as Qwen 4's) render it; others drop it. Not part of the auto-cache key."
    ),
  toolCallId: z
    .string()
    .optional()
    .describe('On a `tool` turn: the id of the call this result answers.'),
  toolName: z
    .string()
    .optional()
    .describe('On a `tool` turn: the name of the tool that produced the result.')
})

function refineHistoryMessage(
  message: z.infer<typeof historyMessageObjectSchema>,
  ctx: z.RefinementCtx
) {
  const callsOnly = message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0
  if ((message.content === null || message.content === undefined) && !callsOnly) {
    ctx.addIssue({
      code: 'custom',
      message: '`content` is required unless an assistant message carries `toolCalls`.',
      path: ['content']
    })
  }
  if (Array.isArray(message.content) && message.role !== 'user') {
    ctx.addIssue({
      code: 'custom',
      message: '`content` parts are only valid on a user message.',
      path: ['content']
    })
  }
  if (
    message.reasoning !== undefined &&
    message.reasoning !== null &&
    message.role !== 'assistant'
  ) {
    ctx.addIssue({
      code: 'custom',
      message: '`reasoning` is only valid on an assistant message.',
      path: ['reasoning']
    })
  }
  if (message.toolCalls !== undefined && message.role !== 'assistant') {
    ctx.addIssue({
      code: 'custom',
      message: '`toolCalls` is only valid on an assistant message.',
      path: ['toolCalls']
    })
  }
  for (const key of ['toolCallId', 'toolName'] as const) {
    if (message[key] !== undefined && message.role !== 'tool') {
      ctx.addIssue({
        code: 'custom',
        message: `\`${key}\` is only valid on a tool message.`,
        path: [key]
      })
    }
  }
}

function normalizeHistoryMessage(message: z.infer<typeof historyMessageObjectSchema>) {
  return { ...message, content: message.content ?? '' }
}

type HistoryToolCallInput = {
  id?: string | undefined
  name: string
  arguments: Record<string, unknown>
}

/**
 * A history message with its tool calls as the wire takes them. A tool call
 * that a completion returned also carries `raw`, and `invoke` when it has a
 * handler; only its id, name and arguments go back into the history.
 */
export function withWireToolCalls<
  T extends { toolCalls?: readonly HistoryToolCallInput[] | null | undefined }
>(message: T): T {
  if (!message.toolCalls) return message
  return {
    ...message,
    toolCalls: message.toolCalls.map(({ id, name, arguments: args }) =>
      id === undefined ? { name, arguments: args } : { id, name, arguments: args }
    )
  }
}

export const historyMessageSchema = historyMessageObjectSchema
  .superRefine(refineHistoryMessage)
  .transform(normalizeHistoryMessage)

export const calcTokensHistoryMessageSchema = historyMessageObjectSchema
  .extend({
    content: z
      .union([z.string(), z.array(historyContentPartSchema)])
      .nullish()
      .describe(
        'Message content to count; media parts are rejected with guidance to use completion().'
      )
  })
  .superRefine((message, ctx) => {
    refineHistoryMessage(message, ctx)
    if (Array.isArray(message.content) && message.content.some((part) => part.type === 'media')) {
      ctx.addIssue({
        code: 'custom',
        message: 'calcTokens does not support media content; use completion() for media.',
        path: ['content']
      })
    }
  })

export type HistoryMessage = z.infer<typeof historyMessageSchema>

export const completionParamsSchema = z.strictObject({
  history: z
    .array(historyMessageSchema)
    .describe('Array of conversation messages sent to the model.'),
  modelId: z.string().describe('The identifier of the model to use for completion.'),
  kvCache: kvCacheSchema
    .optional()
    .describe(
      'KV cache configuration — `true` to auto-generate a cache key from history, a string to use a custom key, or `false`/`undefined` to avoid a persistent cache key. Keyless requests reuse a model-wide shared prefix only when the model loads with `cacheShareAcrossKeys: true`.'
    ),
  prefill: z
    .boolean()
    .optional()
    .describe('Evaluate the prompt without generating an answer. Requires an enabled KV cache.'),
  seedFrom: z
    .string()
    .min(1, 'seedFrom cannot be empty string')
    .optional()
    .describe(
      'Name of another caller-managed cache to start this chat from, such as a primed system prompt and tools. On the first turn of a chat whose `kvCache` key has no cache yet, the model reads that cache and reuses the prefix it shares with the prompt, so only the rest is processed; the source is never written. Ignored once the chat has a cache. Needs a string `kvCache` other than itself. Refused when no cache of that name exists for this model and system prompt, or when the model was not loaded with `cacheShareAcrossKeys: true`, which is off by default.'
    )
})

const completionClientParamsBaseSchema = completionParamsSchema.extend({
  tools: z
    .array(toolSchema)
    .optional()
    .describe(
      'Optional array of tools (full `Tool` objects or Zod-schema `ToolInput` definitions) the model can call.'
    ),
  toolSearch: toolSearchOptionsSchema.optional(),
  stream: z
    .boolean()
    .describe('Whether to stream tokens (`true`) or return the complete response once (`false`).'),
  kvCache: kvCacheSchema.optional(),
  generationParams: generationParamsSchema
    .optional()
    .describe('Optional sampling / generation parameters.'),
  captureThinking: z
    .boolean()
    .optional()
    .describe(
      'When `true`, capture and emit reasoning/thinking deltas separately from content deltas; requires a model that frames its thinking output.'
    ),
  emitRawDeltas: z
    .boolean()
    .optional()
    .describe(
      'When `true`, also emit raw per-token deltas in the event stream in addition to normalized `contentDelta` events.'
    ),
  toolDialect: toolDialectSchema
    .optional()
    .describe(
      'Override auto-detected tool-call dialect. Use when detection from the model name and GGUF architecture picks the wrong parser chain for your model.'
    ),
  responseFormat: responseFormatSchema
    .optional()
    .describe(
      'Optional structured-output constraint: `text` (default, free-form), `json_object` (any valid JSON), or `json_schema` (output conforms to the provided JSON Schema). Mutually exclusive with `tools`.'
    ),
  requestId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Stable identifier for this in-flight request, generated by the caller at call time (opaque token, UUIDv4 when available). Surfaced on the `CompletionRun` result so callers can target it with `cancel({ requestId })`. Optional — falls back to a generated id when the field is missing. Note: cancel-by-requestId only takes effect once the request has begun, so a cancel issued in the same tick as `completion()` may arrive before the request is registered.'
    )
})

function refineNoToolsWithStructuredOutput(
  data: {
    tools?: { type: 'function'; name: string }[] | undefined
    responseFormat?: z.infer<typeof responseFormatSchema> | undefined
  },
  ctx: z.RefinementCtx
): void {
  if (
    data.responseFormat &&
    data.responseFormat.type !== 'text' &&
    data.tools &&
    data.tools.length > 0
  ) {
    ctx.addIssue({
      code: 'custom',
      message:
        'responseFormat (json_object/json_schema) cannot be combined with tools; tools already constrain output via their parameter schema.',
      path: ['responseFormat']
    })
  }
}

function refinePrefill(
  data: {
    prefill?: boolean | undefined
    kvCache?: boolean | string | undefined
    generationParams?: { toolChoice?: string | undefined } | undefined
  },
  ctx: z.RefinementCtx
): void {
  if (!data.prefill) return
  if (!data.kvCache) {
    ctx.addIssue({
      code: 'custom',
      message: 'prefill requires kvCache: true or a nonempty cache key.',
      path: ['kvCache']
    })
  }
  const choice = data.generationParams?.toolChoice
  if (choice !== undefined && choice !== 'auto' && choice !== 'none') {
    ctx.addIssue({
      code: 'custom',
      message: 'prefill cannot be combined with a forced toolChoice.',
      path: ['generationParams', 'toolChoice']
    })
  }
}

export const completionClientParamsSchema = completionClientParamsBaseSchema
  .superRefine(refinePrefill)
  .superRefine(refineNoToolsWithStructuredOutput)
  .superRefine(refineToolChoiceMatchesTools)
  .superRefine(refineReservedToolNames)
  .superRefine(refineContinueFinalMessage)

export const completionStreamRequestSchema = completionClientParamsBaseSchema
  .extend({
    type: z.literal('completionStream')
  })
  .extend(trackedRequestSchema.shape)
  .superRefine(refinePrefill)
  .superRefine(refineNoToolsWithStructuredOutput)
  .superRefine(refineToolChoiceMatchesTools)
  .superRefine(refineReservedToolNames)
  .superRefine(refineContinueFinalMessage)

export const completionStreamResponseSchema = z
  .object({
    type: z.literal('completionStream'),
    done: z.boolean().optional(),
    events: z.array(completionEventSchema)
  })
  .strict()

// ============================================
// Worker-orchestrated completion (duplex)
// ============================================

export const completionOrchestrateRequestSchema = completionClientParamsBaseSchema
  .extend({
    type: z.literal('completionOrchestrate'),
    maxToolTurns: z
      .number()
      .int()
      .min(1)
      .max(32)
      .optional()
      .describe(
        'Upper bound on generation turns the worker will run before ending the ' +
          'loop with `stopReason: "maxToolTurns"`. Each turn is one completion ' +
          'pass; a turn that requests tool calls consumes callbacks and starts ' +
          'the next turn. Defaults to 8.'
      )
  })
  .extend(trackedRequestSchema.shape)
  .superRefine(refinePrefill)
  .superRefine(refineNoToolsWithStructuredOutput)
  .superRefine(refineToolChoiceMatchesTools)
  .superRefine(refineReservedToolNames)
  .superRefine(refineContinueFinalMessage)
  .superRefine((data, ctx) => {
    // Every turn reuses generationParams, so a turn after a tool call would continue a tool result.
    if (data.generationParams?.continueFinalMessage === true && (data.tools?.length ?? 0) > 0) {
      ctx.addIssue({
        code: 'custom',
        message:
          'generationParams.continueFinalMessage cannot be combined with tools in an orchestrated completion.',
        path: ['generationParams', 'continueFinalMessage']
      })
    }
  })

/**
 * Downstream frame of the orchestrated completion duplex stream. Exactly one
 * payload field is set per frame:
 *
 * - `events` — pass-through of the inner completion turn's events (with
 *   `turn` identifying which generation pass they belong to).
 * - `toolCallback` — the worker is asking the CLIENT to run a tool. The
 *   client executes its registered handler and writes a JSON line
 *   (`toolCallbackResultSchema`) up the request stream. The worker blocks
 *   this run (not the socket) until the matching `callId` arrives.
 * - `done` — terminal frame; the loop ended (final answer produced, error,
 *   cancellation, or the `maxToolTurns` cap).
 */
export const completionOrchestrateResponseSchema = z
  .object({
    type: z.literal('completionOrchestrate'),
    turn: z.number().int().nonnegative().optional(),
    events: z.array(completionEventSchema).optional(),
    toolCallback: z
      .object({
        callId: z.string().describe('Correlates the upstream result line to this request.'),
        name: z.string(),
        arguments: z.record(z.string(), z.unknown())
      })
      .optional(),
    done: z.boolean().optional(),
    stopReason: z
      .literal('maxToolTurns')
      .optional()
      .describe(
        'Set on the terminal `done` frame only when the loop stopped because it ' +
          'hit `maxToolTurns` (the model still wanted a tool). Absent on a natural ' +
          'finish, so the caller can tell a truncated run from a completed one.'
      )
  })
  .strict()

/**
 * Upstream JSON line the client writes after running a tool callback.
 * Newline-delimited on the duplex request stream, after the initial request
 * payload. `error` reports a handler failure; the worker forwards it to the
 * model as the tool result so the loop can recover or finish.
 */
export const toolCallbackResultSchema = z.object({
  callId: z.string(),
  result: z.unknown().optional(),
  error: z.string().optional()
})

export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>
export type GenerationParams = z.infer<typeof generationParamsSchema>
export type CompletionParams = z.infer<typeof completionParamsSchema>
export type ToolDialect = z.infer<typeof toolDialectSchema>
export type ResponseFormat = z.infer<typeof responseFormatSchema>
export type CompletionClientParams = z.input<typeof completionClientParamsSchema>
export type CompletionStreamRequest = z.infer<typeof completionStreamRequestSchema>
export type CompletionStreamResponse = z.infer<typeof completionStreamResponseSchema>
export type CompletionOrchestrateRequest = z.infer<typeof completionOrchestrateRequestSchema>
export type CompletionOrchestrateResponse = z.infer<typeof completionOrchestrateResponseSchema>
export type ToolCallbackResult = z.infer<typeof toolCallbackResultSchema>

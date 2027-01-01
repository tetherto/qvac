import { z } from 'zod'
import { TOOL_SEARCH_NAME, type Tool } from '@qvac/sdk'
import { reasoningEffortSchema, type ReasoningEffort } from '@qvac/sdk/schemas'

// ─── Wire-shape zod building blocks ────────────────────────────────────

export const errorResponse = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    code: z.string()
  })
})

export const modelObject = z.object({
  id: z.string(),
  object: z.literal('model'),
  created: z.number(),
  owned_by: z.string()
})

// OpenAI accepts `none`, but the SDK has no such level. The server turns
// `none` into `reasoningBudget: 0`, which switches reasoning off.
export const requestReasoningEffort = z.enum(['none', ...reasoningEffortSchema.options])

export const responseFormat = z.union([
  z.object({ type: z.literal('text') }),
  z.object({ type: z.literal('json_object') }),
  z.object({
    type: z.literal('json_schema'),
    json_schema: z
      .object({
        name: z.string().optional(),
        schema: z.record(z.string(), z.unknown())
      })
      .passthrough()
  })
])

export const toolDef = z
  .object({
    type: z.string(),
    function: z
      .object({
        name: z.string(),
        description: z.string().optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        defer_loading: z.boolean().optional(),
        group: z.string().optional()
      })
      .optional(),
    defer_loading: z.boolean().optional(),
    group: z.string().optional()
  })
  .passthrough()

const textContentPart = z
  .object({
    type: z.literal('text'),
    text: z.string()
  })
  .passthrough()

const imageContentPart = z
  .object({
    type: z.literal('image_url'),
    image_url: z.union([z.string(), z.object({ url: z.string() }).passthrough()])
  })
  .passthrough()

export const messageContentPart = z.discriminatedUnion('type', [textContentPart, imageContentPart])
export type MessageContentPart = z.infer<typeof messageContentPart>

export const chatMessage = z
  .object({
    role: z.string(),
    content: z.union([z.string(), z.null(), z.array(messageContentPart)]).optional(),
    tool_calls: z
      .array(
        z.object({
          id: z.string(),
          type: z.string(),
          function: z.object({ name: z.string(), arguments: z.string() })
        })
      )
      .optional(),
    tool_call_id: z.string().optional(),
    reasoning_content: z.string().nullish()
  })
  .passthrough()

// ─── History tool turns ───────────────────────────────────────────────

export interface HistoryToolCall {
  id?: string
  name: string
  arguments: Record<string, unknown>
}

export interface ToolTurnFields {
  toolCalls?: HistoryToolCall[]
  toolCallId?: string
  toolName?: string
}

// OpenAI sends call arguments as JSON text; the SDK takes an object. Anything
// that is not a JSON object becomes `{}`.
export function parseToolCallArguments(raw: unknown): Record<string, unknown> {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return {}
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

const INSTRUCTION_ROLES = new Set(['system', 'developer'])

// Clients send instructions as `system` or `developer` turns anywhere in the
// conversation, but strict chat templates (e.g. Qwen3.5) reject `developer` and
// any system turn that is not first. A template that throws is rendered again
// without the tools, so merge every instruction into one leading system turn.
export function hoistInstructions<T extends { role: string; content: string } | { role: 'user' }>(
  history: T[]
): T[] {
  const instructions = history.filter((msg): msg is Extract<T, { content: string }> =>
    INSTRUCTION_ROLES.has(msg.role)
  )
  if (instructions.length === 0) return history
  if (instructions.length === 1 && history[0]!.role === 'system') return history
  const content = instructions
    .map((msg) => msg.content)
    .filter((text) => text.length > 0)
    .join('\n\n')
  return [
    { ...instructions[0]!, role: 'system', content },
    ...history.filter((msg) => !INSTRUCTION_ROLES.has(msg.role))
  ]
}

// A tool result carries only its call id; fill in the tool's name from the
// call it answers, for chat templates that print it.
export function nameToolResults<T extends { role: string } & ToolTurnFields>(history: T[]): T[] {
  const names = new Map<string, string>()
  return history.map((msg) => {
    for (const call of msg.toolCalls ?? []) {
      if (call.id !== undefined) names.set(call.id, call.name)
    }
    if (msg.role !== 'tool' || msg.toolName !== undefined || msg.toolCallId === undefined) {
      return msg
    }
    const name = names.get(msg.toolCallId)
    return name === undefined ? msg : { ...msg, toolName: name }
  })
}

// ─── SDK-side types ───────────────────────────────────────────────────

export interface GenerationParams {
  temperature?: number
  topP?: number
  topK?: number
  predict?: number
  seed?: number
  frequencyPenalty?: number
  presencePenalty?: number
  repeatPenalty?: number
  reasoningBudget?: number
  reasoningEffort?: ReasoningEffort
  /** `auto` | `none` | `required` | a declared tool's name. */
  toolChoice?: string
  parallelToolCalls?: boolean
  topLogprobs?: number
}

export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | {
      type: 'json_schema'
      jsonSchema: {
        name: string
        description?: string
        schema: Record<string, unknown>
        strict?: boolean
      }
    }

// ─── Input-side mappers shared across domains ─────────────────────────

interface OpenAITool {
  type: string
  // Accepted beside `function` as well, because clients that build the tool
  // entry and the function body in different places put it in either.
  defer_loading?: boolean
  group?: string
  function?: {
    name: string
    description?: string
    parameters?: Record<string, unknown>
    defer_loading?: boolean
    group?: string
  }
}

const VALID_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'])

// Only the property's own `type` is checked; nested keywords pass through, and a
// property without `type` (an `anyOf`/`oneOf` union) is left as declared.
export function normalizeToolParameters(params: Record<string, unknown>): Record<string, unknown> {
  const props = params['properties'] as Record<string, Record<string, unknown>> | undefined
  if (!props) return params

  const normalized: Record<string, Record<string, unknown>> = {}
  for (const [key, prop] of Object.entries(props)) {
    normalized[key] =
      prop['type'] === undefined ? prop : { ...prop, type: normalizeType(prop['type']) }
  }

  return { ...params, properties: normalized }
}

function normalizeType(type: unknown): string | string[] {
  if (typeof type === 'string') return VALID_TYPES.has(type) ? type : 'string'
  if (Array.isArray(type)) {
    const valid = type.filter((t): t is string => typeof t === 'string' && VALID_TYPES.has(t))
    return valid.length > 0 ? valid : 'string'
  }
  return 'string'
}

export function openaiToolsToSdk(tools: OpenAITool[] | undefined): Tool[] | undefined {
  if (!tools || tools.length === 0) return undefined

  return tools
    .map((t): Tool | null => {
      if (t.type !== 'function' || !t.function) return null
      const fn = t.function
      const deferLoading = fn.defer_loading ?? t.defer_loading
      const group = fn.group ?? t.group
      return {
        type: 'function',
        name: fn.name,
        description: fn.description ?? '',
        ...(deferLoading !== undefined && { deferLoading }),
        ...(group !== undefined && { group }),
        parameters: normalizeToolParameters(
          fn.parameters ?? { type: 'object', properties: {} }
        ) as Tool['parameters']
      }
    })
    .filter((t): t is Tool => t !== null)
}

export class InvalidResponseFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidResponseFormatError'
  }
}

export class UnsupportedImageContentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedImageContentError'
  }
}

export class InvalidToolChoiceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidToolChoiceError'
  }
}

export class InvalidReasoningEffortError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidReasoningEffortError'
  }
}

const TOOL_CHOICE_MODES = new Set(['auto', 'none', 'required'])

/**
 * OpenAI `tool_choice` accepts either a mode string or an object naming one
 * function. Chat nests the name under `function`; Responses flattens it onto
 * the object itself. Both collapse to the bare name the SDK takes.
 */
export const toolChoice = z.union([
  z.string(),
  z
    .object({
      type: z.string(),
      function: z.object({ name: z.string() }).passthrough().optional(),
      name: z.string().optional()
    })
    .passthrough()
])

/**
 * Translate OpenAI `tool_choice` into the SDK's string form, rejecting what
 * the SDK would reject anyway so the caller gets a 400 instead of a 500 out
 * of `completion()`.
 */
export function extractToolChoice(
  body: Record<string, unknown>,
  tools: Tool[] | undefined
): string | undefined {
  const raw = body['tool_choice']
  if (raw === undefined || raw === null) return undefined

  const choice = toolChoiceToSdk(raw)

  if (choice === 'none' || choice === 'auto') return choice

  if (!tools || tools.length === 0) {
    throw new InvalidToolChoiceError(
      `"tool_choice" ${JSON.stringify(choice)} requires at least one entry in "tools".`
    )
  }
  if (choice === 'required') return choice

  // `tool_search` is synthesised by the SDK rather than declared, so it is
  // nameable exactly when the request defers something.
  if (choice === TOOL_SEARCH_NAME && tools.some((tool) => tool.deferLoading === true)) {
    return choice
  }
  const named = tools.find((tool) => tool.name === choice)
  if (!named) {
    throw new InvalidToolChoiceError(
      `"tool_choice" names ${JSON.stringify(choice)}, which is not one of the declared tools.`
    )
  }
  if (named.deferLoading === true) {
    throw new InvalidToolChoiceError(
      `"tool_choice" names ${JSON.stringify(choice)}, which sets "defer_loading". Its schema is ` +
        `not in the prompt, so the call cannot be forced; use ${JSON.stringify(TOOL_SEARCH_NAME)} instead.`
    )
  }
  return choice
}

/**
 * Fold a resolved `tool_choice` into the generation params, which are
 * `undefined` when the request set none of the other knobs.
 */
export function withToolChoice(
  params: GenerationParams | undefined,
  choice: string | undefined
): GenerationParams | undefined {
  if (choice === undefined) return params
  return { ...(params ?? {}), toolChoice: choice }
}

// OpenAI can ask for the sampled token alone; the SDK always reports at least one alternative.
export function withTopLogprobs(
  params: GenerationParams | undefined,
  top: number | undefined
): GenerationParams | undefined {
  if (top === undefined) return params
  return { ...(params ?? {}), topLogprobs: Math.max(top, 1) }
}

/**
 * Fold an explicit `parallel_tool_calls` into the generation params. Unset
 * stays unset, since the SDK already defaults it to `true` as the OpenAI API
 * does.
 */
export function withParallelToolCalls(
  params: GenerationParams | undefined,
  parallel: boolean | undefined
): GenerationParams | undefined {
  if (parallel === undefined) return params
  return { ...(params ?? {}), parallelToolCalls: parallel }
}

function toolChoiceToSdk(raw: unknown): string {
  if (typeof raw === 'string') {
    if (TOOL_CHOICE_MODES.has(raw)) return raw
    throw new InvalidToolChoiceError(
      `"tool_choice" must be "auto", "none", "required", or an object naming a function ` +
        `(got ${JSON.stringify(raw)}).`
    )
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidToolChoiceError('"tool_choice" must be a string or an object.')
  }

  const obj = raw as Record<string, unknown>
  if (obj['type'] !== 'function') {
    throw new InvalidToolChoiceError(
      `"tool_choice.type" must be "function" (got ${JSON.stringify(obj['type'])}).`
    )
  }

  // Chat: { type, function: { name } }. Responses: { type, name }.
  const nested = obj['function']
  const nestedName =
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)['name']
      : undefined
  const name = typeof nestedName === 'string' ? nestedName : obj['name']

  if (typeof name !== 'string' || name.length === 0) {
    throw new InvalidToolChoiceError(
      '"tool_choice" must carry a non-empty function name ("function.name" or "name").'
    )
  }
  // The SDK encodes mode and target in one string, so a tool actually named
  // `auto`/`none`/`required` would read back as the mode and quietly invert the
  // request -- targeting `none` would disable tool calling. The object form is
  // unambiguous here and nowhere downstream, so the collision is caught here.
  if (TOOL_CHOICE_MODES.has(name)) {
    throw new InvalidToolChoiceError(
      `"tool_choice" cannot target a tool named ${JSON.stringify(name)}: the name is reserved ` +
        `for the "auto" / "none" / "required" modes. Rename the tool to target it.`
    )
  }
  return name
}

export function extractResponseFormat(body: Record<string, unknown>): ResponseFormat | undefined {
  const raw = body['response_format']
  if (raw === undefined || raw === null) return undefined

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidResponseFormatError('"response_format" must be an object.')
  }

  const obj = raw as Record<string, unknown>
  const type = obj['type']

  if (type === 'text') return { type: 'text' }
  if (type === 'json_object') return { type: 'json_object' }

  if (type === 'json_schema') {
    const schemaWrapper = obj['json_schema']
    if (
      typeof schemaWrapper !== 'object' ||
      schemaWrapper === null ||
      Array.isArray(schemaWrapper)
    ) {
      throw new InvalidResponseFormatError('"response_format.json_schema" must be an object.')
    }
    const wrapper = schemaWrapper as Record<string, unknown>
    const name = wrapper['name']
    const schema = wrapper['schema']
    if (typeof name !== 'string' || name.length === 0) {
      throw new InvalidResponseFormatError(
        '"response_format.json_schema.name" must be a non-empty string.'
      )
    }
    if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
      throw new InvalidResponseFormatError(
        '"response_format.json_schema.schema" must be an object.'
      )
    }
    const result: ResponseFormat = {
      type: 'json_schema',
      jsonSchema: {
        name,
        schema: schema as Record<string, unknown>
      }
    }
    if (typeof wrapper['description'] === 'string') {
      result.jsonSchema.description = wrapper['description']
    }
    if (typeof wrapper['strict'] === 'boolean') {
      result.jsonSchema.strict = wrapper['strict']
    }
    return result
  }

  throw new InvalidResponseFormatError(
    `"response_format.type" must be one of "text", "json_object", "json_schema" (got ${JSON.stringify(type)}).`
  )
}

export const stopParam = z
  // The union's own issue is all a client sees, so it carries the cap.
  .union([z.string(), z.array(z.string()).max(4)], {
    error: 'Expected a string or an array of up to 4 strings.'
  })
  .nullable()
  .optional()
  .describe(
    'A string or array of up to 4 strings that end generation. The first match is cut from the output and `finish_reason` is `stop`. Matched case-sensitively.'
  )

export function extractStopSequences(
  stop: string | string[] | null | undefined
): string[] | undefined {
  if (stop === undefined || stop === null) return undefined
  const sequences = (typeof stop === 'string' ? [stop] : stop).filter((s) => s.length > 0)
  return sequences.length > 0 ? sequences : undefined
}

// Mirrors the llm-llamacpp addon's int32 upper bound for `reasoningBudget`.
const REASONING_BUDGET_MAX = 2147483647

export function extractGenerationParams(
  body: Record<string, unknown>,
  altTokenField?: string,
  effort?: z.infer<typeof requestReasoningEffort> | null
): GenerationParams | undefined {
  const params: GenerationParams = {}

  if (typeof body['temperature'] === 'number') params.temperature = body['temperature']
  if (typeof body['top_p'] === 'number') params.topP = body['top_p']
  if (typeof body['top_k'] === 'number') params.topK = body['top_k']
  if (typeof body['seed'] === 'number') params.seed = body['seed']
  if (typeof body['frequency_penalty'] === 'number') {
    params.frequencyPenalty = body['frequency_penalty']
  }
  if (typeof body['presence_penalty'] === 'number') {
    params.presencePenalty = body['presence_penalty']
  }

  if (typeof body['max_tokens'] === 'number') params.predict = body['max_tokens']
  if (altTokenField && typeof body[altTokenField] === 'number') {
    params.predict = body[altTokenField] as number
  }

  const reasoningBudget = body['reasoning_budget']
  if (typeof reasoningBudget === 'boolean') {
    params.reasoningBudget = reasoningBudget ? -1 : 0
  } else if (
    typeof reasoningBudget === 'number' &&
    Number.isInteger(reasoningBudget) &&
    reasoningBudget >= -1 &&
    reasoningBudget <= REASONING_BUDGET_MAX
  ) {
    params.reasoningBudget = reasoningBudget
  }

  // Reject a request that turns reasoning off and also sets a level. Checking
  // here lets a batch error name the prompt that caused it.
  if (effort === 'none') {
    if (params.reasoningBudget !== undefined && params.reasoningBudget !== 0) {
      throw new InvalidReasoningEffortError(
        '"reasoning_effort" "none" turns reasoning off, but "reasoning_budget" turns it on.'
      )
    }
    params.reasoningBudget = 0
  } else if (typeof effort === 'string') {
    if (params.reasoningBudget === 0) {
      throw new InvalidReasoningEffortError(
        `"reasoning_effort" ${JSON.stringify(effort)} needs reasoning, but "reasoning_budget" turns it off.`
      )
    }
    params.reasoningEffort = effort
  }

  return Object.keys(params).length > 0 ? params : undefined
}

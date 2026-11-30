// Inkling tool calls: `<|message_model|>NAME<|content_invoke_tool_json|>
// {"name":"NAME","args":{...}}<|end_message|>`, one block per call.
import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import { acceptToolCall, type ParserResult } from '@/utils/tools/shared'
import { readStructured } from '@/utils/tools/repair'

export const INKLING_HEADER = '<|message_model|>'
export const INKLING_THINKING = '<|content_thinking|>'
export const INKLING_TOOL_JSON = '<|content_invoke_tool_json|>'
export const INKLING_END = '<|end_message|>'

const OBJECT_TYPE: ReadonlySet<string> = new Set(['object'])

// Reasoning and answer blocks, as the stream frames them: a call quoted in one
// is text. One regex, so a block's own close is never taken by an inner opener.
const TEXT_BLOCK_RE =
  /<\|content_(?:thinking|text|invoke_tool_text|tool_error)\|>[\s\S]*?(?:<\|end_message\|>|$)/g

// The header name is optional: the payload carries the name too.
const CALL_RE =
  /(?:<\|message_model\|>([^<]*))?<\|content_invoke_tool_json\|>([\s\S]*?)(?=<\|end_message\|>|<\|message_model\|>|<\|content_model_end_sampling\|>|$)/g

function payloadError(raw: string, message: string): ToolCallError {
  return { code: 'PARSE_ERROR', message, raw }
}

export function parseInklingFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  const cleaned = text.replace(TEXT_BLOCK_RE, '')
  if (!cleaned.includes(INKLING_TOOL_JSON)) {
    return { matched: false, toolCalls, errors }
  }

  for (const m of cleaned.matchAll(CALL_RE)) {
    const raw = m[0]
    const headerName = m[1]?.trim() ?? ''
    const payload = m[2]!.trim()
    const closed = cleaned.startsWith(INKLING_END, m.index + raw.length)

    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch (error) {
      parsed = closed ? readStructured(payload, OBJECT_TYPE) : null
      if (parsed === null) {
        errors.push(
          payloadError(
            raw,
            `Failed to parse Inkling tool call JSON: ${error instanceof Error ? error.message : String(error)}`
          )
        )
        continue
      }
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      errors.push(payloadError(raw, 'Inkling tool call payload is not a JSON object'))
      continue
    }

    const { name: payloadName, args } = parsed as { name?: unknown; args?: unknown }
    const name = typeof payloadName === 'string' && payloadName ? payloadName : headerName
    if (!name) {
      errors.push(payloadError(raw, 'Inkling tool call has no function name'))
      continue
    }
    const argsValue =
      typeof args === 'string' ? (readStructured(args, OBJECT_TYPE) ?? args) : (args ?? {})
    if (typeof argsValue !== 'object' || argsValue === null || Array.isArray(argsValue)) {
      errors.push(payloadError(raw, `Inkling tool call args for ${name} are not a JSON object`))
      continue
    }

    const accepted = acceptToolCall(
      { name, arguments: argsValue as Record<string, unknown> },
      tools,
      raw
    )
    if (accepted.error) errors.push(accepted.error)
    else toolCalls.push(accepted.call)
  }

  return { matched: toolCalls.length > 0 || errors.length > 0, toolCalls, errors }
}

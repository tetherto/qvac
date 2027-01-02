// Inkling tool calls: `<|message_model|>NAME<|content_invoke_tool_json|>
// {"name":"NAME","args":{...}}<|end_message|>`, one block per call.
import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import { callStringsStart, findPayloadEnd } from '@/utils/tools/frame-scan'
import { acceptToolCall, type ParserResult } from '@/utils/tools/shared'
import { readStructured } from '@/utils/tools/repair'

export const INKLING_HEADER = '<|message_model|>'
export const INKLING_THINKING = '<|content_thinking|>'
export const INKLING_TOOL_JSON = '<|content_invoke_tool_json|>'
export const INKLING_END = '<|end_message|>'

const OBJECT_TYPE: ReadonlySet<string> = new Set(['object'])

// One left-to-right scan over reasoning/answer blocks and call openers: a call
// quoted in a block is text unless a message header opens it, and markup inside
// a call's JSON stays part of the call.
const BLOCK_OR_CALL_RE =
  /<\|content_(?:thinking|text|invoke_tool_text|tool_error)\|>[\s\S]*?(?:<\|end_message\|>|(?=<\|message_model\|>)|$)|(?:<\|message_model\|>([^<]*))?(<\|content_invoke_tool_json\|>)/g
const PAYLOAD_ENDS = [INKLING_END, INKLING_HEADER, '<|content_model_end_sampling|>']
const NEXT_MARKER =
  /<\|end_message\|>|<\|message_model\|>|<\|content_model_end_sampling\|>|<\|content_invoke_tool_json\|>/g

function payloadError(raw: string, message: string): ToolCallError {
  return { code: 'PARSE_ERROR', message, raw }
}

// Prose that only names the opener ends at the next marker, whatever its quotes.
function payloadEnd(text: string, from: number, tools: Tool[]) {
  const strings = callStringsStart(text, from, INKLING_END, tools)
  if (strings >= 0) return findPayloadEnd(text, strings, PAYLOAD_ENDS).end
  NEXT_MARKER.lastIndex = from
  return NEXT_MARKER.exec(text)?.index ?? text.length
}

export function parseInklingFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  if (!text.includes(INKLING_TOOL_JSON)) {
    return { matched: false, toolCalls, errors }
  }

  const scan = new RegExp(BLOCK_OR_CALL_RE)
  for (let m = scan.exec(text); m; m = scan.exec(text)) {
    if (m[2] === undefined) continue
    const headerName = m[1]?.trim() ?? ''
    const end = payloadEnd(text, scan.lastIndex, tools)
    const raw = text.slice(m.index, end)
    const payload = text.slice(scan.lastIndex, end).trim()
    const closed = text.startsWith(INKLING_END, end)
    // The marker that ended the payload may open the next block.
    scan.lastIndex = end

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

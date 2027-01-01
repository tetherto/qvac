// Harmony-style tool calls: `<|channel|>commentary to=functions.<name>
// <|constrain|>json<|message|>{...}<|call|>`, or with the recipient in the role:
// `<|start|>assistant to=functions.<name><|channel|>commentary <|constrain|>json…`.
import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import { findPayloadEnd } from '@/utils/tools/frame-scan'
import { acceptToolCall, type ParserResult } from '@/utils/tools/shared'
import { readStructured } from '@/utils/tools/repair'

const OBJECT_TYPE: ReadonlySet<string> = new Set(['object'])

const CALL_HEADER =
  /to=functions\.([\w-]+)(?:\s*<\|channel\|>(?:commentary|analysis)\s*(?:<\|constrain\|>)?|\s+<\|constrain\|>)json<\|message\|>/
// Any other header before an object. It is not a call, but its payload is skipped
// whole so that markup in its strings is not one either.
const OTHER_HEADER =
  /to=functions\.(?:(?!to=)[^<]){0,128}(?:<\|channel\|>(?!final)(?:(?!to=)[^<]){0,64})?(?:<\|constrain\|>[^<]{0,64})?<\|message\|>(?=\s*\{)/

export const HARMONY_PAYLOAD_OPEN = new RegExp(
  `${CALL_HEADER.source.replace('([', '(?:[')}|${OTHER_HEADER.source}`,
  'g'
)
// A payload that lost its `<|call|>` ends where the next message starts.
export const HARMONY_PAYLOAD_ENDS = ['<|call|>', '<|end|>', '<|start|>']

export function parseHarmonyFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  if (!text.includes('to=functions.')) {
    return { matched: false, toolCalls, errors }
  }

  const header = new RegExp(HARMONY_PAYLOAD_OPEN)
  for (let m = header.exec(text); m; m = header.exec(text)) {
    const name = CALL_HEADER.exec(m[0])?.[1]
    // Only a frame the model closed is complete enough to repair.
    const { end, next, closed } = findPayloadEnd(text, header.lastIndex, HARMONY_PAYLOAD_ENDS)
    const payload = text.slice(header.lastIndex, end).trim()
    const raw = text.slice(m.index, end)
    header.lastIndex = next
    if (name === undefined) continue
    let parsedArgs: unknown
    try {
      parsedArgs = JSON.parse(payload)
    } catch (error) {
      parsedArgs = closed ? readStructured(payload, OBJECT_TYPE) : null
      if (parsedArgs === null) {
        errors.push({
          code: 'PARSE_ERROR',
          message: `Failed to parse Harmony tool call JSON for ${name}: ${error instanceof Error ? error.message : String(error)}`,
          raw
        })
        continue
      }
    }

    if (typeof parsedArgs !== 'object' || parsedArgs === null || Array.isArray(parsedArgs)) {
      errors.push({
        code: 'PARSE_ERROR',
        message: `Harmony tool call payload for ${name} is not a JSON object`,
        raw
      })
      continue
    }

    const args = parsedArgs as Record<string, unknown>
    const accepted = acceptToolCall({ name, arguments: args }, tools, raw)
    if (accepted.error) errors.push(accepted.error)
    else toolCalls.push(accepted.call)
  }

  // Defer `matched` to extraction so partial Harmony shapes fall through
  // to the next parser instead of short-circuiting the chain.
  return {
    matched: toolCalls.length > 0 || errors.length > 0,
    toolCalls,
    errors
  }
}

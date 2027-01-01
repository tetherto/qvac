import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import { findPayloadEnd, GEMMA_QUOTE } from '@/utils/tools/frame-scan'
import { acceptToolCall, type ParserResult } from '@/utils/tools/shared'

// A call with a proper header, from its opener.
export const GEMMA4_NAMED_CALL = /^<\|tool_call>\s*call:[A-Za-z_][\w-]*\{/
const FRAME_OPEN = '<|tool_call>'
const FRAME_CLOSE = '<tool_call|>'
// The body's own `}` comes before the close marker.
const CALL_END = `}${FRAME_CLOSE}`
// Words between the opener and a `{`, other than `call:…` or a name, are prose.
export const GEMMA4_CALL_OPEN =
  /<\|tool_call>(\s*call:[^{<]*(?=\{)|\s*(?:[\w.:-]+\s)?[\w.:-]+|\s*)[{(]/
const CALL_NAME = /^call:([A-Za-z_][\w-]*)$/

// Transliterates Gemma 4's JS-literal argument body to valid JSON so it can
// be parsed with JSON.parse. The body uses:
//   - <|"|>...<|"|> instead of "..." for string values
//   - bare (unquoted) object keys
// A value may also be a plain JSON string, which is kept as it is.
// Strategy: split by <|"|> tokens so structural parts (even indices) and
// string value parts (odd indices) are processed separately, preventing
// the key-quoting regex from matching `, key:` patterns inside string values.
function gemmaArgsToJson(argsRaw: string): string {
  const parts = ('{' + argsRaw + '}').split(GEMMA_QUOTE)
  return parts
    .map((part, i) =>
      i % 2 === 0
        ? part.replace(
            /"(?:[^"\\]|\\.)*"|([{,]\s*)([A-Za-z_][\w-]*)\s*:/g,
            (text, before?: string, key?: string) =>
              key === undefined ? text : `${before}"${key}":`
          )
        : '"' +
          part
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/[\x00-\x1f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) +
          '"'
    )
    .join('')
}

// Parses Gemma 4's native tool-call dialect:
//   <|tool_call>call:NAME{key:<|"|>val<|"|>,key2:bareNum,...}<tool_call|>
// Keys are bare identifiers; string values are wrapped in <|"|>...<|"|>;
// numbers/booleans are bare literals; nested objects/arrays use JS-literal
// syntax throughout. Transliterates to JSON then parses.
export function parseGemma4NativeFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  if (!text.includes('<|tool_call>')) {
    return { matched: false, toolCalls, errors }
  }

  let matched = false
  const header = new RegExp(GEMMA4_CALL_OPEN, 'g')
  for (let m = header.exec(text); m; m = header.exec(text)) {
    const name = m[0].endsWith('{') ? CALL_NAME.exec(m[1]!)?.[1] : undefined
    const from = header.lastIndex
    const closers = name === undefined ? [FRAME_CLOSE, FRAME_OPEN] : [CALL_END]
    let { end, closed } = findPayloadEnd(text, from, closers, 'gemma')
    // A stray quote in the prose could make an opener inside an argument look real.
    if (name === undefined && text.slice(from, end).includes(FRAME_OPEN)) {
      ;({ end, closed } = findPayloadEnd(text, from, [FRAME_CLOSE], 'gemma'))
    }
    if (!closed) break
    const argsRaw = text.slice(from, end)
    const raw = text.slice(m.index, end + CALL_END.length)
    header.lastIndex = name === undefined ? end : end + CALL_END.length
    // Not a call, but markup in its strings is not one either.
    if (name === undefined) continue
    matched = true

    let args: Record<string, unknown>
    try {
      args = JSON.parse(gemmaArgsToJson(argsRaw)) as Record<string, unknown>
    } catch (err) {
      errors.push({
        code: 'PARSE_ERROR',
        message: `Failed to parse Gemma 4 tool call arguments: ${err instanceof Error ? err.message : String(err)}`,
        raw
      })
      continue
    }

    const accepted = acceptToolCall({ name, arguments: args }, tools, raw)
    if (accepted.error) errors.push(accepted.error)
    else toolCalls.push(accepted.call)
  }

  return { matched, toolCalls, errors }
}

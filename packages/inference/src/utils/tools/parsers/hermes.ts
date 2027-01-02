import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import { createStringScanner, findPayloadEnd } from '@/utils/tools/frame-scan'
import {
  acceptToolCall,
  isValidToolCall,
  splitJsonObjects,
  withObjectArguments,
  type ParserResult
} from '@/utils/tools/shared'

// Qwen3.5/3.6 can fuse its two tool templates into one frame, embedding the
// XML `<function=NAME>` token as a bare string key inside the JSON envelope:
//   {"function=NAME","arguments":{...}}  (invalid JSON, not parseable as-is)
// Rewrite only that exact shape to a canonical `{"name":NAME,"arguments":...}`
// frame. Kept deliberately narrow so well-formed JSON frames are never touched.
function repairFunctionEqualsJson(candidate: string): string | undefined {
  const match = /^\{\s*"function=([^"]+)"\s*,\s*"arguments"\s*:\s*([\s\S]+)\}\s*$/.exec(candidate)
  if (!match) return undefined
  return `{"name":${JSON.stringify(match[1])},"arguments":${match[2]}}`
}

function parseHermesJson(candidate: string): unknown {
  try {
    return JSON.parse(candidate)
  } catch (err) {
    const repaired = repairFunctionEqualsJson(candidate)
    if (repaired === undefined) throw err
    return JSON.parse(repaired)
  }
}

// A frame holds one call object. The Falcon 3 template asks for an array of them,
// and the model sometimes leaves out the brackets.
function splitFrameCalls(frame: string): string[] {
  const list = /^\[([\s\S]*)\]$/.exec(frame)?.[1] ?? frame
  const calls = splitJsonObjects(list)
  return calls && !splitsString(list, calls) ? calls : [frame]
}

// Whether a call ends inside a single-quoted string, which JSON does not know:
// what follows it is then text of an argument, not a call.
function splitsString(list: string, calls: readonly string[]) {
  const scanner = createStringScanner('quoted')
  let at = 0
  return calls.some((call) => {
    const end = list.indexOf(call, at) + call.length
    scanner.scan(list, at, end, [])
    at = end
    return scanner.inString
  })
}

const FRAME_OPEN = '<tool_call>'
const FRAME_CLOSE = '</tool_call>'
const XML_OPEN = '<function='

// What opens a payload read as JSON: an object or a list of them, maybe in a code
// fence, or a tool's name before its arguments. `[see docs]` after a mentioned
// opener is not one.
const JSON_PAYLOAD =
  /^\s*(?:(?:```\w*\s*)?(?=\{|\[\s*[{\]])|"name"\s*:\s*"([^"]+)"|["']?([^\s"'`<>({[,]+)["']?\s*(?=[({[]))/
const PARTIAL_JSON_PAYLOAD =
  /^\s*(?:`{1,2}|(?:```\w*\s*)?(?:\[\s*)?|"name"\s*:\s*(?:"[^"]*)?|["']?[^\s"'`<>({[,]*["']?\s*)$/
const MAX_PAYLOAD_HEAD = 1024

// Whether the payload that starts at `from` is JSON; undefined while its text
// has not arrived. A word before it counts only when it is a declared tool.
export function opensJsonPayload(
  text: string,
  from: number,
  tools: readonly Tool[]
): boolean | undefined {
  const head = text.slice(from, from + MAX_PAYLOAD_HEAD)
  const payload = JSON_PAYLOAD.exec(head)
  if (payload) {
    const name = payload[1] ?? payload[2]?.replace(/:$/, '')
    return name === undefined || tools.some((tool) => tool.name === name)
  }
  return head.length < MAX_PAYLOAD_HEAD && PARTIAL_JSON_PAYLOAD.test(head) ? undefined : false
}

export type HermesFrame = {
  start: number
  next: number
  body: string
  closed: boolean
  inString: boolean
  // Where a `<function=…>` block starts that the JSON turned into.
  xmlStart?: number
}

// The `<tool_call>` frame that opens at `start` and holds JSON from `from` on.
export function readHermesFrame(
  text: string,
  start: number,
  from = start + FRAME_OPEN.length
): HermesFrame {
  const payload = findPayloadEnd(text, from, [FRAME_CLOSE, FRAME_OPEN, XML_OPEN])
  if (payload.closed && text.startsWith(XML_OPEN, payload.end)) {
    // Its values are not quoted, so only the close tag ends it.
    const close = text.indexOf(FRAME_CLOSE, payload.end)
    const end = close === -1 ? text.length : close
    return {
      start,
      next: close === -1 ? end : end + FRAME_CLOSE.length,
      body: text.slice(from, end).trim(),
      closed: close !== -1,
      inString: false,
      xmlStart: payload.end
    }
  }
  // A new opener ends a call that lost its close tag.
  const reopened = payload.closed && text.startsWith(FRAME_OPEN, payload.end)
  return {
    start,
    next: reopened ? payload.end : payload.next,
    body: text.slice(from, payload.end).trim(),
    closed: payload.closed,
    inString: payload.inString
  }
}

function parseFrameCall(raw: string, tools: Tool[]) {
  let callItem: unknown
  try {
    callItem = withObjectArguments(parseHermesJson(raw), tools)
  } catch (error) {
    return {
      error: {
        code: 'PARSE_ERROR' as const,
        message: `Failed to parse Hermes tool call: ${error instanceof Error ? error.message : String(error)}`,
        raw
      }
    }
  }
  if (!isValidToolCall(callItem)) {
    return {
      error: {
        code: 'PARSE_ERROR' as const,
        message: 'Hermes tool call is missing name/arguments',
        raw
      }
    }
  }
  return acceptToolCall(callItem, tools, raw)
}

// The calls of one frame.
export function parseHermesFrame(frame: HermesFrame, tools: Tool[]): ParserResult {
  if (!frame.closed) return recoverIncompleteHermesFrame(frame, tools)
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []
  for (const raw of splitFrameCalls(frame.body)) {
    const result = parseFrameCall(raw, tools)
    if (result.error) errors.push(result.error)
    else toolCalls.push(result.call)
  }
  return { matched: true, toolCalls, errors }
}

// Hermes-style: JSON payload wrapped in `<tool_call>...</tool_call>` tags
export function parseHermesFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []
  if (!text.includes(FRAME_OPEN)) return { matched: false, toolCalls, errors }

  let matched = text.includes(FRAME_CLOSE)
  let from = text.indexOf(FRAME_OPEN)
  while (from !== -1) {
    let next = from + FRAME_OPEN.length
    if (opensJsonPayload(text, next, tools)) {
      const frame = readHermesFrame(text, from)
      const result = parseHermesFrame(frame, tools)
      matched ||= result.matched
      toolCalls.push(...result.toolCalls)
      errors.push(...result.errors)
      next = frame.next
    }
    from = text.indexOf(FRAME_OPEN, next)
  }
  return { matched, toolCalls, errors }
}

// A frame cut off after its JSON, maybe inside its close tag (`</tool`,
// `</tool_c`), still holds its whole calls. One cut off in a string does not.
function recoverIncompleteHermesFrame(frame: HermesFrame, tools: Tool[]): ParserResult {
  const none: ParserResult = { matched: false, toolCalls: [], errors: [] }
  if (frame.inString) return none
  const raw = frame.body.slice(0, findPayloadEnd(frame.body, 0, ['</tool']).end).trim()
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []
  for (const call of splitFrameCalls(raw)) {
    const result = parseFrameCall(call, tools)
    if (result.error?.code === 'PARSE_ERROR') return none
    if (result.error) errors.push(result.error)
    else toolCalls.push(result.call)
  }
  return { matched: true, toolCalls, errors }
}

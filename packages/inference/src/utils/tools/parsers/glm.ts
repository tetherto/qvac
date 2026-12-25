import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import {
  acceptToolCall,
  coerceByParameterTypes,
  parameterAllowsNull,
  parameterTypes,
  type ParserResult
} from '@/utils/tools/shared'
import { parseHermesFormat } from '@/utils/tools/parsers/hermes'
import { readStructured } from '@/utils/tools/repair'

const OPEN_TAG = '<tool_call>'
const ARG_KEY = '<arg_key>'
const CLOSE_TAG = '</tool_call>'
const VALUE_OPEN_REGEX = /<\/arg_key>\s*<arg_value>/g
const VALUE_CLOSE = '</arg_value>'
const NOT_GLM_BODY = /\s*[{<]/y
const PAIR_REGEX = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/y

type Frame = { match: string; body: string; closed: boolean }

// Each `<tool_call>` frame; one left open ends where the next one starts. In a
// GLM frame a value is skipped whole, as GLM writes strings unescaped, markup
// included; a JSON or XML body has no values.
function findFrames(text: string): Frame[] {
  const frames: Frame[] = []
  // Next positions at or after the scan, searched again only once it passes
  // them, so the whole answer is read once however many frames it holds.
  let close = -2
  let next = -2
  let value: { at: number; end: number } | null | undefined
  let at = text.indexOf(OPEN_TAG)
  while (at !== -1) {
    const from = at + OPEN_TAG.length
    NOT_GLM_BODY.lastIndex = from
    const glm = !NOT_GLM_BODY.test(text)
    let i = from
    let bodyEnd = text.length
    let end = text.length
    let closed = false
    for (;;) {
      if (close !== -1 && close < i) close = text.indexOf(CLOSE_TAG, i)
      if (next !== -1 && next < i) next = text.indexOf(OPEN_TAG, i)
      if (value === undefined || (value !== null && value.at < i)) {
        VALUE_OPEN_REGEX.lastIndex = i
        const found = VALUE_OPEN_REGEX.exec(text)
        value = found ? { at: found.index, end: VALUE_OPEN_REGEX.lastIndex } : null
      }
      const stop = [close, next].filter((x) => x !== -1)
      const first = stop.length > 0 ? Math.min(...stop) : -1
      if (glm && value && (first === -1 || value.at < first)) {
        const valueEnd = text.indexOf(VALUE_CLOSE, value.end)
        // An unclosed value is left to the frame parser to report.
        i = valueEnd === -1 ? value.end : valueEnd + VALUE_CLOSE.length
        continue
      }
      if (first === close && close !== -1) {
        bodyEnd = close
        end = close + CLOSE_TAG.length
        closed = true
      } else if (first !== -1) {
        bodyEnd = next
        end = next
      }
      break
    }
    frames.push({ match: text.slice(at, end), body: text.slice(from, bodyEnd), closed })
    at = next !== -1 && next >= end ? next : text.indexOf(OPEN_TAG, end)
  }
  return frames
}

// The template writes strings as they are and every other value as JSON.
// Broken JSON is repaired only where a string could not have been meant.
function coerceBySchemaType(raw: string, type: string, lenient: boolean): unknown {
  if (type === 'string') return raw
  if (lenient && (type === 'array' || type === 'object')) {
    const structured = readStructured(raw, new Set([type]))
    if (structured === null) throw new Error(`invalid ${type} value`)
    return structured
  }
  const value: unknown = JSON.parse(raw)
  // A number or array written as a JSON string (`"5"`, `"[1,2]"`) is read as one.
  if (typeof value === 'string') return coerceBySchemaType(value, type, lenient)
  const ok =
    type === 'integer'
      ? Number.isInteger(value)
      : type === 'array'
        ? Array.isArray(value)
        : type === 'object'
          ? value !== null && typeof value === 'object' && !Array.isArray(value)
          : typeof value === type
  if (!ok) throw new Error(`expected ${type}, got ${JSON.stringify(value)}`)
  return value
}

// A string keeps its whitespace: the template adds none around a value.
export function coerceArgValue(raw: string, schema: unknown): unknown {
  if (raw.trim() === 'null' && parameterAllowsNull(schema)) return null
  const types = parameterTypes(schema)
  const lenient = !types.includes('string')
  if (types.length > 0) {
    return coerceByParameterTypes(raw, types, (value, type) =>
      coerceBySchemaType(value, type, lenient)
    )
  }
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function parseFrame(
  body: string,
  tools: Tool[]
): { name: string; arguments: Record<string, unknown> } | { error: string } {
  const keyAt = body.indexOf(ARG_KEY)
  const name = (keyAt === -1 ? body : body.slice(0, keyAt)).trim()
  if (!name || /[<>\s]/.test(name)) return { error: 'GLM tool call has no function name' }

  const properties = tools.find((t) => t.name === name)?.parameters?.properties ?? {}
  const args: Record<string, unknown> = {}
  if (keyAt === -1) return { name, arguments: args }

  let cursor = keyAt
  while (cursor < body.length) {
    PAIR_REGEX.lastIndex = cursor
    const pair = PAIR_REGEX.exec(body)
    if (!pair) return { error: 'GLM tool call has an <arg_key> without a closed <arg_value>' }
    const key = pair[1]!.trim()
    try {
      // Defined, not assigned: a `__proto__` key is an argument like any other.
      Object.defineProperty(args, key, {
        value: coerceArgValue(pair[2]!, properties[key]),
        enumerable: true,
        writable: true,
        configurable: true
      })
    } catch (err) {
      return { error: `${key}: ${err instanceof Error ? err.message : String(err)}` }
    }
    cursor = PAIR_REGEX.lastIndex
    while (cursor < body.length && /\s/.test(body[cursor]!)) cursor++
  }
  return { name, arguments: args }
}

// Parses GLM 4.5+ calls: the function name, then key/value pairs.
//   <tool_call>NAME<arg_key>KEY</arg_key><arg_value>VALUE</arg_value></tool_call>
// A frame holding JSON is a Hermes call and is left to the Hermes parser.
export function parseGlmFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  // A frame cut off in its own close tag is complete; one cut off anywhere
  // else may be missing arguments.
  const frames = findFrames(text).map(({ match, body, closed }) => {
    if (closed) return { raw: match.trim(), body, complete: true }
    const tail = /<\/[a-z_]*$/.exec(body)?.[0] ?? ''
    return {
      raw: match.trim(),
      body: body.slice(0, body.length - tail.length),
      complete: tail !== '' && CLOSE_TAG.startsWith(tail)
    }
  })
  if (frames.length === 0 || frames.every((f) => f.body.trimStart().startsWith('{'))) {
    return { matched: false, toolCalls, errors }
  }

  for (const frame of frames) {
    if (!frame.body.trim()) continue
    if (frame.body.trimStart().startsWith('{')) {
      // A JSON frame among key/value ones is a Hermes call.
      const hermes = parseHermesFormat(frame.raw, tools)
      toolCalls.push(...hermes.toolCalls)
      errors.push(...hermes.errors)
      if (!hermes.matched) {
        errors.push({
          code: 'PARSE_ERROR',
          message: 'GLM tool call holds invalid JSON',
          raw: frame.raw
        })
      }
      continue
    }
    if (!frame.complete) {
      errors.push({
        code: 'PARSE_ERROR',
        message: 'GLM tool call is cut off before its close tag',
        raw: frame.raw
      })
      continue
    }
    const decoded = parseFrame(frame.body, tools)
    if ('error' in decoded) {
      errors.push({ code: 'PARSE_ERROR', message: decoded.error, raw: frame.raw })
      continue
    }
    const accepted = acceptToolCall(decoded, tools, frame.raw)
    if (accepted.error) errors.push(accepted.error)
    else toolCalls.push(accepted.call)
  }

  return { matched: true, toolCalls, errors }
}

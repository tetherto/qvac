// Muse Glimmer writes a turn as messages, each addressed to a recipient. The
// prompt ends with `<|start|>assistant`, so the first one starts at ` to=`:
//   ` to=self<|message|>REASONING<|eom|>`
//   `<|start|>assistant to=NAME<|message|><atem:function_calls>
//    <atem:invoke name="NAME">
//    <atem:parameter name="KEY">VALUE</atem:parameter>
//    </atem:invoke>
//    </atem:function_calls>`
import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import {
  acceptToolCall,
  coerceByParameterTypes,
  parameterAllowsNull,
  parameterTypes,
  type ParserResult
} from '@/utils/tools/shared'
import { readStructured } from '@/utils/tools/repair'

export const GLIMMER_START = '<|start|>assistant'
export const GLIMMER_HEADER = `${GLIMMER_START} to=`
export const GLIMMER_MESSAGE = '<|message|>'
export const GLIMMER_END = '<|eom|>'
export const GLIMMER_CALLS = '<atem:function_calls>'

// Whole messages, left to right: markup quoted in a message to `self` or `user`
// is that message's text.
const MESSAGE_REGEX =
  /(?:^\s*|<\|start\|>assistant )to=([^<\n]{1,256})<\|message\|>([\s\S]*?)(?:<\|eom\|>|(?=<\|start\|>assistant to=)|$)/g
const INVOKE_REGEX =
  /<atem:invoke name="([^"]*)">([\s\S]*?)<\/atem:invoke>(?=\s*(?:<atem:invoke |<\/atem:function_calls>|$))/g
// Values are written unescaped, so a close tag ends one only where the next tag follows.
const PARAMETER_REGEX =
  /<atem:parameter name="([^"]*)">([\s\S]*?)<\/atem:parameter>(?=\s*(?:<atem:parameter |$))/g

function coerceBySchemaType(raw: string, type: string, lenient: boolean): unknown {
  if (type === 'string') return raw
  if (lenient && (type === 'array' || type === 'object')) {
    const structured = readStructured(raw, new Set([type]))
    if (structured === null) throw new Error(`invalid ${type} value`)
    return structured
  }
  const value: unknown = JSON.parse(raw)
  const ok =
    type === 'integer'
      ? Number.isInteger(value)
      : type === 'array'
        ? Array.isArray(value)
        : type === 'object'
          ? value !== null && typeof value === 'object' && !Array.isArray(value)
          : typeof value === type
  if (!ok) throw new Error(`expected ${type}, got ${raw}`)
  return value
}

// The template writes strings as they are, whitespace included, and every other value as JSON.
function coerceValue(raw: string, schema: unknown): unknown {
  if (raw.trim() === 'null' && parameterAllowsNull(schema)) return null
  const types = parameterTypes(schema)
  if (types.length > 0) {
    const lenient = !types.includes('string')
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

function parseArguments(body: string, tool: Tool | undefined): Record<string, unknown> {
  const properties = tool?.parameters?.properties ?? {}
  const args: Record<string, unknown> = {}
  const rest = body.replace(PARAMETER_REGEX, (_match, key: string, raw: string) => {
    let value: unknown
    try {
      value = coerceValue(raw, properties[key])
    } catch (error) {
      throw new Error(`${key}: ${error instanceof Error ? error.message : String(error)}`)
    }
    // Defined, not assigned: a `__proto__` key is an argument like any other.
    Object.defineProperty(args, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
    return ''
  })
  if (rest.trim()) throw new Error('unexpected text between parameters')
  return args
}

export function parseGlimmerFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  for (const message of text.matchAll(MESSAGE_REGEX)) {
    const recipient = message[1]!.trim()
    const body = message[2]!.trim()
    if (recipient === 'self' || recipient === 'user' || recipient === 'commentary') continue
    if (!body.startsWith(GLIMMER_CALLS)) continue

    const invokes = Array.from(body.matchAll(INVOKE_REGEX))
    const last = invokes.at(-1)
    const complete = last
      ? body.slice(last.index + last[0].length)
      : body.slice(GLIMMER_CALLS.length)
    for (const invoke of invokes) {
      const raw = invoke[0]
      const name = invoke[1]!.trim() || recipient
      let args: Record<string, unknown>
      try {
        args = parseArguments(
          invoke[2]!,
          tools.find((tool) => tool.name === name)
        )
      } catch (error) {
        errors.push({
          code: 'PARSE_ERROR',
          message: `Failed to parse Glimmer tool call for ${name}: ${error instanceof Error ? error.message : String(error)}`,
          raw
        })
        continue
      }
      const accepted = acceptToolCall({ name, arguments: args }, tools, raw)
      if (accepted.error) errors.push(accepted.error)
      else toolCalls.push(accepted.call)
    }
    if (!last || complete.includes('<atem:invoke')) {
      errors.push({
        code: 'PARSE_ERROR',
        message: `Glimmer tool call for ${recipient} is incomplete`,
        raw: body
      })
    }
  }

  return { matched: toolCalls.length > 0 || errors.length > 0, toolCalls, errors }
}

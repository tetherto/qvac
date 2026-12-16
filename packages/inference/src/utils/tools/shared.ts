import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import { readStructured, repairToolArguments } from '@/utils/tools/repair'

export type ParserResult = {
  matched: boolean
  toolCalls: ToolCall[]
  errors: ToolCallError[]
}

function jsonTypeOf(value: unknown) {
  if (value === null) return 'null'
  return Array.isArray(value) ? 'array' : typeof value
}

// A parameter's candidate types in declaration order, `null` excluded. Type
// arrays and `anyOf`/`oneOf` branches are flattened; one with only `enum` or `const`
// contributes the types of its values.
export function parameterTypes(schema: unknown): string[] {
  if (!schema || typeof schema !== 'object') return []
  const {
    type,
    anyOf,
    oneOf,
    enum: enumValues
  } = schema as {
    type?: unknown
    anyOf?: unknown
    oneOf?: unknown
    enum?: unknown
  }
  let types: unknown[] = []
  if (typeof type === 'string') types = [type]
  else if (Array.isArray(type)) types = type
  else if (Array.isArray(anyOf) || Array.isArray(oneOf)) {
    types = ((Array.isArray(anyOf) ? anyOf : oneOf) as unknown[]).flatMap(parameterTypes)
  } else if (Array.isArray(enumValues)) {
    types = enumValues.map(jsonTypeOf)
  } else if ('const' in schema) {
    types = [jsonTypeOf((schema as { const: unknown }).const)]
  }
  const names = types.filter((t): t is string => typeof t === 'string' && t !== 'null')
  return [...new Set(names)]
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    case 'array':
      return Array.isArray(value)
    default:
      return true
  }
}

// Coerces raw parameter text against a union by trying each candidate type in
// declaration order with `string` last, keeping the first that succeeds. A
// single-type parameter keeps the parser's own coercion and error.
export function coerceByParameterTypes(
  raw: string,
  types: string[],
  coerce: (raw: string, type: string) => unknown
): unknown {
  if (types.length === 0) return raw
  if (types.length === 1) return coerce(raw, types[0]!)
  const ordered = [...types.filter((t) => t !== 'string'), ...types.filter((t) => t === 'string')]
  let firstError: unknown
  for (const type of ordered) {
    try {
      const value = coerce(raw, type)
      if (matchesType(value, type)) return value
    } catch (err) {
      firstError ??= err
    }
  }
  throw firstError ?? new Error(`value does not match any of: ${types.join(', ')}`)
}

export function parameterAllowsNull(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false
  const { type, anyOf, oneOf } = schema as { type?: unknown; anyOf?: unknown; oneOf?: unknown }
  if (type === 'null' || (Array.isArray(type) && type.includes('null'))) return true
  const branches = Array.isArray(anyOf) ? anyOf : Array.isArray(oneOf) ? oneOf : []
  return branches.some(parameterAllowsNull)
}

let toolCallSequence = 0

export function generateStableToolCallId(name: string, args: Record<string, unknown>) {
  const content = `${name}:${JSON.stringify(args)}`
  let hash = 0
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i)
    hash = (hash << 5) - hash + char
    hash = hash & hash
  }
  const sequence = toolCallSequence++
  return `call_${Math.abs(hash).toString(36)}_${sequence}`
}

type DeclaredTool = { name: string; parameters?: { properties?: object } }

function isWrappedFunction(obj: object): obj is { function: { name: string } } {
  if ('name' in obj || ('type' in obj && obj.type !== 'function')) return false
  const fn = 'function' in obj ? obj.function : undefined
  return (
    !!fn &&
    typeof fn === 'object' &&
    !Array.isArray(fn) &&
    'name' in fn &&
    typeof fn.name === 'string'
  )
}

// A tool definition echoed back, not a call: it has a description, or a JSON
// Schema where a call has its arguments, unless the tool takes a `properties`
// argument.
function isToolDefinition(obj: object, parameters: unknown, tools: readonly DeclaredTool[]) {
  if ('description' in obj) return true
  if (!parameters || typeof parameters !== 'object') return false
  if (!('properties' in parameters && 'type' in parameters && parameters.type === 'object')) {
    return false
  }
  const name = 'name' in obj ? obj.name : undefined
  const declared = tools.find((tool) => tool.name === name)?.parameters?.properties
  return !(declared && 'properties' in declared)
}

// OpenAI-style calls carry `arguments` as a JSON string; Llama 3.x names
// them `parameters`, and may wrap the call as its template shows tools:
// `{"type": "function", "function": {"name": …, "parameters": …}}`.
export function withObjectArguments(obj: unknown, tools: readonly DeclaredTool[] = []): unknown {
  if (!obj || typeof obj !== 'object') return obj
  if (isWrappedFunction(obj)) {
    const outer = Object.entries(obj).filter(([key]) => key !== 'type' && key !== 'function')
    return withObjectArguments({ ...Object.fromEntries(outer), ...obj.function }, tools)
  }
  if (
    !('arguments' in obj) &&
    'parameters' in obj &&
    !isToolDefinition(obj, obj.parameters, tools)
  ) {
    const { parameters, ...rest } = obj
    return withObjectArguments({ ...rest, arguments: parameters }, tools)
  }
  if (!('arguments' in obj) || typeof obj.arguments !== 'string') return obj
  const parsed = readStructured(obj.arguments, new Set(['object']))
  return parsed === null ? obj : { ...obj, arguments: parsed }
}

// The top-level JSON objects of a text made only of objects separated by
// whitespace, `;` or `,`, such as Llama 3.x parallel calls (`{…}; {…}`);
// undefined when anything else is outside them.
export function splitJsonObjects(text: string): string[] | undefined {
  const objects: string[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (/\s/.test(ch) || (objects.length > 0 && (ch === ';' || ch === ','))) {
      i++
      continue
    }
    if (ch !== '{') return undefined
    const end = jsonObjectEnd(text, i)
    if (end === -1) return undefined
    objects.push(text.slice(i, end))
    i = end
  }
  return objects.length > 0 ? objects : undefined
}

// Index just past the object that opens at `start`, or -1 when it does not close.
export function jsonObjectEnd(text: string, start: number): number {
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') {
      inString = true
    } else if (ch === '{' || ch === '[') {
      depth++
    } else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return i + 1
      if (depth < 0) return -1
    }
  }
  return -1
}

// The text of a JSON string from what is between its quotes, escapes decoded.
export function decodeJsonStringBody(body: string): string {
  try {
    return JSON.parse(`"${body}"`) as string
  } catch {
    return body
  }
}

// Keys a bare call can open with; any other first key is an answer. Llama 3.x
// sometimes opens with `"type": "function"`, so `type` must be that.
export const CALL_FIRST_KEYS: ReadonlySet<string> = new Set([
  'name',
  'arguments',
  'parameters',
  'id',
  'type',
  'tool_calls'
])
const FIRST_ENTRY = /^\s*\{\s*"((?:[^"\\]|\\.)*)"\s*:\s*(?:"((?:[^"\\]|\\.)*)")?/

const SCALAR_ENTRY =
  /^\s*\{\s*"(?:[^"\\]|\\.)*"\s*:\s*(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)\s*,/

// The object without its first entry when that is a scalar followed by more
// entries, as `"id": 7,` is; null otherwise.
export function skipScalarEntry(raw: string): string | null {
  const entry = SCALAR_ENTRY.exec(raw)
  return entry ? '{' + raw.slice(entry[0].length) : null
}

// The object without its leading scalar `id` entries; null when one is not scalar.
function skipIdEntries(raw: string): string | null {
  const entry = FIRST_ENTRY.exec(raw)
  if (!entry || decodeJsonStringBody(entry[1]!) !== 'id') return raw
  const rest = skipScalarEntry(raw)
  return rest === null ? null : skipIdEntries(rest)
}

// An object's first key, and its value when that is a string, after any scalar
// `id` entries: an `id` alone says nothing, so the key after it decides.
export function firstEntryAfterId(raw: string): { key: string; value?: string } | undefined {
  const rest = skipIdEntries(raw)
  const entry = rest === null ? null : FIRST_ENTRY.exec(rest)
  if (!entry) return undefined
  const key = decodeJsonStringBody(entry[1]!)
  return entry[2] === undefined ? { key } : { key, value: decodeJsonStringBody(entry[2]) }
}

const WRAPPED_NAME = /^\s*\{\s*"function"\s*:\s*\{\s*"name"\s*:\s*"((?:[^"\\]|\\.)*)"/

// The tool a bare call names: its `name`, or, after `"type": "function"`, the
// `name` beside it or inside the `function` it wraps.
export function calledToolName(raw: string): string | undefined {
  const entry = firstEntryAfterId(raw)
  if (entry?.key === 'name') return entry.value
  if (entry?.key !== 'type' || entry.value !== 'function') return undefined
  const head = skipIdEntries(raw)
  const typeSkipped = head === null ? null : skipScalarEntry(head)
  const rest = typeSkipped === null ? null : skipIdEntries(typeSkipped)
  if (rest === null) return undefined
  const wrapped = WRAPPED_NAME.exec(rest)
  if (wrapped) return decodeJsonStringBody(wrapped[1]!)
  const next = firstEntryAfterId(rest)
  return next?.key === 'name' ? next.value : undefined
}

// Whether a bare JSON object opens like a call. The streaming normalizer shows
// any other object as text before it closes, so the parser must not make it.
export function opensLikeCall(raw: string): boolean {
  const entry = firstEntryAfterId(raw)
  if (!entry) return false
  if (entry.key !== 'type') return CALL_FIRST_KEYS.has(entry.key)
  return entry.value === 'function'
}

// A closed object that opens as a call to a declared tool but is not valid
// JSON: a failed call attempt, not an answer.
export function isBrokenJsonCall(raw: string, tools: readonly { name: string }[]) {
  const name = calledToolName(raw)
  if (name === undefined || !tools.some((tool) => tool.name === name)) return false
  try {
    JSON.parse(raw)
    return false
  } catch {
    return true
  }
}

export function isValidToolCall(obj: unknown): obj is {
  name: string
  arguments: Record<string, unknown>
  id?: string
} {
  if (!obj || typeof obj !== 'object') {
    return false
  }
  if (!('name' in obj) || typeof obj.name !== 'string') {
    return false
  }
  if (!('arguments' in obj) || typeof obj.arguments !== 'object' || obj.arguments === null) {
    return false
  }
  return true
}

type DecodedCall = { name: string; arguments: Record<string, unknown>; id?: string | undefined }

// Every parser's last step: repair the arguments against the declared schema,
// validate them, and give the call its id from the repaired arguments.
export function acceptToolCall(
  decoded: DecodedCall,
  tools: Tool[],
  raw: string,
  options: { repair?: boolean } = {}
): { call: ToolCall; error?: undefined } | { call?: undefined; error: ToolCallError } {
  const tool = tools.find((t) => t.name === decoded.name)
  const repair = tool && options.repair !== false
  const args = repair ? repairToolArguments(decoded.arguments, tool.parameters) : decoded.arguments
  const validation = validateToolArguments(decoded.name, args, tools)
  if (!validation.isValid && validation.error) return { error: { ...validation.error, raw } }
  return {
    call: {
      // A model-written `id` can be any JSON value; only a string is kept.
      id:
        typeof decoded.id === 'string' && decoded.id
          ? decoded.id
          : generateStableToolCallId(decoded.name, args),
      name: decoded.name,
      arguments: args,
      raw
    }
  }
}

export function validateToolArguments(
  toolName: string,
  args: Record<string, unknown>,
  tools: Tool[]
): { isValid: boolean; error?: ToolCallError } {
  const tool = tools.find((t) => t.name === toolName)

  if (!tool) {
    return {
      isValid: false,
      error: {
        code: 'UNKNOWN_TOOL',
        message: `Tool "${toolName}" not found in available tools`
      }
    }
  }

  const required = tool.parameters.required || []
  for (const requiredParam of required) {
    if (!(requiredParam in args)) {
      return {
        isValid: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Missing required parameter "${requiredParam}" for tool "${toolName}"`
        }
      }
    }
  }

  return { isValid: true }
}

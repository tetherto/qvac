import type { Tool, ToolCall, ToolCallError } from '@/schemas/index'
import {
  acceptToolCall,
  isBrokenJsonCall,
  isValidToolCall,
  opensLikeCall,
  splitJsonObjects,
  withObjectArguments,
  type ParserResult
} from '@/utils/tools/shared'

export function parseGemmaFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { matched: false, toolCalls, errors }
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('tool_calls' in parsed) ||
    !Array.isArray(parsed.tool_calls)
  ) {
    return { matched: false, toolCalls, errors }
  }

  for (const entry of (parsed as { tool_calls: unknown[] }).tool_calls) {
    const callItem = withObjectArguments(entry, tools)
    if (!isValidToolCall(callItem)) {
      errors.push({
        code: 'PARSE_ERROR',
        message: 'Gemma tool_calls entry is missing name/arguments',
        raw: JSON.stringify(callItem)
      })
      continue
    }

    const accepted = acceptToolCall(callItem, tools, JSON.stringify(callItem))
    if (accepted.error) errors.push(accepted.error)
    else toolCalls.push(accepted.call)
  }

  return { matched: true, toolCalls, errors }
}

function parseCallObject(text: string, tools: Tool[]) {
  try {
    const item = withObjectArguments(JSON.parse(text), tools)
    return isValidToolCall(item) ? item : undefined
  } catch {
    return undefined
  }
}

// One bare `{"name": …, "arguments": …}` call, or several separated by `;`
// or `,` as Llama 3.x writes parallel calls. Llama's `"parameters"` is read as
// `"arguments"`. A malformed call among them is an error beside the others.
// Several objects are calls only when each names a declared tool, as the
// streaming normalizer decides it. A lone call to an unknown tool is an error
// here, but the stream shows it as text, as it does a framed one.
export function parseLlamacppFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  const objects = splitJsonObjects(text)
  const calls = objects?.map((raw) => ({ raw, item: parseCallObject(raw, tools) })) ?? []
  const several = calls.length > 1
  const notCalls = calls.some(({ raw, item }) =>
    item === undefined
      ? !isBrokenJsonCall(raw, tools)
      : !opensLikeCall(raw) || (several && !tools.some((tool) => tool.name === item.name))
  )
  if (calls.length === 0 || notCalls) {
    return { matched: false, toolCalls, errors }
  }

  for (const { raw, item } of calls) {
    if (item === undefined) {
      errors.push({ code: 'PARSE_ERROR', message: 'Tool call is not valid JSON', raw })
      continue
    }
    const accepted = acceptToolCall(item, tools, calls.length === 1 ? text : raw)
    if (accepted.error) errors.push(accepted.error)
    else toolCalls.push(accepted.call)
  }

  return { matched: true, toolCalls, errors }
}

// Last-resort fallback: loose JSON `{"name":..., "arguments":...}` objects
// anywhere in the text. Runs after dialect-specific parsers all miss.
export function parseGenericFormat(text: string, tools: Tool[]): ParserResult {
  const toolCalls: ToolCall[] = []
  const errors: ToolCallError[] = []

  const jsonObjectRegex = /\{[\s\S]*?"name"[\s\S]*?"arguments"[\s\S]*?\}/g
  const matches = Array.from(text.matchAll(jsonObjectRegex))
  let matched = false

  for (const [i, match] of matches.entries()) {
    // A call followed by more prose is an example, not a call made at the end of the turn.
    const end = match.index + match[0].length
    if (text.slice(end, matches[i + 1]?.index ?? text.length).trim()) continue
    matched = true
    try {
      const objItem = withObjectArguments(JSON.parse(match[0]), tools)
      if (isValidToolCall(objItem)) {
        const accepted = acceptToolCall(objItem, tools, match[0])
        if (accepted.error) errors.push(accepted.error)
        else toolCalls.push(accepted.call)
      }
    } catch (error) {
      errors.push({
        code: 'PARSE_ERROR',
        message: `Failed to parse generic tool call: ${error instanceof Error ? error.message : String(error)}`,
        raw: match[0]
      })
    }
  }

  return { matched, toolCalls, errors }
}

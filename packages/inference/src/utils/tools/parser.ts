import type { Tool, ToolCall, ToolCallError, ToolDialect } from '@/schemas/index'
import { jsonObjectEnd, type ParserResult } from '@/utils/tools/shared'
import {
  parseGemmaFormat,
  parseGenericFormat,
  parseLlamacppFormat
} from '@/utils/tools/parsers/json'
import { parseHermesFormat } from '@/utils/tools/parsers/hermes'
import { parsePythonicFormat } from '@/utils/tools/parsers/pythonic'
import { parseHarmonyFormat } from '@/utils/tools/parsers/harmony'
import { parseBareFunctionFormat, parseQwen35Format } from '@/utils/tools/parsers/qwen35'
import { parseGemma4NativeFormat } from '@/utils/tools/parsers/gemma4native'
import { parseDsmlFormat } from '@/utils/tools/parsers/dsml'
import { parseInklingFormat } from '@/utils/tools/parsers/inkling'
import { parseGlimmerFormat } from '@/utils/tools/parsers/glimmer'
import { parseGlmFormat } from '@/utils/tools/parsers/glm'

const THINKING_BLOCK_REGEX = /<think>[\s\S]*?<\/think>/iy

// `text` without its `<think>` blocks, except one inside a top-level JSON
// object: there the tags are part of a string argument. Reasoning the turn
// ended in goes too, as the stream keeps calls held across it.
function stripThinkingOutsideJson(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '{') {
      const end = jsonObjectEnd(text, i)
      if (end === -1) break
      out += text.slice(i, end)
      i = end
      continue
    }
    if (ch === '<') {
      THINKING_BLOCK_REGEX.lastIndex = i
      if (THINKING_BLOCK_REGEX.test(text)) {
        i = THINKING_BLOCK_REGEX.lastIndex
        continue
      }
      if (/^<think>/i.test(text.slice(i, i + 7))) return out
    }
    out += ch
    i++
  }
  return out + text.slice(i)
}

// A `<think>` block, an argument value of a tag-based call format (GLM, Qwen
// XML, DSML), or a `<tool_call>` opener followed by JSON. Whichever opens first
// wins, so a value's `<think>` text is kept and a value written inside
// reasoning goes with it.
const THINKING_OR_TAGGED_VALUE_REGEX =
  /<think>[\s\S]*?<\/think>|<tool_call>\s*(?=\{)|<arg_value>[\s\S]*?<\/arg_value>|<parameter=[^>\s]+\s*>[\s\S]*?<\/parameter>|<｜DSML｜ ?parameter(?:[ \t\r\n][^>]*)?>[\s\S]*?<\/｜DSML｜ ?parameter>/gi

function stripThinkingOutsideTaggedValues(text: string): string {
  const regex = new RegExp(THINKING_OR_TAGGED_VALUE_REGEX)
  let out = ''
  let kept = 0
  for (let m = regex.exec(text); m; m = regex.exec(text)) {
    if (/^<think>/i.test(m[0])) {
      out += text.slice(kept, m.index)
      kept = regex.lastIndex
    } else if (/^<tool_call>/i.test(m[0])) {
      // The frame's JSON is skipped whole: `<think>` in a string is the argument.
      const end = jsonObjectEnd(text, regex.lastIndex)
      if (end !== -1) regex.lastIndex = end
    }
  }
  return out + text.slice(kept)
}

const NO_MATCH: ParserResult = { matched: false, toolCalls: [], errors: [] }

function parseQwenXmlFrames(text: string, tools: Tool[]): ParserResult {
  return /<tool_call>\s*<function=/.test(text) ? parseQwen35Format(text, tools) : NO_MATCH
}

const GLM_FRAME_REGEX = /<tool_call>[^<{]*<arg_key>|<tool_call>\s*[^\s<>{"]+\s*<\/tool_call>/

function parseGlmFrames(text: string, tools: Tool[]): ParserResult {
  // A call with no arguments is only its name: `<tool_call>NAME</tool_call>`.
  return GLM_FRAME_REGEX.test(text) ? parseGlmFormat(text, tools) : NO_MATCH
}

function pickFormatParsers(
  dialect: ToolDialect | undefined
): Array<(t: string, ts: Tool[]) => ParserResult> {
  switch (dialect) {
    case 'pythonic':
      return [parsePythonicFormat]
    case 'hermes':
      // Qwen XML and GLM key/value frames first: models of those families
      // resolved as hermes put them inside `<tool_call>`. Hermes next so its
      // frame errors surface; JSON fallbacks cover unknown JSON-payload models,
      // Llama 3.x included; bare `<function=…>` last.
      return [
        parseQwenXmlFrames,
        parseGlmFrames,
        parseHermesFormat,
        parseGemmaFormat,
        parseLlamacppFormat,
        parseBareFunctionFormat
      ]
    case 'json':
      return [parseGemmaFormat, parseLlamacppFormat]
    case 'harmony':
      return [parseHarmonyFormat]
    case 'qwen35':
      // Hermes fallback: Qwen3.5 templates sometimes emit OpenAI-style JSON
      // when the native XML format fails; Hermes chain recovers those.
      return [parseQwen35Format, parseHermesFormat, parseBareFunctionFormat]
    case 'gemma4':
      // No JSON fallback: Gemma4 emits only its native channel-thought dialect
      // and never falls back to JSON-envelope formats.
      return [parseGemma4NativeFormat]
    case 'dsml':
      // Hermes fallback: DeepSeek templates fall back to OpenAI-style JSON when
      // the DSML block fails to materialise.
      return [parseDsmlFormat, parseHermesFormat, parseLlamacppFormat]
    case 'inkling':
      // No fallback: Inkling emits only its native JSON block.
      return [parseInklingFormat]
    case 'glimmer':
      // No fallback: a call is a message addressed to the tool.
      return [parseGlimmerFormat]
    case 'glm':
      // Hermes fallback: a GLM frame that holds JSON instead of key/value pairs.
      return [parseGlmFormat, parseHermesFormat, parseLlamacppFormat]
    default:
      // DSML first: the `<｜DSML｜` token is unique to DeepSeek and can't
      // false-match another dialect. Inkling's `<|content_invoke_tool_json|>`
      // is just as unique, and so is Glimmer's `<atem:function_calls>`.
      // Gemma4 next: `<|tool_call>` is uniquely distinctive and can't
      // false-match other dialects.
      // Harmony next: `to=functions.` is also uniquely Harmony.
      // GLM key/value frames next: Qwen35 would take them for broken XML.
      // Qwen35 before Hermes: defers to Hermes when JSON is inside <tool_call>,
      // so the XML path is recovered without breaking Hermes-JSON payloads.
      // Pythonic last: its bare `[name(...)]` form can match payloads that
      // look like other dialects.
      return [
        parseDsmlFormat,
        parseInklingFormat,
        parseGlimmerFormat,
        parseGemma4NativeFormat,
        parseHarmonyFormat,
        parseGlmFrames,
        parseQwen35Format,
        parseHermesFormat,
        parseBareFunctionFormat,
        parseGemmaFormat,
        parseLlamacppFormat,
        parsePythonicFormat
      ]
  }
}

// Whether the dialect reads a `{"tool_calls": […]}` envelope as calls.
export function parsesToolCallsEnvelope(dialect: ToolDialect | undefined) {
  return pickFormatParsers(dialect).includes(parseGemmaFormat)
}

export function parseToolCalls(
  text: string,
  tools: Tool[],
  dialect?: ToolDialect
): { toolCalls: ToolCall[]; errors: ToolCallError[] } {
  if (!tools || tools.length === 0) {
    return { toolCalls: [], errors: [] }
  }

  const formatParsers = pickFormatParsers(dialect)

  // An answer that is only bare JSON calls, around any reasoning, is read whole:
  // `<think>` or a frame marker inside one of its strings is part of the argument.
  if (formatParsers.includes(parseLlamacppFormat)) {
    const answer = stripThinkingOutsideJson(text)
    if (answer.trimStart().startsWith('{')) {
      const bare = parseLlamacppFormat(answer, tools)
      if (bare.matched) return { toolCalls: bare.toolCalls, errors: bare.errors }
    }
  }

  const cleaned = stripThinkingOutsideTaggedValues(text)

  for (const parser of formatParsers) {
    const result = parser(cleaned, tools)
    if (result.matched) {
      return { toolCalls: result.toolCalls, errors: result.errors }
    }
  }

  const generic = parseGenericFormat(cleaned, tools)
  return { toolCalls: generic.toolCalls, errors: generic.errors }
}

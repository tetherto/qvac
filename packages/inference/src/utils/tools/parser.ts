import type { Tool, ToolCall, ToolCallError, ToolDialect } from '@/schemas/index'
import { stripThinkingBlocks, type ParserResult } from '@/utils/tools/shared'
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

const NO_MATCH: ParserResult = { matched: false, toolCalls: [], errors: [] }

function parseQwenXmlFrames(text: string, tools: Tool[]): ParserResult {
  return /<tool_call>\s*<function=/.test(text) ? parseQwen35Format(text, tools) : NO_MATCH
}

function pickFormatParsers(
  dialect: ToolDialect | undefined
): Array<(t: string, ts: Tool[]) => ParserResult> {
  switch (dialect) {
    case 'pythonic':
      return [parsePythonicFormat]
    case 'hermes':
      // Qwen XML frames first: Qwen-family models resolved as hermes put
      // `<function=…>` inside `<tool_call>`. Hermes next so its frame errors
      // surface; JSON fallbacks cover unknown JSON-payload models; bare
      // `<function=…>` last.
      return [
        parseQwenXmlFrames,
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
    default:
      // DSML first: the `<｜DSML｜` token is unique to DeepSeek and can't
      // false-match another dialect. Inkling's `<|content_invoke_tool_json|>`
      // is just as unique.
      // Gemma4 next: `<|tool_call>` is uniquely distinctive and can't
      // false-match other dialects.
      // Harmony next: `to=functions.` is also uniquely Harmony.
      // Qwen35 before Hermes: defers to Hermes when JSON is inside <tool_call>,
      // so the XML path is recovered without breaking Hermes-JSON payloads.
      // Pythonic last: its bare `[name(...)]` form can match payloads that
      // look like other dialects.
      return [
        parseDsmlFormat,
        parseInklingFormat,
        parseGemma4NativeFormat,
        parseHarmonyFormat,
        parseQwen35Format,
        parseHermesFormat,
        parseBareFunctionFormat,
        parseGemmaFormat,
        parseLlamacppFormat,
        parsePythonicFormat
      ]
  }
}

export function parseToolCalls(
  text: string,
  tools: Tool[],
  dialect?: ToolDialect
): { toolCalls: ToolCall[]; errors: ToolCallError[] } {
  if (!tools || tools.length === 0) {
    return { toolCalls: [], errors: [] }
  }

  const cleaned = stripThinkingBlocks(text)
  const formatParsers = pickFormatParsers(dialect)

  for (const parser of formatParsers) {
    const result = parser(cleaned, tools)
    if (result.matched) {
      return { toolCalls: result.toolCalls, errors: result.errors }
    }
  }

  const generic = parseGenericFormat(cleaned, tools)
  return { toolCalls: generic.toolCalls, errors: generic.errors }
}

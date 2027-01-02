import type { Tool, ToolCall, ToolCallError, ToolDialect } from '@/schemas/index'
import { callStringsStart, findPayloadEnd, type StringStyle } from '@/utils/tools/frame-scan'
import { jsonObjectEnd, type ParserResult } from '@/utils/tools/shared'
import { createTextCallReader } from '@/utils/tools/text-calls'
import {
  parseGemmaFormat,
  parseGenericFormat,
  parseLlamacppFormat
} from '@/utils/tools/parsers/json'
import {
  opensJsonPayload,
  parseHermesFormat,
  parseHermesFrame,
  readHermesFrame,
  type HermesFrame
} from '@/utils/tools/parsers/hermes'
import { BARE_LIST, parsePythonicFormat } from '@/utils/tools/parsers/pythonic'
import {
  HARMONY_PAYLOAD_ENDS,
  HARMONY_PAYLOAD_OPEN,
  parseHarmonyFormat
} from '@/utils/tools/parsers/harmony'
import { parseBareFunctionFormat, parseQwen35Format } from '@/utils/tools/parsers/qwen35'
import {
  GEMMA4_CALL_OPEN,
  GEMMA4_NAMED_CALL,
  parseGemma4NativeFormat
} from '@/utils/tools/parsers/gemma4native'
import { parseDsmlFormat } from '@/utils/tools/parsers/dsml'
import { INKLING_END, INKLING_HEADER, parseInklingFormat } from '@/utils/tools/parsers/inkling'
import { parseGlmFormat } from '@/utils/tools/parsers/glm'

const THINK_CLOSE = '</think>'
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

// Reasoning a model writes between the opener of a frame and its JSON.
const LEADING_THINKING = /(?:\s*<think>[\s\S]*?<\/think>)*/iy

// Argument values of the tag-based call formats (GLM, Qwen XML, DSML).
const TAGGED_VALUES =
  /<arg_value>[\s\S]*?<\/arg_value>|<parameter=[^>\s]+\s*>[\s\S]*?<\/parameter>|<｜DSML｜ ?parameter(?:[ \t\r\n][^>]*)?>[\s\S]*?<\/｜DSML｜ ?parameter>/

// One of them that never closes, or the end of its call.
const TAG_EDGE = /<parameter\b[^>]*>|<arg_value>|<\/function>|<\/tool_call>/
const XML_CALL = /([^<]*)<function=[^<>]*>\s*(<parameter\b|\{)?/y
const GLM_CALL = /[^<]*[^\s<]\s*<arg_key>[^<]*<\/arg_key>/y

type TaggedCall = {
  // A value never closes, so the rest of the text is part of it.
  openValue: boolean
}

// The call with unquoted values, if any, in the `<tool_call>` payload at `from`.
function openTaggedCall(text: string, from: number): TaggedCall | null {
  GLM_CALL.lastIndex = from
  if (GLM_CALL.test(text)) return { openValue: false }
  XML_CALL.lastIndex = from
  const [, before, body] = XML_CALL.exec(text) ?? []
  // Words before the tag and no body after it: prose about the format.
  if (before === undefined || (before.trim() && !body)) return null
  // `<function=NAME>{…}` holds its arguments unquoted too.
  return { openValue: body === '{' }
}

// A JSON object in the text, outside any frame, that may be a call.
const TEXT_OBJECT = /\{(?=\s*")/
const CALL_OPENER =
  /<tool_call>|<function=|<｜DSML｜|<\|tool_call>|to=functions\.|<\|content_invoke_tool_json\|>|<\|tool_call_start\|>|<\|start_header_id\|>tool_call/y

const BARE_LIST_OPENER = new RegExp(BARE_LIST, 'y')

// Where the strings of the object at `start` stop hiding markup: its end, or
// markup that they do not hide.
function textObjectEnd(text: string, start: number, tools: readonly Tool[], lists: boolean) {
  const reader = createTextCallReader(tools, false)
  let hidesCall = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '<' || ch === 't' || (lists && ch === '[')) {
      const opener = ch === '[' ? BARE_LIST_OPENER : CALL_OPENER
      opener.lastIndex = i
      if (reader.hidesMarkup) hidesCall ||= opener.test(text)
      else if (ch !== '[' && (opener.test(text) || /^<\/?think>/i.test(text.slice(i, i + 8)))) {
        return { end: i, hidesCall, open: false }
      }
    }
    reader.read(ch)
    if (!reader.isOpen) return { end: i + 1, hidesCall, open: false }
  }
  return { end: text.length, hidesCall, open: true }
}

type PayloadFormat = { opener: RegExp; closers: readonly string[]; style?: StringStyle }

const HARMONY_PAYLOAD: PayloadFormat = {
  opener: HARMONY_PAYLOAD_OPEN,
  closers: HARMONY_PAYLOAD_ENDS
}
const INKLING_PAYLOAD: PayloadFormat = {
  opener: /<\|content_invoke_tool_json\|>/,
  closers: [INKLING_END, INKLING_HEADER]
}
const PYTHONIC_PAYLOAD: PayloadFormat = {
  opener: /<\|tool_call_start\|>|<\|start_header_id\|>tool_call<\|end_header_id\|>/,
  closers: ['<|tool_call_end|>', '<|eot_id|>'],
  style: 'python'
}
const PYTHONIC_BARE_LIST: PayloadFormat = {
  opener: /\[\s*[A-Za-z_]\w*\s*\(\s*(?=\)|[A-Za-z_]\w*\s*=)/,
  closers: [')]'],
  style: 'python'
}
const LIST_AHEAD = new RegExp(`^\\s*${PYTHONIC_BARE_LIST.opener.source}`)
const MAX_LIST_HEAD = 256
const GEMMA4_PAYLOAD: PayloadFormat = {
  opener: new RegExp(GEMMA4_CALL_OPEN.source.replace('(', '(?:')),
  closers: ['<tool_call|>', '<|tool_call>'],
  style: 'gemma'
}

// The dialects whose own calls carry quoted strings outside `<tool_call>`.
function payloadFormats(dialect: ToolDialect | undefined): readonly PayloadFormat[] {
  switch (dialect) {
    case 'harmony':
      return [HARMONY_PAYLOAD]
    case 'inkling':
      return [INKLING_PAYLOAD]
    case 'pythonic':
      return [PYTHONIC_PAYLOAD, PYTHONIC_BARE_LIST]
    case 'gemma4':
      return [GEMMA4_PAYLOAD]
    case undefined:
      return [HARMONY_PAYLOAD, INKLING_PAYLOAD, PYTHONIC_PAYLOAD, GEMMA4_PAYLOAD]
    default:
      return []
  }
}

const MAX_OPEN_OBJECTS = 32

// Just past the `</think>` of the block whose text starts at `from`. One inside
// a string of a call is part of that call's argument. -1 when it is open.
function thinkingEnd(
  text: string,
  from: number,
  tools: readonly Tool[],
  dialect: ToolDialect | undefined
): number {
  const formats = payloadFormats(dialect)
  const sources = [THINK_CLOSE, '<tool_call>', TEXT_OBJECT.source]
  const scan = new RegExp(
    [...sources, ...formats.map((f) => f.opener.source)].map((source) => `(${source})`).join('|'),
    'gi'
  )
  scan.lastIndex = from
  let lastClose: number | undefined
  function hasCloseAfter(at: number) {
    lastClose ??= text.toLowerCase().lastIndexOf(THINK_CLOSE)
    return lastClose > at
  }
  let openObjects = 0
  for (let m = scan.exec(text); m; m = scan.exec(text)) {
    const [, close, hermes, object] = m
    if (close) return scan.lastIndex
    if (object) {
      const { end, open } = textObjectEnd(text, m.index, tools, false)
      if (!open) scan.lastIndex = Math.max(end, scan.lastIndex)
      // Each open object was read to the end of the text, so bound how many are.
      else if (!hasCloseAfter(m.index) || ++openObjects > MAX_OPEN_OBJECTS) return -1
      continue
    }
    // Reasoning may only name an opener. An object after one is read on its own.
    const format = formats.find((_, i) => m![4 + i] !== undefined)
    if (hermes || format === INKLING_PAYLOAD) continue
    if (
      format === PYTHONIC_PAYLOAD &&
      !LIST_AHEAD.test(text.slice(scan.lastIndex, scan.lastIndex + MAX_LIST_HEAD))
    ) {
      continue
    }
    if (format === GEMMA4_PAYLOAD && !GEMMA4_NAMED_CALL.test(m[0])) continue
    const closers = format!.closers
    const payload = findPayloadEnd(
      text,
      scan.lastIndex,
      [...closers, THINK_CLOSE],
      format?.style,
      true
    )
    if (!payload.closed) return -1
    scan.lastIndex = closers.some((end) => text.startsWith(end, payload.end))
      ? payload.next
      : payload.end
  }
  return -1
}

// Whether a value outside a `<tool_call>` frame is one: a bare block has tags before it.
function followsTag(text: string, at: number, value: string) {
  return !value.startsWith('<arg_value>') && />\s*$/.test(text.slice(Math.max(0, at - 64), at))
}

type Segment = { text: string; frame?: undefined } | { text?: undefined; frame: HermesFrame }

// `text` without its `<think>` blocks, with every `<tool_call>` frame that holds
// JSON cut out. Argument values are skipped whole, so markup or `<think>` text
// inside one is neither a frame nor reasoning.
function splitJsonFrames(
  text: string,
  tools: readonly Tool[],
  dialect: ToolDialect | undefined
): Segment[] {
  const formats = payloadFormats(dialect)
  const markup = new RegExp(
    [
      '<think>',
      '<tool_call>',
      TAGGED_VALUES.source,
      TAG_EDGE.source,
      TEXT_OBJECT.source,
      ...formats.map((f) => f.opener.source)
    ]
      .map((source) => `(${source})`)
      .join('|'),
    'gi'
  )
  const segments: Segment[] = []
  let out = ''
  let kept = 0
  // One block left open means no later one closes either.
  let thinkingOpen = false
  let tagged: TaggedCall | null = null
  const lastThinkClose = text.lastIndexOf(THINK_CLOSE)
  // Past the reasoning between an opener and its payload.
  function afterThinking(from: number) {
    if (from >= lastThinkClose) return from
    LEADING_THINKING.lastIndex = from
    LEADING_THINKING.test(text)
    return LEADING_THINKING.lastIndex
  }
  for (let m = markup.exec(text); m; m = markup.exec(text)) {
    const [, think, hermes, value, edge, object] = m
    if (think) {
      const end: number = thinkingOpen ? -1 : thinkingEnd(text, markup.lastIndex, tools, dialect)
      thinkingOpen = end === -1
      if (thinkingOpen) continue
      out += text.slice(kept, m.index)
      kept = end
      markup.lastIndex = end
    } else if (hermes) {
      const from = afterThinking(markup.lastIndex)
      if (!opensJsonPayload(text, from, tools)) {
        tagged ??= openTaggedCall(text, from)
        continue
      }
      // The rest is left out: the parsers of tagged calls do not skip its strings.
      if (tagged?.openValue) {
        segments.push({ text: out + text.slice(kept, m.index) })
        return segments
      }
      tagged = null
      const frame = readHermesFrame(text, m.index, from)
      frame.body = stripThinkingOutsideJson(frame.body).trim()
      segments.push({ text: out + text.slice(kept, m.index) }, { frame })
      out = ''
      kept = frame.next
      markup.lastIndex = frame.next
    } else if (value && !tagged && !followsTag(text, m.index, value)) {
      // Prose about the tag: a value follows another tag.
      markup.lastIndex = m.index + value.indexOf('>') + 1
    } else if (edge) {
      if (edge.startsWith('</')) tagged = null
      else if (tagged) tagged.openValue = true
    } else if (object) {
      const { end, hidesCall } = textObjectEnd(text, m.index, tools, dialect === 'pythonic')
      // Left out of the text, or the parsers would find the markup in it.
      if (hidesCall) {
        out += text.slice(kept, m.index)
        kept = end
      }
      markup.lastIndex = end
    } else if (!value) {
      const format = formats.find((_, i) => m![6 + i] !== undefined)!
      const from = afterThinking(markup.lastIndex)
      if (from > markup.lastIndex) {
        out += text.slice(kept, markup.lastIndex)
        kept = from
      }
      const llama = format === PYTHONIC_PAYLOAD && m[0].startsWith('<|start_header_id|>')
      const strings =
        format === INKLING_PAYLOAD || format === PYTHONIC_PAYLOAD
          ? callStringsStart(text, from, format.closers[llama ? 1 : 0]!, tools)
          : from
      if (strings < 0) {
        markup.lastIndex = from
        continue
      }
      const payload = findPayloadEnd(text, strings, format.closers, format.style)
      if (payload.inString) break
      markup.lastIndex = payload.end
    }
  }
  segments.push({ text: out + text.slice(kept) })
  return segments
}

const NO_MATCH: ParserResult = { matched: false, toolCalls: [], errors: [] }

const GLM_FRAME_REGEX = /<tool_call>[^<{]*<arg_key>|<tool_call>\s*[^\s<>{"]+\s*<\/tool_call>/

function parseQwenXmlFrames(text: string, tools: Tool[]): ParserResult {
  const at = text.search(/<tool_call>\s*<function=/)
  // After a GLM frame opens, it is markup inside one of that frame's values.
  const glm = text.search(GLM_FRAME_REGEX)
  if (at !== -1 && (glm === -1 || at < glm)) return parseQwen35Format(text, tools)
  // Words before the tag: not a call, and what its values hold is not one either.
  const worded = text.search(/<tool_call>(?:[^<{]|\{(?!\s*"))*<function=[^<>]*>\s*<parameter=/)
  if (worded === -1 || (glm !== -1 && glm < worded)) return NO_MATCH
  // A frame that lost its close tag may still end in a whole `<function=…>` block.
  if (!text.includes('</tool_call>', worded)) return NO_MATCH
  return { ...NO_MATCH, matched: true }
}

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
    case 'glm':
      // Hermes fallback: a GLM frame that holds JSON instead of key/value pairs.
      return [parseGlmFormat, parseHermesFormat, parseLlamacppFormat]
    default:
      // DSML first: the `<｜DSML｜` token is unique to DeepSeek and can't
      // false-match another dialect. Inkling's `<|content_invoke_tool_json|>`
      // is just as unique.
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
      const envelope = parsesToolCallsEnvelope(dialect) ? parseGemmaFormat(answer, tools) : NO_MATCH
      if (envelope.matched) return { toolCalls: envelope.toolCalls, errors: envelope.errors }
    }
  }

  const segments = splitJsonFrames(text, tools, dialect)
  if (formatParsers.includes(parseHermesFormat) && segments.length > 1) {
    const toolCalls: ToolCall[] = []
    const errors: ToolCallError[] = []
    for (const { text: between, frame } of segments) {
      // Text between JSON frames holds a call only in another framed format.
      if (!frame && !OTHER_FRAME.test(between)) continue
      const result = frame
        ? parseJsonFrame(text, frame, tools, dialect)
        : parseText(between, tools, dialect)
      toolCalls.push(...result.toolCalls)
      // A model that gives up on DSML may leave an opener before its JSON call.
      const abandoned = !frame && !between.includes('<tool_call>') && result.toolCalls.length === 0
      if (!abandoned) errors.push(...result.errors)
      if (frame && ranPastItsEnd(frame.body, result.toolCalls, result.errors)) break
    }
    return { toolCalls, errors }
  }

  return parseText(
    segments.map((s) => s.text ?? text.slice(s.frame.start, s.frame.next)).join(''),
    tools,
    dialect
  )
}

// Whether a stray quote made a broken JSON frame run on over the markers after it. What
// is a string in the rest is then not known, so none of it is read.
export function ranPastItsEnd(
  body: string,
  toolCalls: readonly ToolCall[],
  errors: readonly ToolCallError[]
) {
  const broken = toolCalls.length === 0 && !errors.some((error) => error.code !== 'PARSE_ERROR')
  return broken && /<\/?tool_call>/.test(body)
}

// A JSON frame, or one that changed to the Qwen XML template part of the way.
function parseJsonFrame(
  text: string,
  frame: HermesFrame,
  tools: Tool[],
  dialect: ToolDialect | undefined
) {
  const parsers = pickFormatParsers(dialect)
  const readsXml = parsers.includes(parseQwen35Format) || parsers.includes(parseQwenXmlFrames)
  const before = text.slice(frame.start + '<tool_call>'.length, frame.xmlStart)
  if (readsXml && frame.xmlStart !== undefined && !/<\/?tool_call>/.test(before)) {
    const xml = text.slice(frame.xmlStart, frame.next)
    const result = frame.closed
      ? parseQwen35Format(`<tool_call>${xml}`, tools)
      : parseBareFunctionFormat(xml, tools)
    if (result.toolCalls.length > 0) return result
  }
  return parseHermesFrame(frame, tools)
}

// The framed formats that may sit beside a JSON frame in one answer.
const OTHER_FRAME =
  /<tool_call>|<｜DSML｜|<\|tool_call>|to=functions\.|<\|content_invoke_tool_json\|>/

function parseText(text: string, tools: Tool[], dialect: ToolDialect | undefined) {
  const formatParsers = pickFormatParsers(dialect)
  for (const parser of formatParsers) {
    if (parser === parseHermesFormat) {
      // The JSON frames were cut out of `text`: one left in it is inside a value.
      const open = text.indexOf('<tool_call>')
      if (open !== -1 && text.includes('</tool_call>', open)) return { toolCalls: [], errors: [] }
      continue
    }
    const result = parser(text, tools)
    if (result.matched) {
      return { toolCalls: result.toolCalls, errors: result.errors }
    }
  }

  const generic = parseGenericFormat(text, tools)
  return { toolCalls: generic.toolCalls, errors: generic.errors }
}

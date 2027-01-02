import type {
  CompletionEvent,
  CompletionError,
  CompletionStats,
  NormalizerConfig,
  StopReason,
  TokenLogprobs,
  Tool,
  ToolCall
} from '@/schemas/index'
import { parseToolCalls } from '@/utils/tools/index'
import { parsesToolCallsEnvelope, ranPastItsEnd } from '@/utils/tools/parser'
import {
  BARE_FUNCTION_CLOSE,
  BARE_FUNCTION_OPEN,
  bareFunctionBodyStart,
  bareFunctionNameLength
} from '@/utils/tools/parsers/qwen35'
import { GEMMA4_NAMED_CALL } from '@/utils/tools/parsers/gemma4native'
import { opensJsonPayload } from '@/utils/tools/parsers/hermes'
import { createTextCallReader } from '@/utils/tools/text-calls'
import {
  INKLING_END,
  INKLING_HEADER,
  INKLING_THINKING,
  INKLING_TOOL_JSON
} from '@/utils/tools/parsers/inkling'
import {
  callStringsStart,
  createStringScanner,
  GEMMA_QUOTE,
  HEADER_END,
  type StringScanner,
  type StringStyle
} from '@/utils/tools/frame-scan'
import { createHeldToolCalls } from '@/utils/held-tool-calls'
import {
  CALL_FIRST_KEYS,
  calledToolName,
  decodeJsonStringBody,
  isBrokenJsonCall,
  isValidToolCall,
  jsonObjectEnd,
  opensLikeCall,
  skipScalarEntry,
  withObjectArguments
} from '@/utils/tools/shared'

type NormalizerState =
  | 'content'
  | 'thinkingFraming'
  | 'toolFraming'
  | 'contentFraming'
  | 'afterThinkingTool'
  | 'afterTool'
  | 'toolHeader'

type FrameSpec = {
  open: string
  close: string
  // An opener that is also ordinary text: it frames a call only once a valid
  // `NAME>` follows, and a frame that recovers nothing is returned as text.
  bare?: boolean
  endsBefore?: string
  // Values written unescaped, markup and all: a close inside one is text. A
  // value opens only right after `after`, so a stray value tag is text.
  skipValues?: { open: string; close: string; after: string }
  // The payload is quoted strings and structure: markup inside a string is part
  // of the argument. `json` when only a payload that opens as JSON is.
  strings?: StringStyle | 'json'
  // Markers that end a frame which lost its close tag: they belong to what follows.
  reopens?: readonly string[]
  // Markers that end the text after an opener that prose only names.
  mentionEnds?: readonly string[]
  // Opens at a recipient that prose may mention: a call only when a header follows.
  recipient?: true
}

const BARE_FUNCTION_FRAME: FrameSpec = {
  open: BARE_FUNCTION_OPEN,
  close: BARE_FUNCTION_CLOSE,
  bare: true
}

// Special-token-shaped markers a template emits after a call (`<|tool_response>`,
// `<|start|>assistant`); they say nothing about whether the call was made.
const PROTOCOL_TOKEN = /^(?:<\|[^<>\s]{0,40}>(?:assistant)?|<[^<>\s|]{1,40}\|>|<｜[^<>]{0,40}>)/
const MAX_PENDING_PROTOCOL_TOKEN = 48
const ROLE_SUFFIX = 'assistant'

export const MAX_TOOL_FRAME_CHARS = 1_048_576

// Always-stripped protocol markers emitted by the model's chat template.
// The capture-gated `<think>` convention lives separately (BUILTIN_THINKING).
type DialectSpec = {
  // Tool-call frames — parsed via `parseToolCalls(_, dialect)`.
  toolFrames: readonly FrameSpec[]
  // Reasoning frames stripped unconditionally; inner emitted as
  // `thinkingDelta` when `captureThinking` is true.
  thinkingFrames?: readonly FrameSpec[]
  // Content-unwrap frames — inner streamed as `contentDelta`; trailing
  // partial-close tail buffered until resolved.
  contentFrames?: readonly FrameSpec[]
  // Standalone glue tokens stripped without state transition.
  dropTokens?: readonly string[]
  // Markers too short to register without stealing longer split markers.
  contentDropTokens?: readonly string[]
  // The template ends the turn at a call, so text after one makes it an example.
  callEndsTurn?: boolean
  // Calls may come as bare JSON with no frame (`{"name": …, "parameters": …}`,
  // Llama 3.x). An answer that opens with `{` is held until it turns out not
  // to be one.
  bareJsonCalls?: boolean
  // A block header whose call name sits between it and the tool opener
  // (`<|message_model|>NAME<|content_invoke_tool_json|>`). The name is held
  // and goes into the tool frame when a call follows; the header never
  // reaches content.
  toolHeader?: string
}

// Longest call name held after a tool header before it is released as text.
const MAX_TOOL_HEADER_NAME = 128

type Dialect = NonNullable<NormalizerConfig['toolDialect']>

// V4.1 puts a space after the DSML token: `<｜DSML｜ invoke name=…>`. Every
// wrapper the parser reads is framed, so its calls are not demoted as text.
const DSML_GAPS = ['', ' ']
const DSML_BLOCK_FRAMES: readonly FrameSpec[] = DSML_GAPS.flatMap((gap) =>
  ['tool_calls', 'function_calls', 'calls'].map((block) => ({
    open: `<｜DSML｜${gap}${block}>`,
    close: `</｜DSML｜${gap}${block}>`
  }))
)
const DSML_INVOKE_FRAMES: readonly FrameSpec[] = DSML_GAPS.flatMap((gap) =>
  [' ', '\n', '\t', '\r'].map((sep) => ({
    open: `<｜DSML｜${gap}invoke${sep}`,
    close: `</｜DSML｜${gap}invoke>`
  }))
)

// GLM writes argument values unescaped, so a close inside one is text. Hermes
// shares the frame because its chain parses GLM calls too.
const TOOL_CALL_FRAME: FrameSpec = {
  open: '<tool_call>',
  close: '</tool_call>',
  skipValues: { open: '<arg_value>', close: '</arg_value>', after: '</arg_key>' },
  reopens: ['<tool_call>'],
  strings: 'json'
}

// Tags in a `<tool_call>` frame whose values are not quoted.
const VALUE_TAGS = ['<function=', '<arg_key>'] as const

// What follows `<function=NAME>` in a call, and not in prose about the format.
const XML_BODIES = ['<parameter', '</function>', '{'] as const

const HARMONY_REOPENS = ['<|end|>', '<|start|>'] as const

// What follows the name after `to=functions.` in a call.
const RECIPIENT_TOKENS = [
  '<|channel|>commentary',
  '<|channel|>analysis',
  '<|constrain|>',
  '<|message|>{'
]

// Whether the text after `to=functions.` is a call's header; undefined while that
// is not known.
function opensRecipient(text: string) {
  const token = text.replace(/^[\w.-]*\s*/, '')
  if (RECIPIENT_TOKENS.some((t) => token.startsWith(t))) return true
  const partial = text.length < MAX_CALL_HEAD && RECIPIENT_TOKENS.some((t) => t.startsWith(token))
  return partial ? undefined : false
}

const DIALECT_SPECS: Record<Dialect, DialectSpec> = {
  hermes: {
    toolFrames: [TOOL_CALL_FRAME, BARE_FUNCTION_FRAME],
    bareJsonCalls: true
  },
  json: {
    toolFrames: [],
    bareJsonCalls: true
  },
  pythonic: {
    toolFrames: [
      {
        open: '<|tool_call_start|>',
        close: '<|tool_call_end|>',
        mentionEnds: ['<|tool_call_start|>'],
        strings: 'python'
      },
      {
        open: '<|start_header_id|>tool_call<|end_header_id|>',
        close: '<|eot_id|>',
        mentionEnds: ['<|start_header_id|>tool_call<|end_header_id|>'],
        strings: 'python'
      }
    ]
  },
  harmony: {
    toolFrames: [
      {
        open: '<|channel|>commentary to=functions.',
        close: '<|call|>',
        reopens: HARMONY_REOPENS,
        strings: 'quoted'
      },
      // The recipient may come in the role, before the channel.
      {
        open: ' to=functions.',
        close: '<|call|>',
        reopens: HARMONY_REOPENS,
        strings: 'quoted',
        recipient: true
      },
      {
        open: 'to=functions.',
        close: '<|call|>',
        reopens: HARMONY_REOPENS,
        strings: 'quoted',
        recipient: true
      }
    ],
    thinkingFrames: [{ open: '<|channel|>analysis<|message|>', close: '<|end|>' }],
    contentFrames: [
      { open: '<|channel|>final<|message|>', close: '<|return|>' },
      { open: '<|channel|>assistant<|message|>', close: '<|end|>' }
    ],
    // Role headers and stray Harmony control tokens between frames.
    dropTokens: [
      '<|message|>',
      '<|end|>',
      '<|start|>assistant',
      '<|start|>system',
      '<|start|>user',
      '<|return|>'
    ],
    contentDropTokens: ['<|channel|>'],
    callEndsTurn: true
  },
  qwen35: {
    // Same <tool_call>…</tool_call> framing as hermes; inner content is XML.
    toolFrames: [
      { open: '<tool_call>', close: '</tool_call>', reopens: ['<tool_call>'], strings: 'json' },
      BARE_FUNCTION_FRAME
    ],
    callEndsTurn: true
  },
  gemma4: {
    toolFrames: [
      { open: '<|tool_call>', close: '<tool_call|>', reopens: ['<|tool_call>'], strings: 'gemma' }
    ],
    thinkingFrames: [{ open: '<|channel>thought', close: '<channel|>' }],
    callEndsTurn: true
  },
  dsml: {
    toolFrames: [...DSML_BLOCK_FRAMES, ...DSML_INVOKE_FRAMES],
    callEndsTurn: true,
    // The fallback chain reads bare JSON calls, so they must not stream as text.
    bareJsonCalls: true
  },
  glm: {
    // Same <tool_call>…</tool_call> framing as hermes; inner is key/value pairs.
    toolFrames: [TOOL_CALL_FRAME],
    callEndsTurn: true,
    bareJsonCalls: true
  },
  inkling: {
    toolFrames: [
      {
        open: INKLING_TOOL_JSON,
        close: INKLING_END,
        mentionEnds: [INKLING_HEADER, INKLING_TOOL_JSON],
        strings: 'quoted'
      }
    ],
    thinkingFrames: [{ open: INKLING_THINKING, close: INKLING_END, endsBefore: INKLING_HEADER }],
    contentFrames: [
      { open: '<|content_text|>', close: INKLING_END, endsBefore: INKLING_HEADER },
      { open: '<|content_invoke_tool_text|>', close: INKLING_END, endsBefore: INKLING_HEADER },
      { open: '<|content_tool_error|>', close: INKLING_END, endsBefore: INKLING_HEADER }
    ],
    dropTokens: [INKLING_END, '<|content_model_end_sampling|>'],
    toolHeader: INKLING_HEADER,
    callEndsTurn: true
  }
}

// Capture-gated reasoning marker — the generic `<think>...</think>`
// convention used by reasoning-tuned models. When the gate is off the
// markers pass through into `contentDelta` unchanged (preserves the
// pre-dialect behavior).
const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'
const BUILTIN_THINKING: FrameSpec = { open: THINK_OPEN, close: THINK_CLOSE }

type FrameKind = 'tool' | 'thinking' | 'content'

function withoutLeadingThinking(payload: string) {
  return payload.replace(/^(?:\s*<think>[\s\S]*?<\/think>)+/, '')
}

export type CompletionNormalizer = ReturnType<typeof createCompletionNormalizer>

// An unfinished bare block naming a declared tool is a cut-off call, not prose.
function namesDeclaredTool(raw: string, frame: FrameSpec, tools: readonly { name: string }[]) {
  const rest = raw.slice(frame.open.length)
  const nameLength = bareFunctionNameLength(rest)
  if (nameLength <= 0) return false
  const name = rest.slice(0, nameLength - 1).trim()
  return tools.some((tool) => tool.name === name)
}

function findFrameEnd(buf: string, frame: FrameSpec) {
  const closeIdx = buf.indexOf(frame.close)
  const nextBlockIdx = frame.endsBefore ? buf.indexOf(frame.endsBefore) : -1
  if (nextBlockIdx >= 0 && (closeIdx < 0 || nextBlockIdx < closeIdx)) {
    return { idx: nextBlockIdx, resumeAt: nextBlockIdx }
  }
  if (closeIdx >= 0) return { idx: closeIdx, resumeAt: closeIdx + frame.close.length }
  return null
}

// The first close in `buf` outside a skipped value; `before` is the frame so far.
function findToolFrameClose(frame: FrameSpec, before: string, buf: string) {
  const values = frame.skipValues
  let hit = buf.indexOf(frame.close)
  if (!values) return hit
  for (; hit >= 0; hit = buf.indexOf(frame.close, hit + 1)) {
    const text = before + buf.slice(0, hit)
    // Only a GLM body, which opens with the call name, has values: in JSON or
    // Qwen XML (`<function=…>`) value tags are text.
    const body = text.slice(text.indexOf(frame.open) + frame.open.length).trimStart()
    if (body.startsWith('{') || body.startsWith('<')) return hit
    if (!endsInOpenValue(body, values)) return hit
  }
  return -1
}

// Whether `text` ends inside a value, read in order as the parser reads pairs.
function endsInOpenValue(text: string, values: NonNullable<FrameSpec['skipValues']>) {
  let i = 0
  for (;;) {
    const open = text.indexOf(values.open, i)
    if (open < 0) return false
    i = open + values.open.length
    let keyEnd = open
    while (keyEnd > 0 && /\s/.test(text[keyEnd - 1]!)) keyEnd--
    if (!text.startsWith(values.after, keyEnd - values.after.length)) continue
    const close = text.indexOf(values.close, i)
    if (close < 0) return true
    i = close + values.close.length
  }
}

function frameEndMarkers(frame: FrameSpec) {
  return frame.endsBefore ? [frame.close, frame.endsBefore] : [frame.close]
}

function isDeclaredCall(value: unknown, tools: readonly Tool[]) {
  const item = withObjectArguments(value, tools)
  return isValidToolCall(item) && tools.some((tool) => tool.name === item.name)
}

// A complete JSON object that is a call to a declared tool, or, when the
// dialect parses `envelopes`, a `{"tool_calls": […]}` holding one. The parser
// makes an envelope's declared calls and reports the rest beside them.
function isDeclaredJsonCall(raw: string, tools: readonly Tool[], envelopes: boolean) {
  try {
    const item: unknown = JSON.parse(raw)
    if (envelopes && item && typeof item === 'object' && 'tool_calls' in item) {
      const calls = item.tool_calls
      return Array.isArray(calls) && calls.some((c) => isDeclaredCall(c, tools))
    }
    return opensLikeCall(raw) && isDeclaredCall(item, tools)
  } catch {
    return false
  }
}

// Longer than any tool name or call key: an unfinished one this long is text.
const MAX_CALL_HEAD = 256
const MAX_MENTION_TAIL = 16
const STRING_BODY = '(?:[^"\\\\]|\\\\.)*'
const FIRST_KEY = new RegExp(`^\\{\\s*"(${STRING_BODY})"\\s*:\\s*`)
// A partial string may end on the backslash of an escape still arriving.
const PARTIAL_FIRST_KEY = new RegExp(`^\\{\\s*(?:"(${STRING_BODY})(\\\\|"\\s*)?)?$`)

// Whether a first key still arriving can be a call's. One with an escape in it
// is decided once it is whole.
function partialKeyCanBeCall(obj: string, envelopes: boolean) {
  const partial = PARTIAL_FIRST_KEY.exec(obj)
  if (!partial) return false
  const [, body, tail] = partial
  if (body === undefined || body.includes('\\') || tail === '\\') return true
  const keys = [...CALL_FIRST_KEYS].filter((k) => envelopes || k !== 'tool_calls')
  return tail ? keys.includes(body) : keys.some((k) => k.startsWith(body))
}
const STRING_VALUE = new RegExp(`^"(${STRING_BODY})"`)
// A scalar value, possibly unfinished, and the space before its comma.
const PARTIAL_SCALAR = new RegExp(
  `^(?:"${STRING_BODY}(?:\\\\|"\\s*)?|[-+\\d.eE]+\\s*|[a-z]+\\s*)?$`
)
const PARTIAL_STRING_VALUE = new RegExp(`^(?:"${STRING_BODY}\\\\?)?$`)

// What the start of an unclosed object says: 'ok' when it opens like a call to
// a declared tool, 'text' when it cannot be one, 'undecided' until then.
function checkOpenCallHead(obj: string, tools: readonly { name: string }[], envelopes: boolean) {
  const key = FIRST_KEY.exec(obj)
  if (!key) {
    return partialKeyCanBeCall(obj, envelopes) && obj.length < MAX_CALL_HEAD ? 'undecided' : 'text'
  }
  const keyName = decodeJsonStringBody(key[1]!)
  if (!CALL_FIRST_KEYS.has(keyName) || (keyName === 'tool_calls' && !envelopes)) return 'text'
  const rest = obj.slice(key[0].length)
  if (keyName === 'id') {
    // The key after an `id` decides, by the same rules.
    const next = skipScalarEntry(obj)
    if (next !== null) return checkOpenCallHead(next, tools, envelopes)
    return PARTIAL_SCALAR.test(rest) && obj.length < MAX_CALL_HEAD ? 'undecided' : 'text'
  }
  if (keyName !== 'name' && keyName !== 'type') return 'ok'
  const value = STRING_VALUE.exec(rest)
  if (value) {
    // Compared decoded, as the parser will read it (`"get_weather"`).
    const text = decodeJsonStringBody(value[1]!)
    const isCall =
      keyName === 'type' ? text === 'function' : tools.some((tool) => tool.name === text)
    return isCall ? 'ok' : 'text'
  }
  return PARTIAL_STRING_VALUE.test(rest) && rest.length < MAX_CALL_HEAD ? 'undecided' : 'text'
}

// `textAt`: where text after complete calls starts.
type BareJsonScan = {
  kind: 'calls' | 'pending' | 'undecided' | 'text'
  openAt: number
  textAt?: number
  // Where the last finished call ends, and the calls up to there: a later scan
  // of the same text, grown at the end, resumes there.
  scanned: BareJsonProgress
}

type BareJsonProgress = { at: number; calls: number }

// Leading whitespace and call separators, as text that follows earlier calls has.
const LEADING_SEPARATORS = /^[\s;,]+/

// Whether text that opens an answer is bare JSON calls: 'calls' when it is only
// calls to declared tools, well-formed or not, separated by whitespace, `;` or
// `,`; 'pending' while an open object, starting at `openAt`, starts like a
// call; 'undecided' while not even that is known; 'text' otherwise. Text that
// `followsCalls` may open with a separator.
function scanBareJsonCalls(
  text: string,
  tools: readonly Tool[],
  envelopes: boolean,
  followsCalls = false,
  from: BareJsonProgress = { at: 0, calls: 0 }
): BareJsonScan {
  let calls = from.calls
  let i = from.at
  let scanned = from
  while (i < text.length) {
    const ch = text[i]!
    if (/\s/.test(ch) || ((calls > 0 || followsCalls) && (ch === ';' || ch === ','))) {
      i++
      continue
    }
    if (ch !== '{') {
      return { kind: 'text', openAt: -1, scanned, ...(calls > 0 && { textAt: i }) }
    }
    const end = jsonObjectEnd(text, i)
    if (end === -1) {
      if (text.length - i > MAX_TOOL_FRAME_CHARS) return { kind: 'text', openAt: -1, scanned }
      const head = checkOpenCallHead(text.slice(i), tools, envelopes)
      return { kind: head === 'ok' ? 'pending' : head, openAt: i, scanned }
    }
    const object = text.slice(i, end)
    if (!isDeclaredJsonCall(object, tools, envelopes) && !isBrokenJsonCall(object, tools)) {
      return { kind: 'text', openAt: -1, scanned }
    }
    calls++
    i = end
    scanned = { at: end, calls }
  }
  return { kind: calls > 0 ? 'calls' : 'undecided', openAt: -1, scanned }
}

// Bracket depth of an object still open, kept as text arrives so a long call
// is rescanned only once it closes. Counts like `jsonObjectEnd`.
// `start`: where it opens in the held text.
type OpenObject = { start: number; depth: number; inString: boolean; escaped: boolean }

// Feeds `text` in; false once the object closes.
function advanceOpenObject(open: OpenObject, text: string) {
  for (const ch of text) {
    if (open.escaped) open.escaped = false
    else if (open.inString) {
      if (ch === '\\') open.escaped = true
      else if (ch === '"') open.inString = false
    } else if (ch === '"') open.inString = true
    else if (ch === '{' || ch === '[') open.depth++
    else if (ch === '}' || ch === ']') {
      open.depth--
      if (open.depth <= 0) return false
    }
  }
  return true
}

function trackOpenObject(text: string, start: number): OpenObject {
  const open: OpenObject = { start, depth: 0, inString: false, escaped: false }
  advanceOpenObject(open, text.slice(start))
  return open
}

// What a turn can end on after a call without making it an example: nothing,
// a special token, or the start of another call.
function isMarkupTail(tail: string, toolOpeners: readonly string[]) {
  const trimmed = tail.trim()
  return !trimmed || /^<[|｜]/.test(trimmed) || toolOpeners.some((m) => m.startsWith(trimmed))
}

// Leading whitespace of a token may have been trimmed from the content.
function keptTokenText(token: string, rest: string): string | null {
  if (!token) return token
  const lead = token.length - token.trimStart().length
  for (let cut = 0; cut <= lead && cut < token.length; cut++) {
    const kept = token.slice(cut)
    if (rest.startsWith(kept) || kept.startsWith(rest)) return kept
  }
  return null
}

export function createCompletionNormalizer(config: NormalizerConfig) {
  let seq = 0
  let state: NormalizerState = 'content'
  let rawText = ''
  const contentParts: string[] = []
  const thinkingParts: string[] = []

  // Tool frame: buffer keeps the open + close markers in place so
  // `parseToolCalls` can match its own dialect markers.
  let toolCallBuffer = ''
  // Length of a tool header kept ahead of the frame opener in the buffer.
  let toolFramePrefixLen = 0
  let activeToolFrame: FrameSpec | null = null
  let bareBodySeen = false
  // Reads the strings of the open frame's payload as it arrives. Undefined until
  // the payload starts, null when it has none to read.
  let payloadStrings: StringScanner | null | undefined
  // Where the payload starts in the buffer, past any reasoning before it.
  let payloadFrom = 0
  let payloadThinking = false
  // The end of the text after an opener that is only named, spaces collapsed.
  let mentionTail = ''
  // Reads a `<tool_call>` payload that is not JSON until a tag shows it is a call:
  // the text may only mention the opener.
  let mentionedOpener: ReturnType<typeof createTextCallReader> | null = null
  // The open frame holds GLM key/value pairs.
  let frameHasPairs = false
  // A frame given up on for its size: the rest may be its strings, so it is text.
  let restIsText = false
  // Only calls at the end of the turn are made: frames followed by more prose
  // were examples. Closed frames separated only by whitespace or protocol
  // tokens wait here together; visible text demotes them all, the turn end
  // or a frame that fails to parse makes them.
  const trailingCalls = createHeldToolCalls()
  const demotedToolCallKeys = new Set<string>()

  // Thinking frame: tracks which frame's close marker we're scanning for
  // (could be the built-in `<think>` or a dialect-specific frame like
  // Harmony's `<|channel|>analysis<|message|>...<|end|>`).
  let activeThinkingFrame: FrameSpec | null = null

  // Qwen-style templates open `<think>` in the prompt and the model sometimes
  // skips `</think>` before calling a tool. A call parsed inside the block is
  // held until what follows shows whether it was made or only quoted.
  let toolFrameOpenedInThinking = false
  let heldThinkingCalls: { raw: string; calls: ToolCall[] } | null = null
  // Index into `thinkingParts` where the current built-in block starts.
  let thinkingBlockStart = 0
  // Calls in the current block from the first one followed by more reasoning.
  // That kind was quoted if the block closes and made if the turn ends with it
  // open; calls made after it wait here so they are emitted in order.
  let deferredCalls: { call: ToolCall; made: boolean }[] = []
  let undecidedAnswerStart = 0

  // Content frame: inner streamed as it arrives; partial close tail buffered.
  let activeContentFrame: FrameSpec | null = null

  // The answer so far, held while it may be bare JSON calls.
  let bareJsonBuffer = ''
  let bareJsonOpenObject: OpenObject | null = null
  // How far `bareJsonBuffer` was scanned; reset whenever it is not only grown.
  let bareJsonScanned: BareJsonProgress | undefined
  // Bare calls were followed by reasoning: more bare calls may come after it.
  let bareJsonResumes = false
  // Reasoning not captured streams as text, `<think>` and all; the answer after
  // it can still be bare calls. Content parts that are only that reasoning:
  let rawThinkingParts = 0
  let rawThinkingOpen = false
  // That reasoning after held calls, by how many calls came before it: shown
  // between them once they are made, or in place if they turn out to be examples.
  let heldRawThinking: { after: number; text: string }[] = []

  // Set when a thinking frame closes before any content. Reasoning templates
  // put a blank line between the close marker and the answer; it belongs to
  // the framing, not the answer, so whitespace is dropped until the answer's
  // first visible character.
  let trimAfterThinking = false

  // The same framing whitespace sits inside a thinking frame (`<think>\n` ...
  // `\n</think>`). Leading whitespace is dropped and trailing whitespace held
  // back until more reasoning follows, so the close drops it. Both reset when a
  // frame opens; a later frame starts on a new line so frames don't run together.
  let trimThinkingStart = false
  let pendingThinkingWhitespace = ''

  // Trailing chars that could be a prefix of a watched marker, so markers
  // split across token pushes aren't missed by indexOf.
  let contentTail = ''
  let toolFramingTail = ''
  let thinkingFramingTail = ''
  let contentFramingTail = ''
  let afterThinkingToolTail = ''
  let afterToolTail = ''
  // Inside a `<think>` block shown as text after held calls.
  let afterToolThinking = false
  // Whitespace held after that block, shown before the next one beside it.
  let afterToolSpace = ''
  let toolHeaderTail = ''

  const streamedToolCallKeys = new Set<string>()

  const toolsEnabled = config.tools.length > 0 && config.capabilities.toolCalling !== 'none'
  const useToolFraming = toolsEnabled && config.capabilities.toolCalling === 'textParse'
  // Register `<think>` only when both capability + capture opt in.
  // Dialect protocol markers always register; capture only gates emission.
  const useBuiltinThinkTags =
    config.captureThinking && config.capabilities.thinkingFraming === 'thinkTags'

  const dialect: Dialect = config.toolDialect ?? 'hermes'
  // The calls written in the content without a frame: markup in their strings is text.
  const textCalls = createTextCallReader(config.tools, dialect === 'pythonic')
  const thinkingCalls = createTextCallReader(config.tools, dialect === 'pythonic')
  const dialectSpec = DIALECT_SPECS[dialect]

  const toolFrames: readonly FrameSpec[] = useToolFraming ? dialectSpec.toolFrames : []
  let bareJsonPossible = useToolFraming && dialectSpec.bareJsonCalls === true
  // Held as calls only where the dialect's parsers read them.
  const envelopeCalls = parsesToolCallsEnvelope(dialect)
  const thinkingFrames: readonly FrameSpec[] = [
    ...(useBuiltinThinkTags ? [BUILTIN_THINKING] : []),
    ...(dialectSpec.thinkingFrames ?? [])
  ]
  const contentFrames: readonly FrameSpec[] = dialectSpec.contentFrames ?? []
  const dropTokens: readonly string[] = dialectSpec.dropTokens ?? []
  const contentDropTokens: readonly string[] = dialectSpec.contentDropTokens ?? []
  const toolHeader = dialectSpec.toolHeader

  const markerToEntry = new Map<string, { kind: FrameKind; spec: FrameSpec }>()
  const dropTokenSet = new Set<string>()
  const contentMarkers: string[] = []
  function registerFrames(frames: readonly FrameSpec[], kind: FrameKind) {
    for (const f of frames) {
      if (markerToEntry.has(f.open)) continue
      markerToEntry.set(f.open, { kind, spec: f })
      contentMarkers.push(f.open)
    }
  }
  registerFrames(toolFrames, 'tool')
  const toolOpeners: readonly string[] = toolFrames.map((f) => f.open)
  registerFrames(thinkingFrames, 'thinking')
  const thinkTagsAreText = !markerToEntry.has(THINK_OPEN)
  // Off once the answer after the leading reasoning starts.
  let rawThinkingPasses = thinkTagsAreText
  registerFrames(contentFrames, 'content')
  const textFrameOpeners = [...thinkingFrames, ...contentFrames].map((f) => f.open)
  for (const t of dropTokens) {
    if (markerToEntry.has(t) || dropTokenSet.has(t)) continue
    dropTokenSet.add(t)
    contentMarkers.push(t)
  }
  if (toolHeader) contentMarkers.push(toolHeader)

  function nextSeq() {
    return seq++
  }

  let unpushedScores: TokenLogprobs[] = []
  let scoredTokens: { text: string; logprobs: TokenLogprobs[] }[] = []

  function dropLogprobs() {
    scoredTokens = []
  }

  // Harmony's `final` can start the reply: a longer match after a dropped token wins,
  // unless the tokens before it spell the reply themselves. Only a protocol marker
  // sits between the two, so the search ends once more text than one has passed.
  function framingSharesStart(rest: string, kept: string) {
    let next = -1
    let between = 0
    for (let i = 1; i < scoredTokens.length && between <= MAX_PENDING_PROTOCOL_TOKEN; i++) {
      if (keptTokenText(scoredTokens[i]!.text, rest) !== null) {
        next = i
        break
      }
      between += scoredTokens[i]!.text.length
    }
    if (next <= 1 || keptTokenText(scoredTokens[next]!.text, rest)!.length <= kept.length) {
      return false
    }
    let at = 0
    for (let i = 0; i < next && at < rest.length; i++) {
      const spelled = keptTokenText(scoredTokens[i]!.text, rest.slice(at))
      if (spelled === null) return true
      at += spelled.length
    }
    return false
  }

  // Content is raw text minus framing, so a scored token missing from it was framing.
  function takeLogprobs(text: string) {
    const taken: TokenLogprobs[] = []
    let at = 0
    while (scoredTokens.length > 0 && at < text.length) {
      const rest = text.slice(at)
      const kept = keptTokenText(scoredTokens[0]!.text, rest)
      if (kept === null || framingSharesStart(rest, kept)) {
        scoredTokens.shift()
        continue
      }
      const token = scoredTokens[0]!
      taken.push(...token.logprobs)
      if (kept.length > rest.length) {
        token.text = kept.slice(rest.length)
        token.logprobs = []
        break
      }
      at += kept.length
      scoredTokens.shift()
    }
    return taken
  }

  function normalizeContent(text: string) {
    let normalized = text
    for (const token of contentDropTokens) {
      normalized = normalized.split(token).join('')
    }
    if (trimAfterThinking) {
      normalized = normalized.trimStart()
      if (normalized) trimAfterThinking = false
    }
    return normalized
  }

  function pushContent(events: CompletionEvent[], text: string) {
    if (!text) return
    contentParts.push(text)
    const logprobs = takeLogprobs(text)
    events.push({
      type: 'contentDelta',
      seq: nextSeq(),
      text,
      ...(logprobs.length > 0 && { logprobs })
    })
  }

  // Streams leading `<think>` blocks that are not thinking frames as text.
  // Returns the text after them, or '' while it is still reasoning.
  function passRawThinking(events: CompletionEvent[], text: string) {
    let rest = text
    for (;;) {
      if (rawThinkingOpen) {
        const close = rest.indexOf(THINK_CLOSE)
        if (close === -1) {
          const keep = trailingPartialMarkerLen(rest, [THINK_CLOSE])
          pushRawThinking(events, rest.slice(0, rest.length - keep))
          bareJsonBuffer = rest.slice(rest.length - keep)
          bareJsonScanned = undefined
          return ''
        }
        pushRawThinking(events, rest.slice(0, close + THINK_CLOSE.length))
        rest = rest.slice(close + THINK_CLOSE.length)
        rawThinkingOpen = false
      }
      const start = rest.trimStart()
      if (start.length < THINK_OPEN.length && THINK_OPEN.startsWith(start)) {
        bareJsonBuffer = rest
        bareJsonScanned = undefined
        return ''
      }
      if (!start.startsWith(THINK_OPEN)) {
        rawThinkingPasses = false
        return rest
      }
      rawThinkingOpen = true
    }
  }

  function pushRawThinking(events: CompletionEvent[], text: string) {
    if (!text) return
    if (trailingCalls.active) {
      trailingCalls.pad(text)
      const after = trailingCalls.size
      const last = heldRawThinking.at(-1)
      if (last?.after === after) last.text += text
      else heldRawThinking.push({ after, text })
      return
    }
    pushContent(events, text)
    rawThinkingParts = contentParts.length
  }

  // Whitespace after held calls stays with them; any other text makes them examples.
  function emitContent(events: CompletionEvent[], text: string) {
    let normalized = normalizeContent(text)
    if (!normalized) return
    if (bareJsonPossible && rawThinkingPasses && contentParts.length === rawThinkingParts) {
      const held = bareJsonBuffer
      bareJsonBuffer = ''
      bareJsonScanned = undefined
      normalized = passRawThinking(events, held + normalized)
      if (!normalized) return
    }
    if (bareJsonPossible) {
      const held = bareJsonBuffer + normalized
      const opensAnswer =
        bareJsonResumes || (contentParts.length === rawThinkingParts && !trailingCalls.active)
      const stillOpen =
        bareJsonOpenObject !== null &&
        held.length - bareJsonOpenObject.start <= MAX_TOOL_FRAME_CHARS &&
        advanceOpenObject(bareJsonOpenObject, normalized)
      let scan: BareJsonScan['kind'] = 'text'
      if (opensAnswer && stillOpen) scan = 'pending'
      else if (opensAnswer) {
        const result = scanBareJsonCalls(
          held,
          config.tools,
          envelopeCalls,
          bareJsonResumes,
          bareJsonScanned
        )
        bareJsonScanned = result.scanned
        scan = result.kind
        bareJsonOpenObject = result.kind === 'pending' ? trackOpenObject(held, result.openAt) : null
        const after = result.textAt === undefined ? '' : held.slice(result.textAt)
        if (
          thinkTagsAreText &&
          after &&
          (after.startsWith(THINK_OPEN) || THINK_OPEN.startsWith(after))
        ) {
          if (!after.startsWith(THINK_OPEN)) {
            bareJsonBuffer = held
            return
          }
          // Reasoning after calls, as text: the calls stay held across it.
          bareJsonBuffer = held.slice(0, result.textAt)
          bareJsonScanned = undefined
          const attempted = settleBareJsonCalls(events, false)
          bareJsonResumes = attempted || trailingCalls.active
          bareJsonPossible = bareJsonResumes
          rawThinkingPasses = true
          rawThinkingParts = contentParts.length
          return emitContent(events, after)
        }
      }
      if (scan !== 'text') {
        bareJsonBuffer = held
        return
      }
      bareJsonPossible = false
      bareJsonResumes = false
      bareJsonOpenObject = null
      bareJsonBuffer = ''
      bareJsonScanned = undefined
      normalized = held
    }
    if (trailingCalls.active) {
      if (!normalized.trim()) return trailingCalls.pad(normalized)
      demoteTrailingCalls(events)
    }
    pushContent(events, normalized)
  }

  // Capture-gated: thinking frames may register even when `captureThinking`
  // is false (e.g. harmony's analysis channel, to strip markers from
  // `contentDelta`) — drop the inner here instead of buffering it.
  function emitThinking(events: CompletionEvent[], text: string) {
    dropLogprobs()
    let normalized = text
    if (trimThinkingStart) {
      normalized = normalized.trimStart()
      if (!normalized) return
      trimThinkingStart = false
      if (thinkingParts.length > 0) normalized = '\n' + normalized
    }
    const body = normalized.trimEnd()
    if (!body) {
      pendingThinkingWhitespace += normalized
      return
    }
    const out = pendingThinkingWhitespace + body
    pendingThinkingWhitespace = normalized.slice(body.length)
    if (config.captureThinking) {
      thinkingParts.push(out)
      events.push({ type: 'thinkingDelta', seq: nextSeq(), text: out })
    }
  }

  function getToolCallKey(call: ToolCall) {
    return `${call.name}:${JSON.stringify(call.arguments)}`
  }

  function emitStreamedToolCall(events: CompletionEvent[], call: ToolCall) {
    dropLogprobs()
    streamedToolCallKeys.add(getToolCallKey(call))
    events.push({ type: 'toolCall', seq: nextSeq(), call })
  }

  // A made call waits behind earlier undecided ones so the order is kept.
  function emitMadeCall(events: CompletionEvent[], call: ToolCall) {
    if (deferredCalls.length > 0) deferredCalls.push({ call, made: true })
    else emitStreamedToolCall(events, call)
  }

  function emitFinalToolCall(events: CompletionEvent[], call: ToolCall) {
    const key = getToolCallKey(call)
    if (streamedToolCallKeys.has(key) || demotedToolCallKeys.has(key)) return
    dropLogprobs()
    events.push({ type: 'toolCall', seq: nextSeq(), call })
  }

  // Length of the longest suffix of `buf` that is an unfinished marker.
  function trailingPartialMarkerLen(buf: string, markers: readonly string[]) {
    if (markers.length === 0 || buf.length === 0) return 0
    const maxLen = Math.min(buf.length, markers.reduce((m, s) => Math.max(m, s.length), 0) - 1)
    for (let len = maxLen; len > 0; len--) {
      const suffix = buf.slice(buf.length - len)
      for (const m of markers) {
        if (m.length > len && m.startsWith(suffix)) return len
      }
    }
    return 0
  }

  type EarliestMatch = { idx: number; marker: string }
  function findEarliestMarker(buf: string, markers: readonly string[]): EarliestMatch | null {
    let best: EarliestMatch | null = null
    for (const m of markers) {
      const i = buf.indexOf(m)
      if (i < 0) continue
      if (best === null || i < best.idx) best = { idx: i, marker: m }
    }
    return best
  }

  // `prefix` keeps a tool header and its call name in the buffered call.
  function openToolFrame(marker: string, spec: FrameSpec, fromThinking: boolean, prefix = '') {
    toolCallBuffer = prefix + marker
    toolFramePrefixLen = prefix.length
    activeToolFrame = spec
    toolFrameOpenedInThinking = fromThinking
    bareBodySeen = false
    payloadStrings = undefined
    payloadFrom = 0
    payloadThinking = false
    mentionTail = ''
    mentionedOpener = null
    frameHasPairs = false
    state = 'toolFraming'
  }

  // Every exit from a tool frame goes through here, so no frame state outlives it.
  function takeToolFrame() {
    const taken = {
      raw: toolCallBuffer + toolFramingTail,
      prefixLen: toolFramePrefixLen,
      frame: activeToolFrame,
      openedInThinking: toolFrameOpenedInThinking
    }
    toolCallBuffer = ''
    toolFramePrefixLen = 0
    toolFramingTail = ''
    activeToolFrame = null
    toolFrameOpenedInThinking = false
    return taken
  }

  function flushToolBuffer(events: CompletionEvent[], closed: boolean) {
    const { raw, prefixLen, frame, openedInThinking } = takeToolFrame()

    if (!frame) return

    // Empty-payload guard. Strip frame markers and check the inner is
    // non-empty; surface a toolError on empty payloads so the literal
    // markers don't leak into contentDelta.
    let inner = raw.slice(prefixLen)
    if (inner.startsWith(frame.open)) inner = inner.slice(frame.open.length)
    if (inner.endsWith(frame.close)) {
      inner = inner.slice(0, inner.length - frame.close.length)
    }
    if (inner.trim().length === 0) {
      if (openedInThinking) return returnToThinking(events, raw)
      releaseTrailingCalls(events)
      events.push({
        type: 'toolError',
        seq: nextSeq(),
        error: { code: 'PARSE_ERROR', message: 'Empty tool_call frame' }
      })
      return
    }

    const { toolCalls, errors } = parseToolCalls(raw, config.tools, dialect)
    if (frame.strings === 'json' && payloadStrings && !openedInThinking) {
      restIsText = ranPastItsEnd(inner, toolCalls, errors)
    }

    if (openedInThinking) {
      if (toolCalls.length === 0) {
        // A stray quote after an opener the reasoning only mentioned hid the end
        // of the block: what follows it is the answer, shown but never run.
        const blockEnd = closed ? -1 : raw.indexOf(BUILTIN_THINKING.close)
        if (blockEnd < 0) return returnToThinking(events, raw)
        trimThinkingStart = false
        emitThinking(events, raw.slice(0, blockEnd))
        closeThinkingBlock(events)
        bareJsonPossible = false
        return emitContent(events, raw.slice(blockEnd + BUILTIN_THINKING.close.length))
      }
      if (closed) {
        heldThinkingCalls = { raw, calls: toolCalls }
        state = 'afterThinkingTool'
        return
      }
    }

    if (frame.bare && toolCalls.length === 0 && errors.length === 0) {
      if (!closed && namesDeclaredTool(raw, frame, config.tools)) releaseTrailingCalls(events)
      emitContent(events, raw)
      return
    }

    // Where the template does not end the turn at a call, a wrapped call is made
    // as soon as it closes. A bare block is always held: it may be an example.
    const holdCalls = frame.bare || dialectSpec.callEndsTurn
    if (closed && toolCalls.length > 0 && !openedInThinking && holdCalls) {
      trailingCalls.hold(raw, toolCalls, errors)
      state = 'afterTool'
      return
    }

    // A failed call attempt is not prose: the calls before it were made.
    releaseTrailingCalls(events)
    for (const call of toolCalls) emitMadeCall(events, call)
    if (toolCalls.length > 0) {
      for (const error of errors) events.push({ type: 'toolError', seq: nextSeq(), error })
    }

    if (toolCalls.length === 0) {
      if (errors.length > 0) {
        for (const error of errors) {
          events.push({ type: 'toolError', seq: nextSeq(), error })
        }
      } else {
        events.push({
          type: 'toolError',
          seq: nextSeq(),
          error: {
            code: 'PARSE_ERROR',
            message: closed
              ? 'Failed to parse tool call from framed region'
              : 'Incomplete tool call frame at stream end',
            raw
          }
        })
      }
      emitContent(events, raw)
    }
  }

  function abandonToolFrame(events: CompletionEvent[]) {
    const { raw, frame, openedInThinking } = takeToolFrame()
    state = 'content'
    if (frame?.bare && openedInThinking) return returnToThinking(events, raw)
    if (frame?.bare) {
      if (namesDeclaredTool(raw, frame, config.tools)) releaseTrailingCalls(events)
      return emitContent(events, raw)
    }

    restIsText = !!payloadStrings
    releaseTrailingCalls(events)
    events.push({
      type: 'toolError',
      seq: nextSeq(),
      error: {
        code: 'PARSE_ERROR',
        message: `Tool call frame exceeded ${MAX_TOOL_FRAME_CHARS} characters without a close marker`
      }
    })
    emitContent(events, raw)
  }

  function getStateTail() {
    switch (state) {
      case 'content':
        return contentTail
      case 'thinkingFraming':
        return thinkingFramingTail
      case 'toolFraming':
        return toolFramingTail
      case 'contentFraming':
        return contentFramingTail
      case 'afterThinkingTool':
        return afterThinkingToolTail
      case 'afterTool':
        return afterToolTail
      case 'toolHeader':
        return toolHeaderTail
    }
  }

  // A bare opener not followed by `NAME>` was text; `rest` is what came after it.
  // The reasoning only mentioned a tool marker: the text goes back to `<think>`.
  function returnToThinking(events: CompletionEvent[], text: string) {
    trimThinkingStart = false
    emitThinking(events, text)
    activeThinkingFrame = BUILTIN_THINKING
    state = 'thinkingFraming'
  }

  function releaseBareOpener(events: CompletionEvent[], rest: string) {
    const { frame, openedInThinking } = takeToolFrame()
    const opener = frame?.open ?? ''
    if (openedInThinking) {
      returnToThinking(events, opener)
    } else {
      state = 'content'
      emitContent(events, opener)
    }
    return rest
  }

  // Held calls came before any reasoning block still open, so they go out directly.
  function releaseTrailingCalls(events: CompletionEvent[]) {
    const reasoning = heldRawThinking
    heldRawThinking = []
    afterToolSpace = ''
    const { calls, errors } = trailingCalls.take()
    let shown = 0
    let reported = 0
    // A frame's failed calls follow its parsed ones, and come before reasoning after it.
    function catchUp(upTo: number) {
      for (;;) {
        const error = errors[reported]
        const text = reasoning[shown]
        if (error && error.after <= upTo && (!text || error.after <= text.after)) {
          events.push({ type: 'toolError', seq: nextSeq(), error: error.error })
          reported++
        } else if (text && text.after <= upTo) {
          pushContent(events, text.text)
          shown++
        } else return
      }
    }
    for (const [i, call] of calls.entries()) {
      catchUp(i)
      emitStreamedToolCall(events, call)
    }
    catchUp(Infinity)
  }

  function demoteTrailingCalls(events: CompletionEvent[]) {
    heldRawThinking = []
    afterToolSpace = ''
    const { raw, calls } = trailingCalls.take()
    for (const call of calls) demotedToolCallKeys.add(getToolCallKey(call))
    pushContent(events, normalizeContent(raw))
  }

  // What follows a tool header: a call name and a tool opener, a partial of
  // that ('pending'), or anything else (null).
  function splitToolHeader(
    after: string
  ): { name: string; opener: string; rest: string } | 'pending' | null {
    const lt = after.indexOf('<')
    const name = lt < 0 ? after : after.slice(0, lt)
    // Whitespace around the name is allowed, as the full-text parser trims it.
    const bare = name.trim()
    if (/\s/.test(bare) || name.length > MAX_TOOL_HEADER_NAME) return null
    if (lt < 0) return 'pending'
    const tail = after.slice(lt)
    const opener = toolOpeners.find((m) => tail.startsWith(m))
    if (opener && bare) return { name, opener, rest: tail.slice(opener.length) }
    if (bare && toolOpeners.some((m) => m.startsWith(tail))) return 'pending'
    return null
  }

  // After a tool header in content: a call keeps its name in the tool frame,
  // anything else goes back to content without the header.
  function stepToolHeader(buf: string) {
    const named = splitToolHeader(buf)
    if (named === 'pending') {
      toolHeaderTail = buf
      return ''
    }
    if (named) {
      const spec = markerToEntry.get(named.opener)!.spec
      openToolFrame(named.opener, spec, false, toolHeader + named.name)
      return named.rest
    }
    state = 'content'
    return buf
  }

  function stepAfterTool(events: CompletionEvent[], buf: string) {
    let rest = buf
    for (;;) {
      // Reasoning shown as text keeps the calls held, as it does for bare JSON.
      if (afterToolThinking) {
        const close = rest.indexOf(THINK_CLOSE)
        if (close === -1) {
          const keep = trailingPartialMarkerLen(rest, [THINK_CLOSE])
          pushRawThinking(events, rest.slice(0, rest.length - keep))
          afterToolTail = rest.slice(rest.length - keep)
          return ''
        }
        pushRawThinking(events, rest.slice(0, close + THINK_CLOSE.length))
        rest = rest.slice(close + THINK_CLOSE.length)
        afterToolThinking = false
      }
      // Whitespace joins the held group as it arrives, so it is never rescanned.
      const trimmed = rest.trimStart()
      const space = rest.slice(0, rest.length - trimmed.length)
      trailingCalls.pad(space)
      afterToolSpace += space
      rest = trimmed
      if (!trimmed) return ''
      if (toolHeader && trimmed.startsWith(toolHeader)) {
        const named = splitToolHeader(trimmed.slice(toolHeader.length))
        if (named === 'pending') {
          afterToolTail = rest
          return ''
        }
        if (named) {
          const spec = markerToEntry.get(named.opener)!.spec
          openToolFrame(named.opener, spec, false, toolHeader + named.name)
          return named.rest
        }
        // A reasoning or answer block: the checks below decide the calls.
        if (trimmed.startsWith(toolHeader + '<|')) {
          rest = trimmed.slice(toolHeader.length)
          continue
        }
      }
      if (thinkTagsAreText && trimmed.startsWith(THINK_OPEN)) {
        // Already in the held text, so it joins only the reasoning shown with the calls.
        const last = heldRawThinking.at(-1)
        if (last?.after === trailingCalls.size) last.text += afterToolSpace
        afterToolSpace = ''
        afterToolThinking = true
        continue
      }
      const opener = toolOpeners.find((m) => trimmed.startsWith(m))
      if (opener) {
        // The next frame joins the held group; the text after it decides them all.
        openToolFrame(opener, markerToEntry.get(opener)!.spec, false)
        return trimmed.slice(opener.length)
      }
      // Reasoning and answer frames go to the content path: reasoning keeps the
      // calls held, an answer is text after them.
      if (textFrameOpeners.some((m) => trimmed.startsWith(m))) {
        state = 'content'
        return rest
      }
      // A split opener (`<|channel|>comm…`) must not be taken for a protocol token.
      if (
        [...toolOpeners, ...textFrameOpeners].some((m) => m.startsWith(trimmed)) ||
        (thinkTagsAreText && THINK_OPEN.startsWith(trimmed))
      ) {
        afterToolTail = rest
        return ''
      }
      const token = PROTOCOL_TOKEN.exec(trimmed)
      if (token) {
        const after = trimmed.slice(token[0].length)
        // `<|start|>` may still be followed by `assistant` in the next push.
        if (
          token[0].startsWith('<|') &&
          !token[0].endsWith(ROLE_SUFFIX) &&
          after.length < ROLE_SUFFIX.length &&
          ROLE_SUFFIX.startsWith(after)
        ) {
          afterToolTail = rest
          return ''
        }
        rest = after
        continue
      }
      if (
        trimmed[0] === '<' &&
        !trimmed.includes('>') &&
        trimmed.length < MAX_PENDING_PROTOCOL_TOKEN
      ) {
        afterToolTail = rest
        return ''
      }
      demoteTrailingCalls(events)
      state = 'content'
      return rest
    }
  }

  // Buffers the reasoning before a payload, which may name any marker, and returns
  // the text after it. Undefined while more text is needed.
  function skipPayloadThinking(frame: FrameSpec, text: string) {
    let buf = text
    for (;;) {
      if (payloadThinking) {
        const close = buf.indexOf(THINK_CLOSE)
        if (close < 0) {
          const tail = trailingPartialMarkerLen(buf, [THINK_CLOSE])
          toolCallBuffer += buf.slice(0, buf.length - tail)
          toolFramingTail = buf.slice(buf.length - tail)
          return undefined
        }
        toolCallBuffer += buf.slice(0, close + THINK_CLOSE.length)
        buf = buf.slice(close + THINK_CLOSE.length)
        payloadFrom = toolCallBuffer.length
        payloadThinking = false
      }
      const from = payloadFrom || toolFramePrefixLen + frame.open.length
      const start = (toolCallBuffer.slice(from) + buf).trimStart()
      if (start.startsWith(THINK_OPEN)) {
        payloadThinking = true
      } else if (THINK_OPEN.startsWith(start)) {
        // Held whole, so that a tag split between chunks is still seen.
        toolCallBuffer += buf.slice(0, buf.length - start.length)
        toolFramingTail = start
        if (!start) payloadFrom = toolCallBuffer.length
        return undefined
      } else {
        return buf
      }
    }
  }

  function namesOpener(frame: FrameSpec) {
    return !toolFrameOpenedInThinking && frame.mentionEnds !== undefined
  }

  // Reads strings from where the first one of a call starts in the payload, and
  // returns where that is in `buf`: a quote in the prose before it is not one.
  function findCallStrings(frame: FrameSpec, buf: string) {
    const start = payloadFrom || toolFramePrefixLen + frame.open.length
    const atStart = toolCallBuffer.length - start < MAX_CALL_HEAD
    const arrived = atStart ? toolCallBuffer.slice(start) : mentionTail
    const at = callStringsStart(arrived + buf, 0, frame.close, atStart ? config.tools : null)
    if (at < 0) return 0
    payloadStrings = createStringScanner(frame.strings as StringStyle)
    mentionedOpener = null
    if (at < arrived.length) payloadStrings.scan(arrived, at, arrived.length, [])
    return Math.max(0, at - arrived.length)
  }

  function readsMention(frame: FrameSpec) {
    return frame.strings !== undefined && !frame.open.includes('to=functions.')
  }

  // `payload` is all of it that has arrived.
  function openPayloadStrings(frame: FrameSpec, payload: string) {
    if (!frame.strings) return null
    // Reasoning may only name the opener, so its quotes hide nothing until a call
    // follows. A Harmony header is one already.
    if (toolFrameOpenedInThinking && readsMention(frame)) {
      if (frame.strings !== 'gemma') return null
      if (!GEMMA4_NAMED_CALL.test(frame.open + payload)) {
        return payload.length < MAX_CALL_HEAD && !payload.includes('{') && !payload.includes('<')
          ? undefined
          : null
      }
    }
    // Text that only names the opener, until a string of a call starts.
    if (namesOpener(frame)) return null
    if (frame.strings !== 'json') {
      return createStringScanner(frame.strings, toolFrameOpenedInThinking)
    }
    const isJson = opensJsonPayload(payload, 0, config.tools)
    if (isJson === undefined) return undefined
    return isJson ? createStringScanner('quoted', toolFrameOpenedInThinking) : null
  }

  // The first marker that is not in a string of a call written in the text.
  function findShownMarker(
    reader: ReturnType<typeof createTextCallReader>,
    buf: string,
    length: number,
    markers: readonly string[]
  ): EarliestMatch | null {
    let from = 0
    for (;;) {
      const found = findEarliestMarker(buf.slice(from), markers)
      if (!found) break
      const idx = from + found.idx
      reader.read(buf.slice(from, idx))
      if (!reader.hidesMarkup) return { idx, marker: found.marker }
      from = idx + found.marker.length
      reader.read(found.marker)
    }
    reader.read(buf.slice(from, length))
    return null
  }

  // Whether a tag in a `<tool_call>` frame opens a call, or the text only mentions
  // it; undefined until enough of it has arrived. Only a declared tool
  // named right after the opener needs no body.
  function opensValues(frame: FrameSpec, before: string, rest: string) {
    if (rest.startsWith('<arg_key>')) {
      if (!frame.skipValues || !/[^\s<]\s*$/.test(before)) return false
      if (/^<arg_key>[^<]*<\/arg_key>/.test(rest)) return true
      const partial = rest.length < MAX_CALL_HEAD && /^<arg_key>[^<]*(?:<\/?[a-z_]*)?$/.test(rest)
      return partial ? undefined : false
    }
    const name = /^<function=["']?([^>\s"']+)["']?\s*>/.exec(rest)
    const declared = name && config.tools.some((tool) => tool.name === name[1])
    if (declared && !withoutLeadingThinking(before).trim()) return true
    const body = name ? rest.slice(name[0].length).trimStart() : ''
    if (XML_BODIES.some((opener) => body.startsWith(opener))) return true
    const partial = name
      ? XML_BODIES.some((opener) => opener.startsWith(body))
      : /^<function=[^>]*$/.test(rest)
    return partial && rest.length < MAX_CALL_HEAD ? undefined : false
  }

  // Whether a frame that another one follows was a call, not an opener in prose.
  function holdsCall(frame: FrameSpec, raw: string) {
    if (frame.strings === 'gemma') return /^\s*call:/.test(raw.slice(frame.open.length))
    // A GLM call without arguments is only its name.
    const body = raw.slice(toolFramePrefixLen + frame.open.length).trim()
    return !mentionedOpener || config.tools.some((tool) => tool.name === body)
  }

  // The JSON frame that opens in `buf` before the open GLM frame closes, outside its
  // values. `json` is undefined while its payload has not arrived.
  function findJsonFrame(frame: FrameSpec, before: string, buf: string) {
    const ends = [findToolFrameClose(frame, before, buf)]
    if (toolFrameOpenedInThinking) ends.push(buf.indexOf(BUILTIN_THINKING.close))
    const opener = { ...frame, close: frame.open }
    for (let from = 0; ;) {
      const found = findToolFrameClose(opener, before + buf.slice(0, from), buf.slice(from))
      if (found < 0 || ends.some((end) => end >= 0 && from + found > end)) return null
      const idx = from + found
      from = idx + frame.open.length
      const json = opensJsonPayload(buf, from, config.tools)
      if (json !== false) return { idx, json }
    }
  }

  // Another opener follows one that held no call: the first was prose.
  function releaseMentionedOpener(events: CompletionEvent[]) {
    const { raw, frame, openedInThinking } = takeToolFrame()
    if (openedInThinking) return returnToThinking(events, raw)
    state = 'content'
    // An opener written twice is not prose.
    if (raw.slice(frame?.open.length).trim()) emitContent(events, raw)
  }

  // Each step consumes what it can of `buf` in the current state and returns the rest.
  function stepToolFraming(events: CompletionEvent[], buf: string) {
    if (!activeToolFrame) {
      state = 'content'
      return buf
    }
    // A bare opener frames a call only once `NAME>` and the start of a body
    // follow; until then it is held, and anything else streams as text.
    if (activeToolFrame.bare && !bareBodySeen) {
      const rest = toolCallBuffer.slice(activeToolFrame.open.length) + buf
      const nameLength = bareFunctionNameLength(rest)
      const bodyStart = nameLength > 0 ? bareFunctionBodyStart(rest.slice(nameLength)) : 0
      if (nameLength < 0 || bodyStart < 0) return releaseBareOpener(events, rest)
      if (nameLength === 0 || bodyStart === 0) {
        toolCallBuffer += buf
        return ''
      }
      bareBodySeen = true
      toolCallBuffer = activeToolFrame.open
      buf = rest
    }

    if (activeToolFrame.recipient && !bareBodySeen) {
      const rest = toolCallBuffer.slice(activeToolFrame.open.length) + buf
      const opens = opensRecipient(rest)
      if (opens === false) return releaseBareOpener(events, rest)
      if (opens === undefined) {
        toolCallBuffer += buf
        return ''
      }
      bareBodySeen = true
    }

    const close = activeToolFrame.close
    const ends = toolFrameOpenedInThinking ? [close, BUILTIN_THINKING.close] : [close]
    if (payloadStrings === undefined) {
      if (activeToolFrame.strings && !toolFrameOpenedInThinking) {
        const rest = skipPayloadThinking(activeToolFrame, buf)
        if (rest === undefined) {
          if (toolCallBuffer.length > MAX_TOOL_FRAME_CHARS) abandonToolFrame(events)
          return ''
        }
        buf = rest
      }
      const arrived = toolCallBuffer.slice(
        payloadFrom || toolFramePrefixLen + activeToolFrame.open.length
      )
      payloadStrings = openPayloadStrings(activeToolFrame, arrived + buf)
      payloadStrings?.scan(arrived, 0, arrived.length, [])
      const mention = readsMention(activeToolFrame)
      if (payloadStrings === null && (mention || activeToolFrame.strings === 'json')) {
        mentionedOpener = createTextCallReader(config.tools, activeToolFrame.strings === 'python')
        mentionedOpener.read(arrived)
      }
    }
    let stringsFrom = 0
    if (payloadStrings === null && namesOpener(activeToolFrame)) {
      stringsFrom = findCallStrings(activeToolFrame, buf)
    }
    const reopens = [
      ...(activeToolFrame.reopens ?? []),
      ...((mentionedOpener && activeToolFrame.mentionEnds) || [])
    ]
    const markers = [...ends, ...reopens]
    if (activeToolFrame.strings === 'json') markers.push(...VALUE_TAGS)
    const partials = payloadStrings
      ? [...markers, THINK_OPEN, THINK_CLOSE, HEADER_END]
      : [...markers]
    if (activeToolFrame.strings === 'gemma') partials.push(GEMMA_QUOTE)
    const tailLen = trailingPartialMarkerLen(buf, partials)
    const readable = buf.length - tailLen

    let end: EarliestMatch | null = null
    if (payloadStrings) {
      const found = payloadStrings.scan(buf, stringsFrom, readable, markers)
      end = found && { idx: found.index, marker: found.marker }
    } else if (mentionedOpener) {
      end = findShownMarker(mentionedOpener, buf, readable, markers)
    } else if (frameHasPairs) {
      const again = findJsonFrame(activeToolFrame, toolCallBuffer, buf)
      if (again && again.json === undefined) {
        toolCallBuffer += buf.slice(0, again.idx)
        toolFramingTail = buf.slice(again.idx)
        return ''
      }
      if (again) end = { idx: again.idx, marker: activeToolFrame.open }
    }
    if (end && reopens.includes(end.marker)) {
      toolCallBuffer += buf.slice(0, end.idx)
      if (holdsCall(activeToolFrame, toolCallBuffer)) {
        // The call lost its close tag.
        state = 'content'
        flushToolBuffer(events, true)
      } else {
        releaseMentionedOpener(events)
      }
      return buf.slice(end.idx)
    }
    if (end && VALUE_TAGS.some((tag) => tag === end.marker)) {
      const rest = buf.slice(end.idx)
      const before = toolCallBuffer.slice(toolFramePrefixLen + activeToolFrame.open.length)
      const opens = payloadStrings
        ? true
        : opensValues(activeToolFrame, before + buf.slice(0, end.idx), rest)
      toolCallBuffer += buf.slice(0, end.idx)
      toolFramingTail = ''
      if (opens === undefined) {
        toolFramingTail = rest
        return ''
      }
      if (opens) {
        payloadStrings = null
        mentionedOpener = null
        frameHasPairs = end.marker === '<arg_key>'
        return stepToolFraming(events, rest)
      }
      mentionedOpener?.read(end.marker)
      toolCallBuffer += end.marker
      return stepToolFraming(events, rest.slice(end.marker.length))
    }

    const reads = payloadStrings || mentionedOpener
    const hit = !reads
      ? findToolFrameClose(activeToolFrame, toolCallBuffer, buf)
      : end?.marker === close
        ? end.idx
        : -1

    // `</think>` before the frame closes: the reasoning only mentioned the
    // opener, so the buffered text goes back to reasoning.
    const thinkClose = !toolFrameOpenedInThinking
      ? -1
      : !reads
        ? buf.indexOf(BUILTIN_THINKING.close)
        : end?.marker === BUILTIN_THINKING.close
          ? end.idx
          : -1
    if (thinkClose >= 0 && (hit < 0 || thinkClose < hit)) {
      const { raw } = takeToolFrame()
      trimThinkingStart = false
      emitThinking(events, raw + buf.slice(0, thinkClose))
      closeThinkingBlock(events)
      return buf.slice(thinkClose + BUILTIN_THINKING.close.length)
    }

    if (hit >= 0) {
      toolCallBuffer += buf.slice(0, hit + close.length)
      state = 'content'
      flushToolBuffer(events, true)
      return buf.slice(hit + close.length)
    }

    const read = buf.slice(0, readable)
    toolCallBuffer += read
    if (mentionedOpener) {
      mentionTail = (mentionTail + read).replace(/\s+/g, ' ').slice(-MAX_MENTION_TAIL)
    }
    toolFramingTail = buf.slice(readable)
    if (toolCallBuffer.length > MAX_TOOL_FRAME_CHARS) abandonToolFrame(events)
    return ''
  }

  // A call made in reasoning after held calls means those were made too, first.
  function closeThinkingBlock(events: CompletionEvent[]) {
    if (deferredCalls.some((d) => d.made)) releaseTrailingCalls(events)
    for (const { call, made } of deferredCalls) if (made) emitStreamedToolCall(events, call)
    deferredCalls = []
    activeThinkingFrame = null
    // Held calls shown as examples would be the text before this block.
    trimAfterThinking = contentParts.length === 0 && !trailingCalls.active
    state = 'content'
  }

  function releaseHeldCalls(events: CompletionEvent[]) {
    const held = heldThinkingCalls
    heldThinkingCalls = null
    if (held?.calls.length) releaseTrailingCalls(events)
    for (const call of held?.calls ?? []) emitMadeCall(events, call)
  }

  // A held call was made if the turn ends, `</think>` closes the block, or
  // another call follows. Any other text means the reasoning quoted it.
  function stepAfterThinkingTool(events: CompletionEvent[], buf: string) {
    const rest = buf.trimStart()
    const markers = [BUILTIN_THINKING.close, ...toolOpeners]
    const marker = markers.find((m) => rest.startsWith(m))
    if (marker) {
      releaseHeldCalls(events)
      if (marker === BUILTIN_THINKING.close) {
        closeThinkingBlock(events)
      } else {
        openToolFrame(marker, markerToEntry.get(marker)!.spec, true)
      }
      return rest.slice(marker.length)
    }
    if (markers.some((m) => m.startsWith(rest))) {
      afterThinkingToolTail = buf
      return ''
    }
    const held = heldThinkingCalls
    heldThinkingCalls = null
    trimThinkingStart = false
    emitThinking(events, (held?.raw ?? '') + buf.slice(0, buf.length - rest.length))
    for (const call of held?.calls ?? []) deferredCalls.push({ call, made: false })
    undecidedAnswerStart = thinkingParts.length
    activeThinkingFrame = BUILTIN_THINKING
    state = 'thinkingFraming'
    return rest
  }

  function stepThinkingFraming(events: CompletionEvent[], buf: string) {
    if (!activeThinkingFrame) {
      state = 'content'
      return buf
    }
    const builtin = activeThinkingFrame === BUILTIN_THINKING
    const end = findFrameEnd(buf, activeThinkingFrame)
    const toolOpen = builtin ? findEarliestMarker(buf, toolOpeners) : null
    if (toolOpen && (!end || toolOpen.idx < end.idx)) {
      thinkingCalls.read(buf.slice(0, toolOpen.idx))
      // An opener inside a string of a call written in reasoning is its argument.
      if (thinkingCalls.hidesMarkup) {
        thinkingCalls.read(toolOpen.marker)
        const past = toolOpen.idx + toolOpen.marker.length
        emitThinking(events, buf.slice(0, past))
        return buf.slice(past)
      }
      thinkingCalls.reset()
      emitThinking(events, buf.slice(0, toolOpen.idx))
      activeThinkingFrame = null
      openToolFrame(toolOpen.marker, markerToEntry.get(toolOpen.marker)!.spec, true)
      return buf.slice(toolOpen.idx + toolOpen.marker.length)
    }
    if (end) {
      if (builtin) {
        thinkingCalls.read(buf.slice(0, end.idx))
        // As is a `</think>` there.
        if (thinkingCalls.hidesMarkup) {
          thinkingCalls.read(buf.slice(end.idx, end.resumeAt))
          emitThinking(events, buf.slice(0, end.resumeAt))
          return buf.slice(end.resumeAt)
        }
        thinkingCalls.reset()
      }
      emitThinking(events, buf.slice(0, end.idx))
      closeThinkingBlock(events)
      return buf.slice(end.resumeAt)
    }
    const tailLen = trailingPartialMarkerLen(buf, [
      ...frameEndMarkers(activeThinkingFrame),
      ...(builtin ? toolOpeners : [])
    ])
    const safeLen = buf.length - tailLen
    if (builtin) thinkingCalls.read(buf.slice(0, safeLen))
    emitThinking(events, buf.slice(0, safeLen))
    thinkingFramingTail = buf.slice(safeLen)
    return ''
  }

  function processSegment(events: CompletionEvent[], text: string) {
    let buf = getStateTail() + text

    contentTail = ''
    thinkingFramingTail = ''
    toolFramingTail = ''
    contentFramingTail = ''
    afterThinkingToolTail = ''
    afterToolTail = ''
    toolHeaderTail = ''

    while (buf.length > 0) {
      if (state === 'toolHeader') {
        buf = stepToolHeader(buf)
        continue
      }

      if (state === 'afterTool') {
        buf = stepAfterTool(events, buf)
        continue
      }

      if (state === 'toolFraming') {
        buf = stepToolFraming(events, buf)
        continue
      }

      if (state === 'thinkingFraming') {
        buf = stepThinkingFraming(events, buf)
        continue
      }

      if (state === 'afterThinkingTool') {
        buf = stepAfterThinkingTool(events, buf)
        continue
      }

      if (state === 'contentFraming') {
        if (!activeContentFrame) {
          state = 'content'
          continue
        }
        const end = findFrameEnd(buf, activeContentFrame)
        if (end) {
          emitContent(events, buf.slice(0, end.idx))
          contentFramingTail = ''
          buf = buf.slice(end.resumeAt)
          activeContentFrame = null
          state = 'content'
          continue
        }
        const tailLen = trailingPartialMarkerLen(buf, frameEndMarkers(activeContentFrame))
        const safeLen = buf.length - tailLen
        emitContent(events, buf.slice(0, safeLen))
        contentFramingTail = buf.slice(safeLen)
        buf = ''
        continue
      }

      if (restIsText) {
        emitContent(events, buf)
        buf = ''
        continue
      }

      const hit = findEarliestMarker(buf, contentMarkers)
      if (hit) {
        textCalls.read(buf.slice(0, hit.idx))
        emitContent(events, buf.slice(0, hit.idx))
        buf = buf.slice(hit.idx + hit.marker.length)
        // A marker inside a string of a bare JSON call is part of the argument.
        if (bareJsonOpenObject?.inString || textCalls.hidesMarkup) {
          textCalls.read(hit.marker)
          emitContent(events, hit.marker)
          continue
        }
        textCalls.reset()
        // Held text goes out before the frame, and a call frame ends a bare-JSON answer.
        const opensCall =
          hit.marker === toolHeader || markerToEntry.get(hit.marker)?.kind === 'tool'
        // A separator held after earlier calls waits for the call it announces.
        const heldBody = bareJsonResumes
          ? bareJsonBuffer.replace(LEADING_SEPARATORS, '')
          : bareJsonBuffer.trim()
        if (heldBody || (bareJsonPossible && opensCall)) {
          const attempted = settleBareJsonCalls(events, false)
          // Reasoning may sit between bare calls, so one after it is still a call.
          bareJsonResumes = !opensCall && (attempted || trailingCalls.active)
          bareJsonPossible = bareJsonResumes
        } else if (
          bareJsonBuffer &&
          !bareJsonResumes &&
          !trailingCalls.active &&
          contentParts.length === rawThinkingParts
        ) {
          // Whitespace before a reasoning block stays before it; the answer after can still be calls.
          pushContent(events, bareJsonBuffer)
          bareJsonBuffer = ''
          bareJsonScanned = undefined
          rawThinkingParts = contentParts.length
        }

        if (hit.marker === toolHeader) {
          if (toolFrames.length > 0) state = 'toolHeader'
          continue
        }

        if (dropTokenSet.has(hit.marker)) {
          // Glue token between frames — strip and stay in content state.
          continue
        }

        const entry = markerToEntry.get(hit.marker)!
        // A content frame (Harmony's final channel) carries the answer itself,
        // so the trim carries into it; any other frame ends it.
        if (entry.kind !== 'content') trimAfterThinking = false
        if (entry.kind === 'tool') {
          openToolFrame(hit.marker, entry.spec, false)
        } else if (entry.kind === 'thinking') {
          activeThinkingFrame = entry.spec
          thinkingBlockStart = thinkingParts.length
          deferredCalls = []
          trimThinkingStart = true
          pendingThinkingWhitespace = ''
          state = 'thinkingFraming'
        } else {
          activeContentFrame = entry.spec
          state = 'contentFraming'
        }
        continue
      }

      const tailLen = trailingPartialMarkerLen(buf, contentMarkers)
      const safeLen = buf.length - tailLen
      textCalls.read(buf.slice(0, safeLen))
      emitContent(events, buf.slice(0, safeLen))
      contentTail = buf.slice(safeLen)
      buf = ''
    }
  }

  function push(token: string): CompletionEvent[] {
    const events: CompletionEvent[] = []
    rawText += token
    if (unpushedScores.length > 0) {
      scoredTokens.push({ text: token, logprobs: unpushedScores })
      unpushedScores = []
    }

    if (config.emitRawDeltas) {
      events.push({ type: 'rawDelta', seq: nextSeq(), text: token })
    }

    processSegment(events, token)
    return events
  }

  // Emits tail bytes held back while a marker might still be arriving.
  function drainTails(events: CompletionEvent[]) {
    if (state === 'content' && contentTail) {
      emitContent(events, contentTail)
      contentTail = ''
    } else if (state === 'thinkingFraming' && thinkingFramingTail) {
      emitThinking(events, thinkingFramingTail)
      thinkingFramingTail = ''
    } else if (state === 'toolFraming' && toolFramingTail) {
      toolCallBuffer += toolFramingTail
      toolFramingTail = ''
    } else if (state === 'contentFraming' && contentFramingTail) {
      emitContent(events, contentFramingTail)
      contentFramingTail = ''
    } else if (state === 'toolHeader') {
      if (toolHeaderTail) emitContent(events, toolHeaderTail)
      toolHeaderTail = ''
      state = 'content'
    }
  }

  // A frame still open at the end is parsed, or returned as text on error.
  function closeOpenFrames(events: CompletionEvent[], failed: boolean) {
    if (state === 'contentFraming') {
      activeContentFrame = null
    } else if (state === 'toolFraming' && activeToolFrame && !failed) {
      flushToolBuffer(events, false)
    } else if (state === 'toolFraming' && activeToolFrame) {
      const { raw, openedInThinking } = takeToolFrame()
      if (openedInThinking) emitThinking(events, raw)
      else emitContent(events, raw)
    }
  }

  // An answer that is only bare JSON calls made them; anything else was text.
  // At the end of the turn an object still open was cut off: the calls before
  // it were made, and one that opened as a call is reported like an open frame.
  // True when the held text was a call attempt: calls held or made, or an error.
  function settleBareJsonCalls(events: CompletionEvent[], failed: boolean, atEnd = false) {
    if (rawThinkingOpen) {
      // A partial close tag held inside reasoning shown as text.
      pushRawThinking(events, bareJsonBuffer)
      bareJsonBuffer = ''
      rawThinkingOpen = false
    }
    const raw = bareJsonBuffer
    const resumed = bareJsonResumes
    bareJsonBuffer = ''
    bareJsonScanned = undefined
    bareJsonPossible = false
    bareJsonResumes = false
    bareJsonOpenObject = null
    if (!raw) return false
    if (failed) {
      demoteTrailingCalls(events)
      pushContent(events, raw)
      return false
    }
    const body = resumed ? raw.replace(LEADING_SEPARATORS, '') : raw.trim()
    if (!body && trailingCalls.active) {
      trailingCalls.pad(raw)
      return false
    }
    const scan = scanBareJsonCalls(raw, config.tools, envelopeCalls, resumed)
    // An object opening with `"type": "function"` is held before its name
    // arrives; one naming an undeclared tool was text, as a closed one is.
    const cutName =
      atEnd && scan.kind === 'pending' ? calledToolName(raw.slice(scan.openAt)) : undefined
    const cutCall = cutName !== undefined && config.tools.some((tool) => tool.name === cutName)
    const cut =
      atEnd && scan.openAt >= 0 && scan.kind !== 'text' && (cutName === undefined || cutCall)
    const made = cut ? raw.slice(0, scan.openAt) : raw
    // The parser reads calls from the start of the text, so a separator left by
    // the calls before the reasoning comes off first.
    const callText = resumed ? made.replace(LEADING_SEPARATORS, '') : made
    const { toolCalls, errors } = callText.trim()
      ? parseToolCalls(callText, config.tools, dialect)
      : { toolCalls: [], errors: [] }
    // More of the turn follows: reasoning keeps the calls held, text after them
    // makes them examples.
    if (!atEnd && scan.kind === 'calls' && toolCalls.length > 0) {
      trailingCalls.hold(raw, toolCalls, errors)
      return true
    }
    // A call that failed beside made ones still reports its error.
    const madeKind = cut
      ? scanBareJsonCalls(made, config.tools, envelopeCalls, resumed).kind
      : scan.kind
    const reported = toolCalls.length > 0 || madeKind === 'calls' ? errors : []
    const rest = toolCalls.length > 0 ? raw.slice(made.length) : raw
    // A call attempt after held calls means they were made; other text makes them examples.
    if (toolCalls.length > 0 || reported.length > 0 || cut) releaseTrailingCalls(events)
    else if (rest.trim()) demoteTrailingCalls(events)
    for (const call of toolCalls) emitStreamedToolCall(events, call)
    for (const error of reported) events.push({ type: 'toolError', seq: nextSeq(), error })
    if (cutCall) {
      events.push({
        type: 'toolError',
        seq: nextSeq(),
        error: {
          code: 'PARSE_ERROR',
          message: 'Incomplete tool call at stream end',
          raw: raw.slice(scan.openAt)
        }
      })
    }
    pushContent(events, rest)
    return toolCalls.length > 0 || reported.length > 0
  }

  // The turn ended with the calls still held: they were made, unless it failed.
  // Text held after them that is not markup was prose, so they were examples.
  function settleTrailingCalls(events: CompletionEvent[], failed: boolean) {
    if (state === 'afterTool') {
      const tail = afterToolTail
      afterToolTail = ''
      state = 'content'
      if (afterToolThinking) {
        // A partial close tag inside reasoning the turn left open.
        afterToolThinking = false
        pushRawThinking(events, tail)
      } else {
        const markup = isMarkupTail(tail, toolOpeners)
        if (failed || !markup) demoteTrailingCalls(events)
        if (!markup) emitContent(events, tail)
      }
    }
    if (failed) demoteTrailingCalls(events)
    else releaseTrailingCalls(events)
  }

  // The turn ended right after a call inside `<think>`: it was made, unless
  // the turn failed. A partial marker buffered after it stays reasoning.
  function settleHeldCalls(events: CompletionEvent[], failed: boolean) {
    if (!heldThinkingCalls) return
    if (failed) {
      emitThinking(events, heldThinkingCalls.raw + afterThinkingToolTail)
      heldThinkingCalls = null
    } else {
      releaseHeldCalls(events)
      if (afterThinkingToolTail.trim()) emitThinking(events, afterThinkingToolTail)
    }
    afterThinkingToolTail = ''
  }

  // The model stopped on its own inside the prompt-opened `<think>`: calls it
  // left there were made, and the reasoning after them, or the whole block
  // when the turn has no call at all, is the answer.
  function promoteOpenThinking(
    events: CompletionEvent[],
    callsLeftInBlock: boolean,
    finalCalls: ToolCall[]
  ) {
    if (contentParts.length > 0) return
    if (callsLeftInBlock) {
      emitContent(events, thinkingParts.slice(undecidedAnswerStart).join('').trim())
    } else if (streamedToolCallKeys.size + finalCalls.length === 0) {
      emitContent(events, thinkingParts.slice(thinkingBlockStart).join('').trim())
    }
  }

  function finish(opts?: {
    stats?: CompletionStats
    toolCalls?: ToolCall[]
    error?: CompletionError
    stopReason?: StopReason
  }): CompletionEvent[] {
    const events: CompletionEvent[] = []
    const failed = !!opts?.error
    const finalCalls = failed ? [] : (opts?.toolCalls ?? [])
    const naturalStop = opts?.stopReason === 'eos' || opts?.stopReason === 'stopSequence'

    drainTails(events)
    closeOpenFrames(events, failed)
    settleBareJsonCalls(events, failed, true)
    settleTrailingCalls(events, failed)
    settleHeldCalls(events, failed)
    // The block never closed, so every call left in it was made. A cancelled
    // turn says nothing about the ones the model had not confirmed.
    const cancelled = opts?.stopReason === 'cancelled'
    const leftInBlock = failed ? [] : deferredCalls.filter((d) => d.made || !cancelled)
    deferredCalls = []
    for (const { call } of leftInBlock) emitStreamedToolCall(events, call)
    if (activeThinkingFrame === BUILTIN_THINKING && naturalStop && !failed) {
      promoteOpenThinking(events, leftInBlock.length > 0, finalCalls)
    }
    activeThinkingFrame = null
    state = 'content'

    for (const call of finalCalls) emitFinalToolCall(events, call)

    if (opts?.stats) {
      events.push({ type: 'completionStats', seq: nextSeq(), stats: opts.stats })
    }

    const raw = { fullText: rawText }
    if (opts?.error) {
      events.push({
        type: 'completionDone',
        seq: nextSeq(),
        stopReason: 'error',
        error: opts.error,
        raw
      })
    } else if (opts?.stopReason) {
      events.push({ type: 'completionDone', seq: nextSeq(), stopReason: opts.stopReason, raw })
    } else {
      events.push({ type: 'completionDone', seq: nextSeq(), raw })
    }

    return events
  }

  // Arrives before its token; tokens that printed nothing share the next one's text.
  function logprobs(data: TokenLogprobs) {
    unpushedScores.push(data)
  }

  function getAccumulated() {
    return {
      rawText,
      contentText: contentParts.join(''),
      thinkingText: thinkingParts.length > 0 ? thinkingParts.join('') : undefined
    }
  }

  return { push, logprobs, finish, getAccumulated }
}

// Finds where a call's payload ends without reading markup inside its strings.
// An argument can hold text from a file or a web page, and a marker in it must
// neither close the call nor open another one. The parsers and the streaming
// normalizer share this, so both see the same calls.

// `quoted`: JSON strings, single-quoted ones too. `python`: triple-quoted ones as
// well. `gemma`: `<|"|>…<|"|>`, which has no escapes, and JSON strings.
export type StringStyle = 'quoted' | 'python' | 'gemma'

export const GEMMA_QUOTE = '<|"|>'
// Ends a Harmony call's header, so the payload starts after it.
export const HEADER_END = '<|message|>'

// What may come before a `'` that opens a string. Anywhere else, as in `it's`,
// it is text: the payload is not valid JSON there and may still be repaired.
const BEFORE_SINGLE_QUOTE = new Set(['', '{', '[', '(', ',', ':', '='])
const BEFORE_GEMMA_JSON_STRING = new Set(['[', ',', ':'])

const MAX_CALL_HEAD = 256
// Reasoning left open may end in a call, so nothing after it is read.
const CALL_HEAD = /^\s*(?:<think>|\[\s*[^\s[\]]+\s*\()/
// The name a payload starts with: `name`, `[name`, `- tools.name`. What follows it
// has to be there, or `run` would be read in a `runtime` that is still arriving.
const LEADING_NAME = /^[^\w<]{0,8}(?:[\w-]+[.:])*([\w-]+)(?=[^\w.:-]|[.:][^\w-])/
const CALL_STRING = '[=(,[{:]\\s*[bfru]{0,2}["\']|=\\s*(?:\\w{0,8}["\']|`|<\\|)'
const PAYLOAD_OPENERS =
  '<\\|tool_call_start\\|>|<\\|start_header_id\\|>tool_call|<\\|message_model\\|>|<\\|content_(?:model_end_sampling|invoke_tool_json)\\|>'
const STRING_OR_MARKER = new Map(
  ['<|tool_call_end|>', '<|eot_id|>', '<|end_message|>'].map((close) => [
    close,
    new RegExp(`(${CALL_STRING})|${PAYLOAD_OPENERS}|${close.replaceAll('|', '\\|')}`, 'gi')
  ])
)

// Where the strings of a pythonic or Inkling payload start to count, or -1 when
// the text up to the next marker only names the opener. Any string written as an
// argument is, in whatever shape the call is: a quote in prose, as in `it's` or
// `5" pipes`, is not. `close` is the frame's own close marker.
export function callStringsStart(
  text: string,
  from: number,
  close: string,
  tools: readonly { name: string }[] | null
): number {
  if (tools) {
    const head = text.slice(from, from + MAX_CALL_HEAD)
    const name = LEADING_NAME.exec(head)?.[1]
    if (CALL_HEAD.test(head) || tools.some((tool) => tool.name === name)) return from
  }
  const scan = STRING_OR_MARKER.get(close)!
  scan.lastIndex = from
  const next = scan.exec(text)
  return next?.[1] === undefined ? -1 : next.index
}

export type StringScanner = ReturnType<typeof createStringScanner>

// `inThinking`: the payload is inside reasoning, whose `</think>` ends it.
export function createStringScanner(style: StringStyle, inThinking = false) {
  let quote = ''
  let escaped = false
  // Python: quotes in a row at the start of a string, then at its end.
  let opening = 0
  let closing = 0
  let triple = false
  // Reasoning a model writes before the payload is skipped, quotes and all.
  let started = false
  let thinking = false
  // The last character outside strings that is not whitespace.
  let previous = ''

  function opensString(ch: string) {
    if (style === 'python') return ch === '"' || ch === "'"
    if (style === 'gemma') return ch === '"' && BEFORE_GEMMA_JSON_STRING.has(previous)
    return ch === '"' || (ch === "'" && BEFORE_SINGLE_QUOTE.has(previous))
  }

  // Whether `ch` is part of the open Python string. Two quotes are an empty
  // string unless a third follows, which is known only then.
  function readPythonString(ch: string) {
    if (opening > 0) {
      if (ch === quote) {
        opening++
        if (opening === 3) {
          triple = true
          opening = 0
        }
        return true
      }
      const empty = opening === 2
      opening = 0
      if (empty) {
        quote = ''
        return false
      }
    }
    if (ch === '\\') {
      escaped = true
      closing = 0
    } else if (ch !== quote) {
      closing = 0
    } else if (++closing === (triple ? 3 : 1)) {
      quote = ''
      closing = 0
      triple = false
    }
    return true
  }

  // Reads `text` from `from` to `end` and stops at the first marker outside a
  // string. `text` may run past `end`, so that a marker is seen whole.
  function scan(text: string, from: number, end: number, markers: readonly string[]) {
    let i = from
    while (i < end) {
      const ch = text[i]!
      if (thinking) {
        if (text.startsWith('</think>', i)) thinking = false
        i += thinking ? 1 : '</think>'.length
        continue
      }
      if (!inThinking && !started && ch === '<' && text.startsWith('<think>', i)) {
        thinking = true
        i += '<think>'.length
        continue
      }
      if (!quote && ch === '<' && text.startsWith(HEADER_END, i) && !markers.includes(HEADER_END)) {
        started = false
        i += HEADER_END.length
        continue
      }
      if (!started && !/\s/.test(ch)) started = true
      if (escaped) {
        escaped = false
      } else if (style === 'gemma' && quote !== '"' && text.startsWith(GEMMA_QUOTE, i)) {
        quote = quote ? '' : GEMMA_QUOTE
        previous = '"'
        i += GEMMA_QUOTE.length
        continue
      } else if (quote && style === 'python') {
        // One that had already ended leaves `ch` to be read outside it.
        if (readPythonString(ch)) i++
        continue
      } else if (quote === GEMMA_QUOTE) {
        i++
        continue
      } else if (quote) {
        if (ch === '\\') escaped = true
        else if (ch === quote) quote = ''
        i++
        continue
      } else if (opensString(ch)) {
        quote = ch
        opening = style === 'python' ? 1 : 0
        previous = ch
        i++
        continue
      }
      if (!quote) {
        const marker = markers.find((m) => text.startsWith(m, i))
        if (marker) return { index: i, marker }
        if (!/\s/.test(ch)) previous = ch
      }
      i++
    }
    return null
  }

  return {
    scan,
    get inString() {
      return quote !== '' && opening !== 2
    }
  }
}

export type PayloadEnd = {
  // Where the payload ends, and where the text after its close marker starts.
  end: number
  next: number
  closed: boolean
  // The text ran out inside a string.
  inString: boolean
}

// The end of the payload that starts at `from`: the first close marker outside its strings.
export function findPayloadEnd(
  text: string,
  from: number,
  closers: readonly string[],
  style: StringStyle = 'quoted',
  inThinking = false
): PayloadEnd {
  const scanner = createStringScanner(style, inThinking)
  const hit = scanner.scan(text, from, text.length, closers)
  if (hit) {
    return {
      end: hit.index,
      next: hit.index + hit.marker.length,
      closed: true,
      inString: false
    }
  }
  // A stray quote left a string open. When the text still ends on a closing
  // bracket and a close marker the model did close the call, so all of it is one
  // payload, which may be repaired. Without the bracket it was cut off.
  const trimmed = text.trimEnd()
  const closer = scanner.inString ? closers.find((c) => trimmed.endsWith(c)) : undefined
  const body = closer === undefined ? '' : trimmed.slice(from, -closer.length).trimEnd()
  const end = /[}\]]$/.test(body) ? trimmed.length - closer!.length : -1
  if (end >= from) return { end, next: trimmed.length, closed: true, inString: false }
  return { end: text.length, next: text.length, closed: false, inString: scanner.inString }
}

import { createStringScanner } from '@/utils/tools/frame-scan'
import { decodeJsonStringBody } from '@/utils/tools/shared'

// Follows the calls written in an answer without a frame, one character at a
// time, so that markup in their strings is read as text. The parser and the
// streaming normalizer share this, so both see the same calls.

// The keys that hold a call's arguments, or the calls themselves.
const ARGUMENT_KEYS = new Set(['arguments', 'parameters', 'args', 'tool_calls'])
const MAX_KEPT_STRING = 256

type Names = readonly { name: string }[]

function isDeclared(name: string, tools: Names) {
  return tools.some((tool) => tool.name === name)
}

// A JSON object. It is a call once it has an arguments key or names a declared
// tool; any other object is prose, and a stray quote in it hides nothing.
function createObjectReader(tools: Names) {
  let depth = 0
  let inString = false
  let escaped = false
  let isCall = false
  let empty = true
  let string = ''
  let key = ''

  // False once the object has ended.
  function read(ch: string) {
    if (inString) {
      if (ch === '\n' && !isCall) return false
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') {
        inString = false
        if (key === 'name' && isDeclared(decodeJsonStringBody(string), tools)) isCall = true
        return true
      }
      if (string.length < MAX_KEPT_STRING) string += ch
      return true
    }
    if (/\s/.test(ch)) return true
    if (depth > 0 && empty && ch !== '"') return false
    if (ch === '"') {
      inString = true
      empty = false
      string = ''
    } else if (ch === ':') {
      key = decodeJsonStringBody(string)
      if (ARGUMENT_KEYS.has(key)) isCall = true
    } else {
      key = ''
      if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') return --depth > 0
    }
    return true
  }

  return {
    read,
    hidesMarkup: () => inString && isCall
  }
}

// Just past the `(` of a pythonic list, `[name(key='value')]`: an argument or `)`
// follows. `[pipe (5" wide)]` is prose.
const LIST_HEAD = /^\[\s*[A-Za-z_]\w*\s*\(\s*(?:\)|[A-Za-z_]\w*\s*=)$/
const PARTIAL_LIST_HEAD = /^\[\s*(?:[A-Za-z_]\w*\s*(?:\(\s*(?:[A-Za-z_]\w*\s*)?)?)?$/

function createListReader() {
  const scanner = createStringScanner('python')
  let depth = 1
  let head: string | null = ''

  function read(ch: string) {
    if (head !== null) {
      head += ch
      if (!LIST_HEAD.test(head)) {
        return head.length < MAX_KEPT_STRING && PARTIAL_LIST_HEAD.test(head)
      }
      head = null
      return true
    }
    scanner.scan(ch, 0, 1, [])
    if (scanner.inString) return true
    if (ch === '[') depth++
    else if (ch === ']') return --depth > 0
    return true
  }

  return { read, hidesMarkup: () => head === null && scanner.inString }
}

export function createTextCallReader(tools: Names, lists: boolean) {
  const opener = lists ? /[{[]/g : /\{/g
  let open: ReturnType<typeof createObjectReader> | null = null
  let at = 0
  let start = -1

  function read(text: string) {
    let i = 0
    while (i < text.length) {
      if (!open) {
        opener.lastIndex = i
        const next = opener.exec(text)
        if (!next) break
        i = next.index
        open = text[i] === '{' ? createObjectReader(tools) : createListReader()
        start = at + i
        open.read(text[i]!)
        i++
        continue
      }
      const ch = text[i]!
      if (open.read(ch)) {
        i++
        continue
      }
      open = null
      // What ended it may open the next one.
      if (ch !== '{' && ch !== '[') i++
    }
    at += text.length
  }

  return {
    read,
    reset() {
      open = null
    },
    get isOpen() {
      return open !== null
    },
    // Where the open call starts in all the text read.
    get start() {
      return start
    },
    // Whether what comes next is in a string of a call.
    get hidesMarkup() {
      return open !== null && open.hidesMarkup()
    }
  }
}

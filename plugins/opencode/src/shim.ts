// OpenAI-compat transforms that bridge two gaps between QVAC serve and the
// Vercel AI SDK (which OpenCode speaks). Both are stopgaps; the proper fixes
// belong in serve and these transforms are gated behind the `shim` option so
// they can be dropped once serve closes the gaps.
//
//   1. `flattenMessages` — serve's /v1/chat/completions reads `content` as a
//      string or as text and image parts, and 400s with `messages: Invalid
//      input` on any other part type the AI SDK's array-of-parts form carries.
//      Text-only content becomes a string; a user message with an image keeps
//      its text and image parts. Tracked by serve PR #2459.
//   2. `makeThinkSplitter` / `transformSSEChunk` — with reasoning on, the model
//      emits `<think>…</think>` inline and serve forwards it as `delta.content`,
//      so OpenCode renders raw tags. Re-routing the inner text to
//      `delta.reasoning_content` makes OpenCode show a collapsed "Thought" block.

export interface ChatMessage {
  content?: unknown
  [key: string]: unknown
}

export interface ChatCompletionBody {
  messages?: ChatMessage[]
  [key: string]: unknown
}

interface TextPart {
  type?: string
  text?: string
}

interface ImagePart {
  type?: string
  image_url?: string | { url?: unknown }
}

// What to do with image parts: `drop` them (a text-only model), `keep` the ones
// serve can read, leave a `note` where the message cannot carry an image, or
// say the model is `unavailable` for images.
export type ImageHandling = 'drop' | 'keep' | 'note' | 'unavailable'

// Whether the served model reads images: it does (`on`), it has no projection
// model (`off`), or the projection model was asked for and did not load
// (`unavailable`).
export type ImageInput = 'on' | 'off' | 'unavailable'

export const OMITTED_IMAGE_NOTE =
  '[image omitted: only inline PNG and JPEG images on user messages can be read]'
export const UNAVAILABLE_IMAGE_NOTE = '[image omitted: the model was loaded without image support]'

// serve answers 400 for any other image, and that image would stay in the
// history and fail every later request of the session.
const READABLE_IMAGE = /^data:image\/(png|jpeg);base64,/i
// serve also rejects a payload that does not start as its declared type.
const IMAGE_SIGNATURES: Record<string, readonly number[]> = {
  png: [0x89, 0x50, 0x4e, 0x47],
  jpeg: [0xff, 0xd8, 0xff]
}

function isImagePart(part: unknown): boolean {
  return (part as ImagePart | null)?.type === 'image_url'
}

function isReadableImage(part: unknown): boolean {
  if (!isImagePart(part)) return false
  const image = (part as ImagePart).image_url
  const url = typeof image === 'string' ? image : image?.url
  if (typeof url !== 'string') return false
  const match = READABLE_IMAGE.exec(url)
  const signature = IMAGE_SIGNATURES[match?.[1]?.toLowerCase() ?? '']
  if (match === null || signature === undefined) return false
  const head = Buffer.from(url.slice(match[0].length, match[0].length + 16), 'base64')
  return signature.every((byte, i) => head[i] === byte)
}

function textOf(part: unknown, images: ImageHandling): string {
  if (typeof part === 'string') return part
  const p = part as TextPart | null
  if (p?.type === 'text' && typeof p.text === 'string') return p.text
  if (!isImagePart(part) || images === 'drop') return ''
  return images === 'unavailable' ? UNAVAILABLE_IMAGE_NOTE : OMITTED_IMAGE_NOTE
}

// Collapse an OpenAI array-of-parts `content` into the plain string serve
// accepts, concatenating the text parts. Strings and nullish values pass
// through unchanged. With `keep`, content that carries a readable image stays as
// text and image parts, which is the only array form serve reads.
export function flattenContent(content: unknown, images: ImageHandling = 'drop'): unknown {
  if (typeof content === 'string' || content === null || content === undefined) return content
  if (!Array.isArray(content)) return content
  if (images === 'keep' && content.some(isReadableImage)) {
    return content.flatMap((part: unknown) => {
      if (isReadableImage(part)) return [part]
      const text = textOf(part, images)
      return text === '' ? [] : [{ type: 'text', text }]
    })
  }
  return content.map((part: unknown) => textOf(part, images)).join('')
}

// Flatten the `content` of every message in a chat-completion body in place.
// serve takes images on user messages only.
function imageHandling(images: ImageInput, role: unknown): ImageHandling {
  if (images === 'off') return 'drop'
  if (images === 'unavailable') return 'unavailable'
  return role === 'user' ? 'keep' : 'note'
}

export function flattenMessages(
  body: ChatCompletionBody,
  options: { readonly images: ImageInput } = { images: 'off' }
): ChatCompletionBody {
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (msg !== null && msg !== undefined && 'content' in msg) {
        msg.content = flattenContent(msg.content, imageHandling(options.images, msg['role']))
      }
    }
  }
  return body
}

const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'

// Longest suffix of `text` that is a strict prefix of `tag`, so a tag split
// across stream chunks is carried over rather than emitted half-formed.
function maxTagSuffix(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1)
  for (let k = max; k > 0; k--) {
    if (text.slice(text.length - k) === tag.slice(0, k)) return k
  }
  return 0
}

export interface SplitResult {
  readonly content: string
  readonly reasoning: string
}

export interface ThinkSplitter {
  (input: string): SplitResult
  flush: () => SplitResult
}

// Stateful splitter: feed it successive content deltas and it returns the
// portion that is answer `content` vs. reasoning (text inside `<think>` tags,
// with the tags stripped). Handles tags spanning chunk boundaries via a carry.
export function makeThinkSplitter(): ThinkSplitter {
  let inThink = false
  let carry = ''
  const split = function split(input: string): SplitResult {
    let text = carry + input
    carry = ''
    let content = ''
    let reasoning = ''
    while (text.length > 0) {
      if (inThink) {
        const idx = text.indexOf(THINK_CLOSE)
        if (idx !== -1) {
          reasoning += text.slice(0, idx)
          text = text.slice(idx + THINK_CLOSE.length)
          inThink = false
        } else {
          const k = maxTagSuffix(text, THINK_CLOSE)
          reasoning += text.slice(0, text.length - k)
          carry = text.slice(text.length - k)
          break
        }
      } else {
        const idx = text.indexOf(THINK_OPEN)
        if (idx !== -1) {
          content += text.slice(0, idx)
          text = text.slice(idx + THINK_OPEN.length)
          inThink = true
        } else {
          const k = maxTagSuffix(text, THINK_OPEN)
          content += text.slice(0, text.length - k)
          carry = text.slice(text.length - k)
          break
        }
      }
    }
    return { content, reasoning }
  }
  split.flush = (): SplitResult => {
    const text = carry
    carry = ''
    return inThink ? { content: '', reasoning: text } : { content: text, reasoning: '' }
  }
  return split
}

interface SSEDelta {
  content?: unknown
  [key: string]: unknown
}

interface SSEChoice {
  delta?: SSEDelta
  finish_reason?: unknown
  [key: string]: unknown
}

export interface SSEChunk {
  choices?: SSEChoice[]
  [key: string]: unknown
}

// Turn one upstream SSE object into 0..2 objects: a `reasoning_content` chunk
// for any `<think>` text and/or a `content` chunk for the rest. Chunks without
// a string `content` delta (role-only, tool_calls, finish, usage) pass through.
export function transformSSEChunk(chunk: SSEChunk, split: ThinkSplitter): SSEChunk[] {
  const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
  const delta = choice?.delta
  if (choice === undefined || delta === undefined || typeof delta.content !== 'string') {
    return [chunk]
  }
  const { content, reasoning } = split(delta.content)
  const out: SSEChunk[] = []
  if (reasoning !== '') {
    out.push({
      ...chunk,
      choices: [{ ...choice, delta: { reasoning_content: reasoning }, finish_reason: null }]
    })
  }
  const rest: SSEDelta = { ...delta, content }
  const hasOtherKeys = Object.keys(rest).some((k) => k !== 'content')
  if (content !== '' || hasOtherKeys) {
    out.push({ ...chunk, choices: [{ ...choice, delta: rest }] })
  }
  return out
}

// Shared by the auto-cache writer and reader in the engine, and surfaced to
// callers as `final.cacheableAssistantContent` so the next turn's `history`
// produces a stable cache key.

// Case-insensitive in case a model variant emits `<Think>`; the addon uses
// lowercase today but we don't want a casing change to regress hit-rate.
const THINK_BLOCK_RE = /<think>[\s\S]*?<\/think>/gi

// Trailing unclosed `<think>...` when a stop token interrupts mid-thought.
// Must run after THINK_BLOCK_RE so only a genuinely unclosed tail matches.
const UNCLOSED_TRAILING_THINK_RE = /<think>[\s\S]*$/i

// A raw Inkling turn starts with its first message header. Blocks are taken
// whole, left to right, as the stream frames them: answer bodies are kept
// with the text between blocks, reasoning and tool-call blocks are dropped.
const INKLING_MESSAGE = '<|message_model|>'
const INKLING_MARKUP_RE =
  /<\|content_(thinking|text|invoke_tool_text|tool_error)\|>([\s\S]*?)(?:<\|end_message\|>|(?=<\|message_model\|>)|$)|<\|content_invoke_tool_json\|>[\s\S]*?(?:<\|end_message\|>|$)|<\|message_model\|>(?:[^<]*(?=<\|content_invoke_tool_json\|>))?|<\|end_message\|>|<\|content_model_end_sampling\|>/g

function inklingAnswer(raw: string): string {
  return raw.replace(INKLING_MARKUP_RE, (_match, kind: string | undefined, body: string) =>
    kind === 'thinking' || kind === undefined ? '' : body
  )
}

/**
 * Canonicalize assistant message text for the auto-cache key.
 *
 * The server saves raw stream text (with think tags when `captureThinking` is
 * on), while `final.contentText` only aggregates `contentDelta` events.
 * Reducing a raw Inkling turn to its answer, stripping think blocks (paired
 * and unclosed-trailing) and trimming lets callers push back either shape
 * and still hit the cache.
 */
export function normalizeAssistantCacheContent(content: string): string {
  if (content.trimStart().startsWith(INKLING_MESSAGE)) content = inklingAnswer(content)
  return content.replace(THINK_BLOCK_RE, '').replace(UNCLOSED_TRAILING_THINK_RE, '').trim()
}

const THINK_BODY_RE = /<think>([\s\S]*?)(?:<\/think>|$)/gi
const CLOSED_THINK_BODY_RE = /<think>([\s\S]*?)<\/think>/gi
// The run of think blocks a turn opens with: as the stream parser does, a
// `<think>` later in the answer is text, not reasoning.
const LEADING_THINK_RE = /^(?:\s*<think>[\s\S]*?(?:<\/think>|$))+/i

/**
 * The reasoning of a raw assistant turn: the bodies of its `<think>` blocks
 * (or Inkling thinking blocks), in order. Sent back as a history turn's
 * `reasoning`, it never changes the auto-cache key. `closedOnly` leaves out an
 * unclosed trailing block, which can hold tool calls or the promoted answer.
 */
export function extractAssistantReasoning(content: string, closedOnly = false): string {
  const parts: string[] = []
  if (content.trimStart().startsWith(INKLING_MESSAGE)) {
    for (const match of content.matchAll(INKLING_MARKUP_RE)) {
      if (match[1] === 'thinking' && match[2]) parts.push(match[2].trim())
    }
  } else {
    const head = LEADING_THINK_RE.exec(content)?.[0] ?? ''
    for (const match of head.matchAll(closedOnly ? CLOSED_THINK_BODY_RE : THINK_BODY_RE)) {
      if (match[1]) parts.push(match[1].trim())
    }
  }
  return parts.filter(Boolean).join('\n\n')
}

// Thinking frames the addon splits out of a past turn's content when it has no
// `reasoning_content`: think blocks, Inkling, Gemma 4 and Harmony.
const INLINE_THINKING_OPENERS = ['<|channel>thought', '<|channel|>analysis<|message|>']

// Whether the turn ends inside a `<think>` it never closed. Gemma 4 and Harmony
// frame reasoning in channels, so a `<think>` in their turns is text; a turn
// that opens with `<think>` is think-framed even if it quotes a channel opener.
export function hasOpenThinkTail(content: string): boolean {
  const channelFramed =
    !/^\s*<think>/i.test(content) &&
    INLINE_THINKING_OPENERS.some((opener) => content.includes(opener))
  if (channelFramed) return false
  return UNCLOSED_TRAILING_THINK_RE.test(content.replace(THINK_BLOCK_RE, ''))
}

// Whether the raw turn marks its reasoning in `<think>` or Inkling blocks, so
// `extractAssistantReasoning` reads all of it from the raw text.
export function hasRawReasoningMarkup(content: string): boolean {
  return content.trimStart().startsWith(INKLING_MESSAGE) || /^\s*<think>/i.test(content)
}

export function hasInlineReasoning(content: string): boolean {
  return (
    hasRawReasoningMarkup(content) ||
    INLINE_THINKING_OPENERS.some((opener) => content.includes(opener))
  )
}

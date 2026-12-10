// Shared by the auto-cache writer and reader on the server, and surfaced to
// clients as `final.cacheableAssistantContent` so the next turn's `history`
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

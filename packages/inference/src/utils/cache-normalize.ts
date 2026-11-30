// Shared by the auto-cache writer and reader in the engine, and surfaced to
// callers as `final.cacheableAssistantContent` so the next turn's `history`
// produces a stable cache key.

// Case-insensitive in case a model variant emits `<Think>`; the addon uses
// lowercase today but we don't want a casing change to regress hit-rate.
const THINK_BLOCK_RE = /<think>[\s\S]*?<\/think>/gi

// Trailing unclosed `<think>...` when a stop token interrupts mid-thought.
// Must run after THINK_BLOCK_RE so only a genuinely unclosed tail matches.
const UNCLOSED_TRAILING_THINK_RE = /<think>[\s\S]*$/i

// Inkling's raw turn is all `<|message_model|>` blocks; its answer is the body
// of the blocks the stream emits as content, reasoning and calls dropped.
const INKLING_MESSAGE = '<|message_model|>'
const INKLING_ANSWER_BLOCK_RE =
  /<\|content_(?:text|invoke_tool_text|tool_error)\|>([\s\S]*?)(?:<\|end_message\|>|$)/g

/**
 * Canonicalize assistant message text for the auto-cache key.
 *
 * The server saves raw stream text (with think tags when `captureThinking` is
 * on), while `final.contentText` only aggregates `contentDelta` events.
 * Stripping think blocks (paired and unclosed-trailing) and trimming lets
 * callers push back either shape and still hit the cache.
 */
export function normalizeAssistantCacheContent(content: string): string {
  if (content.includes(INKLING_MESSAGE)) {
    content = Array.from(content.matchAll(INKLING_ANSWER_BLOCK_RE), (m) => m[1]).join('')
  }
  return content.replace(THINK_BLOCK_RE, '').replace(UNCLOSED_TRAILING_THINK_RE, '').trim()
}

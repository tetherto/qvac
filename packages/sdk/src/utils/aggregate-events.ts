import type {
  CompletionError,
  CompletionEvent,
  CompletionFinal,
  CompletionStats,
  StopReason,
  ToolCall,
  ToolCallError
} from '@qvac/inference/surface'
import {
  extractAssistantReasoning,
  hasRawReasoningMarkup,
  normalizeAssistantCacheContent
} from '@/utils/cache-normalize'
import { attachHandlersToToolCalls, type ToolHandlerMap } from '@/utils/tool-helpers'

export type AggregatedEvents = {
  contentText: string
  thinkingText: string
  stats: CompletionStats | undefined
  toolCalls: ToolCall[]
  /** Tool-call regions that failed to parse or validate; see `CompletionFinal.toolErrors`. */
  toolErrors: ToolCallError[]
  rawFullText: string | undefined
  error: CompletionError | undefined
  stopReason: StopReason | undefined
  /**
   * True when the terminal `completionDone` carried
   * `stopReason: "cancelled"`. The client wrapper rejects the
   * promise-aggregates (`final` / `text` / `toolCalls` / `stats`) with
   * `InferenceCancelledError` carrying the partial state when this is
   * set; the `events` stream itself still ends normally.
   */
  cancelled: boolean
}

export function aggregateEvents(events: CompletionEvent[]): AggregatedEvents {
  let contentText = ''
  let thinkingText = ''
  let stats: CompletionStats | undefined
  let rawFullText: string | undefined
  let error: CompletionError | undefined
  let stopReason: StopReason | undefined
  let cancelled = false
  const toolCalls: ToolCall[] = []
  const toolErrors: ToolCallError[] = []

  for (const event of events) {
    if (event.type === 'contentDelta') {
      contentText += event.text
    } else if (event.type === 'thinkingDelta') {
      thinkingText += event.text
    } else if (event.type === 'completionStats') {
      stats = event.stats
    } else if (event.type === 'toolCall') {
      toolCalls.push(event.call)
    } else if (event.type === 'toolError') {
      toolErrors.push(event.error)
    } else if (event.type === 'completionDone') {
      if ('raw' in event && event.raw) {
        rawFullText = event.raw.fullText
      }
      // Error wins over cancelled if a wire event ever carries both
      // signals: a mid-stream addon failure makes the partial state
      // unsafe to expose, regardless of why the loop exited.
      if (event.stopReason === 'error' && 'error' in event) {
        error = event.error
      } else {
        if (event.stopReason !== undefined) {
          stopReason = event.stopReason
        }
        if (event.stopReason === 'cancelled') {
          cancelled = true
        }
      }
    }
  }

  return {
    contentText,
    thinkingText,
    stats,
    toolCalls,
    toolErrors,
    rawFullText,
    error,
    stopReason,
    cancelled
  }
}

export function buildFinalFromEvents(
  events: CompletionEvent[],
  handlers: ToolHandlerMap
): {
  final: CompletionFinal
  error: CompletionError | undefined
  cancelled: boolean
} {
  const {
    contentText,
    thinkingText,
    stats,
    toolCalls,
    toolErrors,
    rawFullText,
    error,
    stopReason,
    cancelled
  } = aggregateEvents(events)

  const attachedToolCalls = attachHandlersToToolCalls(toolCalls, handlers)
  const fullText = rawFullText ?? contentText
  const cacheableAssistantContent =
    attachedToolCalls.length === 0 ? normalizeAssistantCacheContent(fullText) : undefined
  // A turn that ends inside an open `<think>` has its calls or its answer in
  // that block (the answer is promoted to content, without its tag), so only
  // closed blocks count. Without captureThinking the content keeps the tag.
  // Captured thinking is only a fallback for formats the raw text cannot
  // give: for an open block it also holds the call markup and the answer.
  const madeCalls = attachedToolCalls.length > 0
  const promotedAnswer =
    cacheableAssistantContent === '' && contentText.trim() !== '' && !/<think>/i.test(contentText)
  // The parser drops the calls it made from the captured thinking, so a call
  // turn prefers it over the raw blocks, but only when they all closed.
  const extracted = extractAssistantReasoning(fullText, madeCalls || promotedAnswer)
  const allClosed = extracted === extractAssistantReasoning(fullText)
  const assistantReasoning =
    (madeCalls && extracted && allClosed && thinkingText) ||
    extracted ||
    (hasRawReasoningMarkup(fullText) ? undefined : thinkingText)

  const final: CompletionFinal = {
    contentText,
    ...(thinkingText && { thinkingText }),
    toolCalls: attachedToolCalls,
    ...(toolErrors.length > 0 && { toolErrors }),
    ...(stats && { stats }),
    raw: { fullText },
    ...(cacheableAssistantContent !== undefined && {
      cacheableAssistantContent
    }),
    ...(assistantReasoning && { assistantReasoning }),
    ...(stopReason !== undefined && { stopReason })
  }

  return { final, error, cancelled }
}

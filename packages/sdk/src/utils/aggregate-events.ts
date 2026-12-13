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
  hasOpenThinkTail,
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
  // The captured thinking is the parser's own split: every reasoning block,
  // made calls left out. A turn that ends inside an open `<think>` has its
  // calls or its promoted answer in that block, and the captured thinking
  // holds them too, so only closed raw blocks count then. Without
  // captureThinking the raw blocks are read; the content keeps their tags.
  const madeCalls = attachedToolCalls.length > 0
  const promotedAnswer =
    cacheableAssistantContent === '' &&
    contentText.trim() !== '' &&
    !/^\s*<think>/i.test(contentText)
  const closedOnly = madeCalls || promotedAnswer
  const captured = thinkingText?.trim()
  const assistantReasoning =
    captured && !(closedOnly && hasOpenThinkTail(fullText))
      ? captured
      : extractAssistantReasoning(fullText, closedOnly) || undefined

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

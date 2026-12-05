import type { CompletionRun, CompletionStats, ToolCall, ToolCallError } from '@qvac/sdk'
import { cancel } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'

export interface StopSequenceOptions {
  sequences: string[]
  // Shared across runs that stream into one response; the caller flushes it at the end.
  matcher?: StopMatcher
  // Test seam; production uses the SDK's `cancel`.
  cancelFn?: (opts: { requestId: string }) => Promise<void>
}

export interface StopMatcher {
  // Returns the text safe to emit now; holds back a tail that may start a stop string.
  push: (chunk: string) => { text: string; matched: boolean }
  // The held-back tail, once the stream ended without a match.
  flush: () => string
}

// OpenAI semantics: exact, case-sensitive match on content; the stop string
// itself is not returned. A chunk is withheld only while it could still be the
// start of a stop string, so a stream never shows part of one.
export function createStopMatcher(sequences: string[]): StopMatcher {
  const stops = sequences.filter((s) => s.length > 0)
  let held = ''

  // Compares in place: slicing every candidate prefix is quadratic in a long stop string.
  function endsWithPrefix(text: string, stop: string, len: number): boolean {
    const start = text.length - len
    for (let i = 0; i < len; i++) {
      if (text.charCodeAt(start + i) !== stop.charCodeAt(i)) return false
    }
    return true
  }

  function heldPrefixLength(text: string): number {
    let best = 0
    for (const stop of stops) {
      for (let len = Math.min(stop.length - 1, text.length); len > best; len--) {
        if (endsWithPrefix(text, stop, len)) {
          best = len
          break
        }
      }
    }
    return best
  }

  return {
    push(chunk) {
      const text = held + chunk
      let at = -1
      for (const stop of stops) {
        const i = text.indexOf(stop)
        if (i !== -1 && (at === -1 || i < at)) at = i
      }
      if (at !== -1) {
        held = ''
        return { text: text.slice(0, at), matched: true }
      }
      const keep = heldPrefixLength(text)
      held = text.slice(text.length - keep)
      return { text: text.slice(0, text.length - keep), matched: false }
    },
    flush() {
      const rest = held
      held = ''
      return rest
    }
  }
}

export interface DrainedCompletion {
  text: string
  /** Concatenated `thinkingDelta` text; empty when the SDK captured no reasoning. */
  thinking: string
  toolCalls: ToolCall[]
  /**
   * Tool-call regions the addon emitted but could not parse or validate. Routes
   * log them (see `formatToolErrors`) — without that line an empty response
   * looks like the model simply chose not to call a tool.
   */
  toolErrors: ToolCallError[]
  stats: CompletionStats | undefined
  /**
   * Terminal reason from the SDK `completionDone` event (`eos` / `length` /
   * `stopSequence` / `cancelled`), or undefined if the stream ended without
   * one. `error` and `cancelled` are never present here — `drainCompletion`
   * throws on both (502 for error, `InferenceCancelledError` for cancelled).
   * A request `stop` string that matched reports `stopSequence`.
   */
  stopReason: string | undefined
  // True only when a request `stop` string ended the turn. The SDK also reports
  // `stopSequence` for a model's load-time stop sequences, which is not this.
  stopStringMatched: boolean
  /** See `completionTokensFromStats`. */
  completionTokens: number
  /**
   * The turn's output exactly as the model emitted it, tool-call markup
   * included, when the addon reported it. Replaying a tool-call turn needs
   * this rather than `text`: the model has to see its own call syntax.
   */
  rawFullText: string | undefined
}

/**
 * Single-pass consumer of an SDK completion run, shared by every
 * chat-category route. Draining `result.events` once yields content text,
 * tool calls, stats and the terminal `stopReason` together, so token
 * accounting is derived in one place instead of drifting per route.
 *
 * Pass `onToken` to stream content deltas as they arrive (SSE paths); omit
 * it for blocking responses. Pass `onThinking` to stream reasoning deltas the
 * same way — only produced when the caller enabled `captureThinking` on the
 * SDK request.
 *
 * Pass `stop` to apply request stop strings to the content: on a match the
 * text is cut before it and the run is cancelled, and events after the match
 * are dropped.
 */
export async function drainCompletion(
  result: CompletionRun,
  onToken?: (token: string) => void,
  onThinking?: (token: string) => void,
  onToolCall?: (call: ToolCall) => void,
  stop?: StopSequenceOptions
): Promise<DrainedCompletion> {
  let text = ''
  let thinking = ''
  const toolCalls: ToolCall[] = []
  const toolErrors: ToolCallError[] = []
  let stats: CompletionStats | undefined
  let stopReason: string | undefined
  let rawFullText: string | undefined
  const matcher =
    stop?.matcher ??
    (stop && stop.sequences.length > 0 ? createStopMatcher(stop.sequences) : undefined)
  let stopped = false

  function emitContent(chunk: string): void {
    if (!chunk) return
    text += chunk
    onToken?.(chunk)
  }

  try {
    for await (const event of result.events) {
      if (stopped) {
        if (event.type === 'completionStats') stats = event.stats
        continue
      }
      if (event.type === 'contentDelta') {
        if (!matcher) {
          emitContent(event.text)
          continue
        }
        const out = matcher.push(event.text)
        emitContent(out.text)
        if (out.matched) {
          stopped = true
          const cancelFn = stop?.cancelFn ?? cancel
          cancelFn({ requestId: result.requestId }).catch(() => {})
        }
      } else if (event.type === 'thinkingDelta') {
        thinking += event.text
        onThinking?.(event.text)
      } else if (event.type === 'toolCall') {
        toolCalls.push(event.call)
        onToolCall?.(event.call)
      } else if (event.type === 'toolError') {
        toolErrors.push(event.error)
      } else if (event.type === 'completionStats') {
        stats = event.stats
      } else if (event.type === 'completionDone') {
        if ('raw' in event && event.raw) {
          rawFullText = event.raw.fullText
        }
        if (event.stopReason === 'error') {
          throw new HttpError(502, 'inference_failed', 'Inference failed mid-stream.')
        }
        if (event.stopReason !== undefined) {
          stopReason = event.stopReason
        }
      }
    }
  } catch (err) {
    // The content is complete once a stop string matched; a failure racing
    // the cancel (e.g. a context overflow) must not fail the request.
    if (!stopped) throw err
  }

  if (stopped) {
    stopReason = 'stopSequence'
    await result.final.catch(() => {})
  } else {
    if (matcher && !stop?.matcher) emitContent(matcher.flush())
    if (stopReason === 'cancelled') {
      await result.final
    }
  }

  return {
    text,
    thinking,
    toolCalls,
    toolErrors,
    stats,
    stopReason,
    stopStringMatched: stopped,
    completionTokens: completionTokensFromStats(text, stats),
    rawFullText
  }
}

const SUMMED_STAT_KEYS = [
  'promptTokens',
  'cacheTokens',
  'generatedTokens',
  'emittedTokens'
] as const

function sumStat(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return a + b
}

/**
 * Fold one turn of a multi-round request into the running total, so `usage`
 * covers every round the request ran, not only the last. Token counts are
 * summed; rates and timings are the latest turn's.
 */
export function accumulateUsage<T extends DrainedCompletion>(
  previous: DrainedCompletion | undefined,
  next: T
): T {
  if (!previous) return next
  let stats = next.stats
  if (previous.stats || next.stats) {
    stats = { ...previous.stats, ...next.stats }
    for (const key of SUMMED_STAT_KEYS) {
      const total = sumStat(previous.stats?.[key], next.stats?.[key])
      if (total !== undefined) stats[key] = total
    }
  }
  return {
    ...next,
    stats,
    completionTokens: previous.completionTokens + next.completionTokens
  }
}

/**
 * Render drained tool-call failures for the request log: a count plus each
 * distinct error code, e.g. ` toolerrors=2 (PARSE_ERROR)`. Empty string when
 * the run produced none, so it appends cleanly to an existing log line.
 */
export function formatToolErrors(toolErrors: ToolCallError[]): string {
  if (toolErrors.length === 0) {
    return ''
  }
  const codes = [...new Set(toolErrors.map((err) => err.code))].join(',')
  return ` toolerrors=${toolErrors.length} (${codes})`
}

/**
 * Completion token count for a drained run (OpenAI `usage.completion_tokens`).
 *
 * Prefer SDK `emittedTokens` (non-empty addon stream pieces) over
 * `generatedTokens` (`llama_perf` `n_eval`), which can equal the predict /
 * `max_tokens` budget when fewer tokens were streamed. Normalized
 * `contentDelta` / `thinkingDelta` event counts are not used — those are
 * chunk boundaries, not tokenizer tokens.
 */
export function completionTokensFromStats(
  text: string,
  stats: CompletionStats | undefined
): number {
  if (typeof stats?.emittedTokens === 'number' && Number.isFinite(stats.emittedTokens)) {
    return stats.emittedTokens
  }
  if (typeof stats?.generatedTokens === 'number' && Number.isFinite(stats.generatedTokens)) {
    return stats.generatedTokens
  }
  return text ? text.split(/\s+/).filter(Boolean).length : 0
}

// On a KV-cache hit the SDK's promptTokens counts only the newly evaluated
// tail. cacheTokens is what the context holds after the run (the whole prompt
// plus what was generated), so the full input is that minus the generated part.
// cacheTokens is scheduler-wide, though: when other requests overlapped this
// one it includes theirs, so promptTokens, this request's own, is used instead.
export function inputTokensFromStats(stats: CompletionStats | undefined): number {
  const prompt = stats?.promptTokens ?? 0
  const held = stats?.cacheTokens
  const generated = stats?.generatedTokens
  if (typeof held !== 'number' || typeof generated !== 'number') return prompt
  if ((stats?.avgConcurrentSeq ?? 1) > 1) return prompt
  return Math.max(prompt, held - generated)
}

export function cachedTokensFromStats(stats: CompletionStats | undefined): number {
  return Math.max(0, inputTokensFromStats(stats) - (stats?.promptTokens ?? 0))
}

import type {
  CompletionEvent,
  CompletionRun,
  CompletionStats,
  ToolCall,
  ToolCallError
} from '@qvac/sdk'
import { cancel } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'

export type TokenLogprobs = NonNullable<
  Extract<CompletionEvent, { type: 'contentDelta' }>['logprobs']
>[number]

export interface ReleasedContent {
  text: string
  // Scores of the tokens whose text starts in what was released so far.
  logprobs: TokenLogprobs[]
}

export interface StopSequenceOptions {
  sequences: string[]
  // Shared across runs that stream into one response; the caller flushes it at the end.
  matcher?: StopMatcher
  // Test seam; production uses the SDK's `cancel`.
  cancelFn?: (opts: { requestId: string }) => Promise<void>
}

export interface StopMatcher {
  // Returns the text safe to emit now; holds back a tail that may start a stop string.
  push: (chunk: string, logprobs?: TokenLogprobs[]) => ReleasedContent & { matched: boolean }
  // The held-back tail, once the stream ended without a match.
  flush: () => ReleasedContent
}

// OpenAI semantics: exact, case-sensitive match on content; the stop string
// itself is not returned. A chunk is withheld only while it could still be the
// start of a stop string, so a stream never shows part of one. Each stop string
// runs as a KMP automaton, so every output character is examined a bounded
// number of times however long the stop strings are.
interface StopState {
  text: string
  fail: Int32Array
  state: number
}

function failureTable(s: string): Int32Array {
  const fail = new Int32Array(s.length)
  let k = 0
  for (let i = 1; i < s.length; i++) {
    while (k > 0 && s.charCodeAt(i) !== s.charCodeAt(k)) k = fail[k - 1] ?? 0
    if (s.charCodeAt(i) === s.charCodeAt(k)) k++
    fail[i] = k
  }
  return fail
}

function advance(stop: StopState, c: number): number {
  let k = stop.state
  while (k > 0 && stop.text.charCodeAt(k) !== c) k = stop.fail[k - 1] ?? 0
  return stop.text.charCodeAt(k) === c ? k + 1 : 0
}

// The normalizer may have trimmed a token's leading whitespace from the content.
function keptLength(token: string, rest: string): number {
  const lead = token.length - token.trimStart().length
  for (let cut = 0; cut <= lead && cut < token.length; cut++) {
    const kept = token.slice(cut)
    if (rest.startsWith(kept) || kept.startsWith(rest)) return kept.length
  }
  return token.length
}

export function createStopMatcher(sequences: string[]): StopMatcher {
  const stops: StopState[] = sequences
    .filter((s) => s.length > 0)
    .map((s) => ({ text: s, fail: failureTable(s), state: 0 }))
  let held = ''
  // Offsets count every character pushed, so scores follow their text out.
  let pushed = 0
  let released = 0
  // Where the next scored token starts; a delta can open with the tail of an earlier token.
  let next = 0
  let pending: Array<{ at: number; logprobs: TokenLogprobs }> = []

  function reset(): void {
    held = ''
    for (const stop of stops) stop.state = 0
  }

  function release(text: string): ReleasedContent {
    released += text.length
    const ready = pending.filter((entry) => entry.at < released)
    pending = pending.filter((entry) => entry.at >= released)
    return { text, logprobs: ready.map((entry) => entry.logprobs) }
  }

  return {
    push(chunk, logprobs = []) {
      for (const entry of logprobs) {
        const at = Math.min(Math.max(next, pushed), pushed + chunk.length - 1)
        pending.push({ at, logprobs: entry })
        next = at + keptLength(entry.text, chunk.slice(at - pushed))
      }
      pushed += chunk.length
      const text = held + chunk
      for (let i = held.length; i < text.length; i++) {
        const c = text.charCodeAt(i)
        // Several stop strings can end on the same character; cut the longest.
        let matchLength = 0
        for (const stop of stops) {
          stop.state = advance(stop, c)
          if (stop.state === stop.text.length) {
            matchLength = Math.max(matchLength, stop.text.length)
          }
        }
        if (matchLength > 0) {
          const out = release(text.slice(0, i + 1 - matchLength))
          pending = []
          released = pushed
          reset()
          return { ...out, matched: true }
        }
      }
      // A stop string's state is the longest prefix of it that ends the text.
      const keep = stops.reduce((max, stop) => Math.max(max, stop.state), 0)
      held = text.slice(text.length - keep)
      return { ...release(text.slice(0, text.length - keep)), matched: false }
    },
    flush() {
      const out = release(held)
      reset()
      return out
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
  /** Log-probabilities of the tokens behind `text`, when the request asked for them. */
  logprobs: TokenLogprobs[]
}

/**
 * Single-pass consumer of an SDK completion run, shared by every
 * chat-category route. Draining `result.events` once yields content text,
 * tool calls, stats and the terminal `stopReason` together, so token
 * accounting is derived in one place instead of drifting per route.
 *
 * Pass `onToken` to stream content deltas as they arrive (SSE paths); omit
 * it for blocking responses; it also gets the log-probabilities of the tokens
 * behind each delta. Pass `onThinking` to stream reasoning deltas the
 * same way — only produced when the caller enabled `captureThinking` on the
 * SDK request.
 *
 * Pass `stop` to apply request stop strings to the content: on a match the
 * text is cut before it and the run is cancelled, and events after the match
 * are dropped.
 */
export async function drainCompletion(
  result: CompletionRun,
  onToken?: (token: string, logprobs: TokenLogprobs[]) => void,
  onThinking?: (token: string) => void,
  onToolCall?: (call: ToolCall) => void,
  stop?: StopSequenceOptions
): Promise<DrainedCompletion> {
  const acc: RunAccumulator = {
    text: '',
    thinking: '',
    toolCalls: [],
    toolErrors: [],
    stats: undefined,
    stopReason: undefined,
    rawFullText: undefined,
    logprobs: []
  }
  const gate = createStopGate(result.requestId, stop)

  function emitContent({ text, logprobs }: ReleasedContent): void {
    if (!text) return
    acc.text += text
    acc.logprobs.push(...logprobs)
    onToken?.(text, logprobs)
  }

  try {
    for await (const event of result.events) {
      if (event.type === 'contentDelta' && !gate.matched) {
        emitContent(gate.push(event.text, event.logprobs))
      } else if (!gate.matched || event.type === 'completionStats') {
        applyEvent(acc, event, onThinking, onToolCall)
      }
    }
  } catch (err) {
    // The content is complete once a stop string matched; a failure racing
    // the cancel (e.g. a context overflow) must not fail the request.
    if (!gate.matched) throw err
  }

  if (gate.matched) {
    acc.stopReason = 'stopSequence'
    await result.final.catch(() => {})
  } else {
    emitContent(gate.flush())
    if (acc.stopReason === 'cancelled') await result.final
  }

  return {
    ...acc,
    stopStringMatched: gate.matched,
    completionTokens: completionTokensFromStats(acc.text, acc.stats)
  }
}

type RunEvent = CompletionRun['events'] extends AsyncIterable<infer E> ? E : never

interface RunAccumulator {
  text: string
  thinking: string
  toolCalls: ToolCall[]
  toolErrors: ToolCallError[]
  stats: CompletionStats | undefined
  stopReason: string | undefined
  rawFullText: string | undefined
  logprobs: TokenLogprobs[]
}

// Every event but content, which goes through the stop gate.
function applyEvent(
  acc: RunAccumulator,
  event: RunEvent,
  onThinking?: (token: string) => void,
  onToolCall?: (call: ToolCall) => void
): void {
  if (event.type === 'thinkingDelta') {
    acc.thinking += event.text
    onThinking?.(event.text)
  } else if (event.type === 'toolCall') {
    acc.toolCalls.push(event.call)
    onToolCall?.(event.call)
  } else if (event.type === 'toolError') {
    acc.toolErrors.push(event.error)
  } else if (event.type === 'completionStats') {
    acc.stats = event.stats
  } else if (event.type === 'completionDone') {
    if ('raw' in event && event.raw) acc.rawFullText = event.raw.fullText
    if (event.stopReason === 'error') {
      throw new HttpError(502, 'inference_failed', 'Inference failed mid-stream.')
    }
    if (event.stopReason !== undefined) acc.stopReason = event.stopReason
  }
}

interface StopGate {
  readonly matched: boolean
  // Content safe to emit now; cancels the run on a match.
  push: (chunk: string, logprobs?: TokenLogprobs[]) => ReleasedContent
  // Held-back text once the run ended without a match. A caller-owned matcher
  // spans several runs, so its owner flushes it instead.
  flush: () => ReleasedContent
}

function createStopGate(requestId: string, stop: StopSequenceOptions | undefined): StopGate {
  const owned = stop?.matcher === undefined
  const matcher =
    stop?.matcher ??
    (stop && stop.sequences.length > 0 ? createStopMatcher(stop.sequences) : undefined)
  let matched = false
  return {
    get matched() {
      return matched
    },
    push(chunk, logprobs = []) {
      if (!matcher) return { text: chunk, logprobs }
      const out = matcher.push(chunk, logprobs)
      if (out.matched) {
        matched = true
        const cancelFn = stop?.cancelFn ?? cancel
        cancelFn({ requestId }).catch(() => {})
      }
      return out
    },
    flush() {
      return matcher && owned ? matcher.flush() : { text: '', logprobs: [] }
    }
  }
}

// Adds the tail a shared matcher released after the last run. SDK token
// counts already include it; the text-based fallback has to count it here.
export function appendHeldTail<T extends DrainedCompletion>(drained: T, tail: string): T {
  if (!tail) return drained
  // Counted on the joined text: the tail can finish a word the run already counted.
  const extra = hasTokenStats(drained.stats)
    ? 0
    : completionTokensFromStats(drained.text + tail, undefined) -
      completionTokensFromStats(drained.text, undefined)
  return {
    ...drained,
    text: drained.text + tail,
    completionTokens: drained.completionTokens + extra
  }
}

function isCount(n: number | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

function hasTokenStats(stats: CompletionStats | undefined): boolean {
  return isCount(stats?.emittedTokens) || isCount(stats?.generatedTokens)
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
  if (isCount(stats?.emittedTokens)) return stats.emittedTokens
  if (isCount(stats?.generatedTokens)) return stats.generatedTokens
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

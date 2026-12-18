import {
  CONVERSATION_MAX_TOOL_RESULT_BYTES,
  utf8ByteLength,
  type ConversationConfig,
  type ConversationDevices,
  type ConversationTool,
  type RPCOptions
} from '@qvac/inference/surface'
import { invokePlugin, invokePluginStream } from '@/client/api/invoke-plugin'
import { cancel } from '@/client/api/cancel'
import { ConversationAlreadyIteratedError } from '@/utils/errors-client'
import { InferenceCancelledError } from '@/utils/errors-server'

/** Model type to pass to `loadModel` for a conversation. */
export type ConversationModelType = 'ggml-conversation'

/**
 * `modelConfig` of a conversation model. `modelSrc` is the language model;
 * this config names the speech recognition, speech synthesis, speech
 * classifier and AmphionLive models and tunes the loop.
 */
export type ConversationModelConfig = ConversationConfig

export type ConversationState =
  | 'loading'
  | 'warming'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'answering'
  | 'speaking'
  | 'idle'
  | 'stopped'
  | 'error'

/**
 * Events of a live conversation, as Fabric's conversation engine emits them
 * with their type and field names in camelCase (the engine's `turn_end` and
 * `duration_ms` are `turnEnd` and `durationMs`), plus `toolResult` after the
 * SDK answers a `toolCall`. Turn numbers start at 1; session-wide events use
 * 0. Treat unknown event types as informational: the engine may add types and
 * fields.
 */
export type ConversationEvent =
  | {
      type: 'state'
      state: ConversationState
      message?: string
      turn?: number
      microphoneActive?: boolean
    }
  | { type: 'transcript' | 'transcriptPartial'; text: string; turn: number }
  | { type: 'assistantText'; text: string; turn: number }
  | {
      type: 'assistantProgress' | 'assistantHeard'
      turn: number
      spokenChars: number
      speakingChars: number
    }
  | {
      type: 'turnEnd'
      turn: number
      durationMs?: number
      historyMessages?: number
      cancelled?: boolean
      interrupted?: boolean
      outputLimited?: boolean
      speechFailed?: boolean
      speechError?: string
    }
  | { type: 'turnTiming'; turn: number; [timing: string]: number | string }
  | { type: 'notice'; message: string; actionable?: boolean }
  | { type: 'inputLevel'; level: number }
  | { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
  | {
      type: 'toolResult'
      id: string
      name: string
      result: string
      /** False when the call was no longer waiting, for example after an interruption. */
      accepted: boolean
    }

export interface ConversationToolCall {
  id: string
  name: string
}

/**
 * A tool the model can call during the conversation. The model keeps
 * speaking its preamble while `handler` runs.
 */
export interface ConversationToolDefinition<
  TArgs extends Record<string, unknown> = Record<string, unknown>
> extends ConversationTool {
  /**
   * Runs the tool. Return a string, or a value the SDK sends as JSON. A
   * thrown error reaches the model as `{"error": message}`, and so does a
   * result over 24 KiB of UTF-8. A handler still running when the
   * conversation ends is abandoned: its result is discarded.
   */
  handler: (args: TArgs, call: ConversationToolCall) => unknown
}

export interface StartConversationParams {
  /** A model loaded with `modelType: 'ggml-conversation'`. */
  modelId: string
  // A handler's own argument type is checked at the call site that defines it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools?: ConversationToolDefinition<any>[]
  /** Microphone index from `listConversationDevices`. Defaults to the system device. */
  captureDevice?: number
  /** Speaker index from `listConversationDevices`. Defaults to the system device. */
  playbackDevice?: number
  /** Emit `inputLevel` events about every 50 ms. */
  emitInputLevel?: boolean
  /** Record accepted user turns to this WAV file. */
  captureOutputPath?: string
  /** Record the audio sent to playback to this WAV file. */
  replyOutputPath?: string
  /**
   * Receives each event as it arrives. With a callback, the async iterator
   * only buffers events from when it is first requested, so a callback-only
   * consumer retains nothing. A callback that throws ends the conversation:
   * the SDK stops it, and `done` and the iterator reject with that error.
   */
  onEvent?: (event: ConversationEvent) => void
}

/**
 * A running conversation. Its events reach `onEvent` and one async iterator:
 * asking for a second one throws `ConversationAlreadyIteratedError`. The
 * iterator buffers at most `CONVERSATION_EVENT_BUFFER_LIMIT` unread events: a
 * newer `inputLevel` replaces an unread one, and when the buffer is full the
 * oldest events are dropped and a `notice` reports how many. Leaving the
 * `for await` loop stops the buffering.
 */
export interface Conversation extends AsyncIterable<ConversationEvent> {
  /** Id of the streaming request; `cancel({ requestId })` also ends the session. */
  readonly requestId: string
  /** Settles when the session ends: rejects when it fails. */
  readonly done: Promise<void>
  /**
   * Stops listening and speaking. The event stream ends after the final
   * events, and `done` resolves. A stop sent before the engine has opened
   * the session cancels the conversation's request instead, so the session
   * never opens. It only acts on this conversation, never on a later one on
   * the same model.
   */
  stop(): Promise<void>
}

const CONVERSATION_HANDLER = 'conversation'

/** Unread events the iterator of a conversation keeps at most. */
export const CONVERSATION_EVENT_BUFFER_LIMIT = 1024

function toolResultText(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value ?? null)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The text sent for a tool result: the handler's, or a short error when it is
 * over the native limit, so the waiting call is always answered.
 */
export function boundedToolResult(result: string): string {
  const bytes = utf8ByteLength(result)
  if (bytes <= CONVERSATION_MAX_TOOL_RESULT_BYTES) return result
  return JSON.stringify({
    error: `The tool result is ${bytes} bytes of UTF-8; the limit is ${CONVERSATION_MAX_TOOL_RESULT_BYTES}.`
  })
}

function parseArguments(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * The single-consumer buffer between the event stream and the iterator. It
 * holds events only while it is open, at most `limit` of them: an unread
 * `inputLevel` is replaced by a newer one, and when full the oldest event is
 * dropped. The iterator then receives a `notice` with the count first.
 */
export class ConversationEventBuffer {
  private readonly events: ConversationEvent[] = []
  private readonly limit: number
  private waiter: (() => void) | undefined
  private buffering: boolean
  private dropped = 0
  private ended = false
  private failure: { error: unknown } | undefined

  constructor(options: { limit?: number; open?: boolean } = {}) {
    this.limit = options.limit ?? CONVERSATION_EVENT_BUFFER_LIMIT
    this.buffering = options.open ?? true
  }

  /** Unread events held for the iterator. */
  get size(): number {
    return this.events.length
  }

  push(event: ConversationEvent) {
    if (!this.buffering || this.ended) return
    if (event.type === 'inputLevel' && this.events.at(-1)?.type === 'inputLevel') {
      this.events[this.events.length - 1] = event
      return
    }
    if (this.events.length >= this.limit) {
      this.events.shift()
      this.dropped++
    }
    this.events.push(event)
    this.wake()
  }

  end(failure?: { error: unknown }) {
    this.ended = true
    this.failure = failure
    this.wake()
  }

  /** Starts buffering for an iterator, when it was off. */
  open() {
    this.buffering = true
  }

  /** Iterates the buffered events. */
  async *drain(): AsyncGenerator<ConversationEvent> {
    try {
      for (;;) {
        if (this.dropped > 0) {
          const dropped = this.dropped
          this.dropped = 0
          yield {
            type: 'notice',
            message: `${dropped} conversation events were dropped because the iterator fell behind.`
          }
          continue
        }
        const event = this.events.shift()
        if (event) {
          yield event
          continue
        }
        if (this.ended) {
          if (this.failure) throw this.failure.error
          return
        }
        await new Promise<void>((resolve) => {
          this.waiter = resolve
        })
      }
    } finally {
      // An iterator that is left early retains nothing more.
      this.buffering = false
      this.events.length = 0
      this.dropped = 0
    }
  }

  private wake() {
    const waiter = this.waiter
    this.waiter = undefined
    waiter?.()
  }
}

/**
 * Starts a live voice conversation on a conversation model: Fabric listens
 * to the microphone, transcribes each turn, generates a reply, and speaks it
 * while listening for interruptions. Registered tools run on this side; the
 * SDK answers each `toolCall` with the handler's result.
 *
 * The session runs until `stop()`, a cancel of `requestId`, or an error. Read
 * its events with `for await`, the `onEvent` callback, or both.
 *
 * @param params - Model, tools, audio devices and recordings.
 * @param rpcOptions - Optional RPC options.
 * @returns The running conversation.
 */
export function startConversation(
  params: StartConversationParams,
  rpcOptions?: RPCOptions
): Conversation {
  return createConversation(params, rpcOptions)
}

/** The calls a conversation makes; replaced in tests. */
export interface ConversationTransport {
  invokePlugin: typeof invokePlugin
  invokePluginStream: typeof invokePluginStream
  cancel: typeof cancel
}

export function createConversation(
  params: StartConversationParams,
  rpcOptions?: RPCOptions,
  transport: ConversationTransport = { invokePlugin, invokePluginStream, cancel }
): Conversation {
  const { modelId, tools = [], onEvent, ...devices } = params
  const handlers = new Map(tools.map((tool) => [tool.name, tool.handler]))
  // Without a callback the iterator is the only reader, so it buffers from
  // the start; with one, only once the iterator is requested.
  const buffer = new ConversationEventBuffer({ open: onEvent === undefined })
  let ended = false
  let stopRequested = false
  // Set by the stream's first event: the native session is open, so the
  // stream is the running request that `conversationStop` acts on.
  let opened = false
  let iterated = false
  let callbackFailure: { error: unknown } | undefined

  const stream = transport.invokePluginStream<Record<string, unknown>>(
    {
      modelId,
      handler: CONVERSATION_HANDLER,
      params: {
        modelId,
        ...devices,
        ...(tools.length > 0 && {
          tools: tools.map(({ handler: _handler, ...tool }) => tool)
        })
      }
    },
    rpcOptions
  )

  const requestId = stream.requestId

  const stop = async () => {
    if (ended) return
    stopRequested = true
    // Before the session opens, the stream may still wait for a place of the
    // caller's session, and a `conversationStop` would then need a place of
    // its own: it would wait behind the conversation or be refused. A cancel
    // needs none. It drops a queued stream and keeps an opening one from
    // starting its session, and the stream then ends.
    if (!opened) {
      await transport.cancel({ requestId }, rpcOptions)
      return
    }
    let stopped = false
    try {
      const reply = await transport.invokePlugin<{ stopped: boolean }>(
        { modelId, handler: 'conversationStop', params: { modelId, requestId } },
        rpcOptions
      )
      stopped = reply.stopped
    } catch {
      // Refused or lost: the cancel below still ends the conversation.
    }
    if (!stopped && !ended) await transport.cancel({ requestId }, rpcOptions)
  }

  // Every event takes this path, so a throwing callback is handled the same
  // way for all of them: the first failure stops the session and becomes
  // the conversation's error. Nothing is published after the stream ends.
  const publish = (event: ConversationEvent) => {
    if (ended) return
    buffer.push(event)
    if (!onEvent) return
    try {
      onEvent(event)
    } catch (error) {
      if (callbackFailure) return
      callbackFailure = { error }
      stop().catch(() => {
        // The session already ended; the stream reports the rest.
      })
    }
  }

  // Never rejects: handler, size and transport failures all become a result,
  // and a handler that outlives the session is abandoned. A call that arrives
  // once the conversation is ending, because it ended, the caller stopped it
  // or a callback threw (on this very call too), runs no handler: a tool must
  // not act for a conversation that is being stopped.
  const answer = async (call: ConversationToolCall, args: Record<string, unknown>) => {
    if (ended || stopRequested || callbackFailure) return
    const handler = handlers.get(call.name)
    let result: string
    try {
      if (!handler) throw new Error(`No handler is registered for tool ${call.name}`)
      result = boundedToolResult(toolResultText(await handler(args, call)))
    } catch (error) {
      result = boundedToolResult(JSON.stringify({ error: errorMessage(error) }))
    }
    if (ended) return
    let accepted = false
    try {
      const reply = await transport.invokePlugin<{ accepted: boolean }>(
        {
          modelId,
          handler: 'conversationToolResult',
          params: { modelId, requestId, id: call.id, result }
        },
        rpcOptions
      )
      accepted = reply.accepted
    } catch {
      // The session ended while the tool ran; the call is no longer waiting.
    }
    publish({ type: 'toolResult', id: call.id, name: call.name, result, accepted })
  }

  const pump = async () => {
    let failure: { error: unknown } | undefined
    try {
      for await (const raw of stream) {
        opened = true
        if (raw['type'] === 'toolCall') {
          const call = { id: String(raw['id']), name: String(raw['name']) }
          const args = parseArguments(raw['arguments'])
          publish({ type: 'toolCall', ...call, arguments: args })
          void answer(call, args)
          continue
        }
        publish(raw as ConversationEvent)
      }
    } catch (error) {
      // A stop that had to cancel the request ends the stream as cancelled;
      // the caller asked for that end, so it is a clean one.
      if (!(stopRequested && isOwnCancellation(error, requestId))) failure = { error }
    } finally {
      ended = true
    }
    const error = callbackFailure ?? failure
    if (error) throw error.error
  }

  const done = pump().then(
    () => buffer.end(),
    (error: unknown) => {
      buffer.end({ error })
      throw error
    }
  )
  // `done` is also observed through the iterator; keep an unobserved
  // rejection from surfacing twice.
  done.catch(() => {})

  return {
    requestId,
    done,
    stop,
    [Symbol.asyncIterator]: () => {
      if (iterated) throw new ConversationAlreadyIteratedError()
      iterated = true
      buffer.open()
      return buffer.drain()
    }
  }
}

function isOwnCancellation(error: unknown, requestId: string): boolean {
  return error instanceof InferenceCancelledError && error.requestId === requestId
}

/**
 * Lists the microphones and speakers a conversation can use.
 *
 * @param params - The conversation model.
 * @param rpcOptions - Optional RPC options.
 * @returns Capture and playback devices with their indices.
 */
export function listConversationDevices(
  params: { modelId: string },
  rpcOptions?: RPCOptions
): Promise<ConversationDevices> {
  return invokePlugin<ConversationDevices>(
    {
      modelId: params.modelId,
      handler: 'conversationDevices',
      params: { modelId: params.modelId }
    },
    rpcOptions
  )
}

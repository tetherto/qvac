import type {
  ConversationConfig,
  ConversationDevices,
  ConversationTool,
  RPCOptions
} from '@qvac/inference/surface'
import { invokePlugin, invokePluginStream } from '@/client/api/invoke-plugin'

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
 * Events of a live conversation, as Fabric's conversation engine emits them,
 * plus `tool_result` after the SDK answers a `tool_call`. Turn numbers start
 * at 1; session-wide events use 0. Treat unknown event types as
 * informational: the engine may add types and fields.
 */
export type ConversationEvent =
  | {
      type: 'state'
      state: ConversationState
      message?: string
      turn?: number
      microphone_active?: boolean
    }
  | { type: 'transcript' | 'transcript_partial'; text: string; turn: number }
  | { type: 'assistant_text'; text: string; turn: number }
  | {
      type: 'assistant_progress' | 'assistant_heard'
      turn: number
      spoken_chars: number
      speaking_chars: number
    }
  | {
      type: 'turn_end'
      turn: number
      duration_ms?: number
      history_messages?: number
      cancelled?: boolean
      interrupted?: boolean
      output_limited?: boolean
      speech_failed?: boolean
      speech_error?: string
    }
  | { type: 'turn_timing'; turn: number; [timing: string]: number | string }
  | { type: 'notice'; message: string; actionable?: boolean }
  | { type: 'input_level'; level: number }
  | { type: 'tool_call'; id: string; name: string; arguments: Record<string, unknown> }
  | {
      type: 'tool_result'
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
   * thrown error reaches the model as `{"error": message}`.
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
  /** Emit `input_level` events about every 50 ms. */
  emitInputLevel?: boolean
  /** Record accepted user turns to this WAV file. */
  captureOutputPath?: string
  /** Record the audio sent to playback to this WAV file. */
  replyOutputPath?: string
  /** Receives each event as it arrives, in addition to the async iterator. */
  onEvent?: (event: ConversationEvent) => void
}

export interface Conversation extends AsyncIterable<ConversationEvent> {
  /** Id of the streaming request; `cancel({ requestId })` also ends the session. */
  readonly requestId: string
  /** Settles when the session ends: rejects when it fails. */
  readonly done: Promise<void>
  /** Stops listening and speaking. The event stream ends after the final events. */
  stop(): Promise<void>
}

const CONVERSATION_HANDLER = 'conversation'

function toolResultText(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value ?? null)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

/** A single-consumer queue that ends once and never drops events. */
class EventQueue {
  private readonly events: ConversationEvent[] = []
  private waiter: (() => void) | undefined
  private ended = false
  private failure: { error: unknown } | undefined

  push(event: ConversationEvent) {
    this.events.push(event)
    this.wake()
  }

  end(failure?: { error: unknown }) {
    this.ended = true
    this.failure = failure
    this.wake()
  }

  async *drain(): AsyncGenerator<ConversationEvent> {
    for (;;) {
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
 * SDK answers each `tool_call` with the handler's result.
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

/** The plugin calls a conversation makes; replaced in tests. */
export interface ConversationTransport {
  invokePlugin: typeof invokePlugin
  invokePluginStream: typeof invokePluginStream
}

export function createConversation(
  params: StartConversationParams,
  rpcOptions?: RPCOptions,
  transport: ConversationTransport = { invokePlugin, invokePluginStream }
): Conversation {
  const { modelId, tools = [], onEvent, ...devices } = params
  const handlers = new Map(tools.map((tool) => [tool.name, tool.handler]))
  const queue = new EventQueue()
  const pendingTools = new Set<Promise<void>>()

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

  const publish = (event: ConversationEvent) => {
    queue.push(event)
    onEvent?.(event)
  }

  const answer = async (call: ConversationToolCall, args: Record<string, unknown>) => {
    const handler = handlers.get(call.name)
    let result: string
    try {
      if (!handler) throw new Error(`No handler is registered for tool ${call.name}`)
      result = toolResultText(await handler(args, call))
    } catch (error) {
      result = JSON.stringify({ error: errorMessage(error) })
    }
    let accepted = false
    try {
      const reply = await transport.invokePlugin<{ accepted: boolean }>(
        { modelId, handler: 'conversationToolResult', params: { modelId, id: call.id, result } },
        rpcOptions
      )
      accepted = reply.accepted
    } catch {
      // The session ended while the tool ran; the call is no longer waiting.
    }
    publish({ type: 'tool_result', id: call.id, name: call.name, result, accepted })
  }

  const pump = async () => {
    for await (const raw of stream) {
      if (raw['type'] === 'tool_call') {
        const call = { id: String(raw['id']), name: String(raw['name']) }
        const args = parseArguments(raw['arguments'])
        publish({ type: 'tool_call', ...call, arguments: args })
        const pending = answer(call, args).finally(() => pendingTools.delete(pending))
        pendingTools.add(pending)
        continue
      }
      publish(raw as ConversationEvent)
    }
    await Promise.all(pendingTools)
  }

  const done = pump().then(
    () => queue.end(),
    (error: unknown) => {
      queue.end({ error })
      throw error
    }
  )
  // `done` is also observed through the iterator; keep an unobserved
  // rejection from surfacing twice.
  done.catch(() => {})

  return {
    requestId: stream.requestId,
    done,
    async stop() {
      await transport.invokePlugin(
        { modelId, handler: 'conversationStop', params: { modelId } },
        rpcOptions
      )
    },
    [Symbol.asyncIterator]: () => queue.drain()
  }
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

import {
  ConversationFailedError,
  ModelLoadFailedError,
  RequestRejectedByPolicyError
} from '@/errors/index'
import type { PluginModel } from '@/schemas/plugin'
import type { AbortSignalLike } from '@/schemas/abort-signal'
import {
  conversationDevicesResponseSchema,
  conversationToolParameters,
  type ConversationDevices,
  type ConversationEventPayload,
  type ConversationRequest,
  type ConversationTool
} from '@/schemas/conversation'
import {
  loadConversationBinding,
  type ConversationBinding,
  type ConversationBindingLoader,
  type LiveConversationHandle
} from './binding'

export const CONVERSATION_POLL_INTERVAL_MS = 25

/**
 * How long a stopped session may take to finish before its request is
 * released anyway. Stopping only signals the native session: it frees its
 * one-per-process slot when its worker ends, which the poll reports as `done`.
 */
export const CONVERSATION_DRAIN_TIMEOUT_MS = 30_000

export interface ConversationModelFiles {
  llmModelPath: string
  asrModelPath: string
  ttsModelPath: string
  speechVadModelPath?: string | undefined
  amphionLiveEncoderModelPath?: string | undefined
  amphionLiveYieldModelPath?: string | undefined
}

function definedEntries(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

function nativeTool(tool: ConversationTool): Record<string, unknown> {
  return definedEntries({
    name: tool.name,
    description: tool.description,
    parameters: conversationToolParameters(tool),
    readOnly: tool.readOnly
  })
}

/** `snake_case` to `camelCase`: `spoken_chars` becomes `spokenChars`. */
function camelCase(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_match, next: string) => next.toUpperCase())
}

/**
 * An engine event as the plugin publishes it: its type and field names in
 * camelCase, so `turn_end` with `duration_ms` becomes `turnEnd` with
 * `durationMs`. Values are kept, so a tool call's `arguments` text keeps the
 * model's own names.
 */
function publicEvent(event: Record<string, unknown>): ConversationEventPayload {
  const published: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(event)) published[camelCase(key)] = value
  return { ...published, type: camelCase(event['type'] as string) }
}

function parseEvent(line: string): ConversationEventPayload {
  try {
    const event: unknown = JSON.parse(line)
    if (
      typeof event === 'object' &&
      event !== null &&
      !Array.isArray(event) &&
      typeof (event as { type?: unknown }).type === 'string'
    ) {
      return publicEvent(event as Record<string, unknown>)
    }
  } catch {
    // Reported below as a notice; one malformed line should not end the session.
  }
  return { type: 'notice', message: 'The conversation engine sent an unreadable event.' }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Polls a stopped session until its worker has ended, dropping its final
 * events: the stream that would read them has already closed. Gives up after
 * `timeoutMs` or when polling fails.
 */
async function drainStopped(
  binding: ConversationBinding,
  session: LiveConversationHandle,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let done: boolean
    try {
      done = binding.pollLiveConversation(session).done
    } catch {
      return
    }
    if (done || Date.now() >= deadline) return
    await delay(CONVERSATION_POLL_INTERVAL_MS)
  }
}

/** The `message` of a `state: error` event, the engine's terminal failure. */
function failureOf(event: ConversationEventPayload): string | undefined {
  if (event.type !== 'state' || event['state'] !== 'error') return undefined
  const message = event['message']
  return typeof message === 'string' && message !== '' ? message : 'The conversation failed.'
}

/** The stream that owns a session: replies and stops must come from it. */
export interface ConversationOwner {
  /** The conversation stream's `requestId`. */
  requestId: string
  /** The caller's session; undefined for the runtime owner. */
  sessionId?: string | undefined
}

/** Identifies the stream that owns a session; replies and stops must name it. */
export interface ConversationRunOptions {
  signal?: AbortSignalLike | undefined
  /** The conversation stream's `requestId`. */
  requestId?: string | undefined
  /** The caller's session; undefined for the runtime owner. */
  sessionId?: string | undefined
  /** The model the stream runs on, for errors. */
  modelId?: string | undefined
}

let anonymousRuns = 0

/**
 * A loaded conversation: model files and settings for Fabric's live
 * ASR → LLM → TTS session. The native session loads the three models when
 * it opens, and one session runs per process.
 */
export class ConversationModel implements PluginModel {
  private readonly files: ConversationModelFiles
  private readonly settings: Record<string, unknown>
  private readonly loader: ConversationBindingLoader
  private binding: ConversationBinding | undefined
  private session: LiveConversationHandle | undefined
  /** The stream that opened `session`. */
  private owner: { requestId: string; sessionId: string | undefined } | undefined
  /** Settles once the running session's native worker has ended. */
  private ended: Promise<void> = Promise.resolve()
  private readonly drainTimeoutMs: number

  constructor(
    files: ConversationModelFiles,
    settings: Record<string, unknown>,
    loader: ConversationBindingLoader = loadConversationBinding,
    drainTimeoutMs = CONVERSATION_DRAIN_TIMEOUT_MS
  ) {
    this.files = files
    this.settings = settings
    this.loader = loader
    this.drainTimeoutMs = drainTimeoutMs
  }

  async load(): Promise<void> {
    this.binding ??= await this.loader()
  }

  /** Stops the running session and waits until its native worker has ended. */
  async unload(): Promise<void> {
    this.stop()
    await this.ended
  }

  get running(): boolean {
    return this.session !== undefined
  }

  /**
   * Opens a live microphone session and yields its events until it stops.
   * Aborting the signal stops the session. Tool replies and stops reach the
   * session only when they name its stream's `requestId` from the same
   * session, so a late reply or stop from an earlier conversation cannot act
   * on the next one. When the engine reports `state: error`, the final events
   * are yielded and the run then throws `ConversationFailedError` with the
   * engine's message. When the stream closes early (an abort, or the reader
   * stops), the run stops the session and waits until its native worker has
   * ended, so the request is released only after the session's models are.
   */
  async *run(
    request: ConversationRequest,
    options: ConversationRunOptions = {}
  ): AsyncGenerator<ConversationEventPayload> {
    const { signal } = options
    const binding = this.requireBinding()
    const requestId = options.requestId ?? `conversation-run-${++anonymousRuns}`
    if (this.session) {
      throw new RequestRejectedByPolicyError(
        requestId,
        'plugin',
        options.modelId ?? '-',
        'a conversation is already running on this model; stop it first'
      )
    }
    const tools = request.tools ?? []
    if (signal?.aborted) return

    const session = binding.openLiveConversation(
      definedEntries({
        ...this.settings,
        ...this.files,
        tools: tools.length > 0 ? tools.map(nativeTool) : undefined,
        captureDevice: request.captureDevice,
        playbackDevice: request.playbackDevice,
        emitInputLevel: request.emitInputLevel,
        captureOutputPath: request.captureOutputPath,
        replyOutputPath: request.replyOutputPath
      })
    )
    this.session = session
    this.owner = { requestId, sessionId: options.sessionId }
    let markEnded!: () => void
    this.ended = new Promise((resolve) => {
      markEnded = resolve
    })
    const stop = () => binding.stopLiveConversation(session)
    signal?.addEventListener('abort', stop, { once: true })
    let failure: string | undefined
    let ended = false
    try {
      for (;;) {
        const { events, done } = binding.pollLiveConversation(session)
        for (const line of events) {
          const event = parseEvent(line)
          failure ??= failureOf(event)
          yield event
        }
        if (done) {
          ended = true
          break
        }
        await delay(CONVERSATION_POLL_INTERVAL_MS)
      }
    } finally {
      signal?.removeEventListener('abort', stop)
      binding.stopLiveConversation(session)
      try {
        if (!ended) await drainStopped(binding, session, this.drainTimeoutMs)
      } finally {
        if (this.session === session) {
          this.session = undefined
          this.owner = undefined
        }
        markEnded()
      }
    }
    if (failure !== undefined) throw new ConversationFailedError(failure)
  }

  /**
   * Answers a `toolCall` event of the conversation `owner` names. False when
   * that conversation is not the running one or the call is no longer
   * waiting.
   */
  respondToTool(owner: ConversationOwner, id: string, result: string): boolean {
    const binding = this.requireBinding()
    if (!this.session || !this.ownedBy(owner)) return false
    return binding.respondLiveConversationTool(this.session, id, result)
  }

  /**
   * Stops the running session; its event stream ends after the final events.
   * With `owner`, only when that conversation is the running one.
   */
  stop(owner?: ConversationOwner): boolean {
    const session = this.session
    if (!session || !this.binding) return false
    if (owner !== undefined && !this.ownedBy(owner)) return false
    this.binding.stopLiveConversation(session)
    return true
  }

  devices(): ConversationDevices {
    const output = this.requireBinding().listLiveConversationDevices()
    const event: unknown = JSON.parse(output.trim().split('\n')[0] ?? '')
    return conversationDevicesResponseSchema.parse(event)
  }

  private ownedBy(owner: ConversationOwner): boolean {
    return (
      this.owner !== undefined &&
      this.owner.requestId === owner.requestId &&
      this.owner.sessionId === owner.sessionId
    )
  }

  private requireBinding(): ConversationBinding {
    if (!this.binding) throw new ModelLoadFailedError('The conversation model is not loaded')
    return this.binding
  }
}

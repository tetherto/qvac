import { ModelLoadFailedError } from '@/errors/index'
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

function parseEvent(line: string): ConversationEventPayload {
  try {
    const event: unknown = JSON.parse(line)
    if (
      typeof event === 'object' &&
      event !== null &&
      typeof (event as { type?: unknown }).type === 'string'
    ) {
      return event as ConversationEventPayload
    }
  } catch {
    // Reported below as a notice; one malformed line should not end the session.
  }
  return { type: 'notice', message: 'The conversation engine sent an unreadable event.' }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The `message` of a `state: error` event, the engine's terminal failure. */
function failureOf(event: ConversationEventPayload): string | undefined {
  if (event.type !== 'state' || event['state'] !== 'error') return undefined
  const message = event['message']
  return typeof message === 'string' && message !== '' ? message : 'The conversation failed.'
}

/** Identifies the stream that owns a session; replies and stops must name it. */
export interface ConversationRunOptions {
  signal?: AbortSignalLike | undefined
  /** The conversation stream's `requestId`. */
  requestId?: string | undefined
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
  /** The `requestId` of the stream that opened `session`. */
  private owner: string | undefined

  constructor(
    files: ConversationModelFiles,
    settings: Record<string, unknown>,
    loader: ConversationBindingLoader = loadConversationBinding
  ) {
    this.files = files
    this.settings = settings
    this.loader = loader
  }

  async load(): Promise<void> {
    this.binding ??= await this.loader()
  }

  unload(): void {
    this.stop()
  }

  get running(): boolean {
    return this.session !== undefined
  }

  /**
   * Opens a live microphone session and yields its events until it stops.
   * Aborting the signal stops the session. Tool replies and stops reach the
   * session only when they name `requestId`, so a late reply or stop from an
   * earlier conversation cannot act on the next one. When the engine reports
   * `state: error`, the final events are yielded and the run then throws
   * with the engine's message.
   */
  async *run(
    request: ConversationRequest,
    options: ConversationRunOptions = {}
  ): AsyncGenerator<ConversationEventPayload> {
    const { signal } = options
    const binding = this.requireBinding()
    if (this.session) {
      throw new Error('A conversation is already running on this model. Stop it first.')
    }
    const tools = request.tools ?? []
    if (tools.length > 0 && typeof binding.respondLiveConversationTool !== 'function') {
      throw new Error(
        'This @qvac/asr-ggml build cannot run conversation tools. Update @qvac/asr-ggml.'
      )
    }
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
    this.owner = options.requestId ?? `conversation-run-${++anonymousRuns}`
    const stop = () => binding.stopLiveConversation(session)
    signal?.addEventListener('abort', stop, { once: true })
    let failure: string | undefined
    try {
      for (;;) {
        const { events, done } = binding.pollLiveConversation(session)
        for (const line of events) {
          const event = parseEvent(line)
          failure ??= failureOf(event)
          yield event
        }
        if (done) break
        await delay(CONVERSATION_POLL_INTERVAL_MS)
      }
    } finally {
      signal?.removeEventListener('abort', stop)
      binding.stopLiveConversation(session)
      if (this.session === session) {
        this.session = undefined
        this.owner = undefined
      }
    }
    if (failure !== undefined) throw new Error(failure)
  }

  /**
   * Answers a `tool_call` event of the conversation that `requestId` names.
   * False when that conversation is not the running one or the call is no
   * longer waiting.
   */
  respondToTool(requestId: string, id: string, result: string): boolean {
    const binding = this.requireBinding()
    if (!this.session || this.owner !== requestId) return false
    if (typeof binding.respondLiveConversationTool !== 'function') return false
    return binding.respondLiveConversationTool(this.session, id, result)
  }

  /**
   * Stops the running session; its event stream ends after the final events.
   * With `requestId`, only when that conversation is the running one.
   */
  stop(requestId?: string): boolean {
    const session = this.session
    if (!session || !this.binding) return false
    if (requestId !== undefined && this.owner !== requestId) return false
    this.binding.stopLiveConversation(session)
    return true
  }

  devices(): ConversationDevices {
    const output = this.requireBinding().listLiveConversationDevices()
    const event: unknown = JSON.parse(output.trim().split('\n')[0] ?? '')
    return conversationDevicesResponseSchema.parse(event)
  }

  private requireBinding(): ConversationBinding {
    if (!this.binding) throw new ModelLoadFailedError('The conversation model is not loaded')
    return this.binding
  }
}

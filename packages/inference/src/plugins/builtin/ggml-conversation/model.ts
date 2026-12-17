import { ModelLoadFailedError } from '@/errors/index'
import type { PluginModel } from '@/schemas/plugin'
import type { AbortSignalLike } from '@/schemas/abort-signal'
import {
  conversationDevicesResponseSchema,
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

const NO_ARGUMENTS_SCHEMA = { type: 'object', properties: {} }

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
    parameters: JSON.stringify(tool.parameters ?? NO_ARGUMENTS_SCHEMA),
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
   * Aborting the signal stops the session.
   */
  async *run(
    request: ConversationRequest,
    signal?: AbortSignalLike
  ): AsyncGenerator<ConversationEventPayload> {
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
    const stop = () => binding.stopLiveConversation(session)
    signal?.addEventListener('abort', stop, { once: true })
    try {
      for (;;) {
        const { events, done } = binding.pollLiveConversation(session)
        for (const line of events) yield parseEvent(line)
        if (done) return
        await delay(CONVERSATION_POLL_INTERVAL_MS)
      }
    } finally {
      signal?.removeEventListener('abort', stop)
      binding.stopLiveConversation(session)
      if (this.session === session) this.session = undefined
    }
  }

  /** Answers a `tool_call` event. False when that call is no longer waiting. */
  respondToTool(id: string, result: string): boolean {
    const binding = this.requireBinding()
    if (!this.session || typeof binding.respondLiveConversationTool !== 'function') return false
    return binding.respondLiveConversationTool(this.session, id, result)
  }

  /** Stops the running session; its event stream ends after the final events. */
  stop(): boolean {
    const session = this.session
    if (!session || !this.binding) return false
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

import { ModelLoadFailedError } from '@/errors/index'

/** Opaque handle of one native live session. */
export type LiveConversationHandle = object

/**
 * The conversation verbs of an `@qvac/asr-ggml` binding built with
 * `ASR_BUILD_CONVERSATION=ON`.
 */
export interface ConversationBinding {
  openLiveConversation(options: Record<string, unknown>): LiveConversationHandle
  pollLiveConversation(session: LiveConversationHandle): { events: string[]; done: boolean }
  stopLiveConversation(session: LiveConversationHandle): void
  listLiveConversationDevices(): string
  respondLiveConversationTool(session: LiveConversationHandle, id: string, result: string): boolean
}

const REQUIRED_VERBS = [
  'openLiveConversation',
  'pollLiveConversation',
  'stopLiveConversation',
  'listLiveConversationDevices',
  'respondLiveConversationTool'
] as const

export function isConversationBinding(value: unknown): value is ConversationBinding {
  if (typeof value !== 'object' || value === null) return false
  const verbs = value as Record<string, unknown>
  return REQUIRED_VERBS.every((verb) => typeof verbs[verb] === 'function')
}

export type ConversationBindingLoader = () => Promise<ConversationBinding>

/**
 * Loads the host's asr-ggml binding and checks it carries the conversation
 * verbs. Builds without the conversation engine fail the load with a reason.
 */
export async function loadConversationBinding(): Promise<ConversationBinding> {
  let imported: unknown
  try {
    imported = await import('@qvac/asr-ggml/binding.js')
  } catch (error) {
    throw new ModelLoadFailedError('Could not load the @qvac/asr-ggml native binding', error)
  }
  const binding =
    typeof imported === 'object' && imported !== null && 'default' in imported
      ? (imported as { default: unknown }).default
      : imported
  if (!isConversationBinding(binding)) {
    throw new ModelLoadFailedError(
      'This @qvac/asr-ggml build has no conversation engine with tools. Use a desktop prebuild built with ASR_BUILD_CONVERSATION=ON, from @qvac/asr-ggml 0.19.0.'
    )
  }
  return binding
}

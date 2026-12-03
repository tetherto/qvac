import type { CompletionRun, ToolCall } from '@qvac/sdk'
import {
  drainCompletion as drainCompletionRun,
  type DrainedCompletion,
  type StopSequenceOptions
} from '@/serve/core/completion'

export type OpenAiFinishReason = 'stop' | 'length' | 'tool_calls'

export interface DrainedOpenAICompletion extends DrainedCompletion {
  /** `tool_calls` wins, then `length` on truncation, else `stop`. */
  finishReason: OpenAiFinishReason
}

function toOpenAiFinishReason(
  drained: Pick<DrainedCompletion, 'toolCalls' | 'stopReason'>
): OpenAiFinishReason {
  if (drained.toolCalls.length > 0) return 'tool_calls'
  return drained.stopReason === 'length' ? 'length' : 'stop'
}

export async function drainCompletion(
  result: CompletionRun,
  onToken?: (token: string) => void,
  onThinking?: (token: string) => void,
  onToolCall?: (call: ToolCall) => void,
  stop?: StopSequenceOptions
): Promise<DrainedOpenAICompletion> {
  const drained = await drainCompletionRun(result, onToken, onThinking, onToolCall, stop)
  return { ...drained, finishReason: toOpenAiFinishReason(drained) }
}

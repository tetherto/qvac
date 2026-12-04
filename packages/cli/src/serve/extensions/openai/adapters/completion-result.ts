import type { CompletionRun, ToolCall } from '@qvac/sdk'
import {
  drainCompletion as drainCompletionRun,
  type DrainedCompletion,
  type StopSequenceOptions
} from '@/serve/core/completion'

export type OpenAiFinishReason = 'stop' | 'length' | 'tool_calls'

export function stopOptions(
  sequences: string[] | undefined,
  cancelFn: StopSequenceOptions['cancelFn']
): StopSequenceOptions | undefined {
  if (!sequences) return undefined
  return cancelFn ? { sequences, cancelFn } : { sequences }
}

export interface DrainedOpenAICompletion extends DrainedCompletion {
  /** A matched request `stop` string wins, then `tool_calls`, then `length` on truncation, else `stop`. */
  finishReason: OpenAiFinishReason
}

function toOpenAiFinishReason(
  drained: Pick<DrainedCompletion, 'toolCalls' | 'stopReason' | 'stopStringMatched'>
): OpenAiFinishReason {
  if (drained.stopStringMatched) return 'stop'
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

import type { CompletionRun, ToolCall } from '@qvac/sdk'
import {
  drainCompletion as drainCompletionRun,
  type DrainedCompletion,
  type StopMatcher,
  type StopSequenceOptions,
  type TokenLogprobs
} from '@/serve/core/completion'

export type OpenAiFinishReason = 'stop' | 'length' | 'tool_calls'

export function stopOptions(
  sequences: string[] | undefined,
  cancelFn: StopSequenceOptions['cancelFn'],
  matcher?: StopMatcher
): StopSequenceOptions | undefined {
  if (!sequences) return undefined
  return { sequences, ...(cancelFn ? { cancelFn } : {}), ...(matcher ? { matcher } : {}) }
}

export interface DrainedOpenAICompletion extends DrainedCompletion {
  /** `tool_calls` wins, then `stop` on a matched request stop string, then `length` on truncation, else `stop`. */
  finishReason: OpenAiFinishReason
}

function toOpenAiFinishReason(
  drained: Pick<DrainedCompletion, 'toolCalls' | 'stopReason' | 'stopStringMatched'>
): OpenAiFinishReason {
  if (drained.toolCalls.length > 0) return 'tool_calls'
  if (drained.stopStringMatched) return 'stop'
  return drained.stopReason === 'length' ? 'length' : 'stop'
}

export async function drainCompletion(
  result: CompletionRun,
  onToken?: (token: string, logprobs: TokenLogprobs[]) => void,
  onThinking?: (token: string) => void,
  onToolCall?: (call: ToolCall) => void,
  stop?: StopSequenceOptions
): Promise<DrainedOpenAICompletion> {
  const drained = await drainCompletionRun(result, onToken, onThinking, onToolCall, stop)
  return { ...drained, finishReason: toOpenAiFinishReason(drained) }
}

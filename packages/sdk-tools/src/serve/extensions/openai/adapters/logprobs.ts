import type { TokenLogprobs } from '@/serve/core/completion'

interface OpenAITokenLogprob {
  token: string
  logprob: number
  bytes: number[]
}

export interface ChatLogprobs {
  content: Array<OpenAITokenLogprob & { top_logprobs: OpenAITokenLogprob[] }>
  refusal: null
}

export interface CompletionLogprobs {
  tokens: string[]
  token_logprobs: number[]
  top_logprobs: Array<Record<string, number>>
  text_offset: number[]
}

function openaiTokenLogprob(entry: { text: string; logprob: number }): OpenAITokenLogprob {
  return { token: entry.text, logprob: entry.logprob, bytes: [...Buffer.from(entry.text, 'utf8')] }
}

/** Chat Completions `choices[].logprobs`, with `top` alternatives per token. */
export function chatLogprobs(tokens: TokenLogprobs[], top: number): ChatLogprobs {
  return {
    content: tokens.map((token) => ({
      ...openaiTokenLogprob(token),
      top_logprobs: token.topLogprobs.slice(0, top).map(openaiTokenLogprob)
    })),
    refusal: null
  }
}

/**
 * Legacy Completions `choices[].logprobs`. As in OpenAI's, each `top_logprobs`
 * entry also holds the sampled token. `textOffset` is where the first token
 * starts in the completion text.
 */
export function completionLogprobs(
  tokens: TokenLogprobs[],
  top: number,
  textOffset = 0
): CompletionLogprobs {
  const offsets: number[] = []
  let offset = textOffset
  for (const token of tokens) {
    offsets.push(offset)
    offset += token.text.length
  }
  return {
    tokens: tokens.map((token) => token.text),
    token_logprobs: tokens.map((token) => token.logprob),
    top_logprobs: tokens.map((token) =>
      Object.fromEntries(
        [...token.topLogprobs.slice(0, top), token].map((entry) => [entry.text, entry.logprob])
      )
    ),
    text_offset: offsets
  }
}

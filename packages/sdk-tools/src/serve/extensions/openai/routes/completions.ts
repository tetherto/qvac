import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { completion, type CompletionStats } from '@qvac/sdk'
import { inputTokensFromStats } from '@/serve/core/completion'
import { buildUsage } from '@/serve/extensions/openai/adapters/chat-shapes'
import { HttpError } from '@/serve/lib/http-error'
import { initSSE, sendSSE, endSSE } from '@/serve/lib/sse'
import {
  drainCompletion,
  stopOptions,
  type OpenAiFinishReason
} from '@/serve/extensions/openai/adapters/completion-result'
import {
  completionLogprobs,
  type CompletionLogprobs
} from '@/serve/extensions/openai/adapters/logprobs'
import { requireModel } from '@/serve/core/plugins/require-model'
import { logUnsupported } from '@/serve/core/plugins/log-unsupported'
import { openaiState } from '@/serve/extensions/openai/state'
import {
  completionsBody,
  COMPLETIONS_UNSUPPORTED_PARAMS,
  legacyPromptToHistory,
  InvalidPromptError,
  toSdkCompletionsArgs
} from '@/serve/extensions/openai/schemas/completions'
import type { GenerationParams } from '@/serve/extensions/openai/schemas/common'

function randomId(): string {
  return Math.random().toString(36).slice(2, 12)
}

interface SharedParams {
  sdkModelId: string
  modelAlias: string
  generationParams: GenerationParams | undefined
  stopSequences: string[] | undefined
  logprobs: number | undefined
}

// As in chat completions, only infer cached input when the SDK reported prompt tokens.
function promptTokenCount(stats: CompletionStats | undefined): number {
  return stats?.promptTokens === undefined ? 0 : inputTokensFromStats(stats)
}

async function runBlockingSingle(
  req: FastifyRequest,
  reply: FastifyReply,
  p: SharedParams,
  prompt: string
): Promise<void> {
  const choice = await runOne(req, p, prompt, 0)
  req.server.qvac.logger.info(
    `  completions done tokens=${choice.tokenCount} finish=${choice.finishReason}`
  )
  reply.send({
    id: `cmpl-${randomId()}`,
    object: 'text_completion',
    created: Math.floor(Date.now() / 1000),
    model: p.modelAlias,
    choices: [choice.public],
    usage: buildUsage({ promptTokens: choice.promptTokens, completionTokens: choice.tokenCount })
  })
}

async function runBlockingMulti(
  req: FastifyRequest,
  reply: FastifyReply,
  p: SharedParams,
  prompts: string[]
): Promise<void> {
  const choices = []
  let promptTokens = 0
  let completionTokens = 0
  for (let i = 0; i < prompts.length; i++) {
    const r = await runOne(req, p, prompts[i]!, i)
    choices.push(r.public)
    promptTokens += r.promptTokens
    completionTokens += r.tokenCount
  }
  req.server.qvac.logger.info(
    `  completions done prompts=${prompts.length} tokens=${completionTokens}`
  )
  reply.send({
    id: `cmpl-${randomId()}`,
    object: 'text_completion',
    created: Math.floor(Date.now() / 1000),
    model: p.modelAlias,
    choices,
    usage: buildUsage({ promptTokens, completionTokens })
  })
}

async function runOne(
  req: FastifyRequest,
  p: SharedParams,
  prompt: string,
  index: number
): Promise<{
  public: {
    text: string
    index: number
    logprobs: CompletionLogprobs | null
    finish_reason: OpenAiFinishReason
  }
  promptTokens: number
  tokenCount: number
  finishReason: OpenAiFinishReason
}> {
  const completionFn = openaiState(req.server.qvac).completionOverride ?? completion
  const result = completionFn({
    modelId: p.sdkModelId,
    history: legacyPromptToHistory(prompt),
    // Non-streaming runs deliver their events only at the end, too late to stop on a match.
    stream: p.stopSequences !== undefined,
    ...(p.generationParams !== undefined ? { generationParams: p.generationParams } : {})
  })
  req.bindCancel(result.requestId)
  const { text, completionTokens, finishReason, logprobs, stats } = await drainCompletion(
    result,
    undefined,
    undefined,
    undefined,
    stopOptions(p.stopSequences, openaiState(req.server.qvac).cancelOverride)
  )
  return {
    public: {
      text,
      index,
      logprobs: p.logprobs === undefined ? null : completionLogprobs(logprobs, p.logprobs),
      finish_reason: finishReason
    },
    promptTokens: promptTokenCount(stats),
    tokenCount: completionTokens,
    finishReason
  }
}

async function runStreaming(
  req: FastifyRequest,
  reply: FastifyReply,
  p: SharedParams,
  prompt: string
): Promise<void> {
  const completionFn = openaiState(req.server.qvac).completionOverride ?? completion
  const result = completionFn({
    modelId: p.sdkModelId,
    history: legacyPromptToHistory(prompt),
    stream: true,
    ...(p.generationParams !== undefined ? { generationParams: p.generationParams } : {})
  })
  req.bindCancel(result.requestId)
  initSSE(reply)
  const raw = reply.raw
  const id = `cmpl-${randomId()}`
  const created = Math.floor(Date.now() / 1000)
  const chunk = (
    text: string,
    finishReason: string | null,
    extra?: Record<string, unknown>,
    logprobs: CompletionLogprobs | null = null
  ): Record<string, unknown> => ({
    id,
    object: 'text_completion',
    created,
    model: p.modelAlias,
    choices: [{ text, index: 0, logprobs, finish_reason: finishReason }],
    ...extra
  })

  let textOffset = 0
  const { completionTokens, finishReason, stats } = await drainCompletion(
    result,
    (token, logprobs) => {
      const tokenLogprobs =
        p.logprobs === undefined ? null : completionLogprobs(logprobs, p.logprobs, textOffset)
      textOffset += logprobs.reduce((length, entry) => length + entry.text.length, 0)
      sendSSE(raw, chunk(token, null, undefined, tokenLogprobs))
    },
    undefined,
    undefined,
    stopOptions(p.stopSequences, openaiState(req.server.qvac).cancelOverride)
  )

  req.server.qvac.logger.info(
    `  completions streaming done tokens=${completionTokens} finish=${finishReason}`
  )
  sendSSE(
    raw,
    chunk('', finishReason, {
      usage: buildUsage({ promptTokens: promptTokenCount(stats), completionTokens })
    })
  )
  endSSE(raw)
}

const descriptions = {
  completion: `
Legacy text completion. \`prompt\` accepts a single string or an array of strings;
token-id prompts (numeric arrays) are rejected with \`invalid_prompt\`.

**Multi-prompt + \`stream: true\`** is rejected with \`unsupported_streaming\` —
each prompt would need its own SSE stream which we don't support.

**Implementation note**: under the hood this routes through the same SDK
\`completion()\` capability as \`/v1/chat/completions\`, wrapping each prompt
as a single \`user\` turn. The SDK chat template still applies, so legacy
clients expecting raw completion semantics may see template-shaped output.

**\`stop\`**: a string or an array of up to 4 strings. Generation ends at the first
match, the match is cut from \`text\`, and \`finish_reason\` is \`stop\`. Matching
is case-sensitive and runs on the text the SDK returns, so a reasoning model's
\`<think>\` text can match when the SDK leaves it in that text. Reasoning the
SDK removes, such as GPT-OSS's, is not matched.

**Logprobs**: \`logprobs: n\` (0 to 5) returns \`choices[].logprobs\` with
\`tokens\`, \`token_logprobs\`, \`top_logprobs\` (the \`n\` most likely tokens
plus the sampled one) and \`text_offset\` (into the completion text), computed
from the raw logits before temperature or any other sampler.

**Ignored params** (warned, not rejected): \`logit_bias\`, \`n\` (>1),
\`user\`, \`best_of\`, \`echo\`, \`suffix\`.
`.trim()
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/v1/completions',
    {
      schema: {
        body: completionsBody,
        tags: ['Completions'],
        summary: 'Legacy text completion',
        description: descriptions.completion
      },
      config: { unsupportedParams: [...COMPLETIONS_UNSUPPORTED_PARAMS] },
      preHandler: [requireModel('chat'), logUnsupported]
    },
    async (req, reply) => {
      let sdk
      try {
        sdk = toSdkCompletionsArgs(req.body)
      } catch (err) {
        if (err instanceof InvalidPromptError) {
          throw new HttpError(400, 'invalid_prompt', err.message)
        }
        throw err
      }

      if (sdk.prompt.kind === 'multi' && sdk.stream) {
        throw new HttpError(
          400,
          'unsupported_streaming',
          'Multi-prompt input cannot be streamed. Send a single string prompt or set "stream" to false.'
        )
      }

      const shared: SharedParams = {
        sdkModelId: req.qvacModel!.sdkModelId,
        modelAlias: req.qvacModel!.alias,
        generationParams: sdk.generationParams,
        stopSequences: sdk.stopSequences,
        logprobs: sdk.logprobs
      }

      const promptCount = sdk.prompt.kind === 'single' ? 1 : sdk.prompt.values.length
      app.qvac.logger.info(
        `  completions model=${shared.modelAlias} prompts=${promptCount} stream=${sdk.stream}` +
          `${shared.generationParams ? ` genParams=${JSON.stringify(shared.generationParams)}` : ''}`
      )

      if (sdk.prompt.kind === 'single' && sdk.stream) {
        await runStreaming(req, reply, shared, sdk.prompt.value)
      } else if (sdk.prompt.kind === 'single') {
        await runBlockingSingle(req, reply, shared, sdk.prompt.value)
      } else {
        await runBlockingMulti(req, reply, shared, sdk.prompt.values)
      }
    }
  )
}

export default plugin

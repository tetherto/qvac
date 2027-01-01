import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { completion, type CompletionStats, type TokenLogprobs } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import { removePrivateTempFile } from '@/serve/lib/temp-file'
import { InvalidKvCacheKeyError, withNamedKvCache } from '@/serve/lib/named-kv-cache'
import { initSSE, sendSSE, endSSE } from '@/serve/lib/sse'
import {
  accumulateUsage,
  appendHeldTail,
  cachedTokensFromStats,
  createStopMatcher,
  formatToolErrors,
  inputTokensFromStats
} from '@/serve/core/completion'
import {
  drainCompletion,
  stopOptions,
  type DrainedOpenAICompletion,
  type OpenAiFinishReason
} from '@/serve/extensions/openai/adapters/completion-result'
import { requireModel } from '@/serve/core/plugins/require-model'
import { logUnsupported } from '@/serve/core/plugins/log-unsupported'
import { assertToolsEnabled, toolsRequested } from '@/serve/lib/assert-tools-enabled'
import {
  MAX_TOOL_SEARCH_ROUNDS,
  foldToolSearch,
  stripToolSearchCalls
} from '@/serve/lib/tool-search'
import {
  chatCompletionsBody,
  CHAT_UNSUPPORTED_PARAMS,
  toSdkChatArgs,
  writeChatImages,
  type SdkChatArgs
} from '@/serve/extensions/openai/schemas/chat'
import {
  InvalidReasoningEffortError,
  InvalidResponseFormatError,
  InvalidToolChoiceError,
  UnsupportedImageContentError
} from '@/serve/extensions/openai/schemas/common'
import { sdkToolCallsToOpenaiDeltas } from '@/serve/extensions/openai/adapters/tool-calls'
import { openaiState } from '@/serve/extensions/openai/state'
import { chatLogprobs, type ChatLogprobs } from '@/serve/extensions/openai/adapters/logprobs'
import {
  buildUsage,
  chatCompletionChunk,
  chatCompletionResponse,
  chatCompletionUsageChunk,
  type ChatCompletionDelta
} from '@/serve/extensions/openai/adapters/chat-shapes'

interface PreparedRequest extends SdkChatArgs {
  sdkModelId: string
  /** The SDK `kvCache` value: the named session, the automatic key, or none. */
  sdkKvCache: string | true | undefined
  modelAlias: string
}

function prepare(req: FastifyRequest, body: Parameters<typeof toSdkChatArgs>[0]): PreparedRequest {
  const sdkModelId = req.qvacModel!.sdkModelId
  if (body.top_logprobs !== undefined && body.top_logprobs !== null && body.logprobs !== true) {
    throw new HttpError(400, 'invalid_logprobs', '"top_logprobs" requires "logprobs": true.')
  }
  let sdk: SdkChatArgs
  try {
    sdk = toSdkChatArgs(body, req.raw.rawHeaders)
  } catch (err) {
    if (err instanceof InvalidKvCacheKeyError) {
      throw new HttpError(400, 'invalid_kv_cache_key', err.message)
    }
    if (err instanceof InvalidResponseFormatError) {
      throw new HttpError(400, 'invalid_response_format', err.message)
    }
    if (err instanceof InvalidToolChoiceError) {
      throw new HttpError(400, 'invalid_tool_choice', err.message)
    }
    if (err instanceof InvalidReasoningEffortError) {
      throw new HttpError(400, 'invalid_reasoning_effort', err.message)
    }
    if (err instanceof UnsupportedImageContentError) {
      throw new HttpError(400, 'unsupported_image_content', err.message)
    }
    throw err
  }

  assertToolsEnabled(req.qvacModel!.entry.config, sdk.tools, req.qvacModel!.alias)

  if (sdk.responseFormat && sdk.responseFormat.type !== 'text' && toolsRequested(sdk.tools)) {
    throw new HttpError(
      400,
      'invalid_response_format',
      '"response_format" (json_object/json_schema) cannot be combined with "tools".'
    )
  }

  // The automatic key drops the addon's state whenever a turn ends in a tool
  // call. On a model that shares state across keys, a keyless agent turn
  // instead starts from whatever the previous turn left in memory.
  const keyless = req.qvacModel!.entry.kvCacheShared && toolsRequested(sdk.tools)
  return {
    ...sdk,
    sdkModelId,
    sdkKvCache: sdk.kvCache ?? (keyless ? undefined : true),
    modelAlias: req.qvacModel!.alias
  }
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 12)
}

/**
 * Compact one-line render of the SDK completion stats for the request log.
 * Only fields the SDK actually reported are included, so the line stays honest
 * about what was measured (TTFT, decode rate, prompt/cache/generated tokens,
 * backend device).
 */
function formatStats(stats: CompletionStats | undefined): string {
  if (!stats) {
    return ''
  }
  const parts: string[] = []
  if (typeof stats.timeToFirstToken === 'number') {
    parts.push(`ttft=${Math.round(stats.timeToFirstToken)}ms`)
  }
  if (typeof stats.tokensPerSecond === 'number') {
    parts.push(`tps=${stats.tokensPerSecond.toFixed(1)}`)
  }
  if (typeof stats.promptTokens === 'number') {
    parts.push(`prompt=${stats.promptTokens}`)
  }
  if (typeof stats.cacheTokens === 'number') {
    parts.push(`cache=${stats.cacheTokens}`)
  }
  if (typeof stats.generatedTokens === 'number') {
    parts.push(`gen=${stats.generatedTokens}`)
  }
  if (stats.backendDevice !== undefined) {
    parts.push(`backend=${stats.backendDevice}`)
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

// The last round's prompt is what the context holds: a tool_search round's
// prompt is part of it, so summing rounds would count it twice.
function promptUsage(lastRound: CompletionStats | undefined): {
  promptTokens?: number
  cachedTokens?: number
} {
  if (lastRound?.promptTokens === undefined) return {}
  return {
    promptTokens: inputTokensFromStats(lastRound),
    cachedTokens: cachedTokensFromStats(lastRound)
  }
}

// What the named cache holds after the last turn; unkeyed requests report nothing.
function cacheOccupancy(
  p: PreparedRequest,
  lastTurn: DrainedOpenAICompletion
): { cacheTokens?: number } {
  const cacheTokens = lastTurn.stats?.cacheTokens
  return p.kvCache !== undefined && cacheTokens !== undefined ? { cacheTokens } : {}
}

const descriptions = {
  completion: `
OpenAI-compatible chat completion. Accepts a chat-style \`messages\` array,
optional \`tools\` for function-calling, an optional \`tool_choice\`, and an
optional \`response_format\` (\`text\` / \`json_object\` / \`json_schema\`).

**Streaming**: pass \`stream: true\` to receive Server-Sent Events. The stream
ends with \`data: [DONE]\\n\\n\` (OpenAI compatibility).

**Tools + structured output**: combining \`tools\` with
\`response_format: { type: 'json_object' | 'json_schema' }\` is rejected with
\`invalid_response_format\`. A \`tools\` request for a model loaded without
\`config.tools: true\` is rejected with \`tools_not_enabled\`.

**\`tool_choice\`**: \`"auto"\` (default), \`"none"\`, \`"required"\`, or
\`{ type: 'function', function: { name } }\` to force one tool. \`required\` and
a named tool constrain generation with the chat template's tool grammar. Both
need a matching entry in \`tools\`; anything else — including a bare tool name
in place of the object form — is rejected with \`invalid_tool_choice\`. A tool
that sets \`defer_loading\` cannot be named: its schema is not in the prompt, so
there is nothing to constrain. Name \`tool_search\` instead.

**\`parallel_tool_calls\`**: \`true\` (default) lets one response carry several
tool calls; \`false\` limits it to one.

**Deferred tools**: a \`tools[]\` entry may set \`defer_loading: true\` (and an
optional \`group\`), keeping its parameter schema out of the prompt until the
model asks for it. The model sees a compact catalog carried by a built-in
\`tool_search\` tool; the server runs that search itself and asks the model
again, so the response only carries tool calls the client can execute.

**Unparseable tool calls**: a tool call the model emits but that fails to parse
or validate is dropped, so the response carries \`finish_reason: "stop"\` and no
\`tool_calls\`. The server log records the count and error codes
(\`toolerrors=N (PARSE_ERROR)\`); OpenAI has no response field for them.

**KV cache**: every request caches its conversation prefix automatically, so a
plain follow-up turn only prefills the new tail. That lookup misses after a tool
call, so without cache sharing an agent loop re-reads the whole prompt on each
step. A loopback server with no API key loads LLMs with
\`cacheShareAcrossKeys: true\` (unless their
config sets it); there a request with \`tools\` and no key skips the automatic
key and starts from the prefix the previous turn left in memory. That state
does not survive a restart, and alternating conversations can evict it. To keep the cache
across tool calls in those cases, name a session: send \`X-QVAC-KV-Cache-Key: <session-key>\`
(once), or \`metadata.qvac_kv_cache_key\`, or OpenAI's \`prompt_cache_key\`, in
that order of precedence. Keys must be nonempty strings of at most 512 UTF-8
bytes (otherwise \`400 invalid_kv_cache_key\`) and are SHA-256 hashed before
filesystem use. Reuse the key with the same conversation's growing history on
every request. A \`prompt_cache_key\` is scoped to the messages up to the first
user turn, so one key per user still caches each conversation separately. Named caches follow the automatic cache's retention (24-hour idle
TTL, 4 GiB LRU quota) and \`DELETE /qvac/v1/kv_cache\` reclaims them. On a keyed
request, SDK cache occupancy is reported as \`usage.qvac_cache_tokens\`; this is
not a per-request count of reused tokens.

**Ignored params** (warned, not rejected): \`logit_bias\`, \`n\`, \`user\`.

**\`stop\`**: a string or an array of up to 4 strings. Generation ends at the first
match in \`content\`, the match is cut from the output, and \`finish_reason\` is
\`stop\` (\`tool_calls\` when the model called a tool before the match).
Matching is case-sensitive and does not look at \`reasoning_content\`. When
streaming, text that could be the start of a stop string is held back until it
is ruled out.

**Logprobs**: \`logprobs: true\` returns \`choices[].logprobs.content\`, one entry
per content token, with \`top_logprobs\` (0 to 20) alternatives each. They are
computed from the raw logits, before temperature or any other sampler.
Reasoning, tool-call and end-of-turn tokens are left out. \`top_logprobs\`
without \`logprobs: true\` is rejected with \`invalid_logprobs\`.

**Reasoning**: models that emit \`<think>\` blocks (e.g. Qwen3.5) have their
reasoning routed to \`reasoning_content\` (a \`message.reasoning_content\` field
on blocking responses, \`delta.reasoning_content\` chunks when streaming) so it
never appears in \`content\`. Send it back as \`reasoning_content\` on the
assistant message in the next request: models whose chat templates keep past
reasoning (e.g. Qwen 4) render it, others drop it, and the KV cache key ignores it.

**Token accounting**: \`usage.prompt_tokens\` comes from \`CompletionStats\`
when the SDK provides it. \`completion_tokens\` prefers \`stats.emittedTokens\` (non-empty
addon stream pieces) over \`stats.generatedTokens\` (decode / \`n_eval\` count,
which inline recovery can inflate toward the \`max_tokens\` / predict budget),
and falls back to a whitespace split of the output. When streaming, \`usage\`
is emitted only if \`stream_options: { include_usage: true }\` is set, as a
final chunk with an empty \`choices\` array (OpenAI compatibility).
`.trim()
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/v1/chat/completions',
    {
      schema: {
        body: chatCompletionsBody,
        tags: ['Chat'],
        summary: 'Chat completion',
        description: descriptions.completion
      },
      config: { unsupportedParams: [...CHAT_UNSUPPORTED_PARAMS] },
      preHandler: [requireModel('chat'), logUnsupported]
    },
    async (req, reply) => {
      const body = req.body
      const prepared = prepare(req, body)
      const streaming = Boolean(body.stream)

      app.qvac.logger.info(
        `  chat model=${prepared.modelAlias} messages=${body.messages.length} stream=${streaming}` +
          `${prepared.tools ? ` tools=${prepared.tools.length}` : ''}` +
          `${prepared.generationParams ? ` genParams=${JSON.stringify(prepared.generationParams)}` : ''}` +
          `${prepared.responseFormat ? ` responseFormat=${prepared.responseFormat.type}` : ''}` +
          `${prepared.kvCache !== undefined ? ' kvCache=named' : prepared.sdkKvCache === undefined ? ' kvCache=none' : ''}`
      )

      await withNamedKvCache(prepared.kvCache, reply.raw, app.qvac.logger, async () => {
        if (streaming) {
          const includeUsage = body.stream_options?.include_usage === true
          await runStreaming(req, reply, prepared, includeUsage)
          return
        }
        await runBlocking(req, reply, prepared)
      })
    }
  )
}

async function runBlocking(
  req: FastifyRequest,
  reply: FastifyReply,
  p: PreparedRequest
): Promise<void> {
  const { history, tmpPaths } = await writeChatImages(p.history)
  try {
    const completionFn = openaiState(req.server.qvac).completionOverride ?? completion

    // A `tool_search` call is answered here and the model asked again, so the
    // response only ever carries tool calls the client can run. Requests that
    // declare no deferred tools leave the loop on the first pass.
    let turnHistory = history
    let drained
    let total: DrainedOpenAICompletion | undefined
    for (let round = 0; ; round++) {
      const result = completionFn({
        modelId: p.sdkModelId,
        history: turnHistory,
        // Non-streaming runs deliver their events only at the end, too late to stop on a match.
        stream: p.stopSequences !== undefined,
        captureThinking: true,
        // Auto-cache keys on the conversation prefix so a follow-up turn only
        // prefills the new tail instead of the whole history. The SDK normalizes
        // out think blocks before hashing, so a client that round-trips plain
        // assistant text still hits the cache. That lookup misses once the
        // history ends in tool results, which a named session does not.
        ...(p.sdkKvCache !== undefined ? { kvCache: p.sdkKvCache } : {}),
        ...(p.tools !== undefined ? { tools: p.tools } : {}),
        ...(p.generationParams !== undefined ? { generationParams: p.generationParams } : {}),
        ...(p.responseFormat !== undefined ? { responseFormat: p.responseFormat } : {})
      })
      req.bindCancel(result.requestId)
      drained = await drainCompletion(
        result,
        undefined,
        undefined,
        undefined,
        stopOptions(p.stopSequences, openaiState(req.server.qvac).cancelOverride)
      )
      total = accumulateUsage(total, drained)

      if (round >= MAX_TOOL_SEARCH_ROUNDS || drained.stopStringMatched) break
      const extended = foldToolSearch(
        p.tools,
        turnHistory,
        drained.toolCalls,
        drained.rawFullText ?? drained.text
      )
      if (!extended) break
      turnHistory = extended
    }

    const { text, thinking, toolCalls, toolErrors, stats, completionTokens, finishReason } =
      stripToolSearchCalls(p.tools, total ?? drained)
    const logprobs =
      p.topLogprobs === undefined
        ? undefined
        : chatLogprobs((total ?? drained).logprobs, p.topLogprobs)

    req.server.qvac.logger.info(
      `  completion done tokens=${completionTokens} finish=${finishReason}` +
        `${formatStats(stats)}${formatToolErrors(toolErrors)}`
    )

    reply.send(
      chatCompletionResponse({
        id: `chatcmpl-${randomId()}`,
        created: Math.floor(Date.now() / 1000),
        model: p.modelAlias,
        text,
        ...(thinking ? { reasoning: thinking } : {}),
        toolCalls,
        completionTokens,
        ...promptUsage(drained.stats),
        ...cacheOccupancy(p, drained),
        finishReason,
        ...(logprobs !== undefined ? { logprobs } : {})
      })
    )
  } finally {
    await Promise.all(tmpPaths.map(removePrivateTempFile))
  }
}

async function runStreaming(
  req: FastifyRequest,
  reply: FastifyReply,
  p: PreparedRequest,
  includeUsage: boolean
): Promise<void> {
  const { history, tmpPaths } = await writeChatImages(p.history)
  try {
    const completionFn = openaiState(req.server.qvac).completionOverride ?? completion

    initSSE(reply)
    const raw = reply.raw

    const id = `chatcmpl-${randomId()}`
    const created = Math.floor(Date.now() / 1000)

    const chunk = (
      delta: ChatCompletionDelta,
      finishReason: OpenAiFinishReason | null,
      logprobs?: ChatLogprobs
    ) =>
      chatCompletionChunk({
        id,
        created,
        model: p.modelAlias,
        delta,
        finishReason,
        ...(logprobs !== undefined ? { logprobs } : {})
      })

    sendSSE(raw, chunk({ role: 'assistant', content: '' }, null))

    // Every turn streams live. Tool-call syntax is framed into `toolCall`
    // events by the normalizer, so a search turn emits no content deltas to
    // withhold; what it can emit is a preamble ("let me look that up"), which
    // is fine to show. Only the SSE stream is held open across a search round.
    let turnHistory = history
    let drained
    let total: DrainedOpenAICompletion | undefined
    function scoresFor(tokens: TokenLogprobs[]): ChatLogprobs | undefined {
      return p.topLogprobs === undefined ? undefined : chatLogprobs(tokens, p.topLogprobs)
    }
    function emit(delta: ChatCompletionDelta, logprobs?: ChatLogprobs): void {
      sendSSE(raw, chunk(delta, null, logprobs))
    }
    // One matcher for the whole stream: a stop string can span two search rounds.
    const stopMatcher = p.stopSequences ? createStopMatcher(p.stopSequences) : undefined
    for (let round = 0; ; round++) {
      const result = completionFn({
        modelId: p.sdkModelId,
        history: turnHistory,
        stream: true,
        captureThinking: true,
        // See runBlocking: a named session, auto-cache on the conversation prefix, or none.
        ...(p.sdkKvCache !== undefined ? { kvCache: p.sdkKvCache } : {}),
        ...(p.tools !== undefined ? { tools: p.tools } : {}),
        ...(p.generationParams !== undefined ? { generationParams: p.generationParams } : {}),
        ...(p.responseFormat !== undefined ? { responseFormat: p.responseFormat } : {})
      })
      req.bindCancel(result.requestId)

      drained = await drainCompletion(
        result,
        (token, tokenLogprobs) => emit({ content: token }, scoresFor(tokenLogprobs)),
        (token) => emit({ reasoning_content: token }),
        undefined,
        stopOptions(p.stopSequences, openaiState(req.server.qvac).cancelOverride, stopMatcher)
      )
      total = accumulateUsage(total, drained)

      const extended =
        round >= MAX_TOOL_SEARCH_ROUNDS || drained.stopStringMatched
          ? null
          : foldToolSearch(
              p.tools,
              turnHistory,
              drained.toolCalls,
              drained.rawFullText ?? drained.text
            )
      if (!extended) break
      // The search turn loaded definitions; ask again with them in the history.
      turnHistory = extended
    }
    const tail =
      stopMatcher && !drained.stopStringMatched ? stopMatcher.flush() : { text: '', logprobs: [] }
    if (tail.text) emit({ content: tail.text }, scoresFor(tail.logprobs))

    const { toolCalls, toolErrors, stats, completionTokens, finishReason } = stripToolSearchCalls(
      p.tools,
      appendHeldTail(total ?? drained, tail.text)
    )
    const hasToolCalls = toolCalls.length > 0

    req.server.qvac.logger.info(
      `  streaming done tokens=${completionTokens} finish=${finishReason}` +
        `${formatStats(stats)}${formatToolErrors(toolErrors)}`
    )

    if (hasToolCalls) {
      const openaiToolCalls = sdkToolCallsToOpenaiDeltas(toolCalls) ?? []
      sendSSE(raw, chunk({ tool_calls: openaiToolCalls }, null))
    }
    sendSSE(raw, chunk({}, finishReason))

    if (includeUsage) {
      const usage = buildUsage({
        completionTokens,
        ...promptUsage(drained.stats),
        ...cacheOccupancy(p, drained)
      })
      sendSSE(raw, chatCompletionUsageChunk({ id, created, model: p.modelAlias, usage }))
    }

    endSSE(raw)
  } finally {
    await Promise.all(tmpPaths.map(removePrivateTempFile))
  }
}

export default plugin

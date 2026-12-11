import { stream as streamRpc } from '@/client/rpc/rpc-client'
import { getClientLogger } from '@/logging'
import {
  completionStreamResponseSchema,
  type CompletionClientParams,
  type CompletionEvent,
  type CompletionFinal,
  type CompletionRun,
  type CompletionStats,
  type CompletionStreamRequest,
  type McpClientInput,
  type Tool,
  type ToolCallEvent,
  type ToolCallWithCall,
  type RPCOptions,
  type CamelCaseCompletionParams,
  renameLegacyCompletionParams
} from '@qvac/inference/surface'
import { warnLegacyKey } from '@/utils/legacy-keys'
import { CompletionFailedError, InferenceCancelledError } from '@/utils/errors-server'
import { getMcpToolsWithHandlers } from '@/utils/mcp-adapter'
import { validateTools, type ToolHandlerMap, type ToolInput } from '@/utils/tool-helpers'
import { buildFinalFromEvents } from '@/utils/aggregate-events'
import { generateClientRequestId } from '@/client/api/client-request-id'

const logger = getClientLogger()

type CompletionParams = Omit<CompletionClientParams, 'tools'> & {
  tools?: Tool[] | ToolInput[]
  mcp?: McpClientInput[]
  rpcOptions?: RPCOptions
  captureThinking?: boolean
  emitRawDeltas?: boolean
}

/**
 * Generates completion from a language model based on conversation history.
 *
 * Returns a `CompletionRun` whose canonical surfaces are:
 *
 *  - `events`  — `AsyncIterable<CompletionEvent>` of ordered, typed events.
 *  - `final`   — `Promise<CompletionFinal>` with aggregated results once the
 *                stream ends (content, thinking, tool calls, stats, raw text).
 *
 * Legacy convenience fields (`tokenStream`, `text`, `toolCallStream`,
 * `toolCalls`, `stats`) are still available but deprecated — they derive
 * from `events` / `final` internally.
 *
 * @param params - The completion parameters
 * @param params.modelId - The identifier of the model to use for completion
 * @param params.history - Array of conversation messages. A user message passes media as ordered `content` parts, `[{ type: "text", text }, { type: "media", path }]`, so each image sits where the text refers to it.
 * @param params.stream - Whether to stream tokens (true) or return complete response (false). Defaults to true
 * @param params.tools - Optional array of tools (can be simple ToolInput with Zod schemas or full Tool objects)
 * @param params.mcp - Optional array of MCP client inputs for tool integration
 * @param params.toolSearch - Limits on what the built-in `tool_search` loads per call, used when a tool sets `deferLoading`: `defaultLimit` (default 3) is how many tool definitions one call loads when the model does not ask for a number with the call's `limit` argument; `maxLimit` (default 8) is the most one call can load, and a larger `limit` is lowered to it. The model is told these limits in the tool definitions at the front of the prompt, so set them once per conversation; changing them re-prefills from there. When you run the search yourself, pass these same params to `executeToolSearch`.
 * @param params.captureThinking - Best-effort parsing of `<think>` blocks into `thinkingDelta` events; `final.raw.fullText` always preserves the original output
 * @param params.emitRawDeltas - When true, every raw model token is also emitted as a `rawDelta` event
 * @param params.toolDialect - Override the SDK's dialect detection, which uses the model name, then the GGUF `general.architecture`, then `"hermes"`. Supported values: `"hermes"`, `"pythonic"`, `"json"`, `"harmony"`, `"qwen35"` (Qwen3.5/3.6/3.8), `"gemma4"`, `"dsml"` (DeepSeek V3.2/V4/V4.1), `"inkling"` (Inkling 2), `"glm"` (GLM 4.5+). Use when detection picks the wrong dialect for your model. Drives both streaming frame detection and finalization parsing.
 * Common override case: Llama 3.x tool-calling fine-tunes that emit the native pythonic header (`<|start_header_id|>tool_call<|end_header_id|>...<|eot_id|>`).
 * @param params.responseFormat - Optional structured-output constraint applied to the model's output:
 *   - `{ type: "text" }` — no constraint (default behavior)
 *   - `{ type: "json_object" }` — output must be a JSON object
 *   - `{ type: "json_schema", jsonSchema: { name, schema, description?, strict? } }` — output must validate against `schema`
 *
 *   The schema is converted to GBNF natively by llama.cpp and applied for the
 *   duration of the request only. `jsonSchema.name` and `jsonSchema.description`
 *   are accepted for OpenAI compatibility but only used at the API boundary —
 *   they do not affect generation. **`jsonSchema.strict` is currently accepted
 *   for compatibility but does NOT trigger OpenAI's auto-tightening semantics**
 *   (implicit `additionalProperties: false`, all properties required). The
 *   schema is forwarded to the addon as-is, so callers who want strict
 *   validation must encode it explicitly in `schema`.
 *
 *   Cannot be combined with `tools` (tools already constrain output via their parameter schema).
 * @param params.prefill - Evaluate the prompt and tools without generating an answer. Requires an enabled kvCache and at least one message (from history or `modelConfig.systemPrompt`); cannot force toolChoice. Await final before sending the question with the same prefix.
 * @param params.seedFrom - Optional name of another caller-managed cache to start this chat from, such as a
 *   system prompt and tools primed with `prefill`. On the first turn of a chat whose `kvCache` key has no
 *   cache yet, the model reads that cache and reuses the prefix it shares with the prompt, so only the rest is
 *   processed; the source is never written. Ignored once the chat has a cache. Requires a string `kvCache`
 *   other than `seedFrom`. Refused when no cache of that name exists for this model and system prompt, or
 *   when the model was not loaded with `cacheShareAcrossKeys: true`, which is off by default.
 * @param params.kvCache - Optional KV cache configuration. Cache files are organized hierarchically:
 *   - Structure: `{kvCacheKey}/{modelFolder}/{configHash}.bin`
 *   - `modelFolder` hashes the model and its load config, ignoring settings that do not change the cache contents:
 *     `cacheShareAcrossKeys` and `verbosity` count as their defaults when sent, `openclCacheDir` and `cacheRamMib` are left out
 *   - `configHash` hashes the system prompt
 *   - `true`: Auto-generate cache key based on conversation history
 *   - `"custom-key"`: Use provided string as cache key for manual session management
 *   - `false` or `undefined`: No caching
 *   - ⚡ Performance: The whole conversation is sent every turn; the model keeps the longest prefix it already holds and decodes only the rest
 *   - 🗑️ Cleanup: Use `deleteCache({ kvCacheKey })` to remove cached sessions
 *
 *   **Auto-cache (`kvCache: true`) — assistant turn contract.** When
 *   pushing the assistant turn back into `history` for the next call,
 *   use `(await run.final).cacheableAssistantContent`. That's the exact
 *   string the SDK persisted to the cache key on this turn, so re-using
 *   it verbatim guarantees the next-turn lookup hits.
 *   - Any post-processing of the assistant text (rewriting, summarizing,
 *     stripping model stop tokens like `<|im_end|>`) before pushing it
 *     back will miss the cache. Push the canonical string unchanged.
 *   - `cacheableAssistantContent` is omitted on tool-call turns - those
 *     can't be auto-cached today.
 *   - Send the turn's reasoning back with it as `reasoning:
 *     final.assistantReasoning`. Models whose chat templates keep past
 *     reasoning (such as Qwen 4) then see it; the cache key ignores it.
 * @returns A CompletionRun — consume via `events` / `final`.
 * @example
 * ```typescript
 * import { z } from "zod";
 *
 * const run = completion({
 *   modelId: "llama-2",
 *   history: [
 *     { role: "user", content: "What's the weather in Tokyo?" }
 *   ],
 *   stream: true,
 *   captureThinking: true,
 *   tools: [{
 *     name: "get_weather",
 *     description: "Get current weather",
 *     parameters: z.object({
 *       city: z.string().describe("City name"),
 *     }),
 *     handler: async (args) => {
 *       return { temperature: 22, condition: "sunny" };
 *     }
 *   }]
 * });
 *
 * for await (const event of run.events) {
 *   if (event.type === "contentDelta") process.stdout.write(event.text);
 *   if (event.type === "toolCall") console.log(event.call.name, event.call.arguments);
 * }
 *
 * const result = await run.final;
 * for (const toolCall of await result.toolCalls) {
 *   if (toolCall.invoke) {
 *     const toolResult = await toolCall.invoke();
 *     console.log(toolResult);
 *   }
 * }
 * ```
 */
export function completion(params: CompletionParams): CompletionRun {
  return runCompletion(renameLegacyCompletionParams(params, warnLegacyKey))
}

function runCompletion(params: CamelCaseCompletionParams<CompletionParams>): CompletionRun {
  // Stable identity for this run, generated client-side so it's
  // available synchronously the moment we return — before the first
  // network round-trip and therefore before the user could possibly
  // have a "stop" handler. Surfaced on the returned `CompletionRun`
  // (`run.requestId`) so callers can `cancel({ requestId })` at any
  // point during the stream.
  const requestId = generateClientRequestId()

  let statsResolver: (value: CompletionStats | undefined) => void = () => {}
  let statsRejecter: (error: unknown) => void = () => {}
  const statsPromise = new Promise<CompletionStats | undefined>((resolve, reject) => {
    statsResolver = resolve
    statsRejecter = reject
  })

  statsPromise.catch(() => {})

  let toolCallsResolver: (value: ToolCallWithCall[]) => void = () => {}
  let toolCallsRejecter: (error: unknown) => void = () => {}
  const toolCallsPromise = new Promise<ToolCallWithCall[]>((resolve, reject) => {
    toolCallsResolver = resolve
    toolCallsRejecter = reject
  })

  toolCallsPromise.catch(() => {})

  let finalResolver: (value: CompletionFinal) => void = () => {}
  let finalRejecter: (error: unknown) => void = () => {}
  const finalPromise = new Promise<CompletionFinal>((resolve, reject) => {
    finalResolver = resolve
    finalRejecter = reject
  })

  finalPromise.catch(() => {})

  const tokenQueue: string[] = []
  const toolEventQueue: ToolCallEvent[] = []
  const eventQueue: CompletionEvent[] = []
  let done = false
  let tokenResolve: (() => void) | null = null
  let toolResolve: (() => void) | null = null
  let eventResolve: (() => void) | null = null
  let streamError: Error | null = null

  const allEvents: CompletionEvent[] = []

  function notifyWaiters() {
    if (tokenResolve) {
      tokenResolve()
      tokenResolve = null
    }
    if (toolResolve) {
      toolResolve()
      toolResolve = null
    }
    if (eventResolve) {
      eventResolve()
      eventResolve = null
    }
  }

  const processResponses = async () => {
    try {
      let allTools: Tool[] = []
      const allHandlers: ToolHandlerMap = new Map()

      if (params.tools) {
        const { tools, handlers } = validateTools(params.tools)
        allTools = tools
        for (const [name, handler] of handlers) {
          if (allHandlers.has(name)) {
            logger.warn(`Duplicate tool handler for "${name}", overwriting`)
          }
          allHandlers.set(name, handler)
        }
      }

      if (params.mcp && params.mcp.length > 0) {
        const { tools: mcpTools, handlers: mcpHandlers } = await getMcpToolsWithHandlers(params.mcp)
        allTools = [...mcpTools, ...allTools]
        for (const [name, handler] of mcpHandlers) {
          if (allHandlers.has(name)) {
            logger.warn(`Duplicate tool handler for "${name}", overwriting`)
          }
          allHandlers.set(name, handler)
        }
      }

      const request: CompletionStreamRequest = {
        type: 'completionStream',
        modelId: params.modelId,
        history: params.history.map((message) => ({ ...message, content: message.content ?? '' })),
        kvCache: params.kvCache,
        prefill: params.prefill,
        seedFrom: params.seedFrom,
        tools: allTools.length > 0 ? allTools : undefined,
        toolSearch: params.toolSearch,
        stream: params.stream ?? true,
        generationParams: params.generationParams,
        captureThinking: params.captureThinking,
        emitRawDeltas: params.emitRawDeltas,
        toolDialect: params.toolDialect,
        responseFormat: params.responseFormat,
        requestId
      }

      const responses: AsyncGenerator<unknown> = streamRpc(request, params.rpcOptions)

      for await (const response of responses) {
        if (
          response &&
          typeof response === 'object' &&
          'type' in response &&
          response.type === 'completionStream'
        ) {
          const streamResponse = completionStreamResponseSchema.parse(response)

          for (const event of streamResponse.events) {
            allEvents.push(event)
            eventQueue.push(event)

            if (event.type === 'contentDelta') {
              tokenQueue.push(event.text)
            } else if (event.type === 'toolCall') {
              toolEventQueue.push(event)
            }
          }

          notifyWaiters()

          if (streamResponse.done) {
            const { final, error, cancelled } = buildFinalFromEvents(allEvents, allHandlers)
            if (error) {
              const err = new CompletionFailedError(error.message, error)
              finalRejecter(err)
              statsRejecter(err)
              toolCallsRejecter(err)
            } else if (cancelled) {
              // The wire stream ended with `stopReason: "cancelled"` — the
              // run was aborted mid-flight. Cancellation contract: `events`
              // ends normally (consumers iterating `run.events` see the
              // cancelled `completionDone` and exit naturally), and the
              // promise-aggregates reject with `InferenceCancelledError`
              // carrying whatever the aggregator accumulated up to the
              // cancel point. Consumers do `instanceof
              // InferenceCancelledError` and read `.partial.text` /
              // `.partial.toolCalls` / `.partial.stats` if they want the
              // partial output.
              const err = new InferenceCancelledError(requestId, {
                text: final.contentText,
                toolCalls: final.toolCalls,
                ...(final.stats && { stats: final.stats })
              })
              finalRejecter(err)
              statsRejecter(err)
              toolCallsRejecter(err)
            } else {
              finalResolver(final)
              statsResolver(final.stats)
              toolCallsResolver(final.toolCalls)
            }
            done = true
            notifyWaiters()
          }
        }
      }
    } catch (error) {
      streamError = error instanceof Error ? error : new Error(String(error))
      statsRejecter(error)
      toolCallsRejecter(error)
      finalRejecter(error)
      done = true
      notifyWaiters()
    }
  }

  void processResponses()

  const textPromise = (async () => {
    const final = await finalPromise
    return final.contentText
  })()

  textPromise.catch(() => {})

  const eventStream = (async function* () {
    while (true) {
      if (eventQueue.length > 0) {
        yield eventQueue.shift()!
      } else if (done) {
        if (streamError !== null) {
          throw streamError as Error
        }
        break
      } else {
        await new Promise<void>((resolve) => {
          eventResolve = resolve
        })
      }
    }
  })()

  if (params.stream) {
    const tokenStream = (async function* () {
      while (true) {
        if (tokenQueue.length > 0) {
          yield tokenQueue.shift()!
        } else if (done) {
          if (streamError !== null) {
            throw streamError as Error
          }
          break
        } else {
          await new Promise<void>((resolve) => {
            tokenResolve = resolve
          })
        }
      }
    })()

    const toolCallStream = (async function* () {
      while (true) {
        if (toolEventQueue.length > 0) {
          yield toolEventQueue.shift()!
        } else if (done) {
          if (streamError !== null) {
            throw streamError as Error
          }
          break
        } else {
          await new Promise<void>((resolve) => {
            toolResolve = resolve
          })
        }
      }
    })()

    return {
      requestId,
      events: eventStream,
      final: finalPromise,
      tokenStream,
      toolCallStream,
      text: textPromise,
      stats: statsPromise,
      toolCalls: toolCallsPromise
    }
  } else {
    const tokenStream = (async function* () {
      //Empty generator for non-streaming mode
    })()

    const toolCallStream = (async function* () {
      //Empty generator for non-streaming mode
    })() as AsyncGenerator<ToolCallEvent>

    return {
      requestId,
      events: eventStream,
      final: finalPromise,
      tokenStream,
      toolCallStream,
      text: textPromise,
      stats: statsPromise,
      toolCalls: toolCallsPromise
    }
  }
}

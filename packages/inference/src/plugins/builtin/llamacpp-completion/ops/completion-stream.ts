import type { AbortSignal } from 'bare-abort-controller'
import type { RunOptions } from '@qvac/llm-llamacpp'
import type {
  CompletionParams,
  CompletionStats,
  GenerationParams,
  HistoryContent,
  ResponseFormat,
  TokenLogprobs,
  Tool,
  ToolCall,
  ToolDialect,
  ToolSearchOptions
} from '@/schemas/index'
import {
  logCacheDisabled,
  logCacheSave,
  logMessagesToAddon
} from '@/plugins/builtin/llamacpp-completion/ops/cache-logger'
import {
  extractSystemPrompt,
  getCurrentCacheInfo,
  resolveCacheFilePath
} from '@/plugins/ops/kv-cache-utils'
import { kvCacheRootFor } from '@/runtime/session-kv-cache'
import { getModel, getModelConfig, type AnyModel } from '@/runtime/model-registry'
import { resolveMediaContent } from '@/plugins/builtin/llamacpp-completion/ops/media-content'
import { shouldCommitCachedTurn } from '@/plugins/builtin/llamacpp-completion/ops/kv-cache-state'
import {
  createKvCacheSession,
  generateConfigHash,
  type TurnHandle
} from '@/plugins/builtin/llamacpp-completion/ops/kv-cache-session'
import type { DisposableScope } from '@/runtime/disposable-scope'
import { detectToolDialect, prependToolsToHistory } from '@/utils/tool-integration'
import { resolveDeferredTools, toWireTool } from '@/utils/tools/defer'
import { parseToolCalls } from '@/utils/tools/index'
import {
  toNativeGenerationParams,
  type NativeGenerationParams
} from '@/plugins/builtin/llamacpp-completion/generation-params'
import { buildAutoCacheSaveHistory, normalizeCacheMessage, type CacheMessage } from '@/utils/index'
import { hasInlineReasoning } from '@/utils/cache-normalize'
import { getEngineLogger } from '@/logging/index'
import type { Logger } from '@/logging/types'
import {
  AttachmentNotFoundError,
  InvalidSeedFromParamsError,
  KvCacheSeedSharingDisabledError,
  KvCacheSeedSourceNotFoundError,
  RequestValidationFailedError
} from '@/errors/index'
import { nowMs } from '@/profiling/index'
import { buildStreamResult } from '@/profiling/model-execution'
import type { LlmStats } from '@/utils/addon-responses'
import {
  normalizeCompletionStats,
  withEmittedTokens
} from '@/plugins/builtin/llamacpp-completion/ops/completion-stats'
import fs from 'bare-fs'

const logger = getEngineLogger()

interface ResponseWithStats {
  stats?: LlmStats
}

type CompletionChunk = { token: string } | { logprobs: TokenLogprobs }

interface ResponseEvents {
  on(event: 'output' | 'logprobs', listener: (data: unknown) => void): unknown
}

interface CompletionResult {
  modelExecutionMs: number
  stats?: CompletionStats
  toolCalls: ToolCall[]
  stoppedAtContextBoundary: boolean
  stopReason?: 'eos' | 'stopSequence'
}

interface ProcessModelResponseResult extends CompletionResult {
  responseText: string
  /**
   * True if the model emitted at least one non-empty text token. An auto
   * cache is renamed to a key derived from the reply, so a turn that
   * produced nothing has no key to move to.
   */
  producedTokens: boolean
}

/**
 * One ordered content part as the addon receives it. The addon's media part
 * carries its path in `content`, so a caller's `{ type: 'media', path }` is
 * translated here.
 */
export type ChatHistoryContentPart =
  { type: 'text'; text: string } | { type: 'media'; content: string }

interface ChatHistory {
  role?: string
  content?: string | ChatHistoryContentPart[]
  type?: string
  name?: string
  description?: string
  parameters?: unknown
  reasoning_content?: string
  tool_calls?: { id?: string; name: string; arguments: Record<string, unknown> }[]
  tool_call_id?: string
}

type CompletionRunOptions = Pick<RunOptions, 'cacheKey' | 'prefill' | 'baseCacheKey'> & {
  generationParams?: NativeGenerationParams
}

function transformMessage(message: HistoryMsg | Tool): ChatHistory[] {
  const transformed: ChatHistory[] = []

  // Check if it's a tool definition (has type: "function")
  if ('type' in message && message.type === 'function') {
    transformed.push({
      type: 'function',
      name: message.name,
      description: message.description,
      parameters: message.parameters
    })
    return transformed
  }

  const msg = message as HistoryMsg

  // Ordered parts reach the addon as ONE message, so text and each image share
  // a turn.
  if (Array.isArray(msg.content)) {
    const parts = msg.content.map((part) => {
      if (part.type === 'text') return { type: 'text' as const, text: part.text }
      if (!fs.existsSync(part.path)) {
        throw new AttachmentNotFoundError(part.path)
      }
      return { type: 'media' as const, content: part.path }
    })
    transformed.push({ role: msg.role, content: parts })
    return transformed
  }

  transformed.push({
    role: msg.role,
    content: msg.content,
    // Content that carries its reasoning inline keeps it there: the addon only
    // splits it out of a turn without `reasoning_content`, so both would render.
    ...(msg.role === 'assistant' &&
      msg.reasoning &&
      !hasInlineReasoning(msg.content) && { reasoning_content: msg.reasoning }),
    ...(msg.toolCalls && {
      tool_calls: msg.toolCalls.map((call) => ({
        ...(call.id !== undefined && { id: call.id }),
        name: call.name,
        arguments: call.arguments
      }))
    }),
    ...(msg.toolCallId !== undefined && { tool_call_id: msg.toolCallId }),
    ...(msg.toolName !== undefined && { name: msg.toolName })
  })

  return transformed
}

async function runModel(
  model: AnyModel,
  prompt: ChatHistory[],
  signal: AbortSignal,
  opts?: CompletionRunOptions
) {
  const resolved = await resolveMediaContent(prompt)
  // A cancel that lands while the browser reads media files must stop here.
  if (signal.aborted) throw new Error('The request was cancelled before the model ran')
  return model.run(resolved, opts)
}

export function transformMessages(messages: Array<HistoryMsg | Tool>): ChatHistory[] {
  const transformed: ChatHistory[] = []
  for (const message of messages) {
    transformed.push(...transformMessage(message))
  }
  return transformed
}

// `reasoning` reaches the model but never the cache key, which `toCacheMessage`
// builds without it.
type HistoryMsg = CacheMessage & { reasoning?: string | null | undefined }

// The fields that identify a turn, so two tool turns with equal `content`
// never share a cache key.
function toCacheMessage(msg: HistoryMsg): CacheMessage {
  return {
    role: msg.role,
    content: msg.content,
    ...(msg.toolCalls && { toolCalls: msg.toolCalls }),
    ...(msg.toolCallId !== undefined && { toolCallId: msg.toolCallId }),
    ...(msg.toolName !== undefined && { toolName: msg.toolName })
  }
}

/**
 * Put the model's configured system prompt in front of a history that carries
 * none. `transform.ts` strips `systemPrompt` from the config handed to the
 * addon, so the conversation is the only way it reaches the model.
 */
export function seedConfiguredSystemPrompt<T extends { role: string; content: HistoryContent }>(
  history: T[],
  modelConfig: unknown
): T[] {
  const configured = (modelConfig as { systemPrompt?: string }).systemPrompt
  if (!configured || extractSystemPrompt(history) !== null) return history
  // Every caller's message type makes everything past role and content optional.
  return [{ role: 'system', content: configured } as T, ...history]
}

type CacheRunOptions = Pick<RunOptions, 'cacheKey' | 'prefill' | 'baseCacheKey'>

type CacheOwningModel = AnyModel & {
  saveCache?(cacheKey: string): Promise<void>
  discardCache?(cacheKey: string): Promise<void>
}

// The addon refuses to save a key it holds nothing for — a cold turn it rolled
// back — with `InvalidArgument`. As with its other status errors, an
// asynchronous rejection carries the message alone.
function isNothingCachedRejection(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as { code?: unknown }).code
  if (code !== undefined) {
    return typeof code === 'string' && /^\[\s*[\w.-]+\s*::\s*InvalidArgument\s*\]$/.test(code)
  }
  const message = (error as { message?: unknown }).message
  return typeof message === 'string' && /no conversation is cached/.test(message)
}

// The addon refuses a cache file it cannot restore with
// `UnableToLoadSessionFile`, and one longer than the slot limit with
// `ContextLengthExeeded`. Both name the file, so a seed source that fails to
// load is not taken for the turn's own.
function isCacheLoadFailure(error: unknown, cachePath: string): boolean {
  if (typeof error !== 'object' || error === null) return false
  const message = (error as { message?: unknown }).message
  if (typeof message !== 'string' || !message.includes(`'${cachePath}'`)) return false
  const code = (error as { code?: unknown }).code
  if (code !== undefined) {
    return (
      typeof code === 'string' &&
      /^\[\s*[\w.-]+\s*::\s*(?:UnableToLoadSessionFile|ContextLengthExeeded)\s*\]$/.test(code)
    )
  }
  return /^(?:TextLlmContext::|MtmdLlmContext::)?(?:loadCache|acceptLoadedState):/.test(
    message.trim()
  )
}

/**
 * Write the conversation the addon holds for `cachePath` to that file. The
 * session commits on the file, and a saved conversation is one the addon drops
 * once `deleteCache` removes the file. A cold turn the addon rolled back has
 * nothing to write, and the commit then finds no file. Any other rejection is
 * a write that failed: the file is behind the conversation, which the next
 * turn re-decodes.
 */
async function saveCacheFile(model: AnyModel, cachePath: string, log: Logger): Promise<void> {
  const saveCache = (model as CacheOwningModel).saveCache
  if (!saveCache) {
    log.debug(`[kv-cache] model has no saveCache; nothing written for ${cachePath}`)
    return
  }
  try {
    await saveCache.call(model, cachePath)
    logCacheSave(cachePath)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (isNothingCachedRejection(error)) {
      log.debug(`[kv-cache] saveCache had nothing to write for ${cachePath}: ${detail}`)
      return
    }
    log.warn(
      `[kv-cache] saveCache failed; the file is behind the conversation and the next turn re-decodes what it lacks. path=${cachePath} error=${detail}`
    )
  }
}

async function* processModelResponse(
  model: AnyModel,
  signal: AbortSignal,
  messagesToSend: ChatHistory[],
  tools?: Tool[],
  generationParams?: NativeGenerationParams,
  cacheOptions?: CacheRunOptions,
  dialect?: ToolDialect,
  onResponse?: (response: { cancel(): Promise<void> }) => void
): AsyncGenerator<CompletionChunk, ProcessModelResponseResult, unknown> {
  const runOptions: CacheRunOptions & {
    generationParams?: NativeGenerationParams
  } = {
    ...(generationParams && { generationParams }),
    ...(cacheOptions?.cacheKey !== undefined && {
      cacheKey: cacheOptions.cacheKey
    }),
    ...(cacheOptions?.prefill !== undefined && {
      prefill: cacheOptions.prefill
    }),
    ...(cacheOptions?.baseCacheKey !== undefined && {
      baseCacheKey: cacheOptions.baseCacheKey
    })
  }
  const hasRunOptions = Object.keys(runOptions).length > 0

  const modelStart = nowMs()
  const response = await runModel(
    model,
    messagesToSend,
    signal,
    hasRunOptions ? runOptions : undefined
  )
  // Hand the admitted response back so the caller can cancel just this job.
  onResponse?.(response)

  let accumulatedText = ''
  let producedTokens = false
  let emittedPieces = 0
  let toolCallsResult: ToolCall[] = []

  // Counting outputs keeps each entry ahead of its token when iterate() reads outputs in bulk.
  const logprobs: { outputsBefore: number; data: TokenLogprobs }[] = []
  if (generationParams?.top_logprobs !== undefined) {
    let outputs = 0
    const events = response as unknown as ResponseEvents
    events.on('output', () => outputs++)
    events.on('logprobs', (data) => {
      const { id, text, logprob, topLogprobs } = data as TokenLogprobs
      logprobs.push({ outputsBefore: outputs, data: { id, text, logprob, topLogprobs } })
    })
  }

  let yieldedOutputs = 0
  for await (const token of response.iterate()) {
    while (logprobs.length > 0 && logprobs[0]!.outputsBefore <= yieldedOutputs) {
      yield { logprobs: logprobs.shift()!.data }
    }
    yieldedOutputs++
    const tokenStr = token as string
    if (tokenStr.length > 0) {
      producedTokens = true
      emittedPieces++
    }
    accumulatedText += tokenStr
    yield { token: tokenStr }
  }
  const modelExecutionMs = nowMs() - modelStart

  if (tools && tools.length > 0) {
    const { toolCalls } = parseToolCalls(accumulatedText, tools, dialect)
    toolCallsResult = toolCalls
  }

  const responseWithStats = response as unknown as ResponseWithStats
  const stats = withEmittedTokens(normalizeCompletionStats(responseWithStats.stats), emittedPieces)
  const stopReason = responseWithStats.stats?.stopReason

  return {
    ...buildStreamResult(modelExecutionMs, stats),
    toolCalls: toolCallsResult,
    responseText: accumulatedText,
    producedTokens,
    ...(stopReason === 'eos' && { stopReason: 'eos' as const }),
    ...(stopReason === 'antiprompt' && { stopReason: 'stopSequence' as const }),
    stoppedAtContextBoundary: stopReason === 'contextOverflow'
  }
}

export async function* completion(
  params: CompletionParams & {
    tools?: Tool[]
    toolSearch?: ToolSearchOptions | undefined
    generationParams?: GenerationParams
    toolDialect?: ToolDialect
    responseFormat?: ResponseFormat
  },
  opts: {
    signal: AbortSignal
    scope: DisposableScope
    /**
     * The session the request registry admitted the request under. It decides
     * which KV caches the request can reach, so never pass an id taken from
     * the request itself: under a plugin invoke the caller writes that one.
     */
    sessionId: string
    /**
     * Request-scoped logger forwarded to `createKvCacheSession` so
     * kv-cache lines share the request's lifecycle prefix. Falls
     * back to the module-level server logger when omitted.
     */
    logger?: Logger
  }
): AsyncGenerator<CompletionChunk, CompletionResult, unknown> {
  const {
    history: requestHistory,
    modelId,
    kvCache,
    prefill,
    seedFrom,
    tools,
    toolSearch,
    generationParams,
    responseFormat
  } = params
  const { signal, scope, sessionId } = opts
  const requestLogger = opts.logger ?? logger

  // seedFrom needs a named kvCache key other than itself: the auto key is
  // never returned to the caller, so it cannot be named on either side.
  if (seedFrom !== undefined && (typeof kvCache !== 'string' || seedFrom === kvCache)) {
    throw new InvalidSeedFromParamsError()
  }

  const modelConfig = getModelConfig(modelId)
  const history = seedConfiguredSystemPrompt(requestHistory, modelConfig)
  // The addon cannot render a prompt without messages; tools alone are not enough.
  if (prefill && history.length === 0) {
    throw new RequestValidationFailedError(
      'prefill needs at least one message: add a system message to history or set modelConfig.systemPrompt'
    )
  }
  const toolsEnabled = (modelConfig as { tools?: boolean }).tools === true
  // With deferred tools the prompt carries the always-loaded ones, `tool_search`
  // and its catalog, and whatever earlier searches loaded. `null` when nothing
  // defers, which leaves the existing path alone.
  const deferred = resolveDeferredTools(tools, history, toolSearch)
  const toolsToRender = deferred?.toolsToRender ?? tools?.map(toWireTool)
  const toolsActive = !!toolsToRender?.length && toolsEnabled
  const dialect =
    tools && tools.length > 0 ? (params.toolDialect ?? detectToolDialect(modelId)) : undefined

  // `responseFormat` is forwarded to the addon as a per-request
  // `generationParams.json_schema`, which the addon converts to GBNF and
  // applies for the duration of the request only. This avoids mutating
  // the shared `modelConfig` and is therefore safe under concurrent
  // completions on the same model. `tools` still constrain output through
  // their parameter schema and the dialect-specific parser chain (mutually
  // exclusive with a non-text `responseFormat` at the schema layer).
  const mergedGenerationParams = toNativeGenerationParams(
    generationParams,
    tools && tools.length > 0 ? undefined : responseFormat
  )

  const model = getModel(modelId)

  // Per-request hard cancel: under continuous batching the model runs several
  // jobs at once, so an abort must cancel only THIS request's job, not the
  // whole model — `response.cancel()` routes to the addon's per-job cancel.
  // `.catch(...)` keeps the fire-and-forget cancel from leaking a rejection.
  let activeResponse: { cancel(): Promise<void> } | null = null
  const cancelActive = () => {
    activeResponse?.cancel().catch((err: unknown) => {
      requestLogger.warn(
        `[cancel] response.cancel() rejected during abort for modelId=${modelId}: ${err instanceof Error ? err.message : String(err)}`
      )
    })
  }
  // Publish each run's response as it's admitted; the `signal.aborted` re-check
  // cancels it if the abort landed while run() was still being admitted.
  const setActiveResponse = (response: { cancel(): Promise<void> }) => {
    activeResponse = response
    if (signal.aborted) cancelActive()
  }
  const onAbort = () => cancelActive()
  signal.addEventListener('abort', onAbort, { once: true })
  // `{ once: true }` won't fire for an already-aborted signal (e.g. an
  // already-aborted parentSignal at begin), so fire once here; a no-op before
  // any response exists.
  if (signal.aborted) onAbort()

  scope.defer(() => {
    signal.removeEventListener('abort', onAbort)
    // Drop the ref so a late abort can't cancel an already-settled response.
    activeResponse = null
  })

  // The cached and uncached paths send the same prompt: the whole conversation
  // and the tools, every turn. With a cache key the addon keeps the longest
  // prefix it already holds and decodes only the rest.
  const prompt = transformMessages(
    toolsActive && toolsToRender ? prependToolsToHistory(history, toolsToRender) : history
  )

  if (!kvCache) {
    logCacheDisabled()
    logMessagesToAddon(prompt, 'NO_CACHE')
    return yield* processModelResponse(
      model,
      signal,
      prompt,
      toolsToRender,
      mergedGenerationParams,
      undefined,
      dialect,
      setActiveResponse
    )
  }

  // ---- KV-cache path. The session owns every bookkeeping layer; the handler
  // registers one deferred unwind that `commitTurn` short-circuits. The addon
  // leaves the file consistent whatever the outcome — it commits or rolls back
  // the request itself — so the unwind keeps it (`releaseTurn`) except where
  // the file has no key to live under or cannot be loaded. A rollback also
  // drops the addon's copy of the conversation, which a later key switch or
  // unload would otherwise write back to the deleted path. ----

  const discardCache = (model as CacheOwningModel).discardCache
  const cacheRoot = kvCacheRootFor(sessionId)
  const session = createKvCacheSession(modelId, cacheRoot, {
    logger: requestLogger,
    ...(discardCache && {
      discardCache: (cachePath: string) => discardCache.call(model, cachePath)
    })
  })
  const configHash = generateConfigHash(extractSystemPrompt(history))

  let turn: TurnHandle
  if (typeof kvCache === 'string') {
    turn = await session.beginTurn({
      kind: 'custom',
      customKey: kvCache,
      configHash,
      signal
    })
  } else {
    const cacheMessages: CacheMessage[] = history.map(toCacheMessage)
    turn = await session.beginTurn({
      kind: 'auto',
      configHash,
      history: prefill ? cacheMessages.map(normalizeCacheMessage) : cacheMessages,
      ...(toolsActive && toolsToRender ? { tools: toolsToRender } : {}),
      signal
    })
  }

  // Scope unwinding is LIFO — registered after the `removeEventListener`
  // defer above so this runs before the listener detach.
  let rollbackOnUnwind = false
  scope.defer(() => (rollbackOnUnwind ? session.rollback(turn) : session.releaseTurn(turn)))

  // A seed starts a chat that has no cache yet; a chat that has one keeps it.
  // The addon ignores `baseCacheKey` on a model loaded with sharing off and
  // skips a missing source silently, so both are checked here first.
  let baseCacheKey: string | undefined
  if (seedFrom !== undefined && turn.createdCache) {
    if ((modelConfig as { cacheShareAcrossKeys?: boolean }).cacheShareAcrossKeys !== true) {
      throw new KvCacheSeedSharingDisabledError(modelId)
    }
    const sourcePath = resolveCacheFilePath(cacheRoot, modelId, configHash, seedFrom)
    try {
      await fs.promises.access(sourcePath)
    } catch (error) {
      // Only a missing file is "not found"; a permission or I/O error keeps its cause.
      if ((error as { code?: string }).code !== 'ENOENT') throw error
      throw new KvCacheSeedSourceNotFoundError(seedFrom, modelId)
    }
    baseCacheKey = sourcePath
  } else if (seedFrom !== undefined) {
    requestLogger.debug(`[kv-cache] seedFrom ignored: "${kvCache}" already has a cache`)
  }

  logMessagesToAddon(prompt, 'PROMPT_SEND')

  let result: ProcessModelResponseResult
  try {
    result = yield* processModelResponse(
      model,
      signal,
      prompt,
      toolsToRender,
      mergedGenerationParams,
      {
        cacheKey: turn.cachePath,
        ...(prefill !== undefined && { prefill }),
        ...(baseCacheKey !== undefined && { baseCacheKey })
      },
      dialect,
      setActiveResponse
    )
  } catch (error) {
    // A file the addon cannot load would fail every later request on its key
    // the same way, so the turn drops it and the next one starts cold.
    if (isCacheLoadFailure(error, turn.cachePath)) {
      requestLogger.warn(
        `[kv-cache] Cache file failed to load; removing it. path=${turn.cachePath}`
      )
      rollbackOnUnwind = true
    }
    throw error
  }

  if (typeof kvCache === 'string') {
    // Custom-key path: the file holds whatever the addon kept, cancelled and
    // stopped turns included.
    await saveCacheFile(model, turn.cachePath, requestLogger)
    await session.commitTurn(turn, { kind: 'static' })
    return result
  }

  // Auto-cache path.
  if (prefill && !signal.aborted && !result.stoppedAtContextBoundary) {
    await saveCacheFile(model, turn.cachePath, requestLogger)
    const cacheInfo = await getCurrentCacheInfo(
      cacheRoot,
      modelId,
      configHash,
      history.map(toCacheMessage).map(normalizeCacheMessage),
      toolsActive ? toolsToRender : undefined
    )
    await session.commitTurn(
      turn,
      // Renaming to the held path would reacquire its non-reentrant write lock.
      cacheInfo.cachePath === turn.cachePath
        ? { kind: 'static' }
        : { kind: 'autoRename', targetCachePath: cacheInfo.cachePath }
    )
    return result
  }
  // Tool-call turns: the auto-cache key is derived from
  // `result.responseText`, which here is raw tool-call markup rather
  // than a clean assistant message. There's no safe post-response key
  // to rename to, so the deferred rollback drops the turn, unwritten. Once
  // we support auto-cache for structured assistant/tool turns,
  // this becomes a normal commit path.
  if (result.toolCalls.length > 0) {
    logger.warn(
      `[kv-cache] Auto cache tool-call turn; rolling back to avoid disk leak. path=${turn.cachePath}`
    )
    rollbackOnUnwind = true
    return result
  }

  const shouldRename = shouldCommitCachedTurn({
    aborted: signal.aborted,
    producedTokens: result.producedTokens,
    generatedTokens: result.stats?.generatedTokens,
    predict: mergedGenerationParams?.predict ?? (modelConfig as { predict?: number }).predict,
    stoppedAtContextBoundary: result.stoppedAtContextBoundary
  })
  if (!shouldRename) {
    // A cancelled, empty or cut-off reply is not one the caller will send
    // back as-is, so there is no post-response key to move to. The file stays
    // under the history it was found by, holding what the addon kept. A first
    // turn found no file, and one it wrote now would only be rolled back.
    if (!turn.createdCache) await saveCacheFile(model, turn.cachePath, requestLogger)
    return result
  }

  await saveCacheFile(model, turn.cachePath, requestLogger)
  const savedHistory = buildAutoCacheSaveHistory(history.map(toCacheMessage), result.responseText)
  const postResponseCacheInfo = await getCurrentCacheInfo(
    cacheRoot,
    modelId,
    configHash,
    savedHistory,
    toolsActive ? toolsToRender : undefined
  )

  await session.commitTurn(turn, {
    kind: 'autoRename',
    targetCachePath: postResponseCacheInfo.cachePath
  })

  return result
}

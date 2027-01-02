import { requestParent } from '@/schemas/plugin'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import { requestParams } from '@/schemas/request-base'
import LlmLlamacpp from '@qvac/llm-llamacpp'
import {
  definePlugin,
  defineHandler,
  finetuneRequestSchema,
  batchCompletionStreamRequestSchema,
  batchCompletionStreamResponseSchema,
  completionStreamRequestSchema,
  completionStreamResponseSchema,
  calcTokensRequestSchema,
  calcTokensResponseSchema,
  finetuneResponseSchema,
  translateRequestSchema,
  translateResponseSchema,
  ModelType,
  llmConfigBaseSchema,
  ADDON_LLM,
  type BatchCompletionEvent,
  type CompletionEvent,
  type CreateModelParams,
  type PluginCapabilities,
  type PluginModelResult,
  type ResolveContext,
  type Tool,
  type ToolDialect,
  type LlmConfig,
  type LlmConfigInput
} from '@/schemas/index'
import { createStreamLogger, registerAddonLogger, getEngineLogger } from '@/logging/index'
import { getFirstShardPath } from '@/utils/index'
import { getModelParallel } from '@/utils/config-transform'
import { completion } from '@/plugins/builtin/llamacpp-completion/ops/completion-stream'
import { batchCompletion } from '@/plugins/builtin/llamacpp-completion/ops/batch-completion-stream'
import { finetune } from '@/plugins/builtin/llamacpp-completion/ops/finetune'
import { calcTokens } from '@/plugins/builtin/llamacpp-completion/ops/calc-tokens'
import { translate } from '@/plugins/ops/translate'
import { transformLlmConfig } from '@/plugins/builtin/llamacpp-completion/transform'
import { llmFitRequest } from '@/plugins/builtin/llamacpp-completion/fit'
import { attachModelExecutionMs } from '@/profiling/model-execution'
import { getModelConfig } from '@/runtime/model-registry'
import { createCompletionNormalizer } from '@/utils/completion-normalizer'
import { detectToolDialect } from '@/utils/tool-integration'
import { getRequestRegistry, withRequestContext } from '@/runtime/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { ContextOverflowError } from '@/errors/index'
import {
  isAddonContextOverflowError,
  parseContextOverflowMessage
} from '@/plugins/builtin/llamacpp-completion/ops/context-overflow'
import { stoppedByLength } from '@/plugins/builtin/llamacpp-completion/ops/completion-stats'
import { isMobile } from '@/runtime/state'
import { stripMultiGpuKeys } from '@/utils/multi-gpu-mobile'
import { resolveDeferredTools, toWireTool } from '@/utils/tools/defer'
import { callableTools } from '@/utils/tools/tool-choice'

function createLlmModel(
  modelId: string,
  modelPath: string,
  llmConfig: LlmConfig,
  projectionModelPath?: string,
  draftModelPath?: string
) {
  const logger = createStreamLogger(modelId, ModelType.llamacppCompletion)
  registerAddonLogger(modelId, ModelType.llamacppCompletion, logger)
  const llmConfigStrings = transformLlmConfig(llmConfig)
  if (draftModelPath) llmConfigStrings['spec_draft_model'] = draftModelPath

  if (isMobile()) {
    const stripped = stripMultiGpuKeys(llmConfigStrings, true)
    if (stripped.length > 0) {
      getEngineLogger().warn(
        `[${ModelType.llamacppCompletion}:${modelId}] Removing unsupported mobile parameters: ${stripped.join(', ')}`
      )
    }
  }

  // Addon overflow flag: at a single slot the addon throws when driven over
  // capacity, at parallel>1 it queues the surplus. Not on the SDK surface.
  const rejectWhenBusy = getModelParallel(llmConfig) <= 1

  const model = new LlmLlamacpp({
    files: {
      model: [getFirstShardPath(modelPath)],
      ...(projectionModelPath && { projectionModel: projectionModelPath })
    },
    config: llmConfigStrings,
    logger,
    opts: { stats: true, rejectWhenBusy }
  })

  return { model }
}

function wrapBatchEvents(id: string, events: CompletionEvent[]) {
  return events.map((event) => ({ id, event }))
}

function createBatchNormalizer(
  request: {
    captureThinking?: boolean | undefined
    emitRawDeltas?: boolean | undefined
    toolDialect?: ToolDialect | undefined
  },
  dialect: ToolDialect,
  tools: Tool[],
  toolsActive: boolean
) {
  const capabilities: PluginCapabilities = {
    toolCalling: toolsActive && tools.length > 0 ? 'textParse' : 'none',
    thinkingFraming: request.captureThinking ? 'thinkTags' : 'none'
  }

  return createCompletionNormalizer({
    capabilities,
    tools: toolsActive ? tools : [],
    captureThinking: request.captureThinking ?? false,
    emitRawDeltas: request.emitRawDeltas ?? false,
    toolDialect: request.toolDialect ?? dialect
  })
}

export const llmPlugin = definePlugin({
  modelType: ModelType.llamacppCompletion,
  displayName: 'LLM (llama.cpp)',
  addonPackage: ADDON_LLM,
  loadConfigSchema: llmConfigBaseSchema,
  fitRequest: llmFitRequest,
  assessFit: LlmLlamacpp.assessFit,

  async resolveConfig(cfg: LlmConfigInput, ctx: ResolveContext) {
    const { projectionModelSrc, draftModelSrc, ...llmConfig } = cfg

    if (!projectionModelSrc && !draftModelSrc) {
      return { config: llmConfig }
    }

    const [projectionModelPath, draftModelPath] = await Promise.all([
      projectionModelSrc ? ctx.resolveModelPath(projectionModelSrc) : Promise.resolve(undefined),
      draftModelSrc ? ctx.resolveModelPath(draftModelSrc) : Promise.resolve(undefined)
    ])
    return {
      config: llmConfig,
      artifacts: {
        ...(projectionModelPath ? { projectionModelPath } : {}),
        ...(draftModelPath ? { draftModelPath } : {})
      }
    }
  },

  createModel(params: CreateModelParams): PluginModelResult {
    const llmConfig = (params.modelConfig ?? {}) as LlmConfig

    const { model } = createLlmModel(
      params.modelId,
      params.modelPath,
      llmConfig,
      params.artifacts?.['projectionModelPath'],
      params.artifacts?.['draftModelPath']
    )

    return { model }
  },

  provides: [
    CAPABILITY_CONTRACTS.completion,
    CAPABILITY_CONTRACTS.fineTuning,
    CAPABILITY_CONTRACTS.translation
  ],
  handlers: {
    calcTokens: defineHandler({
      requestSchema: calcTokensRequestSchema,
      responseSchema: calcTokensResponseSchema,
      streaming: false,
      handler: calcTokens
    }),
    batchCompletionStream: defineHandler({
      requestSchema: batchCompletionStreamRequestSchema,
      responseSchema: batchCompletionStreamResponseSchema,
      streaming: true,
      // Request-scope: a model-wide cancel would kill concurrent batching peers.
      cancel: { scope: 'request', hard: true },

      handler: async function* (request, _inputStream, context) {
        const dialect = request.toolDialect ?? detectToolDialect(request.modelId)
        const modelCfg = getModelConfig(request.modelId)
        const toolsActive = (modelCfg as { tools?: boolean }).tools === true
        // Parse against what each prompt renders: with deferred tools that
        // includes whatever an earlier `tool_search` loaded.
        const toolsByPosition = request.prompts.map((prompt) =>
          callableTools(
            resolveDeferredTools(prompt.tools, prompt.history, prompt.toolSearch)?.toolsToRender ??
              prompt.tools?.map(toWireTool) ??
              [],
            prompt.generationParams?.toolChoice
          )
        )
        const toolsById = new Map<string, Tool[]>()
        const normalizers = new Map<string, ReturnType<typeof createCompletionNormalizer>>()
        const bufferedEvents: BatchCompletionEvent[] = []
        let ids: string[] = []

        function registerIds(addonIds: string[]) {
          ids = addonIds
          for (const [index, id] of addonIds.entries()) {
            toolsById.set(id, toolsByPosition[index] ?? [])
          }
        }

        function getNormalizer(id: string) {
          let normalizer = normalizers.get(id)
          if (!normalizer) {
            normalizer = createBatchNormalizer(
              request,
              dialect,
              toolsById.get(id) ?? [],
              toolsActive
            )
            normalizers.set(id, normalizer)
          }
          return normalizer
        }

        // Batches share the completion lane at the `parallel` cap. The cap counts
        // requests, not the prompts inside a batch (the addon schedules those).
        const parallel = getModelParallel(modelCfg as { parallel?: number })
        await using ctx = await getRequestRegistry().begin({
          requestId: request.requestId ?? generateRandomRequestId(),
          sessionId: request.sessionId,
          ...requestParent(context),
          kind: 'batchCompletion',
          modelId: request.modelId,
          maxConcurrentPerModel: parallel
        })
        const requestLogger = withRequestContext(getEngineLogger(), ctx)

        // Boolean(...) keeps `ctx.signal.aborted` a boolean so the later
        // aborted checks aren't narrowed to false by this guard.
        const abortedBeforeRun = Boolean(ctx.signal.aborted)
        if (abortedBeforeRun) {
          const abortedIds = request.prompts.map((prompt, index) => prompt.id ?? String(index))
          yield {
            type: 'batchCompletionStream' as const,
            done: true,
            ids: abortedIds,
            events: abortedIds.flatMap((id) =>
              wrapBatchEvents(id, getNormalizer(id).finish({ stopReason: 'cancelled' as const }))
            )
          }
          return
        }

        const stream = batchCompletion(
          {
            modelId: request.modelId,
            prompts: request.prompts
          },
          { signal: ctx.signal, scope: ctx.scope, logger: requestLogger }
        )

        try {
          let result = await stream.next()

          while (!result.done) {
            if (result.value.type === 'ids') {
              registerIds(result.value.ids)
              yield {
                type: 'batchCompletionStream' as const,
                ids,
                events: []
              }
            } else {
              const { id, token } = result.value
              const events = wrapBatchEvents(id, getNormalizer(id).push(token))
              if (request.stream ?? true) {
                yield {
                  type: 'batchCompletionStream' as const,
                  events
                }
              } else {
                bufferedEvents.push(...events)
                ctx.touch()
              }
            }
            result = await stream.next()
          }

          const { modelExecutionMs, stats, results } = result.value
          const terminalEvents: BatchCompletionEvent[] = []

          for (const batchResult of results) {
            const normalizer = getNormalizer(batchResult.id)
            if (normalizer.getAccumulated().rawText.length === 0 && batchResult.output.length > 0) {
              terminalEvents.push(
                ...wrapBatchEvents(batchResult.id, normalizer.push(batchResult.output))
              )
            }
            // Stats are batch-level (the addon reports one aggregate
            // snapshot, not per prompt), so they ride the top-level `stats`
            // field on the done frame below — NOT each prompt's terminal.
            terminalEvents.push(
              ...wrapBatchEvents(
                batchResult.id,
                normalizer.finish({
                  ...(ctx.signal.aborted && {
                    stopReason: 'cancelled' as const
                  })
                })
              )
            )
          }

          const finalEvents =
            (request.stream ?? true) ? terminalEvents : [...bufferedEvents, ...terminalEvents]

          yield attachModelExecutionMs(
            {
              type: 'batchCompletionStream' as const,
              done: true,
              ids,
              events: finalEvents,
              ...(stats && { stats })
            },
            modelExecutionMs
          )
        } catch (err) {
          if (isAddonContextOverflowError(err)) {
            throw new ContextOverflowError(
              parseContextOverflowMessage(err instanceof Error ? err.message : ''),
              request.modelId,
              err
            )
          }
          // Once the registry accepts cancellation, the request signal owns the
          // terminal outcome. The addon may reject with different shapes
          // depending on whether native sequences were active or queued; those
          // transport details must not change the SDK cancellation contract.
          if (ctx.signal.aborted) {
            const cancelledIds =
              ids.length > 0
                ? ids
                : request.prompts.map((prompt, index) => prompt.id ?? String(index))
            const cancelledTerminals = cancelledIds.flatMap((id) =>
              wrapBatchEvents(id, getNormalizer(id).finish({ stopReason: 'cancelled' as const }))
            )
            yield {
              type: 'batchCompletionStream' as const,
              done: true,
              ids: cancelledIds,
              events:
                (request.stream ?? true)
                  ? cancelledTerminals
                  : [...bufferedEvents, ...cancelledTerminals]
            }
            return
          }
          throw err
        } finally {
          await stream.return?.(undefined as never)
        }
      }
    }),

    completionStream: defineHandler({
      requestSchema: completionStreamRequestSchema,
      responseSchema: completionStreamResponseSchema,
      streaming: true,
      // Request-scope: a model-wide cancel would kill concurrent batching peers.
      cancel: { scope: 'request', hard: true },

      handler: async function* (request, _inputStream, context) {
        const modelCfg = getModelConfig(request.modelId)
        const toolsActive =
          (request.tools?.length ?? 0) > 0 && (modelCfg as { tools?: boolean }).tools === true

        const capabilities: PluginCapabilities = {
          toolCalling: toolsActive ? 'textParse' : 'none',
          thinkingFraming: request.captureThinking ? 'thinkTags' : 'none'
        }

        // Dialect runs regardless of tool availability — thinking/content
        // stripping is needed even on plain completions.
        const dialect = request.toolDialect ?? detectToolDialect(request.modelId)

        // Deferred tools add the built-in `tool_search`, which the request does not hold.
        const tools = request.tools ?? []
        const rendered =
          resolveDeferredTools(request.tools, request.history, request.toolSearch)?.toolsToRender ??
          []
        const builtIn = rendered.filter((tool) => !tools.some((own) => own.name === tool.name))

        const normalizer = createCompletionNormalizer({
          capabilities,
          tools: callableTools([...tools, ...builtIn], request.generationParams?.toolChoice),
          captureThinking: request.captureThinking ?? false,
          emitRawDeltas: request.emitRawDeltas ?? false,
          toolDialect: dialect
        })

        // Open a request-scoped lifecycle. The registry is the single
        // source of truth for "is this turn cancelled?" — we plumb the
        // signal into `completion()` and expose `requestId` so the
        // caller can target this run with `cancel({ requestId })`.
        // Falls back to a generated id if the caller didn't send one.
        // Admit up to `parallel` jobs. Disk-KV-cache turns share this lane too;
        // same-file writes serialise per cache path inside the KV-cache session.
        const parallel = getModelParallel(modelCfg as { parallel?: number })
        await using ctx = await getRequestRegistry().begin({
          requestId: request.requestId ?? generateRandomRequestId(),
          sessionId: request.sessionId,
          ...requestParent(context),
          kind: 'completion',
          modelId: request.modelId,
          maxConcurrentPerModel: parallel
        })

        const requestLogger = withRequestContext(getEngineLogger(), ctx)

        // begin() can return already-aborted when the caller cancels while
        // this completion is queued behind another same-model one. It never
        // decoded, so it must not touch the shared native context — emit a
        // cancelled terminal and return. Boolean(...) keeps ctx.signal.aborted
        // a boolean so the mid-stream check below isn't narrowed to false.
        const abortedBeforeRun = Boolean(ctx.signal.aborted)
        if (abortedBeforeRun) {
          yield {
            type: 'completionStream' as const,
            done: true,
            events: normalizer.finish({ stopReason: 'cancelled' as const })
          }
          return
        }

        const stream = completion(
          {
            history: request.history,
            modelId: request.modelId,
            kvCache: request.kvCache,
            prefill: request.prefill,
            seedFrom: request.seedFrom,
            ...(toolsActive && request.tools && { tools: request.tools }),
            ...(request.toolSearch && { toolSearch: request.toolSearch }),
            ...(request.generationParams && { generationParams: request.generationParams }),
            ...(toolsActive && { toolDialect: dialect }),
            ...(request.responseFormat && { responseFormat: request.responseFormat })
          },
          { signal: ctx.signal, scope: ctx.scope, logger: requestLogger }
        )

        try {
          const batchedEvents: CompletionEvent[] = []
          let result = await stream.next()

          while (!result.done) {
            const chunk = result.value
            if ('logprobs' in chunk) {
              normalizer.logprobs(chunk.logprobs)
              result = await stream.next()
              continue
            }
            const events = normalizer.push(chunk.token)

            if (request.stream) {
              yield {
                type: 'completionStream' as const,
                events
              }
            } else {
              batchedEvents.push(...events)
              ctx.touch()
            }
            result = await stream.next()
          }

          const { modelExecutionMs, stats, toolCalls, stoppedAtContextBoundary, stopReason } =
            result.value
          // Cancellation rides the done path: observable via the last event's
          // stopReason; client aggregates reject with InferenceCancelledError.
          const cancelled = ctx.signal.aborted
          // EOS tokens are not decoded by llama_decode, so n_eval (and
          // therefore stats.generatedTokens) counts only real decode calls.
          // Positive prediction-budget exhaustion and a full context window
          // both map to stopReason "length"; cancellation takes precedence.
          const effectivePredict =
            request.generationParams?.predict ?? (modelCfg as LlmConfig).predict
          const lengthStop = stoppedByLength({
            cancelled,
            effectivePredict,
            generatedTokens: stats?.generatedTokens,
            stoppedAtContextBoundary
          })
          const terminalEvents = normalizer.finish({
            ...(stats && { stats }),
            ...(toolCalls.length > 0 && { toolCalls }),
            ...(stopReason && { stopReason }),
            ...(cancelled && { stopReason: 'cancelled' as const }),
            ...(lengthStop && { stopReason: 'length' as const })
          })

          if (!request.stream) {
            batchedEvents.push(...terminalEvents)
          }

          const finalEvents = request.stream ? terminalEvents : batchedEvents

          yield attachModelExecutionMs(
            {
              type: 'completionStream' as const,
              done: true,
              events: finalEvents
            },
            modelExecutionMs
          )
        } catch (err) {
          // Classify a structured ContextOverflow first, even under an aborted
          // signal, so a real overflow racing a cancel surfaces as a typed
          // ContextOverflowError.

          if (isAddonContextOverflowError(err)) {
            throw new ContextOverflowError(
              parseContextOverflowMessage(err instanceof Error ? err.message : ''),
              request.modelId,
              err
            )
          }
          // Context overflow is classified above. For every other error after
          // accepted cancellation, the request signal owns the terminal outcome
          // regardless of the addon's active/queued error shape.
          if (ctx.signal.aborted) {
            yield attachModelExecutionMs(
              {
                type: 'completionStream' as const,
                done: true,
                events: normalizer.finish({ stopReason: 'cancelled' as const })
              },
              // The error path has no model execution time to report; omit it
              // rather than claim 0.
              undefined
            )
            return
          }
          throw err
        } finally {
          await stream.return?.(undefined as never)
        }
      }
    }),

    finetune: defineHandler({
      requestSchema: finetuneRequestSchema,
      responseSchema: finetuneResponseSchema,
      streaming: false,
      // Reality matches addon: llama.cpp exposes `model.cancel()` for
      // the running finetune job, so we flip from `scope: "none"` to
      // `{ scope: "model", hard: true }`. The `startFinetune` op
      // forwards the registry's abort signal to that call; the broad
      // `cancel({ modelId, kind: "finetune" })` and legacy
      // `cancelFinetune(modelId)` paths both flow through the
      // registry.
      cancel: { scope: 'model', hard: true },

      handler: function (request, _inputStream, context) {
        return finetune(request, undefined, context)
      }
    }),

    translate: defineHandler({
      requestSchema: translateRequestSchema,
      responseSchema: translateResponseSchema,
      streaming: true,
      // LLM translate cancels its own run (request-scoped), like completion.
      cancel: { scope: 'request', hard: true },

      handler: async function* (request, _inputStream, context) {
        const stream = translate(
          requestParams(request),
          request.requestId,
          request.sessionId,
          context
        )
        try {
          let result = await stream.next()

          while (!result.done) {
            yield {
              type: 'translate' as const,
              token: result.value
            }
            result = await stream.next()
          }

          const { modelExecutionMs, stats } = result.value
          yield attachModelExecutionMs(
            {
              type: 'translate' as const,
              token: '',
              done: true,
              ...(stats && { stats })
            },
            modelExecutionMs
          )
        } catch (err) {
          // Same addon, same overflow path as `completionStream`. Wrap so
          // translate consumers can `instanceof ContextOverflowError` too.
          if (isAddonContextOverflowError(err)) {
            throw new ContextOverflowError(
              parseContextOverflowMessage(err instanceof Error ? err.message : ''),
              request.modelId,
              err
            )
          }
          throw err
        } finally {
          await stream.return?.(undefined as never)
        }
      }
    })
  },

  logging: {
    module: () => import('@qvac/llm-llamacpp/addonLogging'),
    namespace: ModelType.llamacppCompletion
  }
})

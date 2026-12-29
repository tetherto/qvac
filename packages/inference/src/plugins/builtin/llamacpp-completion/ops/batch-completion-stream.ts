import type { AbortSignal } from 'bare-abort-controller'
import type {
  BatchCompletionStreamPrompt,
  CompletionStats,
  HistoryContent,
  Tool
} from '@/schemas/index'
import { getModel, getModelConfig, type AnyModel } from '@/runtime/model-registry'
import type { DisposableScope } from '@/runtime/disposable-scope'
import type { Logger } from '@/logging/types'
import { getEngineLogger } from '@/logging/index'
import { nowMs } from '@/profiling/index'
import { buildStreamResult } from '@/profiling/model-execution'
import type { LlmStats } from '@/utils/addon-responses'
import {
  seedConfiguredSystemPrompt,
  transformMessages
} from '@/plugins/builtin/llamacpp-completion/ops/completion-stream'
import {
  toNativeGenerationParams,
  type NativeGenerationParams
} from '@/plugins/builtin/llamacpp-completion/generation-params'
import { normalizeCompletionStats } from '@/plugins/builtin/llamacpp-completion/ops/completion-stats'
import { prependToolsToHistory } from '@/utils/tool-integration'
import { resolveDeferredTools, toWireTool, type DeferredResolution } from '@/utils/tools/defer'
import { stripThinkingOpener } from '@/utils/response-format'
import { resolveBatchMediaContent } from '@/plugins/builtin/llamacpp-completion/ops/media-content'

const logger = getEngineLogger()

type AddonBatchOutputChunk = {
  id: string
  chunk: string
}

type BatchCompletionRunOptions = {
  generationParams: NativeGenerationParams
}

type HistoryMessage = {
  role: string
  content: HistoryContent
}

type AddonBatchMessage = ReturnType<typeof transformMessages>[number]

type AddonBatchPrompt = {
  id?: string
  prompt: AddonBatchMessage[]
  runOptions?: BatchCompletionRunOptions
}

type AddonBatchResponse = {
  ids: string[]
  stats?: LlmStats
  iterate(): AsyncIterable<unknown>
  await(): Promise<BatchModelResult[]>
  cancel(): Promise<void>
}

type BatchModelEvent = { type: 'ids'; ids: string[] } | { type: 'token'; id: string; token: string }

type BatchModelResult = {
  id: string
  output: string
}

type BatchModelStreamResult = {
  ids: string[]
  results: BatchModelResult[]
  modelExecutionMs: number
  stats?: CompletionStats
}

type BatchPromptRenderOptions = {
  toolsEnabled: boolean
  modelConfig: unknown
}

async function runBatchModel(
  model: AnyModel,
  prompts: AddonBatchPrompt[],
  signal: { aborted: boolean }
) {
  const run = model.run.bind(model) as unknown as (
    prompts: AddonBatchPrompt[]
  ) => Promise<AddonBatchResponse>

  const resolved = await resolveBatchMediaContent(prompts)
  // A cancel that lands while the browser reads media files must stop here.
  if (signal.aborted) throw new Error('The request was cancelled before the model ran')
  return run(resolved)
}

function renderPromptHistory(
  prompt: BatchCompletionStreamPrompt,
  history: HistoryMessage[],
  deferred: DeferredResolution | null,
  options: BatchPromptRenderOptions
) {
  const tools =
    options.toolsEnabled && prompt.tools && prompt.tools.length > 0
      ? (deferred?.toolsToRender ?? prompt.tools.map(toWireTool))
      : undefined
  let historyWithTools: Array<HistoryMessage | Tool> = history

  if (tools) {
    historyWithTools = prependToolsToHistory(history, tools)
  }

  return transformMessages(historyWithTools)
}

function buildBatchPrompt(
  prompt: BatchCompletionStreamPrompt,
  options: BatchPromptRenderOptions
): AddonBatchPrompt {
  const history = seedConfiguredSystemPrompt(prompt.history, options.modelConfig)
  const deferred = resolveDeferredTools(prompt.tools, history, prompt.toolSearch)
  return {
    ...(prompt.id !== undefined && { id: prompt.id }),
    prompt: renderPromptHistory(prompt, history, deferred, options),
    runOptions: {
      generationParams: toNativeGenerationParams(prompt.generationParams, prompt.responseFormat)
    }
  }
}

function isBatchOutputChunk(output: unknown): output is AddonBatchOutputChunk {
  return (
    output !== null &&
    typeof output === 'object' &&
    'id' in output &&
    'chunk' in output &&
    typeof output.id === 'string' &&
    typeof output.chunk === 'string'
  )
}

export async function* batchCompletion(
  params: {
    modelId: string
    prompts: BatchCompletionStreamPrompt[]
  },
  opts: {
    signal: AbortSignal
    scope: DisposableScope
    logger?: Logger
  }
): AsyncGenerator<BatchModelEvent, BatchModelStreamResult, unknown> {
  const { modelId, prompts } = params
  const { signal, scope } = opts
  const requestLogger = opts.logger ?? logger
  const model = getModel(modelId)
  const modelConfig = getModelConfig(modelId)
  const renderOptions: BatchPromptRenderOptions = {
    toolsEnabled: (modelConfig as { tools?: boolean }).tools === true,
    modelConfig
  }

  // Cancel via the batch response, mirroring completion(): the addon routes
  // response.cancel() to cancelJob for this batch group only, so a concurrent
  // peer batch or completion on the same model keeps decoding.
  let activeResponse: { cancel(): Promise<void> } | null = null
  const cancelActive = () => {
    activeResponse?.cancel().catch((err: unknown) => {
      requestLogger.warn(
        `[cancel] batch response.cancel() rejected during abort for modelId=${modelId}: ${err instanceof Error ? err.message : String(err)}`
      )
    })
  }
  const onAbort = () => cancelActive()
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  scope.defer(() => {
    signal.removeEventListener('abort', onAbort)
    activeResponse = null
  })

  const addonPrompts = prompts.map((prompt) => buildBatchPrompt(prompt, renderOptions))
  const modelStart = nowMs()
  const response = await runBatchModel(model, addonPrompts, signal)
  activeResponse = response
  if (signal.aborted) cancelActive()
  const ids = response.ids

  const unstartedJsonIds = new Set(
    ids.filter((_, index) => addonPrompts[index]?.runOptions?.generationParams.json_schema)
  )

  yield { type: 'ids', ids }

  for await (const output of response.iterate()) {
    if (!isBatchOutputChunk(output)) continue
    const atJsonStart = unstartedJsonIds.delete(output.id)
    yield {
      type: 'token',
      id: output.id,
      token: atJsonStart ? stripThinkingOpener(output.chunk) : output.chunk
    }
  }

  const results = await response.await()
  const modelExecutionMs = nowMs() - modelStart
  const stats = normalizeCompletionStats(response.stats)

  return {
    ...buildStreamResult(modelExecutionMs, stats),
    ids,
    results
  }
}

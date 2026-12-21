import type {
  GetLoadedModelInfoRequest,
  GetLoadedModelInfoResponse,
  LoadedModelInfo
} from '@/schemas/index'
import { getModelEntry } from '@/runtime/model-registry'
import { ModelType } from '@/schemas/model-types'
import { readDecisionInfo } from '@/plugins/builtin/llamacpp-decision/info'
import type { DecisionInfo } from '@/schemas/decision'
import { getPlugin } from '@/plugins/registry'
import { selectedModelCapability } from '@/plugins/capabilities'
import { detectToolDialect } from '@/utils/tool-integration'
import { ModelNotFoundError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { sharedPathForLink } from '@/utils/cache/model-links'

const logger = getEngineLogger()

// A failing addon info() leaves `decision` out instead of failing the whole lookup.
function tryReadDecisionInfo(modelId: string, model: unknown): DecisionInfo | undefined {
  try {
    return readDecisionInfo(model)
  } catch (error) {
    logger.warn(
      `getLoadedModelInfo: could not read decision info for "${modelId}": ${error instanceof Error ? error.message : String(error)}`
    )
    return undefined
  }
}

export function handleGetLoadedModelInfo(
  request: GetLoadedModelInfoRequest
): GetLoadedModelInfoResponse {
  const { modelId } = request

  const entry = getModelEntry(modelId)
  if (!entry) {
    throw new ModelNotFoundError(modelId)
  }

  const plugin = getPlugin(entry.local.modelType)
  if (!plugin) {
    logger.warn(
      `getLoadedModelInfo: no plugin registered for modelType "${entry.local.modelType}" on loaded model "${modelId}"`
    )
  }

  const selected = selectedModelCapability(entry.local.modelType, entry.local.loadedConfig)
  const handlers = Object.keys(plugin?.handlers ?? {}).filter(
    (name) => !selected || selected.operations.includes(name)
  )

  const fitProbe = entry.local.fitProbe
  const decision =
    entry.local.modelType === ModelType.llamacppDecision
      ? tryReadDecisionInfo(modelId, entry.local.model)
      : undefined

  const info: LoadedModelInfo = {
    modelId: entry.id,
    modelType: entry.local.modelType,
    handlers,
    loadedAt: entry.local.loadedAt,
    leaseCount: entry.leases.size,
    ...(plugin && { displayName: plugin.displayName }),
    ...(plugin && { addonPackage: plugin.addonPackage }),
    ...(entry.local.name && { name: entry.local.name }),
    // The shared file getModelInfo names, not this app's link to it.
    ...(entry.local.path && { path: sharedPathForLink(entry.local.path) ?? entry.local.path }),
    ...(handlers.includes('completionStream') && {
      toolDialect: detectToolDialect(modelId)
    }),
    ...(decision && { decision }),
    ...(fitProbe !== undefined && { fitProbe })
  }

  return { type: 'getLoadedModelInfo', info }
}

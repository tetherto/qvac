import type {
  LoadModelRequest,
  LoadModelResponse,
  ModelProgressUpdate,
  ReloadConfigRequest
} from '@/schemas/index'
import {
  normalizeModelType,
  PROFILING_KEY,
  OPERATION_EVENT_KEY,
  type OperationEvent
} from '@/schemas/index'
import { loadModel } from '@/plugins/ops/load-model'
import { withModelWorkLock } from '@/runtime/model-work-lock'
import { createResolveSession, type ResolveSession } from '@/handlers/load-model/resolve-session'
import { attachModelFileHolds } from '@/runtime/model-file-holds'
import { nowMs, generateProfileId } from '@/profiling/clock'
import { getModelEntry, updateModelConfig } from '@/runtime/model-registry'
import {
  generateShortHash,
  canonicalConfigString,
  kvCacheIdentityConfig,
  recordKvCacheDirId,
  transformConfigForReload
} from '@/utils/index'
import { buildDownloadProfilingFields } from '@/handlers/load-model/types'
import { readBackendDiagnostics } from '@/profiling/backend-diagnostics'
import {
  ConfigReloadNotSupportedError,
  HuggingFaceTokenRejectedError,
  HuggingFaceTokenRequiredError,
  InferenceCancelledError,
  ModelFitRefusedError,
  ModelLeasedError,
  ModelReconfiguredError,
  ModelTypeMismatchError,
  ModelNotFoundError,
  ModelLoadFailedError,
  PluginLoadConfigValidationFailedError,
  PluginNotFoundError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { withoutBackendsDir } from '@/utils/backends-dir'
import { formatZodError } from '@/utils/zod-error'
import { getPlugin } from '@/plugins/index'
import { getRequestRegistry, withRequestContext } from '@/runtime/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { resolveSessionId } from '@/runtime/session-id'
import { markModelLoadSettled, markModelLoading } from '@/runtime/readiness'

const logger = getEngineLogger()

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handleLoadModel(
  request: LoadModelRequest,
  progressCallback?: (update: ModelProgressUpdate) => void
): Promise<LoadModelResponse> {
  if (isReloadConfigRequest(request)) {
    return handleConfigReload(request)
  }

  const {
    modelSrc,
    modelName,
    seed,
    sha256Checksum,
    fallbackSrc,
    requireHttpChecksum,
    requireSecureTransport
  } = request
  const canonicalModelType = normalizeModelType(request.modelType)

  const profilingMeta = (request as Record<string, unknown>)[PROFILING_KEY] as
    { enabled?: boolean; id?: string } | undefined
  const profilingEnabled = profilingMeta?.enabled !== false && !!profilingMeta

  const requestId = request.requestId ?? generateRandomRequestId()
  const sessionId = resolveSessionId(request)
  // The registry context is opened without a `modelId`, so a cancel by
  // model ID fired before the load completes is a no-op instead of matching
  // a half-built entry. Cancel by `requestId` works from `begin(...)` on.
  await using ctx = await getRequestRegistry().begin({
    requestId,
    sessionId,
    kind: 'loadModel'
  })
  const log = withRequestContext(getEngineLogger(), ctx)
  log.debug(`loadModel start modelSrc=${String(modelSrc ?? '')}`)

  // Set while this load counts toward the model's `loading` readiness.
  let loadingModelId: string | undefined
  // Releases the file marks of a load that fails.
  let resolveSession: ResolveSession | undefined
  try {
    const requestModelConfig = request.modelConfig && withoutBackendsDir(request.modelConfig)
    const configStr = canonicalConfigString(requestModelConfig)
    const modelId = generateShortHash(`${request.modelType}:${modelSrc}:${configStr}`)
    markModelLoading(modelId, canonicalModelType)
    loadingModelId = modelId

    const plugin = getPlugin(canonicalModelType)
    if (!plugin) {
      throw new PluginNotFoundError(canonicalModelType)
    }

    let resolvedModelConfig = requestModelConfig ?? {}

    const parseResult = plugin.loadConfigSchema.safeParse(resolvedModelConfig)
    if (!parseResult.success) {
      throw new PluginLoadConfigValidationFailedError(
        canonicalModelType,
        formatZodError(parseResult.error)
      )
    }
    resolvedModelConfig = parseResult.data as Record<string, unknown>

    const totalLoadStart = profilingEnabled ? nowMs() : 0

    const session = createResolveSession({
      progressCallback,
      seed,
      profilingEnabled,
      signal: ctx.signal,
      requestBinding: {
        signal: ctx.signal,
        scope: ctx.scope,
        requestId,
        sessionId
      },
      security: { requireHttpChecksum, requireSecureTransport }
    })
    resolveSession = session

    const primaryResolve = session.resolvePrimaryModelPath(
      sha256Checksum === undefined ? modelSrc : { src: modelSrc, sha256Checksum },
      fallbackSrc
    )

    let resolvedModelPath: string
    let pluginResolveResult:
      Awaited<ReturnType<NonNullable<typeof plugin.resolveConfig>>> | undefined

    try {
      const pluginResolve = plugin.resolveConfig
        ? Promise.resolve().then(() =>
            plugin.resolveConfig!(
              resolvedModelConfig,
              session.createResolveContext(modelSrc, canonicalModelType, modelName)
            )
          )
        : undefined

      ;[resolvedModelPath, pluginResolveResult] = pluginResolve
        ? await Promise.all([primaryResolve, pluginResolve])
        : [await primaryResolve, undefined]
    } catch (error) {
      session.cancelAll()
      throw error
    }

    // Phase boundary between download and load. The bare load path
    // (`plugin.createModel(...)` / `model.load(false)`) does not accept
    // an abort signal, so cancel is honored at gates: here, if cancel
    // arrived during download / resolveConfig, and inside `loadModel`
    // after its fit check and again after the native load, where the
    // loaded model is unloaded instead of registered.
    if (ctx.signal.aborted) {
      throw new InferenceCancelledError(requestId)
    }
    ctx.startLoadDeadline()

    const kvCacheIdentityStr = canonicalConfigString(kvCacheIdentityConfig(requestModelConfig))
    await recordKvCacheDirId(
      modelId,
      generateShortHash(`${request.modelType}:${modelSrc}:${kvCacheIdentityStr}`)
    )

    let pluginArtifacts: Record<string, string> = {}
    if (pluginResolveResult) {
      resolvedModelConfig = pluginResolveResult.config
      if (pluginResolveResult.artifacts) {
        pluginArtifacts = pluginResolveResult.artifacts as Record<string, string>
      }
    }

    if ('modelPath' in pluginArtifacts) {
      throw new ModelLoadFailedError(
        'Plugin returned reserved key "modelPath" in artifacts; primary model resolution is engine-owned'
      )
    }

    // An empty resolved path is legitimate when the plugin opts out of
    // primary-model-path validation (bundled weights). For every other
    // plugin, an empty path means resolution failed and we must abort.
    if (!resolvedModelPath && !plugin.skipPrimaryModelPathValidation) {
      throw new ModelLoadFailedError('modelPath resolution failed')
    }

    const loadResult = await loadModel(
      {
        modelId,
        modelPath: resolvedModelPath,
        options: {
          ...request,
          modelType: canonicalModelType,
          modelConfig: resolvedModelConfig
        },
        artifacts: Object.keys(pluginArtifacts).length > 0 ? pluginArtifacts : undefined,
        modelName
      },
      {
        ...(profilingEnabled && { collectTiming: true }),
        request: { signal: ctx.signal, requestId },
        sessionId
      }
    )
    // Held while the model is loaded, so a removal from any process of this app skips it.
    if (getModelEntry(modelId)) attachModelFileHolds(modelId, session.takeFileHolds())

    if (ctx.signal.aborted) {
      throw new InferenceCancelledError(requestId)
    }

    const response: LoadModelResponse = {
      type: 'loadModel',
      success: true,
      modelId
    }

    if (profilingEnabled) {
      const totalLoadTimeMs = nowMs() - totalLoadStart
      const profileId = profilingMeta?.id ?? generateProfileId()

      const resolveResult = session.getAggregateResult()
      const { gauges, tags } = buildDownloadProfilingFields(
        resolveResult?.downloadStats,
        resolveResult?.sourceType
      )
      gauges['totalLoadTime'] = totalLoadTimeMs
      if (loadResult.timing?.modelInitializationTimeMs !== undefined) {
        gauges['modelInitializationTime'] = loadResult.timing.modelInitializationTimeMs
      }
      if (canonicalModelType) {
        tags['modelType'] = canonicalModelType
      }

      const operationEvent: OperationEvent = {
        op: 'loadModel',
        kind: 'handler',
        ms: totalLoadTimeMs,
        profileId,
        gauges: Object.keys(gauges).length > 0 ? gauges : undefined,
        tags: Object.keys(tags).length > 0 ? tags : undefined
      }
      const backend = readBackendDiagnostics(loadResult)
      if (backend) operationEvent.backend = backend

      ;(response as LoadModelResponse & { [OPERATION_EVENT_KEY]?: OperationEvent })[
        OPERATION_EVENT_KEY
      ] = operationEvent
    }

    loadingModelId = undefined
    markModelLoadSettled(modelId)
    return response
  } catch (error) {
    if (loadingModelId !== undefined) {
      markModelLoadSettled(loadingModelId, ctx.deadlineError ?? error)
    }
    // `InferenceCancelledError` rides the rejection path verbatim: the
    // client side wants a typed cancel error on the promise it `await`s,
    // not a `{ success: false, error }` envelope that surfaces as a
    // generic `ModelLoadFailedError`. Every other error keeps the
    // legacy `success: false` shape for backward compat with consumers
    // that switch on the envelope.
    if (error instanceof InferenceCancelledError) {
      log.info(`loadModel cancelled requestId=${requestId}`)
      throw error
    }
    if (error instanceof ModelReconfiguredError || error instanceof ModelFitRefusedError) {
      throw error
    }
    // The app asks the user for a token on one and for a different token on the other.
    if (
      error instanceof HuggingFaceTokenRequiredError ||
      error instanceof HuggingFaceTokenRejectedError
    ) {
      throw error
    }
    logger.error('Error loading model:', error)
    return {
      type: 'loadModel',
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }
  } finally {
    resolveSession?.releaseFileHolds()
  }
}

async function handleConfigReload(request: ReloadConfigRequest): Promise<LoadModelResponse> {
  // Registered like a load, so a cancel by id reaches a reload still waiting
  // for the lock, and a session close waits for a running reload before it
  // releases the session's leases.
  const requestId = request.requestId ?? generateRandomRequestId()
  await using ctx = await getRequestRegistry().begin({
    requestId,
    sessionId: resolveSessionId(request),
    kind: 'loadModel'
  })
  // A reload downloads nothing, so its load deadline covers all of it.
  ctx.startLoadDeadline()
  try {
    // Under the same lock as a load of this id: a session loading the same
    // configuration waits until the reload is done instead of taking a lease
    // on a model whose configuration is changing.
    return await withModelWorkLock(
      request.modelId,
      () => {
        if (ctx.signal.aborted) throw new InferenceCancelledError(requestId)
        return reloadConfig(request)
      },
      { signal: ctx.signal, requestId }
    )
  } catch (error) {
    // A refused reload and a cancel are typed errors the client reacts to,
    // not a generic `success: false` envelope.
    if (error instanceof ModelLeasedError || error instanceof InferenceCancelledError) throw error
    logger.error('Error reloading config:', error)
    return {
      type: 'loadModel',
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }
  }
}

async function reloadConfig(request: ReloadConfigRequest): Promise<LoadModelResponse> {
  const { modelId, modelType, modelConfig } = request

  const entry = getModelEntry(modelId)
  if (!entry) {
    throw new ModelNotFoundError(modelId)
  }

  const storedModelType = entry.local.modelType
  const normalizedRequestType = normalizeModelType(modelType)
  if (storedModelType !== normalizedRequestType) {
    throw new ModelTypeMismatchError(storedModelType, normalizedRequestType)
  }

  const model = entry.local.model
  const currentConfig = entry.local.config

  if (typeof model.reload !== 'function') {
    throw new ConfigReloadNotSupportedError(modelId)
  }

  // A reload mutates the one shared native model, so it is refused while
  // any other session depends on the current configuration.
  const sessionId = resolveSessionId(request)
  const otherLeases = Array.from(entry.leases).filter((id) => id !== sessionId).length
  if (otherLeases > 0) {
    throw new ModelLeasedError(modelId, otherLeases)
  }

  const mergedConfig = {
    ...(currentConfig as Record<string, unknown>),
    ...withoutBackendsDir((modelConfig ?? {}) as Record<string, unknown>)
  }

  const nativeConfig = transformConfigForReload(storedModelType, mergedConfig)

  await model.reload(nativeConfig)
  updateModelConfig(modelId, mergedConfig)

  return {
    type: 'loadModel',
    success: true,
    modelId
  }
}

function isReloadConfigRequest(request: LoadModelRequest): request is ReloadConfigRequest {
  return 'modelId' in request && !('modelSrc' in request)
}

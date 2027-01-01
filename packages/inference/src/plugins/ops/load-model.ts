import type { AbortSignal } from 'bare-abort-controller'

import {
  loadModelServerParamsSchema,
  normalizeModelType,
  type LoadModelServerParams,
  type CanonicalModelType
} from '@/schemas/index'
import type { LoadTimingStats } from '@/profiling/types'
import { nowMs } from '@/profiling/clock'
import { forwardBackendDiagnostics } from '@/profiling/backend-diagnostics'
import {
  addModelLease,
  getModelEntry,
  isModelLoaded,
  isModelReconfigured,
  registerModel,
  type AnyModel
} from '@/runtime/model-registry'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { withModelWorkLock } from '@/runtime/model-work-lock'
import { markModelReady } from '@/runtime/readiness'
import { recordModelLoading, recordModelReady, recordModelRemoved } from '@/runtime/run-record'
import {
  startLogBuffering,
  stopLogBufferingWithTimeout,
  unregisterAllLoggingStreams
} from '@/runtime/logging-stream-registry'
import { detectShardedModel, checkAllShardsExist } from '@/utils/index'
import {
  PluginNotFoundError,
  ModelFileNotFoundError,
  ModelFileNotFoundInDirError,
  ModelFileLocateFailedError,
  ModelFitRefusedError,
  ModelReconfiguredError,
  InferenceCancelledError
} from '@/errors/index'
import { ensureAddonLoggerReady, getPlugin } from '@/plugins/index'
import { runLoadFitCheck } from '@/model-fit/load-check'
import { refusesLoad, resolveModelFitPolicy, runsProbe } from '@/schemas/model-fit-policy'
import { getConfig } from '@/runtime/state'
import { resolveToolDialectMatch } from '@/utils/tools/dialect'
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { getEngineLogger, unregisterAddonLogger } from '@/logging/index'

const logger = getEngineLogger()

export interface LoadModelResult {
  timing?: LoadTimingStats
}

export interface LoadModelOptions {
  collectTiming?: boolean
  request?: { signal: AbortSignal; requestId: string }
  /** Session that takes a lease on the model. Defaults to the owner session. */
  sessionId?: string
}

// Read through a call: the compiler narrows `signal.aborted` to `false` after
// the checks before the native load and keeps that across the `await`.
function abortedDuringLoad(signal: AbortSignal): boolean {
  return signal.aborted
}

export async function loadModel(
  params: LoadModelServerParams,
  options?: LoadModelOptions
): Promise<LoadModelResult> {
  const parsed = loadModelServerParamsSchema.parse(params)
  return withModelWorkLock(
    parsed.modelId,
    async () => {
      try {
        return await loadModelLocked(parsed, options)
      } catch (error) {
        if (!isModelLoaded(parsed.modelId)) recordModelRemoved(parsed.modelId)
        throw error
      }
    },
    options?.request
  )
}

async function loadModelLocked(
  params: LoadModelServerParams,
  options?: LoadModelOptions
): Promise<LoadModelResult> {
  const { modelId, modelPath, options: modelOptions, artifacts, modelName } = params
  const { modelConfig, modelType: rawModelType, modelFitPolicy } = modelOptions

  // Normalize modelType to canonical form (handles aliases and custom types)
  const modelType = normalizeModelType(rawModelType)

  const sessionId = options?.sessionId ?? OWNER_SESSION_ID

  // A cancel that landed while this load waited for another load of the same
  // model must not take a lease the caller no longer wants.
  if (options?.request?.signal.aborted === true) {
    throw new InferenceCancelledError(options.request.requestId)
  }

  // An already loaded model is shared: the caller takes a lease on it. A
  // session that holds no lease on a reconfigured model is refused: it asked
  // for the configuration the id hashes, which the model no longer has.
  if (isModelLoaded(modelId)) {
    const entry = getModelEntry(modelId)
    if (entry && !entry.leases.has(sessionId) && isModelReconfigured(modelId)) {
      throw new ModelReconfiguredError(modelId)
    }
    addModelLease(modelId, sessionId)
    logger.info(`${modelType} model ${modelId} is already loaded; lease added for ${sessionId}`)
    return {}
  }

  // Detect if sharded model
  const modelFileName = path.basename(modelPath)
  const shardInfo = detectShardedModel(modelFileName)
  const isShardedModel = shardInfo.isSharded

  const plugin = getPlugin(modelType)
  if (!plugin) {
    throw new PluginNotFoundError(modelType)
  }
  if (isShardedModel) {
    const shardDir = path.dirname(modelPath)
    if (!(await checkAllShardsExist(shardDir, modelFileName))) {
      throw new ModelFileNotFoundError(
        `Missing shards. Expected ${shardInfo.totalShards} shard files in ${shardDir}`
      )
    }
  } else if (!plugin.skipPrimaryModelPathValidation) {
    // For non-sharded models, validate single file exists
    try {
      const modelDir = path.dirname(modelPath)
      const modelFile = path.basename(modelPath)

      const files = (await fsPromises.readdir(modelDir)) as string[]

      if (!files.includes(modelFile)) {
        throw new ModelFileNotFoundInDirError(modelFile, modelDir, modelType)
      }
    } catch (error) {
      logger.error(
        `Error reading ${modelType} model directory:`,
        error instanceof Error ? error.message : String(error)
      )
      throw new ModelFileLocateFailedError(modelType, modelPath, error)
    }
  }

  // The fit check also runs native code, so the record precedes it.
  await recordModelLoading(modelId, modelType, modelName)

  // Runs after config resolution and path validation so it sees the same state
  // the real load uses, and before `createModel()` so it never competes with
  // the native load for device memory.
  const fitPolicy = resolveModelFitPolicy(modelFitPolicy, getConfig().modelFitPolicy)
  const request = options?.request
  const fitCheck = runsProbe(fitPolicy)
    ? await runLoadFitCheck(
        {
          modelId,
          modelType: modelType as CanonicalModelType,
          modelPath,
          modelConfig,
          artifacts,
          isShardedModel
        },
        request !== undefined ? { signal: request.signal } : {}
      )
    : undefined
  const fitProbe = fitCheck?.probe

  if (request?.signal.aborted === true) {
    throw new InferenceCancelledError(request.requestId)
  }

  if (refusesLoad(fitPolicy, fitProbe?.verdict)) {
    throw new ModelFitRefusedError(modelType, 'does-not-fit', fitCheck?.detail)
  }

  // Load the addon's logger before the addon itself runs. Plugins that defer
  // their logging module do so to keep registration free of native loads, so
  // this is the first point their addon is genuinely required.
  await ensureAddonLoggerReady(plugin)

  logger.info(`${modelType}: Loading model ${modelId}...`)
  startLogBuffering(modelId)

  try {
    const initStart = options?.collectTiming ? nowMs() : 0

    const result = plugin.createModel({
      modelId,
      modelPath,
      modelConfig: modelConfig,
      modelName,
      artifacts
    }) as { model: AnyModel }

    await result.model.load(false)

    const modelInitializationTimeMs = options?.collectTiming ? nowMs() - initStart : undefined

    logger.info(`${modelType} model ${modelId} loaded`)

    const dialectMatch =
      'completionStream' in plugin.handlers
        ? await resolveToolDialectMatch(modelName, modelPath)
        : undefined
    const toolDialect = dialectMatch?.dialect

    // The native load takes no abort signal, so a cancel or a deadline that
    // landed during it is honored here. The caller receives no model id, so a
    // model registered now could never be unloaded by the caller. The plugin
    // registered the model's addon logger in `createModel()`, and no later
    // unload will remove it.
    if (request !== undefined && abortedDuringLoad(request.signal)) {
      try {
        await result.model.unload?.()
      } finally {
        unregisterAddonLogger(modelId)
        unregisterAllLoggingStreams(modelId)
      }
      throw new InferenceCancelledError(request.requestId)
    }

    if (
      dialectMatch?.source === 'unknown' &&
      (modelConfig as { tools?: unknown } | undefined)?.tools === true
    ) {
      // Otherwise a family whose calls hermes cannot read fails silently.
      logger.warn(
        `${modelType}: model ${modelId} is of an unknown tool-call format (architecture ` +
          `${dialectMatch.architecture ?? 'unreadable'}); tool calls are parsed as "hermes". ` +
          'Pass `toolDialect` to completion() if calls come back as text.'
      )
    }

    registerModel(
      modelId,
      {
        model: result.model,
        path: modelPath,
        config: modelConfig,
        modelType: modelType as CanonicalModelType,
        name: modelName,
        fitProbe,
        toolDialect
      },
      sessionId
    )
    markModelReady(modelId)
    recordModelReady(modelId)

    const loadResult: LoadModelResult =
      modelInitializationTimeMs !== undefined ? { timing: { modelInitializationTimeMs } } : {}
    return forwardBackendDiagnostics(loadResult, result)
  } finally {
    stopLogBufferingWithTimeout(modelId)
  }
}

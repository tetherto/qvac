import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import { getModelEntry, releaseModelLease, unregisterModel } from '@/runtime/model-registry'
import { getRequestRegistry } from '@/runtime/index'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { unregisterAllLoggingStreams } from '@/runtime/logging-stream-registry'
import { clearFinetuneRuntimeState } from '@/plugins/builtin/llamacpp-completion/ops/finetune'
import { unregisterAddonLogger, getEngineLogger } from '@/logging/index'
import { type UnloadModelParams, unloadModelParamsSchema } from '@/schemas/index'
import { ModelNotLoadedError } from '@/errors/index'
import { detectShardedModel, generateShardFilenames } from '@/utils/index'
import {
  completeMarkerPath,
  getClearStorageTarget,
  getShardedClearStorageTargets
} from '@/utils/cache/paths'
import { withModelWorkLock } from '@/runtime/model-work-lock'
import { markModelUnloaded, markModelUnloading } from '@/runtime/readiness'
import { releaseModelFileHolds } from '@/runtime/model-file-holds'
import {
  claimModelsForCleanup,
  removeUnitForApp,
  sharedPathForLink,
  managedRelPath,
  unitOf
} from '@/utils/cache/model-links'

import { releaseSeedsOfFile } from '@/seeding/removal'

const logger = getEngineLogger()

export interface UnloadModelResult {
  /** The caller's lease was dropped. False when the caller held none. */
  released: boolean
  /** The model left memory. False while another session still holds a lease. */
  unloaded: boolean
}

/**
 * Releases the caller session's lease on the model. The model is torn down
 * only when no lease remains; a session that never loaded the model cannot
 * unload it from under the sessions that did.
 *
 * Runs under the model's load lock: a load of the same configuration that
 * arrives during the teardown waits for it and then loads a fresh copy,
 * instead of finding the id unregistered and loading a second native model
 * while the first is still being freed.
 */
export async function unloadModel(params: UnloadModelParams): Promise<UnloadModelResult> {
  const parsed = unloadModelParamsSchema.parse(params)
  return withModelWorkLock(parsed.modelId, () => unloadModelLocked(parsed))
}

async function unloadModelLocked(params: UnloadModelParams): Promise<UnloadModelResult> {
  const { modelId, clearStorage, sessionId = OWNER_SESSION_ID } = params

  if (!getModelEntry(modelId)) {
    throw new ModelNotLoadedError(modelId)
  }

  const remaining = releaseModelLease(modelId, sessionId)
  if (remaining === null) {
    logger.info(`Session ${sessionId} holds no lease on model ${modelId}; nothing released`)
    return { released: false, unloaded: false }
  }
  if (remaining > 0) {
    logger.info(`Model ${modelId} lease released by ${sessionId}; ${remaining} lease(s) remain`)
    return { released: true, unloaded: false }
  }

  const entry = unregisterModel(modelId)
  if (!entry) {
    throw new ModelNotLoadedError(modelId)
  }
  markModelUnloading(modelId, entry.local.modelType)

  // Cancel and drain the model's requests, then tear down under the admission
  // barrier so nothing goes active against a model being freed. The barrier is
  // lifted for us when this resolves.
  await getRequestRegistry().withModelDraining(modelId, async () => {
    clearFinetuneRuntimeState(modelId)

    try {
      if (entry.local.model.unload) {
        await entry.local.model.unload()
      }
    } finally {
      releaseModelFileHolds(modelId)
      // The model is unregistered either way, so a failed native unload is reported unloaded too.
      markModelUnloaded(modelId, entry.local.modelType)
    }

    if (clearStorage && entry.local.path) {
      await clearModelStorage(entry.local.path)
    }

    unregisterAddonLogger(modelId)
    unregisterAllLoggingStreams(modelId)

    logger.info(`Model ${modelId} unloaded`)
  })

  return { released: true, unloaded: true }
}

async function clearModelStorage(modelPath: string): Promise<void> {
  const rel = managedRelPath(sharedPathForLink(modelPath) ?? modelPath)
  if (rel !== null) {
    const unit = unitOf(rel)
    // A download in progress has published files no app links yet, so only the link goes then.
    const releaseModels = claimModelsForCleanup()
    let result
    try {
      result = await removeUnitForApp(unit, { linkOnly: releaseModels === null })
    } finally {
      releaseModels?.()
    }
    if (result === 'in-use') {
      logger.info(`Model storage kept: another process of this app has ${unit} loaded`)
    } else if (result === 'kept') {
      logger.info(
        `Model storage released: another app or a download in progress still uses ${unit}`
      )
    } else {
      logger.info(`Model storage cleared: ${unit}`)
    }
    return
  }

  const modelFileName = path.basename(modelPath)
  const shardInfo = detectShardedModel(modelFileName)
  if (shardInfo.isSharded) {
    // A local sharded model may sit in a folder with other files, so only
    // its shards and tensors.txt go.
    const modelFiles = [
      ...generateShardFilenames(modelFileName),
      `${shardInfo.baseFilename}.tensors.txt`
    ]
    for (const target of getShardedClearStorageTargets(modelPath, modelFiles)) {
      await fsPromises.rm(target.path, { recursive: target.kind === 'directory', force: true })
      logger.info(`Sharded model storage cleared (${target.kind}): ${target.path}`)
    }
    return
  }
  const target = getClearStorageTarget(modelPath)
  await fsPromises.rm(target.path, { recursive: target.kind === 'directory', force: true })
  await releaseSeedsOfFile(modelPath)
  if (target.kind === 'file') await fsPromises.rm(completeMarkerPath(target.path), { force: true })
  logger.info(`Model storage cleared (${target.kind}): ${target.path}`)
}

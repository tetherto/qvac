import type { CleanupStorageRequest, CleanupStorageResponse } from '@/schemas/index'
import {
  listAppStorage,
  listUnlinkedModels,
  removeAppStorage,
  removeIdlePartials,
  removeModelForAllApps,
  type AppStorageEntry,
  type AppStorageModel,
  type CleanupOutcome
} from '@/utils/cache/storage-cleanup'
import { getEngineLogger } from '@/logging/index'

const logger = getEngineLogger()

/** RPC handler for `cleanupStorage(...)`. Every action replies with the apps as they are after it. */
export async function handleCleanupStorage(
  request: CleanupStorageRequest
): Promise<CleanupStorageResponse> {
  try {
    let outcome: CleanupOutcome | undefined
    if (request.action === 'removeApp') {
      outcome = await removeAppStorage(request.appName, request.force === true)
    } else if (request.action === 'removeModel') {
      outcome = await removeModelForAllApps(
        request.model,
        request.force === true,
        request.modelsDir
      )
    } else if (request.action === 'removePartials') {
      outcome = await removeIdlePartials()
    }
    const apps = await listAppStorage()
    return {
      type: 'cleanupStorage',
      success: true,
      apps: toResponseApps(apps),
      unlinked: (await listUnlinkedModels(apps)).map(toResponseModel),
      ...(outcome && {
        removed: outcome.removed,
        skipped: outcome.skipped,
        partials: outcome.partials
      })
    }
  } catch (error) {
    logger.error('Error cleaning up storage:', error)
    return {
      type: 'cleanupStorage',
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }
  }
}

function toResponseApps(apps: AppStorageEntry[]): CleanupStorageResponse['apps'] {
  return apps.map((app) => ({
    appName: app.appName,
    folder: app.folder,
    ...(app.lastRunAt !== undefined && { lastRunAt: app.lastRunAt }),
    running: app.running,
    current: app.current,
    models: app.models.map(toResponseModel)
  }))
}

function toResponseModel({ unit, bytes, modelsDir }: AppStorageModel) {
  return { model: unit, bytes, ...(modelsDir !== undefined && { modelsDir }) }
}

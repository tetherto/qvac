// Browser replacement for utils/cache/storage-cleanup.ts. The origin's apps
// share one OPFS with no per-app storage, so there is nothing to list or clean
// up per app. Every action, the default listing included, fails instead of
// reporting an empty inventory or a cleanup that did not happen. The handler
// returns the message as a failed response, which the client raises as
// CleanupStorageFailedError.
import type {
  AppStorageEntry,
  AppStorageModel,
  CleanupOutcome
} from '@/utils/cache/storage-cleanup'

function notAvailable(): never {
  throw new Error(
    'Storage cleanup is not available in the browser: apps of an origin share one storage, without per-app folders'
  )
}

export async function listAppStorage(): Promise<AppStorageEntry[]> {
  return notAvailable()
}

export async function listUnlinkedModels(_apps: AppStorageEntry[]): Promise<AppStorageModel[]> {
  return notAvailable()
}

export async function removeAppStorage(_appName: string, _force = false): Promise<CleanupOutcome> {
  return notAvailable()
}

export async function removeModelForAllApps(
  _model: string,
  _force = false,
  _modelsDir?: string
): Promise<CleanupOutcome> {
  return notAvailable()
}

export async function removeIdlePartials(): Promise<CleanupOutcome> {
  return notAvailable()
}

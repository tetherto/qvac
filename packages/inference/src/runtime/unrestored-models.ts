import { getModelEntry } from '@/runtime/model-registry'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import type { RestoreRequest } from '@/schemas/restore'

type Loads = RestoreRequest['models'][number]['loads']

/** Models of a `restore` request whose load has not started. */
const waiting = new Map<string, Loads>()
/** Models the restore did not bring back. */
const setAside = new Set<string>()
let loading: { modelId: string; done: Promise<void> } | undefined

export function addWaitingModels(models: RestoreRequest['models']): void {
  for (const { modelId, loads } of models) waiting.set(modelId, loads)
}

/**
 * Runs `load` with the loads still wanted for the model. Returns false when
 * every caller unloaded it while it waited, or the engine closed.
 */
export async function loadWaitingModel(
  modelId: string,
  load: (loads: Loads) => Promise<void>
): Promise<boolean> {
  const loads = waiting.get(modelId)
  if (!loads) return false
  waiting.delete(modelId)
  const work = load(loads)
  const done = work.then(
    () => {},
    () => {
      setAside.add(modelId)
    }
  )
  loading = { modelId, done }
  try {
    await work
    return true
  } finally {
    await done
    loading = undefined
  }
}

export function hasUnrestoredModels(): boolean {
  return waiting.size > 0 || loading !== undefined
}

/** The engine closed: nothing more is restored. */
export function clearUnrestoredModels(): void {
  waiting.clear()
  setAside.clear()
}

/**
 * An unload of a model the restore has not loaded, or could not load. Returns
 * `undefined` when the model is in memory, or unknown here.
 */
export async function unloadUnrestoredModel(
  modelId: string,
  sessionId: string
): Promise<{ released: boolean; unloaded: boolean } | undefined> {
  if (loading?.modelId === modelId) await loading.done
  const loads = waiting.get(modelId)
  const kept = loads?.filter((load) => (load['sessionId'] ?? OWNER_SESSION_ID) !== sessionId) ?? []
  if (kept.length > 0) waiting.set(modelId, kept)
  else waiting.delete(modelId)
  if (getModelEntry(modelId)) return undefined
  if (setAside.delete(modelId)) return { released: true, unloaded: true }
  if (!loads) return undefined
  return { released: kept.length < loads.length, unloaded: kept.length === 0 }
}

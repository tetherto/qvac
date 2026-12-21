import type {
  CapabilityReadiness,
  ModelReadiness,
  Readiness,
  ReadinessReason
} from '@/schemas/readiness'
import { CAPABILITY_CONTRACTS } from '@/schemas/capabilities'
import { ModelType } from '@/schemas/model-types'
import type { ObjectPoseConfig } from '@/schemas/object-pose'
import { DeadlineExceededError, InferenceCancelledError } from '@/errors/index'
import { getPlugin, getProvidedCapabilities } from '@/plugins/registry'
import { resolveCapabilityDeclaration } from '@/plugins/capabilities'
import { getAllModelIds, getModelEntry } from '@/runtime/model-registry'
import { getLifecycleState } from '@/runtime/runtime-lifecycle'
import { notifyReadinessChanged, notifyReadinessClosed } from '@/runtime/readiness-events'
import { getRuntimeId, resetRuntimeId, startRuntimeId } from '@/runtime/runtime-id'

/** Failed and unloaded entries kept so a caller that polls after the change still sees why. */
const MAX_ENDED_MODELS = 32

interface ModelRecord {
  modelType?: string | undefined
  capabilityId?: string | undefined
  state: 'loading' | 'failed' | 'unloaded'
  reason?: ReadinessReason | undefined
  errorCode?: number | undefined
  changedAt: number
}

const loading = new Map<string, ModelRecord & { count: number }>()
const ended = new Map<string, ModelRecord>()
const readySince = new Map<string, number>()
/** Unregistered models whose native unload has not finished. */
const unloading = new Map<
  string,
  { modelType: string; capabilityId?: string | undefined; changedAt: number }
>()

// Keep just the selected capability when the model is outside the registry.
function selectedCapability(modelType: string, config: unknown): string | undefined {
  if (modelType !== ModelType.ggmlObjectPose) return undefined
  return (config as ObjectPoseConfig | undefined)?.mode === 'grounding'
    ? CAPABILITY_CONTRACTS.grounding3D.id
    : CAPABILITY_CONTRACTS.objectPoseEstimation.id
}

/** Starts a new runtime identity. Called when the engine initializes. */
export function startReadiness(): void {
  startRuntimeId()
  loading.clear()
  ended.clear()
  readySince.clear()
  unloading.clear()
  notifyReadinessChanged()
}

/** Ends every readiness watch and forgets this runtime's model history. Called on engine close. */
export function stopReadiness(): void {
  resetRuntimeId()
  loading.clear()
  ended.clear()
  readySince.clear()
  unloading.clear()
  notifyReadinessClosed()
}

function errorCodeOf(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'number' && Number.isInteger(code) ? code : undefined
}

function recordEnded(modelId: string, record: ModelRecord): void {
  ended.delete(modelId)
  ended.set(modelId, record)
  while (ended.size > MAX_ENDED_MODELS) {
    const oldest = ended.keys().next().value
    if (oldest === undefined) break
    ended.delete(oldest)
  }
}

/**
 * Marks the start of a load of `modelId`. Tracked even when the model is
 * already loaded: another session can release the last lease while this load
 * resolves its files, and this load then creates the model again or fails.
 * While the model is registered the snapshot reports it `ready`.
 */
export function markModelLoading(modelId: string, modelType: string, config?: unknown): void {
  const current = loading.get(modelId)
  if (current) {
    current.count++
    return
  }
  loading.set(modelId, {
    modelType,
    capabilityId: selectedCapability(modelType, config),
    state: 'loading',
    count: 1,
    changedAt: Date.now()
  })
  notifyReadinessChanged()
}

/**
 * Ends one load of `modelId` started with `markModelLoading`. Pass the error
 * when the load failed; a model that another load registered stays ready.
 */
export function markModelLoadSettled(modelId: string, error?: unknown): void {
  const current = loading.get(modelId)
  if (!current) return
  current.count--
  if (current.count > 0) return
  loading.delete(modelId)
  if (error !== undefined && !getModelEntry(modelId)) {
    recordEnded(modelId, {
      modelType: current.modelType,
      capabilityId: current.capabilityId,
      state: 'failed',
      reason:
        error instanceof InferenceCancelledError || error instanceof DeadlineExceededError
          ? 'load-cancelled'
          : 'load-failed',
      errorCode: errorCodeOf(error),
      changedAt: Date.now()
    })
  }
  notifyReadinessChanged()
}

/** Called by the `loadModel` op once the model is registered. */
export function markModelReady(modelId: string): void {
  ended.delete(modelId)
  readySince.set(modelId, Date.now())
  notifyReadinessChanged()
}

/**
 * Called by the `unloadModel` op when it unregisters the model. The model is
 * reported `unloading` until `markModelUnloaded`, so an app that loads a
 * replacement on the `unloaded` state does not hold both models in memory.
 */
export function markModelUnloading(modelId: string, modelType: string, config: unknown): void {
  unloading.set(modelId, {
    modelType,
    capabilityId: selectedCapability(modelType, config),
    changedAt: Date.now()
  })
  notifyReadinessChanged()
}

/** Called by the `unloadModel` op when a model leaves memory, or its native unload threw. */
export function markModelUnloaded(modelId: string, modelType: string): void {
  const capabilityId = unloading.get(modelId)?.capabilityId
  unloading.delete(modelId)
  readySince.delete(modelId)
  recordEnded(modelId, {
    modelType,
    capabilityId,
    state: 'unloaded',
    reason: 'unloaded',
    changedAt: Date.now()
  })
  notifyReadinessChanged()
}

function contractKey(id: string, version: number): string {
  return `${id}@${version}`
}

/** Restrict plugin declarations to the capability selected by this load. */
export function contractsForModel(modelId: string, modelType: string): string[] {
  const plugin = getPlugin(modelType)
  const entry = getModelEntry(modelId)
  const capabilityId = entry
    ? selectedCapability(modelType, entry.local.loadedConfig)
    : (unloading.get(modelId) ?? loading.get(modelId) ?? ended.get(modelId))?.capabilityId
  const keys: string[] = []
  for (const declaration of plugin?.provides ?? []) {
    const contract = resolveCapabilityDeclaration(declaration)
    if (typeof contract === 'string') continue
    if (capabilityId !== undefined && contract.id !== capabilityId) continue
    keys.push(contractKey(contract.id, contract.version))
  }
  return keys
}

export function getReadinessSnapshot(): Readiness {
  const currentRuntimeId = getRuntimeId()
  const state = getLifecycleState()
  const models: ModelReadiness[] = []
  const readyByContract = new Map<string, string[]>()
  const endedByContract = new Map<string, ModelRecord>()

  const addReady = (modelId: string, modelType: string, changedAt: number) => {
    models.push({ modelId, runtimeId: currentRuntimeId, modelType, state: 'ready', changedAt })
    for (const key of contractsForModel(modelId, modelType)) {
      const ids = readyByContract.get(key) ?? []
      ids.push(modelId)
      readyByContract.set(key, ids)
    }
  }
  for (const modelId of getAllModelIds()) {
    const entry = getModelEntry(modelId)
    if (!entry) continue
    addReady(
      modelId,
      entry.local.modelType,
      readySince.get(modelId) ?? entry.local.loadedAt.getTime()
    )
  }
  const unloadingContracts = new Set<string>()
  for (const [modelId, { modelType, changedAt }] of unloading) {
    if (getModelEntry(modelId)) continue
    models.push({ modelId, runtimeId: currentRuntimeId, modelType, state: 'unloading', changedAt })
    for (const key of contractsForModel(modelId, modelType)) unloadingContracts.add(key)
  }

  for (const [modelId, record] of [...loading, ...ended]) {
    if (getModelEntry(modelId) || unloading.has(modelId)) continue
    if (record.state !== 'loading' && loading.has(modelId)) continue
    const model: ModelReadiness = {
      modelId,
      runtimeId: currentRuntimeId,
      state: record.state,
      changedAt: record.changedAt
    }
    if (record.modelType !== undefined) model.modelType = record.modelType
    if (record.reason !== undefined) model.reason = record.reason
    if (record.errorCode !== undefined) model.errorCode = record.errorCode
    models.push(model)
    if (record.state !== 'loading' && record.modelType !== undefined) {
      for (const key of contractsForModel(modelId, record.modelType)) {
        const previous = endedByContract.get(key)
        if (!previous || previous.changedAt <= record.changedAt) endedByContract.set(key, record)
      }
    }
  }
  models.sort((a, b) => (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0))

  const capabilities: CapabilityReadiness[] = getProvidedCapabilities().map(({ id, version }) => {
    const key = contractKey(id, version)
    const modelIds = readyByContract.get(key) ?? []
    if (state === 'active' && modelIds.length > 0) {
      return { id, version, state: 'ready', modelIds: [...modelIds].sort() }
    }
    const capability: CapabilityReadiness = { id, version, state: 'registered', modelIds: [] }
    // A loaded model of the contract means a suspended runtime, not a lost model, is the cause;
    // an unloading one has not ended yet, so an older ended model is not the cause either.
    const lost =
      modelIds.length > 0 || unloadingContracts.has(key) ? undefined : endedByContract.get(key)
    if (lost?.reason !== undefined) capability.reason = lost.reason
    if (lost?.errorCode !== undefined) capability.errorCode = lost.errorCode
    return capability
  })

  return { runtime: { runtimeId: currentRuntimeId, state }, capabilities, models }
}

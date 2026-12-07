import type { ModelConstant } from '@qvac/sdk'
import type { ModelFitPolicy } from '@qvac/sdk/schemas'

const STATES = {
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  UNLOADING: 'unloading',
  ERROR: 'error'
} as const

export type ModelState = (typeof STATES)[keyof typeof STATES]

export interface ModelEntry {
  id: string
  modelSrc: string | ModelConstant
  sdkType: string
  endpointCategory: string
  modelFitPolicy?: ModelFitPolicy
  fallbackSrc?: string
  config: Record<string, unknown>
  state: ModelState
  createdAt: number
  error: string | null
  sdkModelId: string | null
  /** Bumped on every load. The SDK id is a config hash, so it survives a reload. */
  loadCount: number
  /** Loaded with `cacheShareAcrossKeys: true`. */
  kvCacheShared: boolean
}

export interface ModelRegistry {
  STATES: typeof STATES
  getEntry: (modelId: string) => ModelEntry | null
  entries: () => ModelEntry[]
  register: (
    alias: string,
    opts: {
      modelSrc: string | ModelConstant
      sdkType: string
      endpointCategory: string
      modelFitPolicy?: ModelFitPolicy
      fallbackSrc?: string
      config: Record<string, unknown>
    }
  ) => ModelEntry
  setLoading: (modelId: string) => void
  setReady: (modelId: string, sdkModelId?: string, opts?: { kvCacheShared?: boolean }) => void
  setError: (modelId: string, error: unknown) => void
  markUnloaded: (modelId: string) => void
}

export function createModelRegistry(): ModelRegistry {
  const models = new Map<string, ModelEntry>()

  function getEntry(modelId: string): ModelEntry | null {
    return models.get(modelId) ?? null
  }

  function entries(): ModelEntry[] {
    return [...models.values()]
  }

  function register(
    alias: string,
    opts: {
      modelSrc: string | ModelConstant
      sdkType: string
      endpointCategory: string
      modelFitPolicy?: ModelFitPolicy
      fallbackSrc?: string
      config: Record<string, unknown>
    }
  ): ModelEntry {
    const existing = models.get(alias)
    if (existing) return existing

    const entry: ModelEntry = {
      id: alias,
      modelSrc: opts.modelSrc,
      sdkType: opts.sdkType,
      endpointCategory: opts.endpointCategory,
      ...(opts.modelFitPolicy !== undefined && { modelFitPolicy: opts.modelFitPolicy }),
      ...(opts.fallbackSrc !== undefined && { fallbackSrc: opts.fallbackSrc }),
      config: opts.config,
      state: STATES.IDLE,
      createdAt: Date.now(),
      error: null,
      sdkModelId: null,
      loadCount: 0,
      kvCacheShared: false
    }
    models.set(alias, entry)
    return entry
  }

  function setLoading(modelId: string): void {
    const entry = models.get(modelId)
    if (entry) {
      entry.state = STATES.LOADING
      entry.error = null
    }
  }

  function setReady(
    modelId: string,
    sdkModelId?: string,
    opts: { kvCacheShared?: boolean } = {}
  ): void {
    const entry = models.get(modelId)
    if (entry) {
      entry.state = STATES.READY
      entry.error = null
      entry.loadCount += 1
      entry.kvCacheShared = opts.kvCacheShared === true
      if (sdkModelId) entry.sdkModelId = sdkModelId
    }
  }

  function setError(modelId: string, error: unknown): void {
    const entry = models.get(modelId)
    if (entry) {
      entry.state = STATES.ERROR
      entry.error = error instanceof Error ? error.message : String(error)
    }
  }

  // Reverse of a load: keep the alias registered so it can lazy-reload, but drop
  // the SDK handle and return it to IDLE. Used by unload so DELETE stays
  // reversible (the entry must survive for the next request to reload it).
  function markUnloaded(modelId: string): void {
    const entry = models.get(modelId)
    if (entry) {
      entry.state = STATES.IDLE
      entry.error = null
      entry.sdkModelId = null
    }
  }

  return {
    STATES,
    getEntry,
    entries,
    register,
    setLoading,
    setReady,
    setError,
    markUnloaded
  }
}

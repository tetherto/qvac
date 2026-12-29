import type { LifecycleState, Request } from '@/schemas/index'
import { getEngineLogger } from '@/logging/index'
import { LifecycleOperationBlockedError } from '@/errors/index'
import { notifyReadinessChanged } from '@/runtime/readiness-events'
import { recordRunSuspended } from '@/runtime/run-record'

const logger = getEngineLogger()

// `closeSession` only releases local state (requests, vector indexes, model
// leases), so a session can end while the runtime is suspended. Refusing it
// would leave the session's resources held, since the client has already
// ended the handle. `getRuntimeCapabilities` only reads the plugin registry,
// and a host reports capabilities while it is paused. The readiness requests
// only read state, and a suspended runtime is a state they must report.
const LIFECYCLE_ALLOWED_TYPES: ReadonlySet<string> = new Set([
  'suspend',
  'resume',
  'state',
  'closeSession',
  'getRuntimeCapabilities',
  'getReadiness',
  'watchReadiness'
])

export interface SuspendableSwarm {
  readonly suspended: boolean
  suspend(): Promise<void>
  resume(): Promise<void>
}

export interface SuspendableStore {
  suspend(): Promise<void>
  resume(): Promise<void>
}

interface ResourceMeta {
  label: string
  createdAt: number
}

const swarms = new Map<SuspendableSwarm, ResourceMeta>()
const stores = new Map<SuspendableStore, ResourceMeta>()

type ResumeListener = () => void
const resumeListeners = new Set<ResumeListener>()

let state: LifecycleState = 'active'
let transitionPromise: Promise<void> | null = null

/**
 * Register a callback fired after the runtime returns to "active". Lets in-flight
 * work (e.g. an HTTP download whose socket died while backgrounded) recover the
 * instant `resume()` runs instead of waiting for a timeout. Returns an
 * unregister function — callers MUST call it when their work finishes so the
 * listener doesn't leak into the next operation.
 */
export function onResume(listener: ResumeListener): () => void {
  resumeListeners.add(listener)
  return () => resumeListeners.delete(listener)
}

function notifyResume(): void {
  for (const listener of Array.from(resumeListeners)) {
    try {
      listener()
    } catch (error) {
      logger.error('Lifecycle: onResume listener threw:', error)
    }
  }
}

export function registerSwarm(swarm: SuspendableSwarm, meta: ResourceMeta) {
  swarms.set(swarm, meta)
  logger.debug(`Lifecycle: registered swarm [${meta.label}]`)
}

export function unregisterSwarm(swarm: SuspendableSwarm) {
  const meta = swarms.get(swarm)
  swarms.delete(swarm)
  if (meta) {
    logger.debug(`Lifecycle: unregistered swarm [${meta.label}]`)
  }
}

export function registerCorestore(store: SuspendableStore, meta: ResourceMeta) {
  stores.set(store, meta)
  logger.debug(`Lifecycle: registered corestore [${meta.label}]`)
}

export function unregisterCorestore(store: SuspendableStore) {
  const meta = stores.get(store)
  stores.delete(store)
  if (meta) {
    logger.debug(`Lifecycle: unregistered corestore [${meta.label}]`)
  }
}

export function getLifecycleState(): LifecycleState {
  return state
}

export function assertLifecycleAllowed(request: Request): void {
  if (state === 'active' || LIFECYCLE_ALLOWED_TYPES.has(request.type)) return

  throw new LifecycleOperationBlockedError(request.type, state)
}

export function getRegisteredResourceCounts() {
  return { swarms: swarms.size, stores: stores.size }
}

export function resetLifecycleState() {
  swarms.clear()
  stores.clear()
  resumeListeners.clear()
  state = 'active'
  notifyReadinessChanged()
  transitionPromise = null
}

async function runPhase<T>(
  snapshot: Array<[T, ResourceMeta]>,
  liveSet: Map<T, ResourceMeta>,
  fn: (resource: T) => Promise<void>,
  phaseLabel: string
) {
  const errors: unknown[] = []

  for (const [resource, meta] of snapshot) {
    try {
      await fn(resource)
      logger.debug(`Lifecycle: ${phaseLabel} [${meta.label}] OK`)
    } catch (error) {
      if (!liveSet.has(resource)) continue
      logger.error(`Lifecycle: ${phaseLabel} [${meta.label}] failed:`, error)
      errors.push(new Error(`${meta.label}: ${String(error)}`))
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, `Lifecycle ${phaseLabel} phase failed`)
  }
}

export async function suspendRuntime(): Promise<void> {
  if (state === 'suspended') return

  if (state === 'suspending' && transitionPromise) return transitionPromise

  // Opposite transition in flight: wait for it, then re-evaluate
  if (state === 'resuming' && transitionPromise) {
    await transitionPromise
    return suspendRuntime()
  }

  state = 'suspending'
  // Before the stores suspend: the system may end the app before they finish.
  recordRunSuspended(true)
  notifyReadinessChanged()

  logger.info(`⏸️ Suspending runtime (${stores.size} stores, ${swarms.size} swarms)`)

  transitionPromise = (async () => {
    const swarmSnapshot = Array.from(swarms.entries())
    const storeSnapshot = Array.from(stores.entries())

    await runPhase(
      storeSnapshot,
      stores,
      async (store) => {
        await store.suspend()
      },
      'suspend-store'
    )

    await runPhase(
      swarmSnapshot,
      swarms,
      async (swarm) => {
        if (!swarm.suspended) await swarm.suspend()
      },
      'suspend-swarm'
    )
  })()
    .then(() => {
      state = 'suspended'
      notifyReadinessChanged()
      logger.info('⏸️ Runtime suspended')
    })
    .catch((error: unknown) => {
      // Partial failure: commit to target so recovery resume() can repair
      // instead of leaving state as "suspending" which blocks all future calls.
      state = 'suspended'
      notifyReadinessChanged()
      logger.error('⏸️ Runtime suspend partially failed, state committed for recovery')
      throw error
    })
    .finally(() => {
      transitionPromise = null
    })

  return transitionPromise
}

export async function resumeRuntime(): Promise<void> {
  if (state === 'active') return

  if (state === 'resuming' && transitionPromise) return transitionPromise

  if (state === 'suspending' && transitionPromise) {
    await transitionPromise
    return resumeRuntime()
  }

  state = 'resuming'
  recordRunSuspended(false)
  notifyReadinessChanged()

  logger.info(`▶️ Resuming runtime (${swarms.size} swarms, ${stores.size} stores)`)

  transitionPromise = (async () => {
    const swarmSnapshot = Array.from(swarms.entries())
    const storeSnapshot = Array.from(stores.entries())

    await runPhase(
      swarmSnapshot,
      swarms,
      async (swarm) => {
        await swarm.resume()
      },
      'resume-swarm'
    )

    await runPhase(
      storeSnapshot,
      stores,
      async (store) => {
        await store.resume()
      },
      'resume-store'
    )
  })()
    .then(() => {
      state = 'active'
      notifyReadinessChanged()
      logger.info('▶️ Runtime resumed')
      notifyResume()
    })
    .catch((error: unknown) => {
      state = 'suspended'
      recordRunSuspended(true)
      notifyReadinessChanged()
      logger.error('▶️ Runtime resume partially failed, staying suspended for retry')
      throw error
    })
    .finally(() => {
      transitionPromise = null
    })

  return transitionPromise
}

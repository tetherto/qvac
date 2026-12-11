import { setTimeout as delay } from 'node:timers/promises'
import { watchReadiness } from '@qvac/sdk'
import type { Logger } from '@/logger'
import type { ModelRegistry } from '@/serve/core/model-registry'
import { formatErrorChain, isLifecycleBlockedError } from '@/serve/core/lifecycle'
import {
  LoadSkippedError,
  WorkerBackoffError,
  WorkerLostError,
  isWorkerLoss,
  isWorkerShutdown
} from '@/serve/core/worker-errors'

const BACKOFF_BASE_MS = 1_000
const BACKOFF_MAX_MS = 30_000
const BACKOFF_RESET_MS = 60_000

/** The part of an SDK readiness state this module reads. */
export interface WatchState {
  runtime: { state: string; reason?: string | undefined; runtimeId?: string | undefined }
}

export type WatchFn = (signal: AbortSignal) => AsyncIterable<WatchState>

export const sdkWatch: WatchFn = (signal) => watchReadiness({ signal })

// Stands in for the SDK watch when tests fake model loads, so they start no worker.
export async function* idleWatch(signal: AbortSignal): AsyncGenerator<WatchState> {
  yield { runtime: { state: 'active' } }
  await new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

export interface WorkerRecovery {
  /** Resolve once a readiness watch is open on the current worker, opening one if needed. */
  ensureWatch: () => Promise<void>
  /** Moves on every worker loss, so a load can tell whether one happened while it ran. */
  generation: () => number
  /** Report a worker loss seen under `generation`. Only the first report per generation acts. */
  reportLoss: (generation: number) => void
  /** Milliseconds until model loads are allowed again, `0` when they are. */
  retryAfterMs: () => number
  /** With lazy loading off: `alias` was lost with its worker and waits to be reloaded. */
  isLost: (alias: string) => boolean
  forget: (alias: string) => void
  requestRecovery: () => void
  /** Allow reload passes. Until then, losses are only recorded. */
  begin: () => void
  stop: () => void
}

export interface WorkerRecoveryOptions {
  registry: ModelRegistry
  logger: Logger
  lazy: boolean
  isPreload: (alias: string) => boolean
  isRuntimeActive: () => boolean
  load: (alias: string, beforeStart: () => boolean) => Promise<void>
  watch: WatchFn
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

interface Watch {
  generation: number
  controller: AbortController
  ready: Promise<void>
  runtimeId?: string | undefined
}

const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  delay(ms, undefined, { signal }).catch(() => {})

export function createWorkerRecovery(opts: WorkerRecoveryOptions): WorkerRecovery {
  const { registry, logger } = opts
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? abortableSleep
  const stopController = new AbortController()
  const lost = new Set<string>()
  let generation = 0
  let consecutive = 0
  let lastLossAt = Number.NEGATIVE_INFINITY
  let nextLoadAt = 0
  let watch: Watch | null = null
  let begun = false
  let pending = false
  let running = false

  const stopped = (): boolean => stopController.signal.aborted
  const retryAfterMs = (): number => Math.max(0, nextLoadAt - now())

  function ensureWatch(): Promise<void> {
    if (stopped()) return Promise.reject(new WorkerLostError('The server is shutting down'))
    if (watch !== null && watch.generation === generation) return watch.ready
    const opened: Watch = {
      generation,
      controller: new AbortController(),
      ready: Promise.resolve()
    }
    watch = opened
    opened.ready = establish(opened)
    // Every waiter can leave before the first state arrives.
    opened.ready.catch(() => {})
    return opened.ready
  }

  async function establish(opened: Watch): Promise<void> {
    const iterator = opts.watch(opened.controller.signal)[Symbol.asyncIterator]()
    try {
      const first = await iterator.next()
      if (first.done === true) {
        throw new WorkerLostError('The readiness watch ended before its first state')
      }
      opened.runtimeId = first.value.runtime.runtimeId
    } catch (err) {
      if (watch === opened) watch = null
      if (opened.controller.signal.aborted) {
        throw new WorkerLostError('The worker was lost while its readiness watch opened')
      }
      // A start that failed without a worker loss, such as a rejected config,
      // left no models behind to reset.
      if (!isWorkerShutdown(err)) lose(opened.generation, isWorkerLoss(err))
      throw err
    }
    void follow(opened, iterator)
  }

  async function follow(opened: Watch, iterator: AsyncIterator<WatchState>): Promise<void> {
    try {
      for (;;) {
        const next = await iterator.next()
        if (next.done === true || watch !== opened) break
        if (next.value.runtime.state !== 'stopped') continue
        if (next.value.runtime.reason === 'runtime-crashed') lose(opened.generation, true)
        break
      }
    } catch (err) {
      if (opened.controller.signal.aborted) return
      if (isWorkerLoss(err)) lose(opened.generation, true)
      else logger.warn(`Readiness watch ended: ${formatErrorChain(err)}`)
    } finally {
      if (watch === opened) watch = null
    }
  }

  function stopWatch(): void {
    watch?.controller.abort()
    watch = null
  }

  function lose(lostGeneration: number, reset: boolean): void {
    if (lostGeneration !== generation || stopped()) return
    const runtime = watch?.runtimeId === undefined ? '' : ` (runtime ${watch.runtimeId})`
    generation++
    stopWatch()

    const at = now()
    if (at - lastLossAt > BACKOFF_RESET_MS) consecutive = 0
    lastLossAt = at
    consecutive++
    nextLoadAt = at + Math.min(BACKOFF_BASE_MS * 2 ** (consecutive - 1), BACKOFF_MAX_MS)
    const wait = `next load in ${Math.ceil(retryAfterMs() / 1000)}s`
    if (!reset) {
      logger.warn(`Worker failed to start; ${wait}.`)
      return
    }

    let unloaded = 0
    for (const entry of registry.entries()) {
      if (entry.state !== registry.STATES.READY && entry.state !== registry.STATES.LOADING) {
        continue
      }
      registry.markUnloaded(entry.id)
      unloaded++
      if (!opts.lazy && opts.isPreload(entry.id)) lost.add(entry.id)
    }
    const next = opts.lazy ? 'reloading on demand' : `re-preloading ${lost.size}`
    logger.warn(`Worker lost${runtime}; ${unloaded} model(s) marked unloaded; ${wait}; ${next}.`)
    if (lost.size > 0) requestRecovery()
  }

  function requestRecovery(): void {
    if (lost.size === 0) return
    pending = true
    if (begun) runPasses()
  }

  function begin(): void {
    begun = true
    if (pending) runPasses()
  }

  function runPasses(): void {
    if (running || stopped()) return
    running = true
    void (async () => {
      try {
        while (pending && !stopped()) {
          pending = false
          await pass()
        }
      } catch (err) {
        logger.error(`Model recovery stopped: ${formatErrorChain(err)}`)
      } finally {
        running = false
      }
    })()
  }

  async function pass(): Promise<void> {
    for (const { id: alias } of registry.entries()) {
      if (!lost.has(alias)) continue
      while (retryAfterMs() > 0 && !stopped()) await sleep(retryAfterMs(), stopController.signal)
      // Resume requests another pass.
      if (stopped() || !opts.isRuntimeActive()) return
      if (!lost.has(alias)) continue

      try {
        await opts.load(alias, () => !stopped() && lost.has(alias) && opts.isRuntimeActive())
        // A crash since resets the entry, so READY means this worker holds it.
        if (registry.getEntry(alias)?.state === registry.STATES.READY) lost.delete(alias)
      } catch (err) {
        if (err instanceof LoadSkippedError) continue
        if (isLifecycleBlockedError(err)) return
        if (isWorkerShutdown(err)) {
          // DELETE of the last loaded model can close the worker under this
          // preload. Its watch may not have received the shutdown event yet.
          stopWatch()
          pending = true
          continue
        }
        if (err instanceof WorkerBackoffError || isWorkerLoss(err)) {
          pending = true
          continue
        }
        lost.delete(alias)
        logger.error(`Reload of "${alias}" failed; it stays unloaded: ${formatErrorChain(err)}`)
      }
    }
  }

  return {
    ensureWatch,
    generation: () => generation,
    reportLoss: (lostGeneration) => lose(lostGeneration, true),
    retryAfterMs,
    isLost: (alias) => lost.has(alias),
    forget: (alias) => {
      lost.delete(alias)
    },
    requestRecovery,
    begin,
    stop: () => {
      stopController.abort()
      stopWatch()
    }
  }
}

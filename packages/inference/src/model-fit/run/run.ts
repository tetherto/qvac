import type { AbortSignal } from 'bare-abort-controller'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'

import { generateShortHash } from '@/utils/formatting'
import { callEngineFit } from '@/model-fit/run/engine'
import { processLiveness } from '@/model-fit/run/liveness'
import { isAndroid, isIOS } from '@/runtime/state'
import type { AddonFit, FitProbeRequest } from '@/model-fit/run/engine'

/**
 * Why a run produced no fit. Each one makes the verdict `unknown`, so the
 * caller proceeds with the load it was going to run anyway.
 */
export type FitRunUnknownReason = 'cancelled' | 'crashed' | 'marker-error' | 'timeout'

export type FitRunResult =
  | { status: 'completed'; fit: AddonFit }
  | { status: 'unknown'; reason: FitRunUnknownReason; message: string }

export interface RunFitOptions {
  signal?: AbortSignal
  timeoutMs?: number
  stateDir?: string
  /** Run a fit again after one that did not finish. Defaults to false on phones. */
  retryUnfinished?: boolean
  callFit?: typeof callEngineFit
}

function unknown(reason: FitRunUnknownReason, message: string): FitRunResult {
  return { status: 'unknown', reason, message }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/** How long a marker keeps a request from calling its fitter. */
const MARKER_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** A fit sits in front of a load, so a fitter that never returns must not hold it. */
const FIT_TIMEOUT_MS = 30_000

/** Fits this process has in flight, per request. */
const inFlight = new Map<string, number>()

/** A request's `.running` marker exists while its count here is above zero. */
const inFitter = new Map<string, number>()

/** Requests whose fit timed out in the fitter and has not returned. */
const hung = new Set<string>()

/** Per engine, settles when the engine is free for the next fit in line. */
const turns = new Map<string, Promise<void>>()

function noop(): void {}

function inTurn<T>(engine: string, answered: Promise<void>, call: () => Promise<T>): Promise<T> {
  const previous = turns.get(engine) ?? Promise.resolve()
  const turn = previous.then(call)
  const tail = Promise.race([turn, Promise.all([previous, answered])]).then(noop, noop)
  turns.set(engine, tail)
  void tail.then(() => {
    if (turns.get(engine) === tail) turns.delete(engine)
  })
  return turn
}

function markerKey(probe: FitProbeRequest): string {
  return generateShortHash(JSON.stringify(probe))
}

export function runningMarkerPath(
  stateDir: string,
  probe: FitProbeRequest,
  pid: number = os.pid()
): string {
  return path.join(stateDir, `${markerKey(probe)}.${pid}.running`)
}

export function suspectMarkerPath(stateDir: string, probe: FitProbeRequest): string {
  return path.join(stateDir, `${markerKey(probe)}.suspect`)
}

export function crashedMarkerPath(stateDir: string, probe: FitProbeRequest): string {
  return path.join(stateDir, `${markerKey(probe)}.crashed`)
}

function exists(file: string): boolean {
  try {
    fs.accessSync(file)
    return true
  } catch {
    return false
  }
}

function expired(file: string): boolean {
  try {
    return Date.now() - fs.statSync(file).mtimeMs > MARKER_TTL_MS
  } catch {
    return false
  }
}

function remove(file: string): void {
  try {
    fs.unlinkSync(file)
  } catch {
    // Marker cleanup must not turn an advisory fit into a load failure.
  }
}

function mark(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
}

const heldMarkers = new Map<string, string>()

let releasingOnExit = false

type ExitEmitter = { on(event: 'exit', listener: () => void): unknown }

/** A hung fit keeps its marker, so a fitter that hangs every launch still reaches `.crashed`. */
function releaseHeld(): void {
  for (const [file, key] of heldMarkers) {
    if (!hung.has(key)) remove(file)
  }
  heldMarkers.clear()
}

function hold(file: string, key: string): void {
  if (!releasingOnExit) {
    releasingOnExit = true
    const bare = (globalThis as { Bare?: ExitEmitter }).Bare
    bare?.on('exit', releaseHeld)
  }
  mark(file)
  heldMarkers.set(file, key)
}

function release(file: string): void {
  heldMarkers.delete(file)
  remove(file)
}

/** `.running` markers of this request whose process is gone or that have expired. */
function unfinishedFits(
  stateDir: string,
  probe: FitProbeRequest,
  isAlive: (pid: number) => boolean
): string[] {
  let names: string[]
  try {
    names = fs.readdirSync(stateDir) as string[]
  } catch {
    return []
  }
  const pattern = new RegExp(`^${markerKey(probe)}\\.(\\d+)\\.running$`)
  return names.flatMap((name) => {
    const pid = pattern.exec(name)?.[1]
    if (pid === undefined) return []
    const file = path.join(stateDir, name)
    return isAlive(Number(pid)) && !expired(file) ? [] : [file]
  })
}

async function resolveStateDir(explicit: string | undefined): Promise<string> {
  if (explicit !== undefined) return explicit
  const { getCacheDir } = await import('@/utils/cache/paths')
  return getCacheDir('model-fit')
}

async function settle(
  probe: FitProbeRequest,
  callFit: typeof callEngineFit,
  stateDir: string,
  answered: Promise<void>,
  progress: { started: boolean }
): Promise<FitRunResult> {
  const key = markerKey(probe)
  const marker = runningMarkerPath(stateDir, probe)
  let gaveUp = false
  void answered.then(() => {
    gaveUp = true
  })
  try {
    return await inTurn(probe.addonPackage, answered, async (): Promise<FitRunResult> => {
      if (gaveUp) return unknown('cancelled', 'The caller stopped waiting before its fit started')
      if (hung.has(key)) {
        return unknown('timeout', 'An earlier fit of this request has not returned')
      }
      const running = inFitter.get(key) ?? 0
      if (running === 0) {
        try {
          hold(marker, key)
        } catch (error) {
          return unknown('marker-error', `Fit marker could not be written: ${describe(error)}`)
        }
      }
      inFitter.set(key, running + 1)
      progress.started = true
      try {
        return { status: 'completed', fit: await callFit(probe) }
      } finally {
        remove(suspectMarkerPath(stateDir, probe))
        const left = (inFitter.get(key) ?? 1) - 1
        if (left === 0) {
          inFitter.delete(key)
          hung.delete(key)
          release(marker)
        } else {
          inFitter.set(key, left)
        }
      }
    })
  } finally {
    const remaining = (inFlight.get(key) ?? 1) - 1
    if (remaining === 0) inFlight.delete(key)
    else inFlight.set(key, remaining)
  }
}

function bounded(
  fit: Promise<FitRunResult>,
  key: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  progress: { started: boolean }
): Promise<FitRunResult> {
  return new Promise((resolve, reject) => {
    const settled = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (result: FitRunResult) => {
      settled()
      resolve(result)
    }
    const fail = (error: unknown) => {
      settled()
      reject(error)
    }
    const onAbort = () => finish(unknown('cancelled', 'Fit was cancelled'))
    const timer = setTimeout(() => {
      if (progress.started) hung.add(key)
      finish(unknown('timeout', `Fit did not return within ${timeoutMs} ms`))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    fit.then(finish, fail)
  })
}

/**
 * Runs one engine's fitter in this process.
 *
 * A fitter that aborts takes the process with it, as does a kill mid-fit. A
 * fit in its fitter is marked with a `.running` file named by the process's
 * pid, and fits of one request in the fitter share that marker. A marker
 * whose process is gone is a fit that never finished, while one whose process
 * is alive is a fit still running there. The first unfinished fit of a
 * request leaves `.suspect` and the fit runs again. A second one in a row
 * leaves `.crashed`, and the request skips the fitter until that marker
 * expires. On a phone the engine runs in the app's process, so the first one
 * already leaves `.crashed`: each further try could end the app again. A fitter that returns clears `.suspect`.
 *
 * A process that exits removes its markers, except those of fits that timed
 * out in the fitter and have not returned. A fit still in its fitter at exit
 * loses its marker, so an abort while Bare waits for it on exit goes
 * unrecorded.
 *
 * Fits of one engine run one at a time, in the order they were asked. Fits of
 * different engines run side by side. A fit whose caller was answered before
 * its turn never calls the fitter.
 *
 * An aborted `signal` answers `cancelled` and a fit past `timeoutMs` answers
 * `timeout`, both at once. A fit in its fitter runs on and keeps its marker
 * until the fitter returns, and the next fit of its engine starts without
 * waiting for it. Until a timed-out fitter returns, further fits of its
 * request answer `timeout` without calling it again, including those already
 * waiting in line.
 *
 * A fitter that rejects, for a model it cannot read or a request it refuses,
 * rejects this call with its error.
 */
export async function runFit(
  probe: FitProbeRequest,
  options: RunFitOptions = {}
): Promise<FitRunResult> {
  // Read afresh each time: the signal can abort across the awaits below.
  const cancelled = () => options.signal?.aborted === true
  if (cancelled()) {
    return unknown('cancelled', 'Fit was cancelled')
  }

  const key = markerKey(probe)
  if (hung.has(key)) {
    return unknown('timeout', 'An earlier fit of this request has not returned')
  }

  const stateDir = await resolveStateDir(options.stateDir)
  const isAlive = await processLiveness(stateDir)
  // A cancel that lands while the markers are read must not start the fitter.
  if (cancelled()) {
    return unknown('cancelled', 'Fit was cancelled')
  }
  const crashed = crashedMarkerPath(stateDir, probe)
  const suspect = suspectMarkerPath(stateDir, probe)
  const held = inFlight.get(key) ?? 0

  if (held === 0) {
    for (const marker of [crashed, suspect]) {
      if (exists(marker) && expired(marker)) remove(marker)
    }

    const unfinished = unfinishedFits(stateDir, probe, isAlive)
    const retry = options.retryUnfinished ?? !(isAndroid() || isIOS())
    if (exists(crashed) || (unfinished.length > 0 && (!retry || exists(suspect)))) {
      try {
        // Rewriting an existing marker would restart its TTL on every load.
        if (!exists(crashed)) mark(crashed)
        remove(suspect)
        unfinished.forEach(remove)
      } catch {
        // Keep the unfinished markers if `.crashed` could not be written so
        // the next attempt still counts them.
      }
      return unknown('crashed', 'Earlier fits did not finish; treating this model as unknown')
    }

    if (unfinished.length > 0) {
      try {
        mark(suspect)
        unfinished.forEach(remove)
      } catch (error) {
        return unknown('marker-error', `Fit marker could not be written: ${describe(error)}`)
      }
    }
  }

  inFlight.set(key, held + 1)

  let answer: () => void = noop
  const answered = new Promise<void>((resolve) => {
    answer = resolve
  })
  const progress = { started: false }
  const fit = settle(probe, options.callFit ?? callEngineFit, stateDir, answered, progress)
  const result = bounded(fit, key, options.timeoutMs ?? FIT_TIMEOUT_MS, options.signal, progress)
  void result.then(answer, answer)
  return result
}

import type { AddonFitDevice } from '@/model-fit/run/engine'
import type { ModelFitPool, ModelFitVerdict } from '@/schemas/assess-model-fit'
import { defaultReserveBytes, type ModelFitSettings } from '@/schemas/model-fit-settings'
import { isIOS } from '@/runtime/state'

/** The pool of host memory: the host CPU's row and every GPU that shares it. */
export const HOST_POOL = 'host'

export interface FitJudging {
  settings: ModelFitSettings
  /** The device caps what one app may take, as iOS does: limits use the free figure. */
  appLimited: boolean
}

export function judgingFor(settings: ModelFitSettings): FitJudging {
  return { settings, appLimited: isIOS() }
}

export interface ModelAnswer {
  status: ModelFitVerdict
  devices: readonly AddonFitDevice[]
}

export interface CombinedFit {
  verdict: ModelFitVerdict
  pools: ModelFitPool[]
}

interface PoolTally {
  usedBytes: number
  free: number[]
  total: number[]
}

function lowest(figures: readonly number[]): number | undefined {
  return figures.length > 0 ? Math.min(...figures) : undefined
}

function addFigures(tally: PoolTally, device: AddonFitDevice): void {
  const total = device.totalBytes ?? 0
  if (total > 0) tally.total.push(total)
  const free = device.freeBytes
  if (free !== undefined && (free > 0 || total > 0)) tally.free.push(free)
}

/** The figure a pool's limit is taken from, under the strategy in force. */
export function limitBase(
  pool: Pick<ModelFitPool, 'freeBytes' | 'totalBytes'>,
  judging: FitJudging
): number | undefined {
  return judging.appLimited || judging.settings.strategy === 'use-free-memory'
    ? pool.freeBytes
    : pool.totalBytes
}

/** A pool's reserve, `reserveBytes` or the default for its figure, and the limit it leaves. */
function limitFrom(
  base: number,
  judging: FitJudging
): Required<Pick<ModelFitPool, 'reserveBytes' | 'limitBytes'>> {
  const reserveBytes = judging.settings.reserveBytes ?? defaultReserveBytes(base)
  return { reserveBytes, limitBytes: Math.max(0, base - reserveBytes) }
}

/**
 * Sums rows into memory pools and sets each pool's limit. A device joins the
 * pool of its `id`, or the host pool when `unified`. A pool's free and total
 * memory are the lowest figures reported for it.
 */
export function sumPools(devices: readonly AddonFitDevice[], judging: FitJudging): ModelFitPool[] {
  const tallies = new Map<string, PoolTally>()
  for (const device of devices) {
    const key = device.unified ? HOST_POOL : device.id
    const tally = tallies.get(key) ?? { usedBytes: 0, free: [], total: [] }
    tally.usedBytes += device.usedBytes
    addFigures(tally, device)
    tallies.set(key, tally)
  }

  return [...tallies].map(([id, { usedBytes, free, total }]) => {
    const freeBytes = lowest(free)
    const totalBytes = lowest(total)
    const base = limitBase({ freeBytes, totalBytes }, judging)
    return {
      id,
      unified: id === HOST_POOL,
      usedBytes,
      ...(freeBytes !== undefined && { freeBytes }),
      ...(totalBytes !== undefined && { totalBytes }),
      ...(base !== undefined && limitFrom(base, judging))
    }
  })
}

export function isOverLimit(pool: ModelFitPool): boolean {
  return pool.limitBytes !== undefined && pool.usedBytes > pool.limitBytes
}

/**
 * The answer for what the pools hold. Any pool over its limit means
 * `does-not-fit`: usage known so far is a lower bound, so this holds whatever
 * an unmeasured model adds. Otherwise the answer is `unknown` when there are
 * no rows, a model has none, or a pool has no figure to set its limit from.
 */
function verdictFor(pools: readonly ModelFitPool[], unmeasuredModel: boolean): ModelFitVerdict {
  if (pools.some(isOverLimit)) return 'does-not-fit'
  const unmeasured =
    unmeasuredModel || pools.length === 0 || pools.some((pool) => pool.limitBytes === undefined)
  return unmeasured ? 'unknown' : 'fits'
}

export function judgeModel(
  devices: readonly AddonFitDevice[],
  judging: FitJudging
): { status: ModelFitVerdict; pools: ModelFitPool[]; over: ModelFitPool[] } {
  const pools = sumPools(devices, judging)
  return { status: verdictFor(pools, false), pools, over: pools.filter(isOverLimit) }
}

/**
 * Sums what a set of models takes on each memory pool and judges the set by
 * the same rule as one model. A model whose `status` is `unknown` has no rows
 * to add, so the set is `unknown` unless a pool is already over its limit.
 */
export function combineFits(models: readonly ModelAnswer[], judging: FitJudging): CombinedFit {
  const pools = sumPools(
    models.flatMap((model) => model.devices),
    judging
  )
  const unmeasuredModel = models.some((model) => model.status === 'unknown')
  return { verdict: verdictFor(pools, unmeasuredModel), pools }
}

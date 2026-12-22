import test from 'brittle'

import {
  combineFits,
  HOST_POOL,
  judgeModel,
  type FitJudging,
  type ModelAnswer
} from '@/model-fit/sum'
import type { AddonFitDevice } from '@/model-fit/run/engine'
import { DEFAULT_MODEL_FIT_SETTINGS, type ModelFitSettings } from '@/schemas/model-fit-settings'

const GIB = 1024 ** 3

function judging(settings: Partial<ModelFitSettings> = {}, appLimited = false): FitJudging {
  return { settings: { ...DEFAULT_MODEL_FIT_SETTINGS, ...settings }, appLimited }
}

const DEFAULTS = judging()

function host(usedGiB: number, freeGiB?: number, totalGiB?: number): AddonFitDevice {
  return {
    id: 'CPU',
    name: 'CPU',
    unified: true,
    usedBytes: usedGiB * GIB,
    ...(freeGiB !== undefined && { freeBytes: freeGiB * GIB }),
    ...(totalGiB !== undefined && { totalBytes: totalGiB * GIB })
  }
}

function gpu(
  id: string,
  usedGiB: number,
  freeGiB?: number,
  unified = false,
  totalGiB?: number
): AddonFitDevice {
  return {
    id,
    name: id,
    unified,
    usedBytes: usedGiB * GIB,
    ...(freeGiB !== undefined && { freeBytes: freeGiB * GIB }),
    ...(totalGiB !== undefined && { totalBytes: totalGiB * GIB })
  }
}

function fits(...devices: AddonFitDevice[]): ModelAnswer {
  return { status: 'fits', devices }
}

const UNKNOWN: ModelAnswer = { status: 'unknown', devices: [] }

test('an unset reserve is 1 GiB in a pool of 10 GiB or more', (t) => {
  const { pools } = judgeModel([host(1, 20)], DEFAULTS)
  t.is(pools[0]?.reserveBytes, GIB)
  t.is(pools[0]?.limitBytes, 19 * GIB)
})

test('an unset reserve is 10% of a pool under 10 GiB', (t) => {
  const { status, pools } = judgeModel([host(0.85, 1)], DEFAULTS)
  t.is(pools[0]?.reserveBytes, Math.floor(0.1 * GIB))
  t.is(pools[0]?.limitBytes, GIB - Math.floor(0.1 * GIB))
  t.is(status, 'fits', '0.85 GiB is within 1 GiB minus 10%')
})

test('an unset reserve is set per pool from its own figure', (t) => {
  const { pools } = judgeModel([gpu('0000:01:00.0', 1, 6), host(1, 20)], DEFAULTS)
  t.is(pools.find((pool) => pool.id === '0000:01:00.0')?.reserveBytes, Math.floor(0.6 * GIB))
  t.is(pools.find((pool) => pool.id === HOST_POOL)?.reserveBytes, GIB)
})

test('an unset reserve under use-total-memory is taken from the total figure', (t) => {
  const { pools } = judgeModel([host(1, 2, 8)], judging({ strategy: 'use-total-memory' }))
  t.is(pools[0]?.reserveBytes, Math.floor(0.8 * GIB))
})

test('a set reserve is the same in every pool', (t) => {
  const { pools } = judgeModel(
    [gpu('0000:01:00.0', 1, 6), host(1, 20)],
    judging({ reserveBytes: 2 * GIB })
  )
  t.alike(
    pools.map((pool) => pool.reserveBytes),
    [2 * GIB, 2 * GIB]
  )
})

test('a Metal and a CPU row that each fit are over the limit of the pool they share', (t) => {
  const { status, over } = judgeModel([gpu('MTL0', 16.5, 17.7, true), host(2.7, 19)], DEFAULTS)
  t.is(status, 'does-not-fit', '19.2 GiB is over 17.7 GiB free minus the reserve')
  t.is(over[0]?.id, HOST_POOL)
  t.is(over[0]?.usedBytes, 19.2 * GIB)
})

test('the host pool is judged even with one row', (t) => {
  t.is(judgeModel([host(31.5, 32)], DEFAULTS).status, 'does-not-fit', 'over 32 GiB minus 1 GiB')
  t.is(judgeModel([host(31, 32)], DEFAULTS).status, 'fits', 'exactly the limit fits')
})

test('a GPU with its own memory is judged by the same reserve', (t) => {
  const { status, pools } = judgeModel([gpu('0000:01:00.0', 40.5, 41), host(1, 64)], DEFAULTS)
  t.is(status, 'does-not-fit', '40.5 GiB is over 41 GiB minus 1 GiB')
  t.is(pools.find((pool) => pool.id === '0000:01:00.0')?.limitBytes, 40 * GIB)
})

test('no rows is unknown', (t) => {
  t.is(judgeModel([], DEFAULTS).status, 'unknown')
})

test('a pool with no figure is unknown', (t) => {
  t.is(judgeModel([host(1)], DEFAULTS).status, 'unknown')
})

test('a figure of 0 counts as missing', (t) => {
  const { status, pools } = judgeModel([host(1, 0, 0)], DEFAULTS)
  t.is(status, 'unknown')
  t.is(pools[0]?.freeBytes, undefined)
  t.is(pools[0]?.totalBytes, undefined)
  t.is(pools[0]?.limitBytes, undefined)
})

test('a figure of 0 beside a real one leaves the real one', (t) => {
  const { pools } = judgeModel([gpu('MTL0', 1, 0, true), host(1, 16)], DEFAULTS)
  t.is(pools[0]?.freeBytes, 16 * GIB)
})

test('a free figure of 0 from a row that reports its total is no memory left', (t) => {
  const { status, pools } = judgeModel([host(1, 0, 8)], judging({}, true))
  t.is(status, 'does-not-fit')
  t.is(pools[0]?.freeBytes, 0)
  t.is(pools[0]?.limitBytes, 0)
})

test('a pool over its limit is short even when another pool has no figure', (t) => {
  t.is(judgeModel([gpu('0000:01:00.0', 1), host(31.5, 32)], DEFAULTS).status, 'does-not-fit')
})

test('use-total-memory takes the limit from the total figure', (t) => {
  const rows = [host(20, 16, 32)]
  const free = judgeModel(rows, DEFAULTS)
  const total = judgeModel(rows, judging({ strategy: 'use-total-memory' }))
  t.is(free.status, 'does-not-fit', '20 GiB is over 16 GiB free minus the reserve')
  t.is(total.status, 'fits', '20 GiB is within 32 GiB total minus the reserve')
  t.is(total.pools[0]?.limitBytes, 31 * GIB)
})

test('an app-limited device takes the limit from the free figure under both strategies', (t) => {
  const result = judgeModel([host(20, 16, 32)], judging({ strategy: 'use-total-memory' }, true))
  t.is(result.status, 'does-not-fit')
  t.is(result.pools[0]?.limitBytes, 15 * GIB)
})

test('reserveBytes is what each pool keeps free, and 0 allows exactly the figure', (t) => {
  t.is(judgeModel([host(16, 16)], judging({ reserveBytes: 0 })).status, 'fits')
  t.is(judgeModel([host(16.5, 16)], judging({ reserveBytes: 0 })).status, 'does-not-fit')
  t.is(judgeModel([host(1, 16)], judging({ reserveBytes: 15.5 * GIB })).status, 'does-not-fit')
  t.is(judgeModel([host(8, 16)], judging({ reserveBytes: 8 * GIB })).pools[0]?.limitBytes, 8 * GIB)
})

test('a reserve above the figure leaves a limit of 0', (t) => {
  const { status, pools } = judgeModel([host(0.5, 1)], judging({ reserveBytes: 2 * GIB }))
  t.is(status, 'does-not-fit')
  t.is(pools[0]?.limitBytes, 0)
})

test("one model's set answer follows its rows, whatever the model's status says", (t) => {
  t.is(combineFits([fits(host(1, 32))], DEFAULTS).verdict, 'fits')
  t.is(combineFits([{ status: 'does-not-fit', devices: [host(1, 32)] }], DEFAULTS).verdict, 'fits')
  t.is(combineFits([UNKNOWN], DEFAULTS).verdict, 'unknown')
})

test('a set within every limit fits', (t) => {
  const result = combineFits(
    [fits(gpu('0000:01:00.0', 4, 16), host(1, 32)), fits(gpu('0000:01:00.0', 4, 16), host(1, 32))],
    DEFAULTS
  )
  t.is(result.verdict, 'fits')
})

test('a set sums what each model needs on a GPU with its own memory, with one reserve', (t) => {
  const alone = fits(gpu('0000:01:00.0', 8, 16), host(1, 32))
  const result = combineFits([alone, alone], DEFAULTS)
  t.is(result.verdict, 'does-not-fit', '16 GiB is over 16 GiB minus 1 GiB')
  t.is(result.pools.find((pool) => pool.id === '0000:01:00.0')?.limitBytes, 15 * GIB)
})

test('a unified GPU and the host CPU share the host pool', (t) => {
  const result = combineFits([fits(gpu('MTL0', 10, 19, true)), fits(host(10, 21))], DEFAULTS)
  const pool = result.pools.find((entry) => entry.id === HOST_POOL)
  t.is(result.pools.length, 1, 'one pool')
  t.is(pool?.usedBytes, 20 * GIB)
  t.is(pool?.freeBytes, 19 * GIB, 'the lowest free figure')
  t.is(result.verdict, 'does-not-fit')
})

test('a pool carries the lowest figures, its limit and whether it is the host', (t) => {
  const result = combineFits(
    [
      fits(gpu('0000:01:00.0', 4, 16, false, 24), host(1, 32, 64)),
      fits(gpu('0000:01:00.0', 4, 15, false, 23))
    ],
    judging({ strategy: 'use-total-memory', reserveBytes: 2 * GIB })
  )
  t.alike(result.pools, [
    {
      id: '0000:01:00.0',
      unified: false,
      usedBytes: 8 * GIB,
      freeBytes: 15 * GIB,
      totalBytes: 23 * GIB,
      reserveBytes: 2 * GIB,
      limitBytes: 21 * GIB
    },
    {
      id: HOST_POOL,
      unified: true,
      usedBytes: 1 * GIB,
      freeBytes: 32 * GIB,
      totalBytes: 64 * GIB,
      reserveBytes: 2 * GIB,
      limitBytes: 62 * GIB
    }
  ])
})

test('a set with a pool that has no figure is unknown', (t) => {
  t.is(combineFits([fits(gpu('0000:01:00.0', 1)), fits(host(1, 32))], DEFAULTS).verdict, 'unknown')
})

test('an unknown model makes the set unknown', (t) => {
  t.is(combineFits([fits(host(1, 32)), UNKNOWN], DEFAULTS).verdict, 'unknown')
})

test('a model that is short alone makes the set short', (t) => {
  t.is(combineFits([fits(host(1, 32)), fits(host(31.5, 32))], DEFAULTS).verdict, 'does-not-fit')
})

test('a pool over its limit stands even beside an unknown model', (t) => {
  const result = combineFits([fits(gpu('0000:01:00.0', 15.5, 16), host(1, 32)), UNKNOWN], DEFAULTS)
  t.is(result.verdict, 'does-not-fit', 'the unknown model only adds to the sum')
})

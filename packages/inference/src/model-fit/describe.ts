import type { AddonFitDevice } from '@/model-fit/run/engine'
import { limitBase, type FitJudging } from '@/model-fit/sum'
import type { ModelFitPool } from '@/schemas/assess-model-fit'

const BYTES_PER_MIB = 1024 * 1024

export function mib(bytes: number): string {
  return `${Math.round(bytes / BYTES_PER_MIB)} MiB`
}

export function describePool(pool: ModelFitPool): string {
  const figures = [
    ...(pool.freeBytes !== undefined ? [`free ${mib(pool.freeBytes)}`] : []),
    ...(pool.totalBytes !== undefined ? [`total ${mib(pool.totalBytes)}`] : []),
    ...(pool.reserveBytes !== undefined ? [`reserve ${mib(pool.reserveBytes)}`] : []),
    ...(pool.limitBytes !== undefined ? [`available ${mib(pool.limitBytes)}`] : [])
  ]
  const tail = figures.length > 0 ? ` (${figures.join(', ')})` : ''
  return `${pool.id} uses ${mib(pool.usedBytes)}${tail}`
}

/** What a pool's available memory is taken from, in words. */
function availableBasis(judging: FitJudging): string {
  if (judging.appLimited) return 'the app may still take'
  return judging.settings.strategy === 'use-free-memory' ? 'free' : 'total'
}

/** Why a pool is short, with the figures that set what is available. */
export function describeOverLimit(pool: ModelFitPool, judging: FitJudging): string {
  const base = limitBase(pool, judging)
  const available = pool.limitBytes ?? 0
  const source =
    base === undefined || pool.reserveBytes === undefined
      ? ''
      : ` (${mib(base)} ${availableBasis(judging)}, minus the ${mib(pool.reserveBytes)} reserve)`
  return `${pool.id} needs ${mib(pool.usedBytes)}, ${mib(pool.usedBytes - available)} more than the ${mib(available)} available${source}`
}

export function describeSettings(judging: FitJudging): string {
  const { strategy, reserveBytes } = judging.settings
  const reserve =
    reserveBytes === undefined
      ? 'reserve the smaller of 1 GiB and 10% per pool'
      : `reserveBytes ${reserveBytes}`
  return `strategy ${strategy}, ${reserve}`
}

function describeDevice(device: AddonFitDevice): string {
  const figures = [
    `used ${mib(device.usedBytes)}`,
    ...(device.freeBytes !== undefined ? [`free ${mib(device.freeBytes)}`] : []),
    ...(device.totalBytes !== undefined ? [`total ${mib(device.totalBytes)}`] : [])
  ]
  const kind = device.unified ? 'unified' : 'own memory'
  return `${device.name} [${device.id}, ${kind}] ${figures.join(', ')}`
}

/**
 * Every pool and every row the addons reported, so a log shows which device
 * joined which pool and which figure bound it.
 */
export function describeAccounting(
  pools: readonly ModelFitPool[],
  rows: readonly { label: string; devices: readonly AddonFitDevice[] }[]
): string {
  const poolText = pools.length > 0 ? pools.map(describePool).join('; ') : 'none'
  const rowText = rows
    .map(({ label, devices }) =>
      devices.length > 0 ? `${label}: ${devices.map(describeDevice).join('; ')}` : `${label}: none`
    )
    .join(' | ')
  return `pools: ${poolText} — rows: ${rowText}`
}

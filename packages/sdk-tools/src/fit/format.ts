import type { ModelFitResponse } from '@/serve/core/fit'
import type { CatalogMiss, CatalogReport } from '@/fit/catalog'

const FIT_REJECTED = 'MODEL_FIT_REJECTED'

export const FIT_REJECTION_HINT =
  'A companion file (projector, VAE, codec) is judged through the model that loads it. A model made of several parts needs its companion files and settings, passed with --set or through a serve alias.'

/** The hint for an error the engine fitter rejected the load with, if it is one. */
export function fitRejectionHint(error: unknown): string | undefined {
  return error instanceof Error && error.name === FIT_REJECTED ? FIT_REJECTION_HINT : undefined
}

type Verdict = ModelFitResponse['verdict']
type Settings = ModelFitResponse['settings']
type Model = ModelFitResponse['models'][number]
type Pool = ModelFitResponse['pools'][number]
type Device = Model['devices'][number]
type Row = readonly [label: string, value: string]

const MARK: Record<Verdict, string> = { fits: '✔', 'does-not-fit': '✖', unknown: '?' }

const SAYS: Record<Verdict, string> = {
  fits: 'fits on this machine',
  'does-not-fit': 'does not fit on this machine',
  unknown: 'could not be measured on this machine'
}

const SAY_MANY: Record<Verdict, string> = {
  fits: 'fit on this machine',
  'does-not-fit': 'do not fit on this machine',
  unknown: 'could not be measured'
}

const HOST = 'host'
const GIB = 1024 ** 3

/** Sizes in GB, counted the way computers label memory: 1 GB is 1024³ bytes. */
export function gb(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`
}

/** A device's share, which rounds to nothing below 0.05 GB. */
function share(bytes: number): string {
  return bytes < 0.05 * GIB ? 'under 0.1 GB' : gb(bytes)
}

/** Label and value rows, the values lined up under one another. */
function rows(indent: string, entries: readonly Row[]): string[] {
  const width = Math.max(...entries.map(([label]) => label.length)) + 3
  return entries.map(([label, value]) => `${indent}${`${label}:`.padEnd(width)}${value}`)
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

function poolOf(device: Device): string {
  return device.unified ? HOST : device.id
}

function isProcessor(device: Device): boolean {
  return device.name === 'CPU'
}

function poolTitle(id: string, devices: readonly Device[]): string {
  if (id === HOST) return 'Main memory'
  const names = [...new Set(devices.map((device) => device.name))]
  return `Graphics card ${names.join(', ') || id}`
}

function deviceLabel(device: Device, devices: readonly Device[]): string {
  if (isProcessor(device)) return 'processor'
  return devices.filter((other) => !isProcessor(other)).length > 1 ? device.name : 'graphics'
}

/** What a memory holds, split per device when several devices share it. */
function needs(used: number, devices: readonly Device[]): string {
  if (devices.length < 2) return gb(used)
  const split = devices.map(
    (device) => `${deviceLabel(device, devices)} ${share(device.usedBytes)}`
  )
  return `${gb(used)} (${split.join(', ')})`
}

function inPool(id: string, devices: readonly Device[]): Device[] {
  return devices.filter((device) => poolOf(device) === id)
}

function poolBlock(pool: Pool, needed: string, devices: readonly Device[]): string[] {
  const available =
    pool.limitBytes === undefined
      ? 'unknown, the device reported no memory figure'
      : gb(pool.limitBytes)
  const kept =
    pool.reserveBytes === undefined ? [] : [['Kept free', gb(pool.reserveBytes)] as const]
  const extra =
    pool.limitBytes !== undefined && pool.usedBytes > pool.limitBytes
      ? [['Extra needed', gb(pool.usedBytes - pool.limitBytes)] as const]
      : []
  return [
    `  ${poolTitle(pool.id, devices)}`,
    ...rows('    ', [['Needs', needed], ['Available', available], ...kept, ...extra])
  ]
}

function configRow(model: Pick<Model, 'stats'>): Row[] {
  const { stats } = model
  if (!('ctxSize' in stats)) return []
  return [['Config', `${stats.ctxSize} tokens of context, ${stats.gpuLayers} layers on graphics`]]
}

function judgedRow(settings: Settings): Row {
  const memory = settings.strategy === 'use-total-memory' ? 'total memory' : 'free memory'
  const kept =
    settings.reserveBytes === undefined
      ? '10% of it free, at most 1.0 GB'
      : `${gb(settings.reserveBytes)} free`
  return ['Judged by', `${memory}, keeping ${kept}`]
}

function single(result: ModelFitResponse, model: Model): string[] {
  const why = result.verdict === 'unknown' && model.reason !== undefined ? `: ${model.reason}` : ''
  const lines = [sentence(`${MARK[result.verdict]} ${model.model} ${SAYS[result.verdict]}${why}`)]
  for (const pool of result.pools) {
    const own = inPool(pool.id, model.devices)
    lines.push('', ...poolBlock(pool, needs(pool.usedBytes, own), own))
  }
  return [...lines, '', ...rows('  ', [...configRow(model), judgedRow(result.settings)])]
}

function modelBlock(model: Model): string[] {
  if (model.devices.length === 0) {
    const reason = model.reason ?? 'no reason given'
    return [`  ${model.model}`, `    Could not be measured: ${reason}`]
  }
  const ids = [...new Set(model.devices.map(poolOf))]
  const usage = ids.map((id): Row => {
    const own = inPool(id, model.devices)
    const used = own.reduce((sum, device) => sum + device.usedBytes, 0)
    return [poolTitle(id, own), needs(used, own)]
  })
  return [`  ${model.model}`, ...rows('    ', [...usage, ...configRow(model)])]
}

function together(result: ModelFitResponse): string[] {
  const { verdict, models } = result
  const lines = [`${MARK[verdict]} All ${models.length} models together ${SAY_MANY[verdict]}.`]
  for (const model of models) lines.push('', ...modelBlock(model))

  const unmeasured = models
    .filter((model) => model.devices.length === 0)
    .map((model) => model.model)
  const plus = unmeasured.length > 0 ? `, plus what ${unmeasured.join(' and ')} needs` : ''
  const devices = models.flatMap((model) => model.devices)
  for (const pool of result.pools) {
    lines.push('', ...poolBlock(pool, `${gb(pool.usedBytes)}${plus}`, inPool(pool.id, devices)))
  }
  return [...lines, '', ...rows('  ', [judgedRow(result.settings)])]
}

export function formatFit(result: ModelFitResponse): string {
  const [only] = result.models
  const lines =
    result.models.length === 1 && only !== undefined ? single(result, only) : together(result)
  return lines.join('\n')
}

/** What a model needs and has available, one memory after another. */
function catalogUsage(pools: readonly Pool[], devices: readonly Device[]): string {
  const [only] = pools
  const figures = (pool: Pool) =>
    `needs ${gb(pool.usedBytes)}, ${pool.limitBytes === undefined ? 'unknown' : gb(pool.limitBytes)} available`
  if (pools.length === 1 && only !== undefined) return figures(only)
  return pools
    .map((pool) => `${poolTitle(pool.id, inPool(pool.id, devices))} ${figures(pool)}`)
    .join('; ')
}

export function formatCatalog(report: CatalogReport): string {
  const lines = report.settings === undefined ? [] : [...rows('', [judgedRow(report.settings)]), '']
  lines.push(`Models with an answer (${report.withVerdict.length})`)
  for (const entry of report.withVerdict) {
    const says = entry.verdict === 'fits' ? 'fits' : 'does not fit'
    lines.push(
      `  ${MARK[entry.verdict]} ${entry.model} ${says}: ${catalogUsage(entry.pools, entry.devices)}`
    )
  }
  const rejected = report.withoutVerdict.filter((entry) => entry.code === FIT_REJECTED)
  const others = report.withoutVerdict.filter((entry) => entry.code !== FIT_REJECTED)
  lines.push('', `Models that could not be measured (${others.length})`, ...others.map(missLine))
  if (rejected.length > 0) {
    lines.push('', `Rejected by the engine (${rejected.length})`, `  ${FIT_REJECTION_HINT}`)
    lines.push(...rejected.map(missLine))
  }
  return lines.join('\n')
}

function missLine(entry: CatalogMiss): string {
  const code = entry.code === undefined || entry.code === FIT_REJECTED ? '' : `${entry.code}: `
  return `  ? ${entry.model}: ${code}${entry.reason}`
}

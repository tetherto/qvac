import { promises as fsp } from 'node:fs'
import path from 'node:path'

export type AddonSourceKind = 'bare-pack-bundle' | 'node-modules'

export interface NativeAddon {
  name: string
  version?: string
  packageJsonPath: string
  packageRoot: string
  enginesBare?: string
  /**
   * Hosts whose bundle graph links this addon, and so the only ones needing a
   * prebuild; empty means the bundle links it nowhere. Absent when the source
   * carries no link information, in which case every host is checked.
   */
  linkedHosts?: string[]
}

export interface AddonPackageJson {
  name?: string
  version?: string
  addon?: boolean
  imports?: Record<string, unknown>
  engines?: {
    bare?: string
  }
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

/** Any package in the collected graph, addon or not. */
export interface PackageRecord {
  name: string
  version?: string
  packageJsonPath: string
  isAddon: boolean
  enginesBare?: string
  /** Declared ranges of every dependency kind, keyed by dependency name. */
  dependencies: Record<string, string>
}

export interface ReadAddonPackageJsonOptions {
  packageJsonPath: string
  expectedName?: string
}

export interface InvalidPackageJsonRecord {
  packageJsonPath: string
  expectedName?: string
  reason: string
}

export interface ReadAddonPackageJsonResult {
  found: boolean
  isAddon: boolean
  invalid?: InvalidPackageJsonRecord
  addon?: NativeAddon
  record?: PackageRecord
  /**
   * Set for a split addon's meta package, which is not itself an addon: its
   * `binding.js` is `require('#host-addon')` and the platform packages that
   * map names (`<name>-<platform>`) are the addons actually loaded.
   */
  splitAddon?: SplitAddon
}

export interface SplitAddon {
  addon: NativeAddon
  /** Every platform package the meta's `#host-addon` map names. */
  platformPackages: string[]
}

export async function readAddonPackageJson(
  options: ReadAddonPackageJsonOptions
): Promise<ReadAddonPackageJsonResult> {
  const { packageJsonPath, expectedName } = options
  let raw: string
  try {
    raw = await fsp.readFile(packageJsonPath, 'utf8')
  } catch {
    return { found: false, isAddon: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      found: true,
      isAddon: false,
      invalid: buildInvalid(packageJsonPath, expectedName, `malformed JSON: ${reason}`)
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      found: true,
      isAddon: false,
      invalid: buildInvalid(packageJsonPath, expectedName, 'package.json is not a JSON object')
    }
  }

  const pkg = parsed as AddonPackageJson
  const record = buildRecord(pkg, packageJsonPath, expectedName)
  if (pkg.addon !== true) {
    const result: ReadAddonPackageJsonResult = { found: true, isAddon: false }
    if (record !== null) result.record = record
    const splitAddon = buildSplitAddon(pkg, packageJsonPath)
    if (splitAddon !== null) result.splitAddon = splitAddon
    return result
  }

  const name = pkg.name ?? expectedName
  if (!name) {
    return {
      found: true,
      isAddon: false,
      invalid: buildInvalid(
        packageJsonPath,
        expectedName,
        'addon package.json is missing a `name` field'
      )
    }
  }

  const addon: NativeAddon = {
    name,
    packageJsonPath,
    packageRoot: path.dirname(packageJsonPath)
  }
  if (typeof pkg.version === 'string') addon.version = pkg.version
  if (typeof pkg.engines?.bare === 'string') addon.enginesBare = pkg.engines.bare

  return record === null
    ? { found: true, isAddon: true, addon }
    : { found: true, isAddon: true, addon, record }
}

function buildSplitAddon(pkg: AddonPackageJson, packageJsonPath: string): SplitAddon | null {
  if (typeof pkg.name !== 'string') return null
  const prefix = `${pkg.name}-`
  const platformPackages = new Set<string>()
  const visit = (value: unknown) => {
    if (typeof value === 'string') {
      if (value.startsWith(prefix)) platformPackages.add(value)
    } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const child of Object.values(value)) visit(child)
    }
  }
  visit(pkg.imports?.['#host-addon'])
  if (platformPackages.size === 0) return null

  const addon: NativeAddon = {
    name: pkg.name,
    packageJsonPath,
    packageRoot: path.dirname(packageJsonPath)
  }
  if (typeof pkg.version === 'string') addon.version = pkg.version
  if (typeof pkg.engines?.bare === 'string') addon.enginesBare = pkg.engines.bare
  return { addon, platformPackages: [...platformPackages].sort() }
}

function stringRecord(value: unknown) {
  const out: Record<string, string> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out
  for (const [key, range] of Object.entries(value)) {
    if (typeof range === 'string') out[key] = range
  }
  return out
}

function buildRecord(
  pkg: AddonPackageJson,
  packageJsonPath: string,
  expectedName: string | undefined
): PackageRecord | null {
  const name = typeof pkg.name === 'string' ? pkg.name : expectedName
  if (!name) return null
  const record: PackageRecord = {
    name,
    packageJsonPath,
    isAddon: pkg.addon === true,
    dependencies: {
      ...stringRecord(pkg.peerDependencies),
      ...stringRecord(pkg.optionalDependencies),
      ...stringRecord(pkg.dependencies)
    }
  }
  if (typeof pkg.version === 'string') record.version = pkg.version
  if (typeof pkg.engines?.bare === 'string') record.enginesBare = pkg.engines.bare
  return record
}

function buildInvalid(
  packageJsonPath: string,
  expectedName: string | undefined,
  reason: string
): InvalidPackageJsonRecord {
  const record: InvalidPackageJsonRecord = { packageJsonPath, reason }
  if (expectedName !== undefined) record.expectedName = expectedName
  return record
}

export interface CollectDiagnostics {
  invalidPackageJsons: InvalidPackageJsonRecord[]
  emptyResolutions: boolean
  /** Every readable package the collector visited, in visit order. */
  packages: PackageRecord[]
  /** Packages the bundle names whose package.json is at none of the paths it resolves to. */
  missingPackages: string[]
  /** Of `missingPackages`, those whose modules the bundle links an addon from. */
  missingAddonPackages: string[]
  /**
   * Addon packages installed at a version other than the one the bundle holds
   * the package.json of: the bundle was built against another copy.
   */
  versionMismatches: Array<{ name: string; bundled: string; installed: string | undefined }>
}

export function createCollectDiagnostics(): CollectDiagnostics {
  return {
    invalidPackageJsons: [],
    emptyResolutions: false,
    packages: [],
    missingPackages: [],
    missingAddonPackages: [],
    versionMismatches: []
  }
}

/**
 * Caps concurrent filesystem calls so a large node_modules tree is read in
 * parallel without exhausting file descriptors.
 */
export function createLimiter(max: number) {
  let active = 0
  const queue: Array<() => void> = []

  // A finishing task hands its slot straight to the next waiter, so a caller
  // arriving in between cannot take it as well.
  function release() {
    const next = queue.shift()
    if (next) next()
    else active--
  }

  async function run<T>(task: () => Promise<T>) {
    if (active >= max) await new Promise<void>((resolve) => queue.push(resolve))
    else active++
    try {
      return await task()
    } finally {
      release()
    }
  }

  return run
}

export const FS_CONCURRENCY = 32

export function formatAddonId(addon: { name: string; version?: string }): string {
  return `${addon.name}@${addon.version ?? 'unknown'}`
}

export function deduplicateAddons(addons: NativeAddon[]): NativeAddon[] {
  const byKey = new Map<string, NativeAddon>()
  for (const addon of addons) {
    const key = `${addon.name}@${addon.version ?? 'unknown'}::${addon.packageRoot}`
    if (!byKey.has(key)) byKey.set(key, addon)
  }
  return [...byKey.values()].sort(
    (a, b) =>
      formatAddonId(a).localeCompare(formatAddonId(b)) || a.packageRoot.localeCompare(b.packageRoot)
  )
}

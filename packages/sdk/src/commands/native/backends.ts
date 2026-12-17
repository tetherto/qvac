import { promises as fsp } from 'node:fs'
import path from 'node:path'
import {
  collectLinkedPackages,
  describePackage,
  hostOfDeclaredFile,
  isLinkedFile,
  listCompanionLibraries,
  type LinkedPackage,
  type WorkerBundle
} from '@/commands/native/packages'
import { formatAddonId } from '@/commands/verify/addon-source'
import { BackendSelectionRejectedError } from '@/utils/errors-client'

/** The backends an app keeps, per host: `{ 'android-arm64': ['cpu', 'vulkan'] }`. */
export type BackendSelection = Record<string, string[]>

export interface BackendFile {
  host: string
  backend: string
  pkg: LinkedPackage
  /** The file, relative to its package. */
  file: string
}

export interface BackendPlan {
  /** The files of the backends each selected host keeps. */
  keep: BackendFile[]
  /** The files of the backends each selected host leaves out. */
  remove: BackendFile[]
}

/** Every backend file the packages declare for `host`. */
export function declaredBackendFiles(packages: LinkedPackage[], host: string): BackendFile[] {
  const files: BackendFile[] = []
  for (const pkg of packages) {
    if (!pkg.hosts.includes(host)) continue
    for (const [backend, declared] of Object.entries(pkg.backends ?? {})) {
      for (const file of declared) {
        if (hostOfDeclaredFile(file) === host) files.push({ host, backend, pkg, file })
      }
    }
  }
  return files
}

function rejectUndeclaredHost(packages: LinkedPackage[], host: string): string {
  const linked = packages.filter((pkg) => pkg.hosts.includes(host))
  if (linked.length === 0) return `${host}: no worker links a native addon for this host.`
  const builtIn = linked.filter((pkg) => pkg.backends !== undefined)
  if (builtIn.length > 0) {
    return (
      `${host}: ${builtIn.map(formatAddonId).join(', ')} holds its backends inside its own ` +
      'binary on this host, so none can be left out.'
    )
  }
  return (
    `${host}: none of the linked native addons declares its backends ` +
    `(\`qvac.backends\` in package.json): ${linked.map(formatAddonId).join(', ')}.`
  )
}

/**
 * Which backend files `selection` keeps and leaves out, from the backends the
 * linked packages declare. Throws `BackendSelectionRejectedError`, naming
 * every reason, when any part of the selection cannot be applied.
 */
export async function planBackendSelection(
  packages: LinkedPackage[],
  selection: BackendSelection
): Promise<BackendPlan> {
  const reasons: string[] = []
  const plan: BackendPlan = { keep: [], remove: [] }

  for (const [host, selected] of Object.entries(selection)) {
    const declared = declaredBackendFiles(packages, host)
    if (declared.length === 0) {
      reasons.push(rejectUndeclaredHost(packages, host))
      continue
    }
    const available = [...new Set(declared.map(({ backend }) => backend))].sort()
    if (selected.length === 0) {
      reasons.push(`${host}: the selection names no backend. Declared: ${available.join(', ')}.`)
      continue
    }
    const unknown = selected.filter((backend) => !available.includes(backend))
    if (unknown.length > 0) {
      reasons.push(
        `${host}: no linked package declares ${unknown.join(', ')}. Declared: ${available.join(', ')}.`
      )
      continue
    }

    const removed = declared.filter(({ backend }) => !selected.includes(backend))
    const removedNames = new Set(removed.map(({ file }) => path.posix.basename(file)))
    plan.keep.push(...declared.filter(({ backend }) => selected.includes(backend)))
    plan.remove.push(...removed)

    // An app holds one file of each name, so removing a backend's file also
    // removes it for a package that ships the same name for another purpose.
    for (const pkg of packages) {
      if (!pkg.hosts.includes(host)) continue
      const removedFromPkg = new Set(
        removed.filter((entry) => entry.pkg === pkg).map(({ file }) => file)
      )
      for (const companion of await listCompanionLibraries(pkg, host)) {
        const library = path.posix.basename(companion)
        if (!removedNames.has(library) || removedFromPkg.has(companion)) continue
        const owner = removed.find(({ file }) => path.posix.basename(file) === library)!
        reasons.push(
          `${host}: ${library} belongs to backend ${owner.backend} of ${describePackage(owner.pkg)}, ` +
            `and ${describePackage(pkg)} ships a file of that name that the selection keeps. ` +
            `Keep ${owner.backend}, or install one version of the package in every worker.`
        )
      }
    }
  }

  if (reasons.length > 0) throw new BackendSelectionRejectedError(reasons)
  return plan
}

async function listFiles(root: string, dir = root): Promise<string[]> {
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files: string[] = []
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await listFiles(root, entryPath)))
    else if (entry.isFile()) files.push(entryPath)
  }
  return files
}

/** Deletes the files `plan` leaves out from under `roots`, and returns their paths. */
export async function removePlannedBackends(roots: string[], plan: BackendPlan): Promise<string[]> {
  const absent: string[] = []
  for (const root of roots) {
    const found = await fsp.stat(root).then(
      (stat) => stat.isDirectory(),
      () => false
    )
    if (!found) absent.push(`${root} is not a folder; the linker has not written it.`)
  }
  if (absent.length > 0) throw new BackendSelectionRejectedError(absent)
  const removed: string[] = []
  for (const root of roots) {
    for (const file of await listFiles(root)) {
      const relative = path.relative(root, file).split(path.sep).join('/')
      const planned = plan.remove.some((entry) =>
        isLinkedFile(relative, entry.pkg, entry.file, entry.host)
      )
      if (!planned) continue
      await fsp.rm(file)
      removed.push(file)
    }
  }
  return removed.sort()
}

export interface SelectBackendsOptions {
  projectRoot?: string | undefined
  /** The bundle of every worker the app starts. */
  bundles: WorkerBundle[]
  /**
   * The folders the workers' native files were written to: a native module a
   * linker wrote for Android, or the harness package of a desktop bundle.
   */
  roots: string[]
  selection: BackendSelection
}

export interface SelectBackendsResult {
  /** The files that were deleted. */
  removed: string[]
  /** The backends each selected host keeps and leaves out. */
  backends: Record<string, { kept: string[]; removed: string[] }>
}

/** The backends each selected host keeps and leaves out under `plan`. */
export function summariseBackendPlan(plan: BackendPlan, selection: BackendSelection) {
  const backends: SelectBackendsResult['backends'] = {}
  for (const host of Object.keys(selection)) {
    const names = (files: BackendFile[]) =>
      [
        ...new Set(files.filter((entry) => entry.host === host).map(({ backend }) => backend))
      ].sort()
    backends[host] = { kept: names(plan.keep), removed: names(plan.remove) }
  }
  return backends
}

/**
 * Leaves the backends `selection` does not name out of the native files under
 * `roots`. Throws `BackendSelectionRejectedError` before deleting anything
 * when a host's selection cannot be applied in full.
 */
export async function selectBackends(
  options: SelectBackendsOptions
): Promise<SelectBackendsResult> {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd())
  const hosts = Object.keys(options.selection)
  const packages = await collectLinkedPackages(projectRoot, options.bundles, hosts)
  const plan = await planBackendSelection(packages, options.selection)
  return {
    removed: await removePlannedBackends(options.roots, plan),
    backends: summariseBackendPlan(plan, options.selection)
  }
}

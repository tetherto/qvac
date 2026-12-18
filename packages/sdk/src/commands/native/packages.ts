import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { collectAddonsFromBundle } from '@/commands/verify/bundle-source'
import { createCollectDiagnostics, formatAddonId } from '@/commands/verify/addon-source'

/** A worker's bundle, as `bundleSdk` or bare-stow writes it. */
export interface WorkerBundle {
  /** A name for the worker in diagnostics. */
  name: string
  /** A relative path resolves against the project root. */
  bundlePath: string
  /**
   * The folder the worker was bundled from, where its module paths start.
   * Defaults to the project root. A relative path resolves against the project root.
   */
  root?: string | undefined
}

/** A worker's bundle names packages that are not installed under the folder it was read from. */
export class WorkerPackagesNotFoundError extends Error {
  readonly worker: string
  readonly packages: string[]
  constructor(worker: string, root: string, packages: string[]) {
    super(
      `The bundle of worker "${worker}" names packages that are not installed under ${root}: ` +
        `${packages.join(', ')}. Give the folder the worker was bundled from as its root.`
    )
    this.name = 'WorkerPackagesNotFoundError'
    this.worker = worker
    this.packages = packages
  }
}

/** A native addon package that a worker's bundle links for some of the hosts. */
export interface LinkedPackage {
  name: string
  version?: string
  packageRoot: string
  /** The hosts whose bundle graph links the addon. */
  hosts: string[]
  /** The workers whose bundles link the addon. */
  workers: string[]
  /**
   * `qvac.backends` of the package: each backend's files, relative to the
   * package. Undefined when the package declares none.
   */
  backends?: Record<string, string[]>
}

const ANDROID_ABIS: Record<string, string> = {
  'android-arm64': 'arm64-v8a',
  'android-arm': 'armeabi-v7a',
  'android-ia32': 'x86',
  'android-x64': 'x86_64'
}

const SHARED_LIBRARY = /\.(?:so|dll|dylib)(?:\.\d+)*$/

/** The name the files of a package's addon are built under. */
export function addonName(packageName: string) {
  return packageName.replace(/\//g, '__').replace(/^@/, '')
}

export function describePackage(pkg: LinkedPackage) {
  return `${formatAddonId(pkg)} (${pkg.workers.join(', ')})`
}

/** The host a declared backend file belongs to: `prebuilds/<host>/...`. */
export function hostOfDeclaredFile(file: string): string | null {
  const [root, host] = file.split('/')
  return root === 'prebuilds' && host !== undefined ? host : null
}

/**
 * Whether `file`, a `/`-separated path inside a linked module, a harness
 * package or an application artifact, is where `packageFile` of `pkg` ends up
 * for `host`. A linker for Android copies an addon's libraries into a folder
 * per ABI. A desktop bundle mirrors the package under a `node_modules` folder.
 */
export function isLinkedFile(file: string, pkg: LinkedPackage, packageFile: string, host: string) {
  if (file === `${pkg.name}/${packageFile}` || file.endsWith(`/${pkg.name}/${packageFile}`)) {
    return true
  }
  const abi = ANDROID_ABIS[host]
  if (abi === undefined) return false
  const linked = `${abi}/${path.posix.basename(packageFile)}`
  return file === linked || file.endsWith(`/${linked}`)
}

/**
 * Whether `file` is the library a linker writes for the addon of `pkg` on
 * `host`: `lib<name>.<version>.so` in the ABI's folder on Android, a
 * framework of that name on Apple platforms, and the `.bare` file in the
 * mirrored package elsewhere.
 */
export function isAddonLibrary(file: string, pkg: LinkedPackage, host: string) {
  const name = addonName(pkg.name)
  const versioned = pkg.version === undefined ? name : `${name}.${pkg.version}`
  const abi = ANDROID_ABIS[host]
  if (abi !== undefined) return `/${file}`.endsWith(`/${abi}/lib${versioned}.so`)
  if (host.startsWith('ios-') && `/${file}`.endsWith(`/${versioned}.framework/${versioned}`)) {
    return true
  }
  return `/${file}`.endsWith(`/${pkg.name}/prebuilds/${host}/${name}.bare`)
}

function readDeclaredBackends(manifest: unknown): Record<string, string[]> | undefined {
  const declared = (manifest as { qvac?: { backends?: unknown } } | null)?.qvac?.backends
  if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) return undefined
  const backends: Record<string, string[]> = {}
  for (const [backend, files] of Object.entries(declared)) {
    if (!Array.isArray(files)) continue
    backends[backend] = files.filter((file): file is string => typeof file === 'string')
  }
  return backends
}

/**
 * The native addon packages the workers' bundles link for `hosts`, one entry
 * per installed copy, with the backends each declares.
 */
export async function collectLinkedPackages(
  projectRoot: string,
  bundles: WorkerBundle[],
  hosts: string[]
): Promise<LinkedPackage[]> {
  const byRoot = new Map<string, LinkedPackage>()
  for (const bundle of bundles) {
    const root = path.resolve(projectRoot, bundle.root ?? '.')
    const diagnostics = createCollectDiagnostics()
    const addons = await collectAddonsFromBundle({
      bundlePath: path.resolve(projectRoot, bundle.bundlePath),
      projectRoot: root,
      hosts,
      diagnostics
    })
    // Read from the wrong folder, a bundle finds no addon and would pass every check unread.
    if (addons.length === 0 && diagnostics.missingPackages.length > 0) {
      throw new WorkerPackagesNotFoundError(bundle.name, root, diagnostics.missingPackages)
    }
    for (const addon of addons) {
      const linkedHosts = (addon.linkedHosts ?? hosts).filter((host) => hosts.includes(host))
      if (linkedHosts.length === 0) continue
      let pkg = byRoot.get(addon.packageRoot)
      if (pkg === undefined) {
        pkg = { name: addon.name, packageRoot: addon.packageRoot, hosts: [], workers: [] }
        if (addon.version !== undefined) pkg.version = addon.version
        const backends = readDeclaredBackends(
          JSON.parse(await fsp.readFile(addon.packageJsonPath, 'utf8'))
        )
        if (backends !== undefined) pkg.backends = backends
        byRoot.set(addon.packageRoot, pkg)
      }
      pkg.hosts = [...new Set([...pkg.hosts, ...linkedHosts])].sort()
      if (!pkg.workers.includes(bundle.name)) pkg.workers.push(bundle.name)
    }
  }
  return [...byRoot.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.packageRoot.localeCompare(b.packageRoot)
  )
}

async function listSharedLibraries(pkg: LinkedPackage, dir: string): Promise<string[]> {
  let entries: string[]
  try {
    entries = await fsp.readdir(path.join(pkg.packageRoot, dir))
  } catch {
    return []
  }
  return entries
    .filter((entry) => SHARED_LIBRARY.test(entry))
    .sort()
    .map((entry) => `${dir}/${entry}`)
}

/**
 * The shared libraries a package ships beside its addon for `host`, relative
 * to the package: `prebuilds/<host>/<addon name>/<library>`, and libraries
 * such as Windows runtime DLLs directly in `prebuilds/<host>/`. A linker
 * copies them into the app next to the addon, under their own names.
 */
export async function listCompanionLibraries(pkg: LinkedPackage, host: string): Promise<string[]> {
  return [
    ...(await listSharedLibraries(pkg, `prebuilds/${host}/${addonName(pkg.name)}`)),
    ...(await listSharedLibraries(pkg, `prebuilds/${host}`))
  ]
}

export interface NativeConflict {
  host: string
  /** The library name both packages are linked under. */
  library: string
  /** The two installed packages that ship it with different contents. */
  packages: [LinkedPackage, LinkedPackage]
  message: string
}

async function exists(file: string) {
  return fsp.access(file).then(
    () => true,
    () => false
  )
}

async function digest(file: string) {
  return createHash('sha256')
    .update(await fsp.readFile(file))
    .digest('hex')
}

/**
 * Whether a linker copies the addons of every worker on `host` into one app
 * folder, where each library name holds one file. Desktop workers load their
 * addons from the package folders of their own bundles.
 */
export function linksWorkersTogether(host: string) {
  return host.startsWith('android-') || host.startsWith('ios-')
}

/**
 * Libraries that two installed packages ship under one name with different
 * contents, for hosts where every worker is linked into one app. The app holds
 * one file of each name, so one of the two packages would load the other's copy.
 */
export async function findNativeConflicts(
  packages: LinkedPackage[],
  hosts: string[]
): Promise<NativeConflict[]> {
  const conflicts: NativeConflict[] = []
  for (const host of hosts) {
    if (!linksWorkersTogether(host)) continue
    const owners = new Map<string, Array<{ pkg: LinkedPackage; file: string }>>()
    for (const pkg of packages) {
      if (!pkg.hosts.includes(host)) continue
      // The addon itself is linked under its name and version, so two copies of
      // one version share a file name in the app just as companions do.
      const addon = `prebuilds/${host}/${addonName(pkg.name)}.bare`
      const linkedAddon =
        pkg.version === undefined ? addonName(pkg.name) : `${addonName(pkg.name)}.${pkg.version}`
      const files = (await listCompanionLibraries(pkg, host)).map((file) => ({
        library: path.posix.basename(file),
        file
      }))
      if (await exists(path.join(pkg.packageRoot, addon))) {
        files.push({ library: linkedAddon, file: addon })
      }
      for (const { library, file } of files) {
        owners.set(library, [...(owners.get(library) ?? []), { pkg, file }])
      }
    }
    for (const [library, shipped] of owners) {
      if (shipped.length < 2) continue
      const first = shipped[0]!
      const firstDigest = await digest(path.join(first.pkg.packageRoot, first.file))
      for (const other of shipped.slice(1)) {
        if ((await digest(path.join(other.pkg.packageRoot, other.file))) === firstDigest) continue
        conflicts.push({
          host,
          library,
          packages: [first.pkg, other.pkg],
          message:
            `${describePackage(first.pkg)} and ${describePackage(other.pkg)} both ship ${library} ` +
            `for ${host} with different contents. Install one version of the package in every worker.`
        })
      }
    }
  }
  return conflicts
}

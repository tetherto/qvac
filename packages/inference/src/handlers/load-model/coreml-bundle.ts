import type { QVACRegistryClient } from '@qvac/registry-client'
import type { AbortSignal } from 'bare-abort-controller'
import { promises as fsPromises } from 'bare-fs'
import { z } from 'zod'
import type { ModelProgressUpdate } from '@/schemas/index'
import { models, type RegistryItem } from '@/models/registry/models'
import { generateShortHash } from '@/utils/formatting'
import { getModelsCacheDir } from '@/utils/cache/paths'
import { SHA256_HEX } from '@/utils/checksum'
import { coremlDirectoryOf } from '@/utils/cache/layout'
import { validateAndJoinPath } from '@/utils/path-security'
import { downloadCompanionSetFromRegistry } from '@/handlers/load-model/registry-companion-set'
import type { DownloadHooks } from '@/handlers/load-model/types'
import { ModelNotFoundError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import { acquireRegistryClient } from '@/runtime/registry-client'

// A compiled Core ML bundle named by its registry directory, for addons that
// take a `.mlmodelc` path of their own rather than finding it beside a GGUF.
// The registry publishes a bundle as its component files under that
// directory; they are staged into a companion-set directory that keeps the
// bundle's name and layout, and the loader returns the bundle directory.
// A folder of chunk bundles (`<folder>/<chunk>.mlmodelc/…`) is staged the same
// way, and the loader returns the folder.

type CompanionSet = NonNullable<RegistryItem['companionSet']>
type CompanionSetFile = CompanionSet['files'][number]

export type CoremlBundle = {
  registrySource: string
  /** The bundle directory's registry path, without a trailing slash. */
  bundlePath: string
  /** The directory's own name: ending in `.mlmodelc` for a bundle. */
  bundleName: string
  /** One `.mlmodelc` bundle, or a folder whose entries are all `.mlmodelc` bundles. */
  kind: 'bundle' | 'folder'
}

const CACHE_METADATA_NAME = '.coreml-bundle.json'
const ROOT_COMPONENT = 'coremldata.bin'
const CHUNK_PATTERN = /^([^/]+\.mlmodelc)\/(.+)$/
// How the diffusion engine names a folder's chunks (`sd_coreml::find_chunks`):
// `<prefix>chunk<k>.mlmodelc`, case-insensitive, one prefix for the folder.
const NATIVE_CHUNK_PATTERN = /^(.*)chunk([0-9]+)\.mlmodelc$/i
const logger = getEngineLogger()

const cachedFileSchema = z.object({
  key: z.string(),
  registryPath: z.string(),
  registrySource: z.string(),
  targetName: z.string(),
  expectedSize: z.number().int().nonnegative(),
  sha256Checksum: z.string().regex(SHA256_HEX),
  blobCoreKey: z.string(),
  blobBlockOffset: z.number(),
  blobBlockLength: z.number(),
  blobByteOffset: z.number(),
  primary: z.boolean().default(false)
})
const cachedSetSchema = z.object({
  setKey: z.string(),
  primaryKey: z.string(),
  files: z.array(cachedFileSchema).min(1)
})

/**
 * The Core ML bundle a registry path names, or `undefined` for any other file:
 * a `.mlmodelc` directory, or a folder of them written with a trailing slash.
 */
export function getCoremlBundle(
  registrySource: string,
  registryPath: string
): CoremlBundle | undefined {
  const directory = coremlDirectoryOf(registryPath)
  if (directory === undefined) return undefined
  return {
    registrySource,
    bundlePath: registryPath.replace(/\/+$/, ''),
    bundleName: directory.name,
    kind: directory.kind
  }
}

export function getCoremlBundleSetKey(bundle: CoremlBundle): string {
  return generateShortHash(`${bundle.registrySource}:${bundle.bundlePath}:coreml-bundle`)
}

/** Where the loader stages the bundle: its own name inside its set directory. */
export function getCoremlBundleDir(bundle: CoremlBundle, cacheDir = getModelsCacheDir()): string {
  return validateAndJoinPath(cacheDir, 'sets', getCoremlBundleSetKey(bundle), bundle.bundleName)
}

/** A component's path inside the bundle, or `undefined` when it is not one. */
function componentOf(bundle: CoremlBundle, registryPath: string): string | undefined {
  const prefix = `${bundle.bundlePath}/`
  if (!registryPath.startsWith(prefix)) return undefined
  const component = registryPath.slice(prefix.length)
  const segments = component.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return undefined
  }
  return component
}

type BundleFile = Omit<CompanionSetFile, 'key' | 'targetName'> & { component: string }

/**
 * A folder's chunks in the order the diffusion engine loads them, or
 * `undefined` when it would refuse the folder: the engine opens chunk 1, 2, …
 * of one prefix and fails on a gap, so a chunk that is missing, numbered twice,
 * named otherwise or under a second prefix makes the folder unusable.
 */
function nativeChunkOrder(chunks: ReadonlySet<string>): string[] | undefined {
  let prefix: string | undefined
  const byNumber = new Map<number, string>()
  for (const chunk of chunks) {
    const match = NATIVE_CHUNK_PATTERN.exec(chunk)
    if (!match || (prefix !== undefined && match[1] !== prefix)) return undefined
    prefix = match[1]
    const number = Number(match[2])
    if (byNumber.has(number)) return undefined
    byNumber.set(number, chunk)
  }
  const ordered: string[] = []
  for (let number = 1; number <= byNumber.size; number++) {
    const chunk = byNumber.get(number)
    if (chunk === undefined) return undefined
    ordered.push(chunk)
  }
  return ordered.length > 0 ? ordered : undefined
}

/**
 * The component Core ML opens the staged directory by, or `undefined` when
 * these components do not make a whole one: a bundle needs its root
 * `coremldata.bin`, and a folder needs every entry to sit in a `.mlmodelc`
 * chunk that has its own, with the chunks named and numbered as the engine
 * loads them. A listing that fails this is a partial one, or a folder of
 * something else (a date directory holding several models).
 */
function primaryComponentOf(
  bundle: Pick<CoremlBundle, 'kind'>,
  components: readonly string[]
): string | undefined {
  if (bundle.kind === 'bundle') {
    return components.includes(ROOT_COMPONENT) ? ROOT_COMPONENT : undefined
  }
  const chunks = new Set<string>()
  for (const component of components) {
    const chunk = CHUNK_PATTERN.exec(component)?.[1]
    if (chunk === undefined) return undefined
    chunks.add(chunk)
  }
  const order = nativeChunkOrder(chunks)
  if (order === undefined) return undefined
  const roots = order.map((chunk) => `${chunk}/${ROOT_COMPONENT}`)
  if (!roots.every((root) => components.includes(root))) return undefined
  return roots[0]
}

/**
 * The set that stages these files as the bundle or folder, or `undefined`
 * when they do not make a whole one (see `primaryComponentOf`).
 */
function createBundleSet(bundle: CoremlBundle, files: BundleFile[]): CompanionSet | undefined {
  const primaryKey = primaryComponentOf(
    bundle,
    files.map((file) => file.component)
  )
  if (primaryKey === undefined) return undefined
  const sorted = [...files].sort((a, b) => (a.component < b.component ? -1 : 1))
  return {
    setKey: getCoremlBundleSetKey(bundle),
    primaryKey,
    files: sorted.map(({ component, ...file }) => ({
      ...file,
      key: component,
      targetName: `${bundle.bundleName}/${component}`,
      primary: component === primaryKey
    }))
  }
}

/** The bundle's set from the catalog, when the catalog lists its components. */
export function findCatalogCoremlBundleSet(
  bundle: CoremlBundle,
  catalog: readonly RegistryItem[] = models
): CompanionSet | undefined {
  const files: BundleFile[] = []
  for (const entry of catalog) {
    if (entry.registrySource !== bundle.registrySource) continue
    const component = componentOf(bundle, entry.registryPath)
    if (component === undefined) continue
    files.push({
      component,
      registryPath: entry.registryPath,
      registrySource: entry.registrySource,
      expectedSize: entry.expectedSize,
      sha256Checksum: entry.sha256Checksum,
      blobCoreKey: entry.blobCoreKey,
      blobBlockOffset: entry.blobBlockOffset,
      blobBlockLength: entry.blobBlockLength,
      blobByteOffset: entry.blobByteOffset
    })
  }
  return createBundleSet(bundle, files)
}

/** The bundle's set from live registry metadata, for a bundle the catalog does not list yet. */
export async function findRegistryCoremlBundleSet(
  client: Pick<QVACRegistryClient, 'findModels'>,
  bundle: CoremlBundle
): Promise<CompanionSet | undefined> {
  const prefix = `${bundle.bundlePath}/`
  const entries = await client.findModels({
    gte: { path: prefix },
    lte: { path: `${prefix}\uffff` }
  })

  const files: BundleFile[] = []
  for (const entry of entries) {
    if (entry.source !== bundle.registrySource) continue
    const component = componentOf(bundle, entry.path)
    const binding = entry.blobBinding
    if (component === undefined || !binding?.sha256) continue
    files.push({
      component,
      registryPath: entry.path,
      registrySource: entry.source,
      expectedSize: binding.byteLength,
      sha256Checksum: binding.sha256,
      blobCoreKey:
        typeof binding.coreKey === 'string' ? binding.coreKey : binding.coreKey.toString('hex'),
      blobBlockOffset: binding.blockOffset,
      blobBlockLength: binding.blockLength,
      blobByteOffset: binding.byteOffset
    })
  }
  return createBundleSet(bundle, files)
}

// `findRegistryCoremlBundleSet` against this process's registry client.
export async function findLiveCoremlBundleSet(
  bundle: CoremlBundle,
  signal?: AbortSignal
): Promise<CompanionSet | undefined> {
  await using lease = await acquireRegistryClient({ signal })
  return await findRegistryCoremlBundleSet(lease.client, bundle)
}

function getCachedSetMetadataPath(bundle: CoremlBundle, cacheDir: string): string {
  return validateAndJoinPath(cacheDir, 'sets', getCoremlBundleSetKey(bundle), CACHE_METADATA_NAME)
}

/**
 * The set saved when the bundle was last staged from live registry metadata,
 * so a staged bundle loads without the registry. A record that does not
 * describe this bundle is ignored.
 */
export async function readCachedCoremlBundleSet(
  bundle: CoremlBundle,
  cacheDir = getModelsCacheDir()
): Promise<CompanionSet | undefined> {
  try {
    const raw = await fsPromises.readFile(getCachedSetMetadataPath(bundle, cacheDir), 'utf8')
    const parsed = cachedSetSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return undefined
    const set = parsed.data
    const valid =
      set.setKey === getCoremlBundleSetKey(bundle) &&
      set.primaryKey ===
        primaryComponentOf(
          bundle,
          set.files.map((file) => file.key)
        ) &&
      set.files.every((file) => {
        const component = componentOf(bundle, file.registryPath)
        return (
          file.registrySource === bundle.registrySource &&
          component === file.key &&
          file.targetName === `${bundle.bundleName}/${component}`
        )
      })
    return valid ? set : undefined
  } catch {
    return undefined
  }
}

export async function writeCachedCoremlBundleSet(
  set: CompanionSet,
  cacheDir = getModelsCacheDir()
): Promise<void> {
  const setDir = validateAndJoinPath(cacheDir, 'sets', set.setKey)
  await fsPromises.mkdir(setDir, { recursive: true })
  await fsPromises.writeFile(validateAndJoinPath(setDir, CACHE_METADATA_NAME), JSON.stringify(set))
}

export interface DownloadCoremlBundleOptions {
  bundle: CoremlBundle
  downloadKey: string
  /** Lists the bundle in the live registry, for a bundle the catalog and the cache lack. */
  findInRegistry: () => Promise<CompanionSet | undefined>
  progressCallback?: ((progress: ModelProgressUpdate) => void) | undefined
  signal?: AbortSignal | undefined
  hooks?: DownloadHooks | undefined
  shouldClearCache?: (() => boolean) | undefined
}

/**
 * Stages a registry Core ML bundle, or folder of chunk bundles, in the models
 * cache and returns its directory. The catalog's listing is used first, then
 * the one saved by an earlier download, then the live registry's.
 *
 * @throws {ModelNotFoundError} When no source lists a whole bundle or folder.
 */
export async function downloadCoremlBundleFromRegistry(
  options: DownloadCoremlBundleOptions
): Promise<string> {
  const { bundle, findInRegistry, ...download } = options
  const catalogSet = findCatalogCoremlBundleSet(bundle)
  const set = catalogSet ?? (await readCachedCoremlBundleSet(bundle)) ?? (await findInRegistry())
  if (!set) {
    throw new ModelNotFoundError(
      bundle.kind === 'bundle'
        ? `registry://${bundle.registrySource}/${bundle.bundlePath} (no compiled Core ML bundle ` +
            'with a root coremldata.bin is published there)'
        : `registry://${bundle.registrySource}/${bundle.bundlePath}/ (no folder of compiled ` +
            'Core ML bundles is published there: every entry must sit in a <name>.mlmodelc ' +
            'chunk with its root coremldata.bin)'
    )
  }

  await downloadCompanionSetFromRegistry({ companionSet: set, ...download })
  if (!catalogSet) {
    try {
      await writeCachedCoremlBundleSet(set)
    } catch (error) {
      logger.warn('Unable to save Core ML bundle cache metadata', {
        bundlePath: bundle.bundlePath,
        error
      })
    }
  }
  return getCoremlBundleDir(bundle)
}

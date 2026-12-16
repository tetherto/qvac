// Relative imports only: this module is part of `source.config.ts`'s import
// graph, which the MDX config loader resolves outside the Next path aliases.
import { DOCUMENTED_SOFTWARE, PREVIEW, type DocumentedSoftware, type DocumentedVersion } from './versions'

/**
 * What one build of the site renders, read from the environment.
 *
 * - `shell` — everything that is not a published line: the unversioned
 *   collections, the root and collection-level agent files, `public/`. With
 *   `DOCS_INCLUDE_PREVIEW=true` it also renders each collection's unreleased
 *   `preview` line. Sevalla deploys a shell without preview lines.
 * - `object` — one published line and nothing else, named by
 *   `DOCS_OBJECT=<software>@<version>` (`sdk@v0.24`). Uploaded to the object
 *   store and proxied by the shell.
 * - `all` — every published line in one build, as before objects existed.
 *   The default while `DOCS_BUILD_TARGET` is unset; it goes away at the
 *   cut-over, when no build renders every published line any more.
 */
export type BuildTarget =
  | { kind: 'all' }
  | { kind: 'shell'; includePreview: boolean }
  | { kind: 'object'; software: DocumentedSoftware; line: DocumentedVersion }

type Env = Readonly<Record<string, string | undefined>>

/** Reads the build target, failing on a value that names nothing buildable. */
export function readBuildTarget(
  env: Env = process.env,
  software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE,
): BuildTarget {
  const kind = env.DOCS_BUILD_TARGET?.trim() || 'all'
  switch (kind) {
    case 'all':
      return { kind: 'all' }
    case 'shell':
      return { kind: 'shell', includePreview: env.DOCS_INCLUDE_PREVIEW?.toLowerCase() === 'true' }
    case 'object':
      return { kind: 'object', ...resolveObject(env.DOCS_OBJECT, software) }
    default:
      throw new Error(`DOCS_BUILD_TARGET must be shell or object, got '${kind}'`)
  }
}

function resolveObject(
  raw: string | undefined,
  software: readonly DocumentedSoftware[],
): { software: DocumentedSoftware; line: DocumentedVersion } {
  const match = /^([a-z0-9/-]+)@(v\d+\.\d+)$/.exec(raw?.trim() ?? '')
  if (!match) {
    throw new Error(`DOCS_OBJECT must be <software>@<version>, such as sdk@v0.24, got '${raw ?? ''}'`)
  }
  const [, slug, version] = match
  const owner = software.find((entry) => entry.path === `/${slug}`)
  const line = owner?.versions.find((entry) => entry.version === version)
  if (!owner || !line) {
    throw new Error(`DOCS_OBJECT names a line no versions file publishes: ${raw}`)
  }
  return { software: owner, line }
}

/** The build target of this process. */
export const BUILD_TARGET: BuildTarget = readBuildTarget()

/** Escapes a path segment for a glob: line folders carry parentheses and dots. */
function globSegment(segment: string): string {
  return segment.replace(/[()[\]{}*?!+@\\]/g, '\\$&')
}

/** The content folder of a line, relative to `content/docs`. */
function lineFolder(software: DocumentedSoftware, folder: string): string {
  return `${software.path.slice(1)}/${globSegment(folder)}`
}

/** The file extensions each Fumadocs collection reads, as it defaults them. */
export const COLLECTION_EXTENSIONS = { doc: 'mdx,md', meta: 'json,yaml' } as const

/**
 * The content files a target renders, as glob patterns relative to
 * `content/docs`, for one `defineDocs` collection. Fumadocs replaces its own
 * extension filter with these patterns, so each one names the extensions.
 * `undefined` means every file of the collection's kind.
 */
export function contentPatterns(
  target: BuildTarget,
  kind: keyof typeof COLLECTION_EXTENSIONS,
  software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE,
): string[] | undefined {
  const files = `*.{${COLLECTION_EXTENSIONS[kind]}}`
  switch (target.kind) {
    case 'all':
      return undefined
    case 'shell': {
      const excluded = software.flatMap((entry) => [
        ...entry.versions.map((line) => `!${lineFolder(entry, line.folder)}/**`),
        ...(target.includePreview ? [] : [`!${lineFolder(entry, PREVIEW)}/**`]),
      ])
      return [`**/${files}`, ...excluded]
    }
    case 'object': {
      // The line's own pages, and the files directly under its collection
      // (`meta.json`), which the collection's tree reads.
      const collection = globSegment(target.software.path.slice(1))
      return [`${lineFolder(target.software, target.line.folder)}/**/${files}`, `${collection}/${files}`]
    }
  }
}

/**
 * The URL prefix an object's assets are served under: the line's own path.
 * `undefined` for every other target, whose assets stay at `/_next`.
 */
export function objectAssetPrefix(target: BuildTarget): string | undefined {
  if (target.kind !== 'object') return undefined
  return `${target.software.path}/${target.line.version}`
}

/**
 * True when a route that belongs to published lines is rendered by this
 * target for this line. `undefined` asks about any line.
 */
export function rendersLine(
  softwarePath: string,
  version: string | undefined,
  target: BuildTarget = BUILD_TARGET,
): boolean {
  switch (target.kind) {
    case 'all':
      return true
    case 'shell':
      return target.includePreview && version === PREVIEW
    case 'object':
      return softwarePath === target.software.path && (version === undefined || version === target.line.version)
  }
}

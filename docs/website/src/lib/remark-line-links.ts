// Relative, not aliased: this module is part of `source.config.ts`'s import
// graph, which the MDX config loader resolves outside the Next path aliases.
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import semver from 'semver'
import { versionOfFile } from './content-line'
import { snapshotRootOf } from './remark-line-roots'
import { declaredSoftware, DOCUMENTED_SOFTWARE, PREVIEW, type DocumentedSoftware } from './versions'

/**
 * Resolves an internal link into the documentation line it belongs to.
 *
 * Links are authored version-less everywhere — `/sdk/configuration/` — in
 * every line, so two copies of a page differ only where their content differs
 * and publishing a line rewrites nothing. This plugin decides at build time
 * where each one points:
 *
 * - A link into the page's own collection gets the page's own line, the
 *   current line included: a link from a page in `v0.16` becomes
 *   `/sdk/v0.16/…`, so a reader following links never leaves the release they
 *   are reading.
 * - A link into another versioned collection gets the line of that collection
 *   the page's own package depends on: the highest published line its
 *   `package.json`, as it stood at the line's commit, accepts. With no such
 *   dependency, or no published line satisfying it, the link targets that
 *   collection's `latest` alias, which the shell redirects to its current
 *   line when followed.
 * - A link to an unversioned page, or one already naming a line, is left as
 *   written. A page outside every versioned collection links into one through
 *   its `latest` alias.
 *
 * Both link surfaces are covered, because the content uses both: Markdown
 * links, and the `href` of a JSX component such as Fumadocs' `<Card>`.
 */

interface Node {
  type: string
  url?: string
  children?: Node[]
  attributes?: Array<{
    type: string
    name?: string
    value?: unknown
  }>
}

/** The segment every versioned collection redirects to its current line. */
export const LATEST = 'latest'

export interface Line {
  /** The collection's URL prefix, without slashes: `sdk`. */
  collection: string
  /** The line's URL segment: `v0.16`, or `preview`. */
  segment: string
  /**
   * The dependency ranges the line's own package declares, by package name.
   * Empty when the line has no manifest of its own to read.
   */
  dependencies?: Readonly<Record<string, string>>
}

/**
 * The line a content file belongs to, or null when the file is outside a
 * versioned collection.
 */
export function lineOfFile(filePath: string, websiteRoot?: string): Line | null {
  const line = versionOfFile(filePath)
  if (!line) return null
  return {
    collection: line.collection,
    segment: line.version.version,
    dependencies: websiteRoot ? lineDependencies(filePath, line.software.path, websiteRoot) : {},
  }
}

/**
 * The manifest of a software's package, relative to the monorepo root:
 * `packages/sdk/package.json` for documentation kept in `packages/sdk/docs/users`.
 * Null for a software whose documentation root is laid out otherwise.
 */
export function packageManifestPath(docsRoot: string): string | null {
  const match = /^(.+)\/docs\/users$/.exec(docsRoot)
  return match ? `${match[1]}/package.json` : null
}

/**
 * The dependency ranges of the package a materialized line documents, read
 * from the manifest the materializer extracted beside its pages. A line held
 * in place has no snapshot, and so no manifest of its own: it declares none.
 */
function lineDependencies(filePath: string, softwarePath: string, websiteRoot: string): Record<string, string> {
  const snapshot = snapshotRootOf(path.resolve(filePath), websiteRoot)
  return snapshot ? snapshotDependencies(snapshot, softwarePath) : {}
}

/**
 * The dependency ranges of a line, read from its snapshot under
 * `.lines/<software>/<version>/`. Empty for a line with no snapshot or no
 * manifest of its own.
 */
export function lineDependenciesOf(softwarePath: string, version: string, websiteRoot: string): Record<string, string> {
  const snapshot = path.join(websiteRoot, '.lines', softwarePath.slice(1), version)
  return existsSync(snapshot) ? snapshotDependencies(snapshot, softwarePath) : {}
}

function snapshotDependencies(snapshot: string, softwarePath: string): Record<string, string> {
  const declaration = declaredSoftware().find((entry) => entry.declaration.path === softwarePath)?.declaration
  const manifest = declaration && packageManifestPath(declaration.paths[0])
  if (!manifest) return {}
  const file = path.join(snapshot, manifest)
  if (!existsSync(file)) return {}
  const json = JSON.parse(readFileSync(file, 'utf-8')) as {
    dependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }
  return { ...json.peerDependencies, ...json.dependencies }
}

/** The versioned collection a pathname falls in: the longest path that holds it. */
function collectionOf(pathname: string, software: readonly DocumentedSoftware[]): DocumentedSoftware | null {
  return (
    software
      .filter((entry) => entry.kind === 'product')
      .filter((entry) => pathname === entry.path || pathname.startsWith(`${entry.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0] ?? null
  )
}

/** True when a path segment already names a line or an alias of one. */
function namesALine(segment: string): boolean {
  return /^v\d+\.\d+$/.test(segment) || segment === PREVIEW || segment === LATEST
}

/**
 * The segment a link into `target` takes from a page whose package declares
 * `dependencies`: the highest published line the declared range accepts, or
 * `latest`.
 */
export function dependencySegment(
  target: DocumentedSoftware,
  dependencies: Readonly<Record<string, string>> = {},
): string {
  const range = dependencies[target.package]
  if (!range || !semver.validRange(range)) return LATEST
  // Lines are listed newest first, so the first match is the highest.
  const line = target.versions.find((entry) => semver.intersects(range, `${entry.version.slice(1)}.x`))
  return line ? line.version : LATEST
}

/**
 * The link as the line serves it. Anything that is not an absolute path into
 * a versioned collection is returned untouched, and so is a link already
 * naming a line, so running twice changes nothing.
 */
export function resolveLink(
  url: string,
  line: Line,
  software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE,
): string {
  if (!url.startsWith('/')) return url

  const [pathname, suffix] = splitSuffix(url)
  const target = collectionOf(pathname, software)
  if (!target) return url

  const rest = pathname.slice(target.path.length)
  const first = rest.split('/')[1] ?? ''
  if (namesALine(first)) return url

  const resolved =
    target.path === `/${line.collection}` ? line.segment : dependencySegment(target, line.dependencies)
  // MOCK: no CDN aliases in the mock; `latest` resolves to the current line.
  const segment = resolved === LATEST ? (target.versions.find((entry) => entry.current)?.version ?? resolved) : resolved

  // A link to the collection lands on the line's index, whose last segment
  // carries the dot. The CDN reads that as a file request, so it reaches the
  // page from the trailing-slash form directly and from the slash-less one
  // through a redirect. Next normalizes the slash away again when it renders
  // the link — it reads a dotted segment as a file too — but nothing
  // normalizes the page's Markdown twin, where the better form survives.
  if (rest === '' || rest === '/') {
    return `${target.path}/${segment}/${suffix}`
  }

  return `${target.path}/${segment}${rest}${suffix}`
}

/** Splits `/a/b#c?d` into its path and everything the path ends at. */
function splitSuffix(url: string): [string, string] {
  const at = url.search(/[#?]/)
  return at === -1 ? [url, ''] : [url.slice(0, at), url.slice(at)]
}

function walk(node: Node, line: Line): void {
  if ((node.type === 'link' || node.type === 'definition') && node.url) {
    node.url = resolveLink(node.url, line)
  }

  for (const attribute of node.attributes ?? []) {
    if (attribute.name === 'href' && typeof attribute.value === 'string') {
      attribute.value = resolveLink(attribute.value, line)
    }
  }

  for (const child of node.children ?? []) {
    walk(child, line)
  }
}

/**
 * A page outside every versioned collection — Ecosystem, Resources — has no
 * line of its own: its links into a versioned collection take that
 * collection's `latest` alias, and nothing else moves.
 */
const UNVERSIONED: Line = { collection: '', segment: LATEST, dependencies: {} }

export default function remarkLineLinks(options: { websiteRoot?: string } = {}) {
  return (tree: Node, file: { path?: string }) => {
    if (!file.path || !file.path.replaceAll('\\', '/').includes('/content/docs/')) return
    walk(tree, lineOfFile(file.path, options.websiteRoot) ?? UNVERSIONED)
  }
}

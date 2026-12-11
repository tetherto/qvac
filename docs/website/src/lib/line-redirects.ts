// Relative imports only, so scripts and tests resolve it outside the Next
// path aliases.
import { DOCUMENTED_SOFTWARE, type DocumentedSoftware } from './versions'

/**
 * The redirect rules every documentation line needs, generated from the
 * versions files instead of written by hand, so publishing or retiring a
 * line is one edit to its versions file.
 *
 * `public/_redirects` holds three marker lines where these rules belong. The
 * build expands them into `out/_redirects`, the file the CDN reads; the
 * source file never carries a line's rules.
 *
 * - Published lines. With an object origin and an object id, a line is
 *   proxied to its object in the store: a `200` rule with a full URL target,
 *   which the CDN answers without changing the address. Without either, the
 *   line is served from files in this build, as a build of every line does.
 * - Retired lines, sent permanently to their collection's `latest` alias.
 * - Aliases. A versioned collection's version-less paths and its `latest`
 *   paths answer `302` to the same path in the current line: temporary,
 *   because the target moves with every release. They come last, after every
 *   rule written by hand, so no alias captures a path some other rule owns.
 */

export const PUBLISHED_MARKER = '# @generated documentation-lines'
export const RETIRED_MARKER = '# @generated retired-documentation-lines'
export const ALIAS_MARKER = '# @generated documentation-line-aliases'

/** The segment every versioned collection redirects to its current line. */
export const LATEST = 'latest'

const COLUMNS = { source: 19, destination: 29 }

/** Pads a column, always leaving at least one space after a long value. */
function column(value: string, width: number): string {
  return value.length >= width ? `${value} ` : value.padEnd(width)
}

function rule(from: string, to: string, status: string): string {
  return column(from, COLUMNS.source) + column(to, COLUMNS.destination) + status
}

/**
 * Where a line's object lives in the store, relative to the store's root:
 * `sdk/v0.24/<id>`. The object keeps full URL paths below it, so the page at
 * `/sdk/v0.24/quickstart/` is the key `sdk/v0.24/<id>/sdk/v0.24/quickstart/`.
 */
export function objectPrefix(path: string, version: string, object: string): string {
  return `${path.slice(1)}/${version}/${object}`
}

/**
 * The three rules of a line served from files in this build. The CDN reads a
 * dotted segment as a file request and never normalizes its trailing slash,
 * so the root needs its own rewrite and redirect, and every page below it
 * needs the splat. With-slash rewrite first, then the bare redirect, then the
 * splat, so the root is answered by its own rules.
 */
export function publishedLineRules(path: string, version: string): string[] {
  const line = `${path}/${version}`
  return [
    rule(`${line}/`, `${line}/index.html`, '200'),
    rule(line, `${line}/`, '301'),
    rule(`${line}/*`, `${line}/:splat/index.html`, '200'),
  ]
}

/**
 * How many path segments below a line's root a proxied page may sit, for the
 * rules that answer its trailing-slash form. Matches the depth Markdown
 * negotiation covers in `public/_redirects`.
 */
export const PROXIED_DEPTH = 5

/**
 * The rules of a line proxied to its object.
 *
 * The store serves no key ending in a slash, and a page's URL ends in one, so
 * a request with the slash is sent to the page's bare key. A splat cannot
 * drop the slash, so the root and each depth below it get a rule of their
 * own; a placeholder matches a segment with a dot in it when the path ends in
 * a slash. They come first, and only match the slash form. The bare root's
 * `301` follows: a source without a splat matches with or without the
 * trailing slash, so it must come after the root's own rule, and before the
 * splat, which may otherwise read the bare root as the root with an empty
 * rest and send it to a key ending in a slash. The splat then answers every
 * request without the slash — a bare page, an asset, a Markdown twin, a route
 * payload — which a splat alone reaches when a segment above the last carries
 * a dot. Last, the root's Markdown twin, which sits outside the line's
 * prefix.
 */
export function proxiedLineRules(path: string, version: string, object: string, origin: string): string[] {
  const line = `${path}/${version}`
  const target = `${origin.replace(/\/+$/, '')}/${objectPrefix(path, version, object)}${line}`
  const depths = Array.from({ length: PROXIED_DEPTH }, (_, index) =>
    Array.from({ length: index + 1 }, (_, segment) => `:${String.fromCharCode(97 + segment)}`).join('/'),
  )
  return [
    rule(`${line}/`, target, '200'),
    ...depths.map((placeholders) => rule(`${line}/${placeholders}/`, `${target}/${placeholders}`, '200')),
    rule(line, `${line}/`, '301'),
    rule(`${line}/*`, `${target}/:splat`, '200'),
    rule(`${line}.md`, `${target}.md`, '200'),
  ]
}

/**
 * Every published line, the current one included. A line is proxied when an
 * origin is given and the line has an object, and served from files
 * otherwise.
 */
export function publishedRules(
  software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE,
  origin?: string,
): string[] {
  return software.flatMap((entry) =>
    entry.versions.flatMap((version) =>
      origin && version.object
        ? proxiedLineRules(entry.path, version.version, version.object, origin)
        : publishedLineRules(entry.path, version.version),
    ),
  )
}

/** The three rules sending a retired line's addresses to its collection's `latest` alias. */
export function retiredLineRules(path: string, version: string): string[] {
  const line = `${path}/${version}`
  const latest = `${path}/${LATEST}/`
  return [
    rule(`${line}/`, latest, '301'),
    rule(line, latest, '301'),
    rule(`${line}/*`, `${latest}:splat`, '301'),
  ]
}

/** Every retired line, in the order each versions file lists them. */
export function retiredRules(software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): string[] {
  return software.flatMap((entry) =>
    (entry.retired ?? []).flatMap((version) => retiredLineRules(entry.path, version)),
  )
}

/**
 * The aliases of a versioned collection, all `302` to its current line:
 * `latest` with and without a page below it, both root Markdown twins, every
 * version-less page, and the bare collection root. A collection with no
 * published line has none. A platform package keeps its version-less path
 * for its own index, so it has none either.
 */
export function aliasRules(software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): string[] {
  return software
    .filter((entry) => entry.kind === 'product')
    .flatMap((entry) => {
      const current = entry.versions.find((version) => version.current)
      if (!current) return []
      const { path } = entry
      const line = `${path}/${current.version}`
      return [
        rule(`${path}/${LATEST}/*`, `${line}/:splat`, '302'),
        rule(`${path}/${LATEST}.md`, `${line}.md`, '302'),
        rule(`${path}.md`, `${line}.md`, '302'),
        rule(`${path}/*`, `${line}/:splat`, '302'),
        rule(path, `${line}/`, '302'),
      ]
    })
}

/**
 * Expands the three markers of a redirects file. Throws when a marker is
 * missing, because a file without one would silently publish lines the CDN
 * cannot serve.
 */
export function expandLineRedirects(
  source: string,
  software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE,
  origin?: string,
): string {
  const lines = source.split('\n')
  for (const marker of [PUBLISHED_MARKER, RETIRED_MARKER, ALIAS_MARKER]) {
    if (lines.filter((text) => text.trim() === marker).length !== 1) {
      throw new Error(`_redirects must carry the marker \`${marker}\` exactly once`)
    }
  }
  return lines
    .flatMap((text) => {
      if (text.trim() === PUBLISHED_MARKER) return publishedRules(software, origin)
      if (text.trim() === RETIRED_MARKER) return retiredRules(software)
      if (text.trim() === ALIAS_MARKER) return aliasRules(software)
      return [text]
    })
    .join('\n')
}

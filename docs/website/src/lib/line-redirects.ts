// Relative imports only, so scripts and tests resolve it outside the Next
// path aliases.
import { DOCUMENTED_SOFTWARE, type DocumentedSoftware } from './versions'

/**
 * The redirect rules every documentation line needs, generated from the
 * versions files instead of written by hand, so publishing or retiring a
 * line is one edit to its versions file.
 *
 * `public/_redirects` holds two marker lines where these rules belong. The
 * build expands them into `out/_redirects`, the file the CDN reads; the
 * source file never carries a line's rules.
 */

export const PUBLISHED_MARKER = '# @generated documentation-lines'
export const RETIRED_MARKER = '# @generated retired-documentation-lines'

const COLUMNS = { source: 19, destination: 29 }

/** Pads a column, always leaving at least one space after a long value. */
function column(value: string, width: number): string {
  return value.length >= width ? `${value} ` : value.padEnd(width)
}

function rule(from: string, to: string, status: string): string {
  return column(from, COLUMNS.source) + column(to, COLUMNS.destination) + status
}

/**
 * The three rules of a line served under its own version segment. The CDN
 * reads a dotted segment as a file request and never normalizes its trailing
 * slash, so the root needs its own rewrite and redirect, and every page below
 * it needs the splat. With-slash rewrite first, then the bare redirect, then
 * the splat, so the root is answered by its own rules.
 */
export function publishedLineRules(path: string, version: string): string[] {
  const line = `${path}/${version}`
  return [
    rule(`${line}/`, `${line}/index.html`, '200'),
    rule(line, `${line}/`, '301'),
    rule(`${line}/*`, `${line}/:splat/index.html`, '200'),
  ]
}

/** The three rules sending a retired line's addresses to the current line. */
export function retiredLineRules(path: string, version: string): string[] {
  const line = `${path}/${version}`
  return [
    rule(`${line}/`, `${path}/`, '301'),
    rule(line, `${path}/`, '301'),
    rule(`${line}/*`, `${path}/:splat`, '301'),
  ]
}

/**
 * Every published line not served at the version-less paths: every line but
 * the current one of a product, and every version of an
 * platform package, whose version-less path is its index.
 */
export function publishedRules(software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): string[] {
  return software.flatMap((entry) =>
    entry.versions
      .filter((version) => !version.folder.startsWith('('))
      .flatMap((version) => publishedLineRules(entry.path, version.version)),
  )
}

/** Every retired line, in the order each versions file lists them. */
export function retiredRules(software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): string[] {
  return software.flatMap((entry) =>
    (entry.retired ?? []).flatMap((version) => retiredLineRules(entry.path, version)),
  )
}

/**
 * The addresses a collection had before, each one leading to the same page at
 * the one it has now. They come after the rules of the published lines, so
 * another collection that took the address serves its own pages there, and only
 * what it does not have leads here. A static file also wins over a splat; the
 * index does not have one, so its rule says when it is true.
 */
export function formerRules(software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): string[] {
  return software.flatMap((entry) =>
    (entry.former ?? []).flatMap(({ path: old, versions }) => [
      ...versions.flatMap((version) => {
        const kept = entry.versions.some(({ folder }) => folder === version)
        const line = `${old}/${version}`
        const to = kept ? `${entry.path}/${version}` : entry.path
        return [rule(`${line}/`, `${to}/`, '301'), rule(line, `${to}/`, '301'), rule(`${line}.md`, `${to}.md`, '301'), rule(`${line}/*`, `${to}/:splat`, '301')]
      }),
      `# @if-built ${old}/`,
      ELSE,
      rule(`${old}/`, `${entry.path}/`, '301'),
      rule(`${old}.md`, `${entry.path}.md`, '301'),
      END,
      rule(`${old}/*`, `${entry.path}/:splat`, '301'),
    ]),
  )
}

/**
 * Expands both markers of a redirects file. Throws when a marker is missing,
 * because a file without one would silently publish lines the CDN cannot
 * serve.
 */
export function expandLineRedirects(
  source: string,
  software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE,
): string {
  const lines = source.split('\n')
  for (const marker of [PUBLISHED_MARKER, RETIRED_MARKER]) {
    if (lines.filter((text) => text.trim() === marker).length !== 1) {
      throw new Error(`_redirects must carry the marker \`${marker}\` exactly once`)
    }
  }
  return lines
    .flatMap((text) => {
      if (text.trim() === PUBLISHED_MARKER) return publishedRules(software)
      if (text.trim() === RETIRED_MARKER) return [...retiredRules(software), ...formerRules(software)]
      return [text]
    })
    .join('\n')
}

const IF_BUILT = /^# @if-built (\/\S*)$/
const ELSE = '# @else'
const END = '# @end'

/**
 * Keeps the rules that are true for this build.
 *
 * A page can move in the next release of a product, while the site still
 * publishes the line before it. Its redirect would then hide a live page, or
 * lead to one that does not exist. So the rule names the page it depends on:
 *
 *   # @if-built /new/
 *   /old/   /new/   301
 *   # @else
 *   /new/   /old/   301
 *   # @end
 *
 * A rule that led to `/old/` then leads to `/new/`, with one redirect.
 */
export function expandBuiltRules(source: string, isBuilt: (url: string) => boolean): string {
  const moved = new Map<string, string>()
  const kept: string[] = []
  let block: { url: string; keep: boolean } | undefined
  for (const text of source.split('\n')) {
    const line = text.trim()
    const opened = IF_BUILT.exec(line)
    if (opened) {
      if (block) throw new Error(`_redirects opens \`${line}\` inside the block of ${block.url}`)
      block = { url: opened[1], keep: isBuilt(opened[1]) }
    } else if (line === ELSE || line === END) {
      if (!block) throw new Error(`_redirects has \`${line}\` outside a block`)
      block = line === END ? undefined : { ...block, keep: !block.keep }
    } else if (!block) {
      kept.push(text)
    } else if (block.keep) {
      kept.push(text)
      const [from, to, status] = line.split(/\s+/)
      if (line && !line.startsWith('#') && status === '301') moved.set(from, to)
    }
  }
  if (block) throw new Error(`_redirects never closes the block of ${block.url}`)
  return kept
    .map((text) => {
      const [, to] = text.trim().split(/\s+/)
      const target = text.trim().startsWith('#') || !to ? undefined : moved.get(to)
      return target && !moved.has(text.trim().split(/\s+/)[0]) ? text.replace(` ${to} `, ` ${target} `) : text
    })
    .join('\n')
}

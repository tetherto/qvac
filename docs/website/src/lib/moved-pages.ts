/**
 * Pages that have another address in the next lines of their collection.
 *
 * A line of one collection links to the current line of another, and each
 * collection is released on its own. So one of them can be published with the
 * address that the other does not have yet, or does not have any more. Such a
 * link is resolved to the address that the current line has.
 *
 * `public/_redirects` has the same addresses, for the links from outside.
 * An entry goes away when no published line has the old page.
 */
const MOVED: readonly { from: string; to: string }[] = [
  { from: '/sdk/reference/api', to: '/sdk/api' },
  { from: '/rag/api-reference', to: '/rag/api' },
]

const inside = (pathname: string, page: string) => pathname === page || pathname.startsWith(`${page}/`)

/**
 * The address that the current line of the other collection has.
 *
 * The old page has one section for each function, and its anchor is the name of
 * the function in lower case. The index that replaces it has the same anchors.
 */
export function currentAddress(url: string, hasPage: (pathname: string) => boolean): string {
  const [, pathname, suffix] = /^([^#?]*)(.*)$/s.exec(url) as unknown as [string, string, string]
  const clean = pathname.replace(/\/$/, '')
  for (const { from, to } of MOVED) {
    if (clean === from && !hasPage(from) && hasPage(to)) return `${to}${suffix}`
    if (inside(clean, to) && !hasPage(to) && hasPage(from)) {
      const symbol = clean.slice(to.length + 1).replaceAll('-', '')
      return symbol && !symbol.includes('/') ? `${from}#${symbol}` : from
    }
  }
  return url
}

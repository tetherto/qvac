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
const MOVED: readonly { from: string; to: string; sections?: false }[] = [
  { from: '/sdk/reference/api', to: '/sdk/api' },
  { from: '/rag/api-reference', to: '/rag/api' },
  // The commands were in the main page, and not every one had a section.
  { from: '/sdk-tools', to: '/sdk-tools/cli', sections: false },
]

/** What a link needs to know about a collection that changed its address. */
interface Collection {
  path: string
  former?: readonly { path: string; versions: readonly string[] }[]
}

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
  for (const { from, to, sections = true } of MOVED) {
    if (clean === from && !hasPage(from) && hasPage(to)) return `${to}${suffix}`
    if (inside(clean, to) && !hasPage(to) && hasPage(from)) {
      const symbol = clean.slice(to.length + 1).replaceAll('-', '')
      return sections && symbol && !symbol.includes('/') ? `${from}#${symbol}` : from
    }
  }
  return url
}

/**
 * The address that a page has after its collection changed its own.
 *
 * A published line keeps the links that it was written with. A page of the
 * collection that left means its own pages. Any other page means them too,
 * unless the collection that took the address has the page.
 */
export function formerAddress(
  url: string,
  collections: readonly Collection[],
  hasPage: (pathname: string) => boolean,
  from: { collection: string; version: string } | null,
): string {
  const [, pathname, suffix] = /^([^#?]*)(.*)$/s.exec(url) as unknown as [string, string, string]
  const clean = pathname.replace(/\/$/, '')
  for (const { path: now, former = [] } of collections) {
    for (const { path: old, versions } of former) {
      if (!inside(clean, old)) continue
      // A page of the collection that is at the address now links to itself.
      if (from?.collection === old.slice(1)) return url
      const own = from?.collection === now.slice(1) && versions.includes(from.version)
      return own || !hasPage(clean) ? `${now}${clean.slice(old.length)}${suffix}` : url
    }
  }
  return url
}

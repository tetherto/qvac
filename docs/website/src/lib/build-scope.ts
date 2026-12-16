/**
 * Which internal links stay inside the build serving the page, for the client.
 *
 * Every published line is its own build, with its own assets and build id, and
 * the shell is another. A client-side navigation can only reach a page of the
 * same build: one into another build prefetches that build's route payload,
 * fails on the build id, and falls back to a document load — the failure
 * behind the January 2026 sidebar freeze (see `src/app/provider.tsx`). A link
 * that leaves the build is therefore rendered as a plain anchor, and the
 * document load it causes is deliberate.
 *
 * Client-safe: it reads two values `next.config.mjs` inlines at build time,
 * not the versions files.
 *
 * - `DOCS_LINK_SCOPE` — empty for a build of every line, `shell` for the
 *   shell, or the line's path (`/sdk/v0.24`) for an object.
 * - `DOCS_VERSIONED_PATHS` — the versioned collections' paths, comma-separated.
 */

const LINE_SEGMENT = /^v\d+\.\d+$/
const PREVIEW = 'preview'

export interface BuildScope {
  /** `''`, `'shell'`, or an object's line path. */
  scope: string
  /** The versioned collections' paths: `/sdk`, `/cli`. */
  versionedPaths: readonly string[]
}

/** The scope `next.config.mjs` inlined into this build. */
export function currentBuildScope(): BuildScope {
  return {
    scope: process.env.DOCS_LINK_SCOPE ?? '',
    versionedPaths: (process.env.DOCS_VERSIONED_PATHS ?? '').split(',').filter(Boolean),
  };
}

/**
 * True when `href` leads to a page another build serves, or to an alias that
 * no build serves as a page. Anything that is not an absolute internal path is
 * left to the framework.
 */
export function leavesBuild(href: string, { scope, versionedPaths }: BuildScope): boolean {
  if (!href.startsWith('/') || href.startsWith('//')) return false;
  const pathname = href.split(/[?#]/)[0].replace(/\/+$/, '') || '/';

  const collection = versionedPaths
    .filter((path) => pathname === path || pathname.startsWith(`${path}/`))
    .sort((a, b) => b.length - a.length)[0];

  // An unversioned page belongs to the shell, and to a build of every line.
  if (!collection) return scope !== '' && scope !== 'shell';

  // A versioned path without a line segment is an alias the shell redirects.
  const segment = pathname.slice(collection.length).split('/')[1] ?? '';
  if (!LINE_SEGMENT.test(segment) && segment !== PREVIEW) return true;

  if (scope === '') return false;
  if (scope === 'shell') return segment !== PREVIEW;
  return `${collection}/${segment}` !== scope;
}

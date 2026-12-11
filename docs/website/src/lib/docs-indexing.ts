import type { Metadata } from 'next';

/**
 * Whether the static export should declare `robots: index` in HTML.
 * Defaults to **noindex** so crawlers that never run JavaScript still omit
 * preview, PR, and local builds.
 *
 * An object build always declares `index`: the same object serves every site,
 * and the shell of a site that must not be crawled disallows it in
 * `robots.txt` instead.
 *
 * Enable indexing only for the deploy that serves `https://docs.qvac.tether.io`.
 * On Sevalla, set **`DOCS_ALLOW_INDEXING=true`** for that application at **build
 * time** (Next reads this when generating static metadata). Case-insensitive;
 * any other value (including `1`) is treated as false.
 */
export function allowDocsIndexingAtBuildTime() {
  // An object is built once and served by every site, so it carries the
  // production answer; whether a site is crawled is decided by its shell
  // (`robots.txt` and the sitemap index).
  if (process.env.DOCS_BUILD_TARGET?.trim() === 'object') return true;
  return process.env.DOCS_ALLOW_INDEXING?.toLowerCase() === 'true';
}

export function docsRootMetadataRobots(): Metadata['robots'] {
  return allowDocsIndexingAtBuildTime()
    ? { index: true, follow: true }
    : { index: false, follow: false };
}

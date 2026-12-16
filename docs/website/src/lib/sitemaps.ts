import { source } from '@/lib/source';
import { buildCanonicalDocsUrl } from '@/lib/docs-open-graph';
import { getVersionForPath } from '@/lib/versions';
import { NS, XML, escape } from '@/lib/sitemap-index';

/**
 * The sitemaps, split the way the site is built.
 *
 * Each published line is its own build, so each line publishes its own
 * sitemap at `/<collection>/<version>/sitemap-line.xml`, listing its pages at their
 * canonical, versioned URLs. The shell publishes the sitemap of the pages it
 * renders itself, and `/sitemap.xml` as an index naming both. The index is
 * generated from the versions files alone, so the shell never reads the
 * object store, and a child sitemap lists only URLs below its own directory,
 * as the protocol requires.
 *
 * Whether a site is advertised is the shell's decision, never a line's: the
 * same object serves every site. A shell built without
 * `DOCS_ALLOW_INDEXING=true` publishes an index naming no sitemap.
 */


type Page = ReturnType<typeof source.getPages>[number];

function urlset(pages: Page[]): string {
  const entries = pages.map((page) => {
    const lastModified = (page.data as { lastModified?: Date }).lastModified;
    const lastmod = lastModified ? `<lastmod>${lastModified.toISOString()}</lastmod>` : '';
    return `<url><loc>${escape(buildCanonicalDocsUrl(page.slugs))}</loc>${lastmod}</url>`;
  });
  return `${XML}\n<urlset ${NS}>\n${entries.join('\n')}\n</urlset>\n`;
}

/** The sitemap of one line: its pages at their canonical URLs. */
export function lineSitemap(path: string, version: string): string {
  const prefix = `${path}/${version}`;
  return urlset(
    source.getPages().filter((page) => page.url === prefix || page.url.startsWith(`${prefix}/`)),
  );
}

/** The sitemap of the pages the shell renders: every page outside a line. */
export function shellSitemap(): string {
  return urlset(source.getPages().filter((page) => getVersionForPath(page.url) === null));
}


import { allowDocsIndexingAtBuildTime } from '@/lib/docs-indexing';
import { DOCS_SITE_ORIGIN } from '@/lib/docs-open-graph';
import { DOCUMENTED_SOFTWARE } from '@/lib/versions';

/**
 * `/sitemap.xml`: the index of the shell's sitemap and one per published line
 * (see `src/lib/sitemaps.ts`), generated from the versions files alone, so the
 * shell never reads the object store. A shell built without
 * `DOCS_ALLOW_INDEXING=true` publishes an index naming no sitemap.
 */

export const SHELL_SITEMAP = '/sitemap-shell.xml';

export const XML = '<?xml version="1.0" encoding="UTF-8"?>';
export const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';

export function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Where every child sitemap of the index lives, from the versions files. */
export function childSitemaps(): string[] {
  const lines = DOCUMENTED_SOFTWARE.flatMap((software) =>
    software.versions.map((line) => `${software.path}/${line.version}/sitemap.xml`),
  );
  return [SHELL_SITEMAP, ...lines];
}

/** `/sitemap.xml`: the index of every child sitemap, or of none on a site not indexed. */
export function sitemapIndex(indexed: boolean = allowDocsIndexingAtBuildTime()): string {
  const children = indexed ? childSitemaps() : [];
  const entries = children.map((url) => `<sitemap><loc>${escape(`${DOCS_SITE_ORIGIN}${url}`)}</loc></sitemap>`);
  return `${XML}\n<sitemapindex ${NS}>\n${entries.join('\n')}\n</sitemapindex>\n`;
}

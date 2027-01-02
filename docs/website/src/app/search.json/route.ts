import { createFromSource } from 'fumadocs-core/search/server';
import type { StructuredData } from 'fumadocs-core/mdx-plugins';

import { pageScopes } from '@/lib/retrieval-filter';
import { source } from '@/lib/source';

export const dynamic = 'force-static';
export const revalidate = false;

/**
 * The search index, built with the site and published as a static file the
 * search dialog downloads and queries in the browser.
 *
 * Each page is indexed by its title, description, and headings, never its
 * body text. A reader searching for a page finds it by what the page is
 * called and what its sections are called; indexing every paragraph of every
 * line made the index tens of megabytes, which `scripts/check-search-index.ts`
 * holds the build against.
 *
 * Each page is tagged with every scope it may be found from, and the dialog
 * names the reader's scope, so the line a reader is in bounds what they can
 * find. See `retrieval-filter.ts`.
 */
const searchAPI = createFromSource(source, {
  // Results are ranked by relevance, never sorted by a property, so the
  // per-property sort tables would only be weight in the published file.
  sort: { enabled: false },
  async buildIndex(page) {
    const data = page.data as typeof page.data & {
      names?: string[];
      structuredData?: StructuredData | (() => Promise<StructuredData>);
    };
    const structured =
      typeof data.structuredData === 'function'
        ? await data.structuredData()
        : data.structuredData;

    return {
      id: page.url,
      url: page.url,
      title: page.data.title ?? page.url,
      description: page.data.description,
      tag: pageScopes(page.url),
      structuredData: {
        headings: [
          ...(structured?.headings ?? []),
          // How each language calls it: a reader searches for `load_model`.
          ...(data.names?.length ? [{ id: '', content: data.names.join(' · ') }] : []),
        ],
        contents: [],
      },
    };
  },
});

export const GET = searchAPI.staticGET;

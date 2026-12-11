import { notFound } from 'next/navigation';
import { getLLMText } from '@/lib/get-llm-text';
import { corpusHeader, pagesOfCollection } from '@/lib/artifacts';
import { collectionTabs } from '@/lib/custom-tree';
import { getDocumentedSoftware } from '@/lib/versions';

// Resolves at build time so the corpus is written to
// `out/<collection>/llms-full.txt` as a static file under `output: 'export'`.
export const dynamic = 'force-static';
export const revalidate = false;

/** The collections that publish no versions: their corpus belongs to the shell. */
function unversionedCollections() {
  return collectionTabs.filter((tab) => getDocumentedSoftware(tab.url) === null);
}

export function generateStaticParams() {
  return unversionedCollections().map((tab) => ({ collection: tab.url.slice(1) }));
}

/**
 * The corpus of a collection that publishes no versions — Ecosystem,
 * Resources — at its own path. It applies to every release, so it is built by
 * the shell. A versioned collection publishes one corpus per line instead,
 * under each line's version; its version-less corpus path is an alias the
 * shell redirects to the current line's.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ collection: string }> },
) {
  const { collection: segment } = await context.params;
  const tab = unversionedCollections().find((entry) => entry.url === `/${segment}`);
  if (!tab) notFound();

  const pages = pagesOfCollection(tab.url);
  const texts = await Promise.all(pages.map(getLLMText));
  const header = corpusHeader({ kind: 'collection', path: tab.url, name: tab.title, pages: pages.length, withheld: 0 });

  return new Response([header, ...texts].join('\n\n'));
}

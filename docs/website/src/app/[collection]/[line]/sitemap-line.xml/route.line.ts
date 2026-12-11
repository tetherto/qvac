import { notFound } from 'next/navigation';
import { rendersLine } from '@/lib/build-target';
import { lineSitemap } from '@/lib/sitemaps';
import { versionedCollections } from '@/lib/artifacts';

export const dynamic = 'force-static';
export const revalidate = false;

export function generateStaticParams() {
  return versionedCollections().flatMap((collection) =>
    collection.lines
      // An object build renders its own line's sitemap only.
      .filter((line) => rendersLine(collection.path, line.version))
      .map((line) => ({ collection: collection.path.slice(1), line: line.version })),
  );
}

/** One line's sitemap, published inside the line's object. */
export async function GET(_request: Request, context: { params: Promise<{ collection: string; line: string }> }) {
  const { collection, line } = await context.params;
  const owner = versionedCollections().find((entry) => entry.path === `/${collection}`);
  if (!owner?.lines.some((entry) => entry.version === line)) notFound();
  return new Response(lineSitemap(`/${collection}`, line), { headers: { 'Content-Type': 'application/xml' } });
}

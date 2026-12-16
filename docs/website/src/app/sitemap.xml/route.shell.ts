import { sitemapIndex } from '@/lib/sitemap-index';

// Resolves the response at build time so the result is written to
// `out/sitemap.xml` as a static file under `output: 'export'`.
export const dynamic = 'force-static';

/** The sitemap index: the shell's own sitemap and one per published line. */
export function GET() {
  return new Response(sitemapIndex(), { headers: { 'Content-Type': 'application/xml' } });
}

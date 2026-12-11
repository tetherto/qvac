import { shellSitemap } from '@/lib/sitemaps';

export const dynamic = 'force-static';

/** The pages the shell renders itself: every page outside a documentation line. */
export function GET() {
  return new Response(shellSitemap(), { headers: { 'Content-Type': 'application/xml' } });
}

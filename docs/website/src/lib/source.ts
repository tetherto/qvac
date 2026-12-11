import { docs } from 'fumadocs-mdx:collections/server';
import { loader, type InferPageType } from 'fumadocs-core/source';
import { resolveIcon } from './resolveIcon';
import { getVersionForPath } from './versions';

// See https://fumadocs.vercel.app/docs/headless/source-api for more info
export const source = loader({
  // it assigns a URL to your pages
  baseUrl: '/',
  source: docs.toFumadocsSource(),
  // The same resolver `custom-tree.ts` uses, so a name the site can draw in
  // one collection it can draw in every other.
  icon: resolveIcon,
  pageTree: {
    transformers: [
      {
        /**
         * Apply `sidebarTitle`, so a page can read one way in the sidebar and
         * another as a page. Without it the two are the same string, and the
         * label a documentation line declares in its `meta.json` could only be
         * changed by retitling the page.
         */
        file(node, filePath) {
          if (!filePath) return node;
          const file = this.storage.read(filePath);
          if (file?.format !== 'page') return node;
          const { sidebarTitle } = file.data;
          return sidebarTitle ? { ...node, name: sidebarTitle } : node;
        },
      },
    ],
  },
});

/**
 * Open Graph image for a page: the page's own `ogImage` when its front matter
 * names one, and otherwise its collection's static image. No image is rendered
 * per page; the page's title and description travel as its own `og:title` and
 * `og:description`, which link previews show as text beside the image.
 */
export function getPageImage(page: InferPageType<typeof source>) {
  if (page.data.ogImage) {
    return { url: page.data.ogImage };
  }
  return { url: collectionOgFallback(page.url) };
}

const OG_FALLBACKS: Record<string, string> = {
  '/sdk': '/og-sdk-main.png',
  '/cli': '/og-cli.png',
  '/rag': '/og-welcome.png',
};

/** The static image of the collection a page belongs to, or the site's default. */
function collectionOgFallback(url: string): string {
  const collection = Object.keys(OG_FALLBACKS).find((path) => url === path || url.startsWith(`${path}/`));
  return collection ? OG_FALLBACKS[collection] : '/og-welcome.png';
}


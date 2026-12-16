import {
  defineConfig,
  defineDocs,
  frontmatterSchema,
  metaSchema,
} from 'fumadocs-mdx/config';
import lastModified from 'fumadocs-mdx/plugins/last-modified';
import { remarkMdxMermaid, remarkStructure } from 'fumadocs-core/mdx-plugins';
import { z } from "zod";
import { resolve } from 'path';
import rehypeKatex from 'rehype-katex';
import remarkMath from 'remark-math';
import codeImport from 'remark-code-import';
import { SCHEMA_TYPES } from './src/lib/docs-json-ld';
import remarkLineLinks from './src/lib/remark-line-links';
import remarkLineRoots from './src/lib/remark-line-roots';
import remarkLineImages from './src/lib/remark-line-images';
import { BUILD_TARGET, contentPatterns } from './src/lib/build-target';

const websiteRoot = process.cwd();
const monorepoRoot = resolve(websiteRoot, '../..');

// The content files this build renders: a shell leaves the published lines
// out, and an object keeps its own line only. Every file when unset.
const docFiles = contentPatterns(BUILD_TARGET, 'doc');
const metaFiles = contentPatterns(BUILD_TARGET, 'meta');

// You can customise Zod schemas for frontmatter and `meta.json` here
// see https://fumadocs.dev/docs/mdx/collections#define-docs
export const docs = defineDocs({
  docs: {
    files: docFiles,
    schema: frontmatterSchema.extend({
      // The sidebar entry's label, when it should read shorter than the page's
      // own title. A page's tree node otherwise takes `title` verbatim, which
      // is right for the page and too long beside its siblings — "Runtime
      // lifecycle" under a "Runtime" separator, say.
      sidebarTitle: z.string().optional(),
      titleStyle: z.enum(["code", "text"]).optional(),
      version: z.string().optional(),
      ogImage: z.string().optional(),
      schemaType: z.enum(SCHEMA_TYPES).optional(),
      tocMaxDepth: z.number().int().min(2).max(5).optional(),
    }),
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
  meta: {
    files: metaFiles,
    schema: metaSchema,
  },
});

export default defineConfig({
  // Injects `page.data.lastModified: Date` from `git log -1` per MDX file at build time.
  // Consumed by `src/lib/sitemaps.ts` to emit `<lastmod>` entries.
  plugins: [lastModified()],
  mdxOptions: {
    // A function, to place plugins around Fumadocs' own: `remarkLineImages`
    // must run before its `remarkImage`, and the rest before its
    // `remarkStructure`, where an array would have put them.
    remarkPlugins: (defaults) => {
      const structure = defaults.findIndex(
        (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === remarkStructure,
      );
      const at = structure === -1 ? defaults.length : structure;
      return [
        remarkLineImages,
        ...defaults.slice(0, at),
        remarkMath,
        remarkMdxMermaid,
        // Before `codeImport`: a materialized line imports its examples from its
        // own snapshot, extracted from the commit it documents.
        [remarkLineRoots, { websiteRoot, monorepoRoot }],
        [codeImport, { rootDir: monorepoRoot }],
        [remarkLineLinks, { websiteRoot }],
        ...defaults.slice(at),
      ];
    },
    rehypePlugins: (v) => [rehypeKatex, ...v],
  },
});

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { ReferenceView, ViewLink } from './reference-view';

/**
 * The generated references, as the agent artifacts need them.
 *
 * A reference has hundreds of pages, and an agent needs a few of them. So its
 * pages are in no corpus and in no list of pages: the index of a line leads to
 * the index of each language, which leads to the Markdown file of each symbol.
 */

interface PageLike {
  url: string;
  data: object;
}

/** What the generator says about a whole reference. */
export interface GeneratedReference {
  /** Its address, which is also the one of its index. */
  base: string;
  sentence: string;
  /** The Markdown index of each language. */
  cards: ViewLink[];
}

/** The Markdown that the generator wrote for a page, from the root of the website. */
export const referenceFile = (page: PageLike): string | undefined => (page.data as { reference?: string }).reference;

export const isReferencePage = (page: PageLike): boolean => referenceFile(page) !== undefined;

const fromWebsite = (file: string) => path.join(process.cwd(), file);

export const referenceMarkdown = (file: string): string => readFileSync(fromWebsite(file), 'utf-8');

/** What a page shows: its data is beside its Markdown, in the folder `pages`. */
export function referenceView(page: PageLike): ReferenceView | undefined {
  const file = referenceFile(page);
  if (!file) return undefined;
  return JSON.parse(readFileSync(fromWebsite(file.replace('/cards/', '/pages/').replace(/\.md$/, '.json')), 'utf-8')) as ReferenceView;
}

/** The references that some pages belong to, each one once. */
export function referencesOf(pages: readonly PageLike[]): GeneratedReference[] {
  return pages.flatMap((page) => {
    const file = referenceFile(page);
    if (!file) return [];
    const data = path.join(path.dirname(path.dirname(file)), 'reference.json');
    // The index is the one page that is directly in the folder of the cards, with this name.
    if (path.basename(file) !== 'index.md' || path.basename(path.dirname(file)) !== 'cards') return [];
    return [JSON.parse(readFileSync(fromWebsite(data), 'utf-8')) as GeneratedReference];
  });
}

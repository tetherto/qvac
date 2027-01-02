import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { ReferenceView, ViewLink } from './reference-view';

/**
 * The generated references, as the agent artifacts need them.
 *
 * A reference can have hundreds of pages, and an agent needs a few of them. So
 * its pages are in no corpus and in no list of pages: the index of a line leads
 * to the index of each language, which leads to the Markdown file of each
 * symbol. The commands are few, so it leads to each one.
 */

interface PageLike {
  url: string;
  data: object;
}

/** What the generator says about a whole reference. */
export interface GeneratedReference {
  /** Its address, which is also the one of its index. */
  base: string;
  /** `API reference`. */
  title: string;
  sentence: string;
  /** What has a file of its own. */
  each: 'function' | 'command';
  /** What an agent opens first: the list of each language, or the file of each command. */
  cards: ViewLink[];
}

/** The Markdown that the generator wrote for a page, from the root of the website. */
export const referenceFile = (page: PageLike): string | undefined => (page.data as { reference?: string }).reference;

export const isReferencePage = (page: PageLike): boolean => referenceFile(page) !== undefined;

const fromWebsite = (file: string) => path.join(process.cwd(), file);

export const referenceMarkdown = (file: string): string => readFileSync(fromWebsite(file), 'utf-8');

/** How what a package has starts: `tool serve` with `tool`, and `/v1/models` with `/v1/`. */
export interface Starts {
  commands: string[];
  endpoints: string[];
}

/** What the generator says of a line, or nothing for a line that has no generated reference. */
export function startsOfLine(slug: string, version: string): Starts | undefined {
  const file = fromWebsite(path.join('.lines', slug, version, '.reference', 'starts.json'));
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf-8')) as Starts) : undefined;
}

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

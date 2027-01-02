#!/usr/bin/env bun
/**
 * Checks the search index the build publishes at `/search.json`.
 *
 * The index is downloaded whole by the search dialog on a reader's first
 * search, and it grows with every documentation line cut. An index that
 * also held page body text was measured at tens of megabytes, so the index
 * holds titles, descriptions, and headings only (`app/search.json/route.ts`).
 * Nothing else would notice a change that put body text back: search would
 * still work, only slower to start and heavier to build.
 *
 * So this check holds two properties:
 *
 *   - **Size.** The published file stays within `BUDGET_BYTES`. Raising the
 *     budget is a deliberate, reviewed edit to this file.
 *   - **No body text.** Paragraphs sampled from the published Markdown twins
 *     do not appear in the index. A paragraph that is some page's
 *     description is skipped: index pages render their children's
 *     descriptions as cards, and descriptions are indexed on purpose.
 *
 * Usage (after `npm run build`):
 *   bun run scripts/check-search-index.ts
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(SCRIPT_DIR, '..', 'out');
const INDEX_FILE = path.join(OUT_DIR, 'search.json');

/**
 * The largest index the build may publish, uncompressed. Set from the
 * heading-only index across every published line (2.1 MB, about 270 KB
 * gzipped, when this check was introduced), with headroom for a line cut.
 */
export const BUDGET_BYTES = 3_000_000;

/** How many Markdown twins to sample paragraphs from. */
const SAMPLED_PAGES = 40;

/** A paragraph long enough that finding it in the index means body text. */
const MIN_PARAGRAPH = 80;

async function markdownTwins(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await markdownTwins(entryPath)));
    else if (entry.isFile() && entry.name.endsWith('.md')) found.push(entryPath);
  }
  return found;
}

/** Prose lines of a Markdown page: no front matter, headings, lists, tables, or code. */
function paragraphs(markdown: string): string[] {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, '');
  const lines: string[] = [];
  let inFence = false;
  for (const line of body.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const text = line.trim();
    if (text.length < MIN_PARAGRAPH) continue;
    if (/^([#>|<*-]|\d+\.|import |export )/.test(text)) continue;
    if (/[`[\]*_<>]/.test(text)) continue;
    lines.push(text);
  }
  return lines;
}

/**
 * Every string the parsed index holds. Paragraphs are compared against these
 * decoded values, never the raw file, where quotes and backslashes are
 * escaped and a paragraph containing them would never match.
 */
function stringValues(root: unknown): string[] {
  // Walked with a stack rather than recursion: the index's search tree is
  // deep, and collecting level by level would copy every subtree's strings
  // once per level above it.
  const found: string[] = [];
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') {
      found.push(value);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  return found;
}

/** A sentence without its closing period, so a card and its source compare equal. */
function bare(text: string): string {
  return text.trim().replace(/\.$/, '');
}

/** The entities that a description can have in the HTML of its page. */
const ENTITIES: Record<string, string> = { '&quot;': '"', '&#x27;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/**
 * Every page description, read from the published indexes, and from the HTML of
 * the pages: the indexes do not list the pages of a generated reference.
 */
async function descriptions(dir: string): Promise<Set<string>> {
  const found = new Set<string>();
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const description of await descriptions(entryPath)) found.add(description);
    } else if (entry.isFile() && entry.name === 'index.html') {
      const match = /<meta name="description" content="([^"]*)"/.exec(await fs.readFile(entryPath, 'utf8'));
      if (match) found.add(bare(match[1].replace(/&(?:quot|#x27|lt|gt|amp);/g, (entity) => ENTITIES[entity])));
    } else if (entry.isFile() && entry.name === 'llms.txt') {
      for (const line of (await fs.readFile(entryPath, 'utf8')).split('\n')) {
        const match = /^- \[[^\]]*\]\([^)]*\): (.+)$/.exec(line.trim());
        if (match) found.add(bare(match[1]));
      }
    }
  }
  return found;
}

export async function main(): Promise<void> {
  const problems: string[] = [];

  const stat = await fs.stat(INDEX_FILE).catch(() => null);
  if (!stat) throw new Error(`no search index at ${path.relative(process.cwd(), INDEX_FILE)}`);

  // Joined once, so each paragraph costs one search, not one per string.
  // The separator cannot occur in prose, so no match spans two values.
  const indexed = stringValues(
    JSON.parse(await fs.readFile(INDEX_FILE, 'utf8')),
  ).join('\u0000');

  if (stat.size > BUDGET_BYTES) {
    problems.push(
      `the search index is ${stat.size.toLocaleString('en')} bytes, over its budget of ${BUDGET_BYTES.toLocaleString('en')}`,
    );
  }

  const known = await descriptions(OUT_DIR);
  if (known.size === 0) {
    problems.push('no page description was read from the published llms.txt indexes');
  }

  const twins = (await markdownTwins(OUT_DIR)).sort();
  const step = Math.max(1, Math.floor(twins.length / SAMPLED_PAGES));
  let sampled = 0;
  for (let i = 0; i < twins.length; i += step) {
    const file = twins[i];
    for (const paragraph of paragraphs(await fs.readFile(file, 'utf8'))) {
      if (known.has(bare(paragraph))) continue;
      sampled++;
      if (indexed.includes(paragraph)) {
        problems.push(
          `the search index holds body text from ${path.relative(OUT_DIR, file)}: "${paragraph.slice(0, 60)}…"`,
        );
      }
    }
  }
  if (sampled === 0) {
    problems.push('no paragraph was sampled from the Markdown twins, so body text went unchecked');
  }

  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`✗ ${problem}`);
    }
    throw new Error(`${problems.length} search-index problem(s)`);
  }

  console.log(
    `Search index check passed: ${stat.size.toLocaleString('en')} of ${BUDGET_BYTES.toLocaleString('en')} bytes, no body text in ${sampled} paragraphs sampled`,
  );
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

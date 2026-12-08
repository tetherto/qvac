#!/usr/bin/env bun
/**
 * Fails the build on an internal link or image that resolves nowhere.
 *
 * Usage (after `next build`): bun run scripts/check-links.ts
 *
 * Reads every `out/**\/*.html`, takes each `a[href]` and `img[src]` that stays
 * on this site, and resolves it with `scripts/lib/url-resolver.ts`: against
 * this build's output, through a versioned collection's aliases, against the
 * page inventory of a line another build holds (read from its object when
 * `DOCS_OBJECTS_ORIGIN` names the store), and against the unversioned pages
 * every build can see in the source tree.
 *
 * A link into a line whose inventory cannot be read is reported as
 * unverified, not broken. Build assets (`/_next/…`) are left out: an object's
 * assets only reach their final path when the object is packaged.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readBuildTarget } from '../src/lib/build-target.js';
import {
  createResolver,
  inventoryUrlOf,
  lineTargetOf,
  normalizePath,
  servedPathsOf,
  shellInventoryOf,
} from './lib/url-resolver.js';

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(WEBSITE_ROOT, 'out');

/** The on-site links and images of one HTML page, resolved against the page's own URL. */
export function linksOf(html: string, pageUrl: string): string[] {
  const found: string[] = [];
  for (const match of html.matchAll(/<(a|img)\b[^>]*?\s(href|src)="([^"]*)"/g)) {
    const [, tag, attribute, raw] = match;
    if ((tag === 'a') !== (attribute === 'href')) continue;
    const value = raw.replaceAll('&amp;', '&');
    if (value === '' || value.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) continue;
    const absolute = new URL(value, `https://site.invalid${pageUrl}`).pathname;
    if (absolute.includes('/_next/')) continue;
    found.push(absolute);
  }
  return found;
}

async function htmlFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith('.html')) found.push(path.join(entry.parentPath, entry.name));
  }
  return found;
}

async function fetchInventory(url: string): Promise<Set<string> | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return new Set(((await response.json()) as string[]).map(normalizePath));
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const served = servedPathsOf(OUT_DIR);
  if (served.size === 0) throw new Error(`No build output at ${OUT_DIR}. Run the build first.`);
  const target = readBuildTarget();

  const pages = await htmlFiles(OUT_DIR);
  const links = new Map<string, string[]>();
  for (const file of pages) {
    const relative = path.relative(OUT_DIR, file).split(path.sep).join('/');
    const pageUrl = `/${relative.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
    links.set(pageUrl, linksOf(await fs.readFile(file, 'utf-8'), pageUrl));
  }

  // The inventories of every line linked to that this build does not hold.
  const origin = process.env.DOCS_OBJECTS_ORIGIN?.trim() || undefined;
  // Each line is asked for once: a line whose inventory cannot be read is not
  // asked again for every other link into it.
  const inventories = new Map<string, Set<string>>();
  const attempted = new Set<string>();
  for (const url of new Set([...links.values()].flat())) {
    const line = lineTargetOf(url);
    if (!line) continue;
    const key = `${line.software.path}@${line.version}`;
    if (attempted.has(key) || served.has(`${line.software.path}/${line.version}/index.html`)) continue;
    attempted.add(key);
    const source = inventoryUrlOf(line.software, line.version, origin);
    const inventory = source ? await fetchInventory(source) : null;
    if (inventory) inventories.set(key, inventory);
  }

  const resolver = createResolver({
    served,
    holdsShell: target.kind !== 'object',
    shellInventory: shellInventoryOf(WEBSITE_ROOT),
    inventories,
  });

  const broken: string[] = [];
  let checked = 0;
  for (const [page, urls] of links) {
    for (const url of new Set(urls)) {
      checked++;
      if (resolver.resolve(url) === 'broken') broken.push(`${page} → ${url}`);
    }
  }

  if (resolver.unverifiedLines.size > 0) {
    console.log(`Unverified (no inventory readable): ${[...resolver.unverifiedLines].sort().join(', ')}`);
  }
  if (broken.length > 0) {
    for (const entry of broken) console.error(`✗ ${entry}`);
    throw new Error(`${broken.length} broken link(s) across ${pages.length} pages`);
  }
  console.log(`Links check passed: ${checked} links on ${pages.length} pages`);
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}

/**
 * Decides whether an internal URL resolves, across the builds the site is
 * split into.
 *
 * A build holds only part of the site: a shell holds the unversioned pages,
 * an object one line, a build of every line everything. A link may still
 * point anywhere, so a URL is resolved against, in order:
 *
 *   1. what this build emitted;
 *   2. for a versioned collection's version-less or `latest` path, the same
 *      path in the current line — the alias the shell redirects it to;
 *   3. for a line this build does not hold, that line's page inventory
 *      (`urls.json`), read from its object in the store when one is known;
 *   4. for an unversioned page this build does not hold, the unversioned
 *      content in the source tree and `public/`, which every build checks out.
 *
 * A line whose inventory cannot be read is reported as unverified rather than
 * broken: the link may well resolve, and only the store can say.
 *
 * Shared by `check-links.ts` and `check-artifacts.ts`.
 */
import { existsSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { objectPrefix } from '../../src/lib/line-redirects.js';
import { DOCUMENTED_SOFTWARE, PREVIEW, type DocumentedSoftware } from '../../src/lib/versions.js';

const LINE_SEGMENT = /^v\d+\.\d+$/;
/** The files the shell publishes directly under a versioned collection. */
export const COLLECTION_FILES = ['llms.txt', 'versions.json'];
const LATEST = 'latest';

export type Resolution = 'resolved' | 'broken' | 'unverified';

/** A path with no query, fragment or trailing slash. */
export function normalizePath(url: string): string {
  const pathname = url.split(/[?#]/)[0];
  return pathname.replace(/\/+$/, '') || '/';
}

/** Every path a build directory serves: each file, and each directory holding an `index.html`. */
export function servedPathsOf(outDir: string): Set<string> {
  const served = new Set<string>();
  if (!existsSync(outDir)) return served;
  for (const entry of readdirSync(outDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const relative = `/${path.relative(outDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')}`;
    served.add(relative);
    if (relative.endsWith('/index.html')) served.add(relative.slice(0, -'/index.html'.length) || '/');
  }
  return served;
}

/**
 * The URLs of the unversioned pages in the source tree, plus every file of
 * `public/`: what the shell serves, as any build can see it.
 */
export function shellInventoryOf(websiteRoot: string, software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): Set<string> {
  const versionedRoots = new Set(software.map((entry) => entry.path.split('/')[1]));
  const inventory = new Set<string>(['/']);
  const content = path.join(websiteRoot, 'content', 'docs');
  for (const entry of readdirSync(content, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.mdx?$/.test(entry.name)) continue;
    const relative = path.relative(content, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (versionedRoots.has(relative.split('/')[0])) continue;
    const url = `/${relative.replace(/\.mdx?$/, '').replace(/(^|\/)index$/, '')}`;
    inventory.add(normalizePath(url));
    inventory.add(`${normalizePath(url)}.md`);
  }
  // A versioned collection's resolver and line list are the shell's, not a line's.
  for (const entry of software.filter((item) => item.kind === 'product')) {
    for (const file of COLLECTION_FILES) inventory.add(`${entry.path}/${file}`);
  }
  const publicDir = path.join(websiteRoot, 'public');
  for (const entry of readdirSync(publicDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    inventory.add(`/${path.relative(publicDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')}`);
  }
  return inventory;
}

interface LineTarget {
  software: DocumentedSoftware;
  /** The line segment the URL names, after resolving an alias. */
  version: string;
  /** The URL with an alias replaced by the current line's segment. */
  path: string;
}

/** The line a URL points into, with aliases resolved, or null outside every versioned collection. */
export function lineTargetOf(url: string, software: readonly DocumentedSoftware[] = DOCUMENTED_SOFTWARE): LineTarget | null {
  const pathname = normalizePath(url);
  const owner = software
    .filter((entry) => entry.kind === 'product')
    .filter((entry) => pathname === entry.path || pathname.startsWith(`${entry.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!owner) {
    // A root Markdown twin, `/sdk.md` or `/sdk/latest.md`, belongs to its collection.
    const twin = software.find((entry) => entry.kind === 'product' && (pathname === `${entry.path}.md` || pathname === `${entry.path}/${LATEST}.md`));
    const current = twin?.versions.find((line) => line.current);
    return twin && current ? { software: twin, version: current.version, path: `${twin.path}/${current.version}.md` } : null;
  }
  const rest = pathname.slice(owner.path.length);
  if (COLLECTION_FILES.some((file) => rest === `/${file}`)) return null;
  const segment = rest.split('/')[1] ?? '';
  if (LINE_SEGMENT.test(segment.replace(/\.md$/, '')) || segment === PREVIEW) {
    return { software: owner, version: segment.replace(/\.md$/, ''), path: pathname };
  }
  const current = owner.versions.find((line) => line.current);
  if (!current) return null;
  const tail = segment === LATEST || segment === `${LATEST}.md` ? rest.slice(`/${segment}`.length) : rest;
  const suffix = segment === `${LATEST}.md` ? '.md' : '';
  return { software: owner, version: current.version, path: `${owner.path}/${current.version}${tail}${suffix}` };
}

/** Where a line's inventory is read from, when the line has an object and the store is known. */
export function inventoryUrlOf(software: DocumentedSoftware, version: string, origin: string | undefined): string | null {
  const line = software.versions.find((entry) => entry.version === version);
  if (!origin || !line?.object) return null;
  return `${origin.replace(/\/+$/, '')}/${objectPrefix(software.path, version, line.object)}${software.path}/${version}/urls.json`;
}

export interface Resolver {
  resolve(url: string): Resolution;
  /** The lines whose inventory could not be read, as `<path>@<version>`. */
  unverifiedLines: Set<string>;
}

/**
 * A resolver for one build. `inventories` holds the page inventories already
 * fetched for lines outside the build, by `<path>@<version>`.
 */
export function createResolver(options: {
  served: Set<string>;
  /** False for an object build, which holds no unversioned page. */
  holdsShell: boolean;
  shellInventory: Set<string>;
  inventories: Map<string, Set<string>>;
  software?: readonly DocumentedSoftware[];
}): Resolver {
  const { served, holdsShell, shellInventory, inventories } = options;
  const software = options.software ?? DOCUMENTED_SOFTWARE;
  const unverifiedLines = new Set<string>();

  const servedHere = (pathname: string) =>
    served.has(pathname) || served.has(`${pathname}/index.html`) || served.has(`${pathname}/`);

  return {
    unverifiedLines,
    resolve(url: string): Resolution {
      const pathname = normalizePath(url);
      if (servedHere(pathname)) return 'resolved';

      const target = lineTargetOf(pathname, software);
      if (!target) {
        if (holdsShell) return 'broken';
        return shellInventory.has(pathname) ? 'resolved' : 'broken';
      }

      const lineIndex = `${target.software.path}/${target.version}`;
      if (servedHere(target.path)) return 'resolved';
      // A line this build holds: its own output is the whole answer.
      if (servedHere(lineIndex)) return 'broken';

      const inventory = inventories.get(`${target.software.path}@${target.version}`);
      if (!inventory) {
        unverifiedLines.add(`${target.software.path}@${target.version}`);
        return 'unverified';
      }
      const bare = target.path.replace(/\.md$/, '');
      return inventory.has(target.path) || inventory.has(bare) ? 'resolved' : 'broken';
    },
  };
}

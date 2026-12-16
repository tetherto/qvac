import {
  computeSectionVersionUrl,
  DOCUMENTED_SOFTWARE,
  navigableLines,
  PREVIEW,
} from './versions';

/**
 * What the line switcher needs to know, and the whole of it.
 *
 * The browser is given the published lines of each versioned collection and
 * the pathnames each one holds — no table of a page against its counterparts.
 * Where a switch lands is then a computation over the path the reader is on:
 * the same path under the target line when that line has it, and the line's
 * index when it does not.
 */

export interface Line {
  /** The version this line publishes. */
  version: string;
  /** True for the line served at the collection's version-less paths. */
  current: boolean;
  /** What the switcher shows, the current line marked as such. */
  title: string;
  /** Where the line is entered, and where a switch lands as a fallback. */
  index: string;
  /** Every pathname the line publishes, slash-less as the page tree writes them. */
  urls: string[];
}

export interface CollectionLines {
  /** The collection's URL prefix, without a trailing slash. */
  path: string;
  lines: Line[];
}

/** `v0.17 (latest)` for the current line, `preview (unreleased)` for the unreleased one, `v0.16` for any other. */
export function lineTitle(version: string, current: boolean): string {
  if (version === PREVIEW) return `${PREVIEW} (unreleased)`;
  return current ? `${version} (latest)` : version;
}

/** A path with no trailing slash, matching the form `page.url` takes. */
function normalize(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

/**
 * The lines of every documented software — each product's collection and each
 * package inside Ecosystem — each carrying the pathnames it publishes. `pageUrls` is every URL the site serves, which the caller reads
 * from the loader.
 */
export function collectionLines(pageUrls: string[]): CollectionLines[] {
  const urls = pageUrls.map(normalize);

  return DOCUMENTED_SOFTWARE.map((software) => {
    // A preview build materializes the unreleased line: it is a line of its
    // own, so the current line must not claim its pages.
    const previewPrefix = `${software.path}/${PREVIEW}`;
    const previewBuilt = urls.some(
      (url) => url === previewPrefix || url.startsWith(`${previewPrefix}/`),
    );
    const navigable = navigableLines(software, previewBuilt);

    const lines = navigable.map((entry): Line => {
      const version = entry.version;
      const isCurrent = entry.current;
      const prefix = `${software.path}/${version}`;

      return {
        version,
        current: isCurrent,
        title: lineTitle(version, isCurrent),
        index: computeSectionVersionUrl(software.path, version),
        urls: urls.filter((url) => url === prefix || url.startsWith(`${prefix}/`)),
      };
    });

    return { path: software.path, lines };
  });
}

/** The collection the reader is in, or null outside a versioned one. */
export function collectionOfPath(
  collections: CollectionLines[],
  pathname: string,
): CollectionLines | null {
  const path = normalize(pathname);
  // The longest path wins, so a package nested inside a collection's path
  // resolves to the package.
  return (
    collections
      .filter(
        (collection) =>
          path === collection.path || path.startsWith(`${collection.path}/`),
      )
      .sort((a, b) => b.path.length - a.path.length)[0] ?? null
  );
}

/**
 * Where each line of the collection takes the reader from `pathname`: the
 * same position within that line, or the line's index when the line does not
 * publish that page.
 */
export function destinationsFor(
  collection: CollectionLines,
  pathname: string,
): Array<{ line: Line; url: string }> {
  const path = normalize(pathname);
  const tail = path.slice(collection.path.length);
  const claimed = collection.lines.find(
    (line) => tail === `/${line.version}` || tail.startsWith(`/${line.version}/`),
  );
  const rest = claimed ? tail.slice(`/${claimed.version}`.length) : tail;

  return collection.lines.map((line) => {
    const candidate = `${collection.path}/${line.version}${rest}`;

    return {
      line,
      url: line.urls.includes(candidate) ? candidate : line.index,
    };
  });
}

/** Where a line publishes its page inventory: every pathname it serves. */
export function lineInventoryUrl(collectionPath: string, version: string): string {
  return `${collectionPath}/${version}/urls.json`;
}

/** The fields of the shell's `/<collection>/versions.json` the switcher reads. */
interface PublishedLinesFile {
  lines: Array<{ version: string; current: boolean; url: string }>;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * The collection's lines as published now, read at runtime: the line list
 * from the shell's `versions.json`, and each line's pathnames from its own
 * `urls.json`. A line this build holds keeps the pathnames it was built
 * with; a line whose inventory cannot be read has none, so a switch to it
 * lands on its index. Null when the line list cannot be read, in which case
 * the caller keeps the lines it was built with.
 */
export async function loadPublishedLines(
  built: CollectionLines,
  fetchFile: <T>(url: string) => Promise<T | null> = fetchJson,
): Promise<CollectionLines | null> {
  const file = await fetchFile<PublishedLinesFile>(`${built.path}/versions.json`);
  if (!file?.lines?.length) return null;

  // The unreleased line exists only in the build that renders it, and
  // publishes no inventory: it is never read from the shell's list.
  const published = file.lines.filter((entry) => entry.version !== PREVIEW);
  const lines = await Promise.all(
    published.map(async (entry): Promise<Line> => {
      const local = built.lines.find((line) => line.version === entry.version);
      const urls =
        local && local.urls.length > 0
          ? local.urls
          : ((await fetchFile<string[]>(lineInventoryUrl(built.path, entry.version))) ?? []).map(normalize);
      return {
        version: entry.version,
        current: entry.current,
        title: lineTitle(entry.version, entry.current),
        index: entry.url,
        urls,
      };
    }),
  );
  const preview = built.lines.filter((line) => line.version === PREVIEW);
  return { path: built.path, lines: [...preview, ...lines] };
}

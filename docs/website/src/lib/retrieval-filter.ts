/**
 * Where a search may reach from, so a reader inside one documentation line is
 * never answered from another.
 *
 * Enforced by retrieval rather than by ranking: every page is indexed with the
 * scopes it may be found from, and every query names the reader's scope, so a
 * page outside it is never retrieved. Ranking would still let a page of
 * another release surface, which is the failure this exists to prevent.
 *
 * What passes, from anywhere:
 *
 *   - the reader's own line, when the reader is inside one;
 *   - the current line of every other versioned collection, mirroring how a
 *     line's pages and artifacts may reference another collection — the two
 *     are cut independently, so nothing pins one release of the SDK to one
 *     release of the SDK tools;
 *   - every collection that publishes no lines.
 *
 * Outside any line — Ecosystem, Resources, the site root — the reader has no
 * line of their own, so every versioned collection contributes its current
 * one. An older line is then not merely ranked lower; it is not retrieved,
 * which is what "unscoped queries favour the current line" comes to here.
 * The switcher remains the way into an older line.
 *
 * The search index filters by tag with `containsAll`: a result carries every
 * tag a query names. That cannot say "this line, or another collection's
 * current one, or an unversioned page", so the relation is turned around.
 * A query names one tag, the reader's scope, and each page is tagged with
 * every scope it may be found from. `allowedLines` stays the one definition
 * of what a reader reaches; `pageScopes` only replays it for each scope.
 *
 * The index is built with the site, so a cut retags every page in the same
 * build that moves it: no scope ever names a line the index has not seen.
 * A reader on a preview's unreleased line is scoped as one on the current
 * line, and a preview page is found from no scope: a preview is never
 * published.
 */

import { collectionOf, pageAttributes } from '@/lib/page-attributes';
import {
  documentedSoftwareOfKind,
  getCurrentLine,
  getVersionForPath,
  isCurrentLineFolder,
  isPreviewLine,
  PREVIEW,
  versionOfFolder,
} from '@/lib/versions';

/** A collection and the one line of it a query may reach. */
export interface AllowedLine {
  collection: string;
  line: string;
  /** Whether that line is the collection's current one. */
  current: boolean;
}

/**
 * Which line of each versioned collection a reader at `pathname` may reach:
 * their own where they are, and the current one everywhere else.
 */
export function allowedLines(pathname: string): AllowedLine[] {
  const readersCollection = collectionOf(pathname);
  const readersLine = getVersionForPath(pathname);
  // The preview line is never crawled, so naming it would retrieve nothing:
  // a reader there is answered from the collection's current line.
  const readersVersion =
    readersLine?.software.kind === 'product' &&
    !isPreviewLine(readersLine.version)
      ? readersLine.version.version
      : null;

  return documentedSoftwareOfKind('product').flatMap((software) => {
    const collection = collectionOf(software.path);
    if (!collection) return [];

    const current = getCurrentLine(software);
    const currentVersion = current ? versionOfFolder(current.folder) : null;
    const line =
      collection === readersCollection && readersVersion
        ? readersVersion
        : currentVersion;

    if (!line) return [];
    return [{ collection, line, current: line === currentVersion }];
  });
}

/** The scope of a reader outside every documentation line. */
export const SITE_SCOPE = 'site';

/** The scope of a reader inside one line of a versioned collection. */
export function lineScope(collection: string, line: string): string {
  return `${collection}@${line}`;
}

/** Every product with the collection it is published as. */
function products() {
  return documentedSoftwareOfKind('product').flatMap((software) => {
    const collection = collectionOf(software.path);
    return collection ? [{ software, collection }] : [];
  });
}

/**
 * The scope a query issued from `pathname` names. A reader on a preview's
 * unreleased line is scoped as one on the collection's current line.
 */
export function readerScope(pathname: string): string {
  const versioned = getVersionForPath(pathname);
  if (!versioned || versioned.software.kind !== 'product') return SITE_SCOPE;
  const collection = collectionOf(versioned.software.path);
  if (!collection) return SITE_SCOPE;

  if (!isPreviewLine(versioned.version)) {
    return lineScope(collection, versioned.version.version);
  }
  const current = getCurrentLine(versioned.software);
  return current
    ? lineScope(collection, versionOfFolder(current.folder))
    : SITE_SCOPE;
}

/**
 * Every scope a reader can stand in, each with a pathname a reader in it
 * could be on, so `allowedLines` answers for the scope as it does for them.
 */
function scopes(): { scope: string; pathname: string }[] {
  return [
    { scope: SITE_SCOPE, pathname: '/' },
    ...products().flatMap(({ software, collection }) =>
      software.versions.map((entry) => ({
        scope: lineScope(collection, entry.version),
        pathname: isCurrentLineFolder(entry.folder)
          ? software.path
          : `${software.path}/${entry.version}`,
      })),
    ),
  ];
}

/** Every scope the site publishes, in a stable order. */
export function allScopes(): string[] {
  return scopes().map(({ scope }) => scope);
}

/**
 * The scopes from which the page at `url` may be found: every scope whose
 * `allowedLines` admit the page's line, or every scope for a page of a
 * collection that publishes no lines. A preview page is found from none.
 */
export function pageScopes(url: string): string[] {
  const { collection, line } = pageAttributes(url);
  if (line === PREVIEW) return [];
  if (!collection || !line) return allScopes();

  return scopes()
    .filter(({ pathname }) =>
      allowedLines(pathname).some(
        (allowed) => allowed.collection === collection && allowed.line === line,
      ),
    )
    .map(({ scope }) => scope);
}

/**
 * The line a result URL belongs to, when that line is not the current one.
 * Used to label a result, so a reader inside an older line reads its answers
 * as belonging to that release.
 */
export function lineLabelOf(url: string): string | null {
  const path = url.replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '');
  const versioned = getVersionForPath(path);
  if (!versioned || versioned.software.kind !== 'product') return null;
  if (isCurrentLineFolder(versioned.version.folder)) return null;
  return versioned.version.version;
}

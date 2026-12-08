/**
 * The version manifest: every piece of software this site documents at more
 * than one version, the package it is, where it is documented, and the
 * versions published for it.
 *
 * Derived, never hand-edited. Each software is declared by one file under
 * `docs/website/versions/` (shape: `versions-file.ts`), which pins every line
 * it publishes to the commit it documents. This module reads those files and
 * presents them in the shape every version-shaped surface consumes — the
 * switcher, the canonicals, `versions.json`, the page metadata, the retrieval
 * filters — so none of them reads the files directly.
 *
 * Currency is read from line order: the first line a file declares is the
 * current one, and its entry says so in `current`. Every line, the current one
 * included, is written `v<major>.<minor>` and served under that segment, so a
 * URL always names the release it documents. A collection's version-less paths
 * are aliases the shell redirects to the current line; no page answers them.
 *
 * Adding a software is adding its versions file and importing it below. A
 * versioned collection also needs its slot in the collection order of
 * `custom-tree.ts`; nothing else in the site names it.
 */
// Relative imports only: this module is part of `source.config.ts`'s import
// graph, which the MDX config loader resolves outside the Next path aliases.
import { parseVersionsFile, type VersionsFile } from './versions-file'
import sdkVersions from '../../versions/sdk.json'
import cliVersions from '../../versions/cli.json'
import ragVersions from '../../versions/rag.json'
// MOCK: the software the ecosystem mock adds — dummy products and the
// Packages catalog. Lines are committed folders, never materialized.
import mockCatalog from '../../versions/mock/catalog.json'

/** Every versions file, by file name. */
const VERSIONS_FILES: Readonly<Record<string, unknown>> = {
  'sdk.json': sdkVersions,
  'cli.json': cliVersions,
  'rag.json': ragVersions,
}

/** A documentation line or package version: major and minor, never a patch. */
export type VersionNumber = `v${number}.${number}`;

/** The folder holding a version: the version itself, for every line. */
export type VersionFolder = VersionNumber;

export interface DocumentedVersion {
  version: VersionNumber;
  folder: VersionFolder;
  /** True for the line the versions file declares first. */
  current: boolean;
  /** The id of the object serving this line, once one is built. */
  object?: string;
}

/**
 * `product` — software a developer uses directly, with its own versioned
 * root collection publishing a current line and the retained lines before it.
 * `platform` — a package documented as a sub-collection of
 * Ecosystem → Packages, publishing one folder per retained version with no
 * current version.
 */
export type DocumentedSoftwareKind = 'product' | 'platform';

export interface DocumentedSoftware {
  /** The name the package publishes under, in its own registry. */
  package: string;
  kind: DocumentedSoftwareKind;
  /** Where it is documented, absolute and without a trailing slash. */
  path: `/${string}`;
  versions: readonly DocumentedVersion[];
  /** Versions no longer published, whose addresses redirect to the current line. */
  retired?: readonly VersionNumber[];
}

/** One versions file parsed and validated, keyed by its file name. */
export interface DeclaredSoftware {
  file: string;
  declaration: VersionsFile;
}

/** Every versions file, parsed. Throws, naming the file, on a malformed one. */
export function declaredSoftware(
  files: Readonly<Record<string, unknown>> = VERSIONS_FILES,
): readonly DeclaredSoftware[] {
  return Object.entries(files).map(([file, raw]) => ({
    file,
    declaration: parseVersionsFile(file, raw),
  }));
}

/** The manifest entry a versions file stands for. */
export function toDocumentedSoftware(declaration: VersionsFile): DocumentedSoftware {
  return {
    package: declaration.package,
    kind: declaration.kind,
    path: declaration.path as `/${string}`,
    versions: declaration.lines.map((line, index): DocumentedVersion => {
      const version = line.version as VersionNumber;
      const current = index === 0;
      return { version, folder: version, current, ...(line.object ? { object: line.object } : {}) };
    }),
    retired: declaration.retired as VersionNumber[],
  };
}

/**
 * Every software the site documents at more than one version, in the order
 * the versions files are listed above.
 */
export function documentedSoftwareFrom(
  files: Readonly<Record<string, unknown>> = VERSIONS_FILES,
): readonly DocumentedSoftware[] {
  return declaredSoftware(files)
    // Software no release has pinned yet publishes nothing.
    .filter(({ declaration }) => declaration.lines.length > 0)
    .map(({ declaration }) => toDocumentedSoftware(declaration));
}

/** MOCK: one catalog row — every package the Packages collection lists. */
export interface MockPackage {
  name: string;
  package: string;
  registry: 'npm' | 'PyPI' | 'Maven';
  kind: DocumentedSoftwareKind;
  description: string;
  path: `/${string}`;
  /** Lines with committed mock content, newest first. Empty for a row that departs to a real collection. */
  lines: VersionNumber[];
}

export const MOCK_PACKAGES: readonly MockPackage[] = mockCatalog as MockPackage[];

const MOCK_SOFTWARE: readonly DocumentedSoftware[] = MOCK_PACKAGES
  .filter((entry) => entry.lines.length > 0)
  .map((entry) => ({
    package: entry.package,
    kind: entry.kind,
    path: entry.path,
    versions: entry.lines.map((version, index) => ({ version, folder: version, current: index === 0 })),
    retired: [],
  }));

export const DOCUMENTED_SOFTWARE: readonly DocumentedSoftware[] = [
  ...documentedSoftwareFrom(),
  ...MOCK_SOFTWARE,
];

/**
 * True when the folder is written as a Fumadocs folder group. No line folder
 * may be one any more; the structure check uses this to reject a leftover.
 */
export function isCurrentLineFolder(folder: string): boolean {
  return folder.startsWith('(') && folder.endsWith(')');
}

/** The version a folder holds, whether or not the folder is a group. */
export function versionOfFolder(folder: string): string {
  return isCurrentLineFolder(folder) ? folder.slice(1, -1) : folder;
}

/** Every documented software of the given kind. */
export function documentedSoftwareOfKind(
  kind: DocumentedSoftwareKind,
): readonly DocumentedSoftware[] {
  return DOCUMENTED_SOFTWARE.filter((software) => software.kind === kind);
}

/**
 * The software documented at the given pathname, or `null` when the pathname
 * documents none. The longest matching path wins, so a package documented
 * inside Ecosystem resolves to the package rather than to Ecosystem.
 */
export function getDocumentedSoftware(
  pathname: string,
): DocumentedSoftware | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const matches = DOCUMENTED_SOFTWARE.filter(
    (software) =>
      normalized === software.path ||
      normalized.startsWith(software.path + '/'),
  );
  if (matches.length === 0) return null;
  return matches.reduce((longest, software) =>
    software.path.length > longest.path.length ? software : longest,
  );
}

/**
 * The folder, and URL segment, of a software's unreleased line. The
 * materializer writes it only for previews (`--include-dev`), never for
 * production, and no versions file declares it.
 */
export const PREVIEW = 'preview' as const;

export interface PreviewLine {
  version: typeof PREVIEW;
  folder: typeof PREVIEW;
  current: false;
}

/** The unreleased line, as a navigable line. */
export const PREVIEW_LINE: PreviewLine = { version: PREVIEW, folder: PREVIEW, current: false };

/** A line a reader can be on: a published one, or the unreleased one in a preview. */
export type NavigableLine = DocumentedVersion | PreviewLine;

/**
 * The lines a reader moves between: the unreleased line first when this
 * build materialized it, then the published lines in manifest order.
 */
export function navigableLines(
  software: DocumentedSoftware,
  previewBuilt: boolean,
): readonly NavigableLine[] {
  return previewBuilt
    ? [PREVIEW_LINE, ...software.versions]
    : software.versions;
}

/** The versions published for a software, in the order the manifest lists. */
export function getPublishedVersions(
  software: DocumentedSoftware,
): readonly DocumentedVersion[] {
  return software.versions;
}

/**
 * The current line of a documented software: the first its versions file
 * declares.
 */
export function getCurrentLine(
  software: DocumentedSoftware,
): DocumentedVersion | null {
  return software.versions.find((entry) => entry.current) ?? null;
}

/** True for the unreleased line a preview build materializes. */
export function isPreviewLine(line: NavigableLine): line is PreviewLine {
  return line.version === PREVIEW;
}

/**
 * The line a page belongs to, read from its URL. A path carrying a version
 * segment resolves to that version, and the `preview` segment to the
 * unreleased line. A path without one, or with the `latest` segment, resolves
 * to the current line, the one those aliases redirect to.
 */
export function getVersionForPath(pathname: string): {
  software: DocumentedSoftware;
  version: NavigableLine;
} | null {
  const software = getDocumentedSoftware(pathname);
  if (!software) return null;

  const normalized = pathname.replace(/\/+$/, '') || '/';
  const tail = normalized.slice(software.path.length).replace(/^\/+/, '');
  const segment = tail.split('/')[0];

  if (segment === PREVIEW) {
    return { software, version: PREVIEW_LINE };
  }

  const explicit = software.versions.find(
    (entry) => entry.version === segment,
  );
  if (explicit) return { software, version: explicit };

  const current = getCurrentLine(software);
  return current ? { software, version: current } : null;
}

/** True when the pathname falls inside a collection published as lines. */
export function isVersionedCollectionPath(pathname: string): boolean {
  return getDocumentedSoftware(pathname)?.kind === 'product';
}

/**
 * Build the URL for a version of something published at `basePath`:
 * `basePath/<version>/`, for every version, the current one included.
 *
 * Trailing slash is mandatory: versioned slugs contain dots, and Sevalla's
 * Pretty URLs treats a slash-less dotted final segment as a file request and
 * 404s it before `_redirects` runs, so the slash-less→with-slash
 * normalization never fires for them. Emitting the trailing-slash form
 * directly lands on the `200` rewrite (see `public/_redirects`).
 */
export function computeSectionVersionUrl(basePath: string, targetVersion: string): string {
  return `${basePath}/${targetVersion}/`;
}

/**
 * The version of the software a collection tracks, as its current line
 * publishes it. `null` for anything the manifest does not document as a
 * collection.
 */
export function getCurrentVersionOf(path: string): string | null {
  const software = getDocumentedSoftware(path);
  if (!software || software.kind !== 'product') return null;
  const current = getCurrentLine(software);
  return current ? current.version : null;
}
